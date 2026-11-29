// hooks.mjs — entradas chamadas pelo harness (o plugin do ZCode hoje; o hook
// do git e, depois, o Antigravity chamam este mesmo CLI). Regras de sobrevivência:
//
//   • o hook de prompt NUNCA bloqueia e NUNCA imprime no stdout: o ZCode
//     interpreta stdout de hook como JSON e injeta `additionalContext` no
//     modelo — qualquer texto ali vira token. O feedback sai por notificação
//     de desktop, pelo log e pelo inbox do painel.
//   • a única saída que vai para o modelo é a devolutiva de uma escrita em
//     caminho com `enforce` (hook stop) — e só uma vez por turno.
//   • falha não é engolida: vira evento no log e aviso com limite de taxa.
//   • exit 0 sempre, exceto `commit` em modo strict (3) e uso inválido (1).
//
// Payload do ZCode (compatível com o do Claude Code; conferido no bundle
// zcode.cjs, na função que monta o stdin do hook, e num payload capturado
// de uma versão anterior):
//   hook_event_name · session_id · cwd/project_dir · prompt (UserPromptSubmit) ·
//   tool_name/tool_input (PostToolUse) · last_assistant_message e
//   stop_hook_active (Stop) · transcript_path

import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { coach } from "./coach.mjs";
import { dataDir, findRepoRoot, loadConfig, projectName } from "./config.mjs";
import { guessLanguage } from "./data.mjs";
import { formatList, formatNotification, formatOutputNotice } from "./format.mjs";
import { resolveLanguageName } from "./lang.mjs";
import { LanguageTool, LTUnreachable } from "./languagetool.mjs";
import { appendEvent, logPath, readEvents } from "./log.mjs";
import { notify } from "./notify.mjs";
import { resolvePath } from "./rules.mjs";
import { proseSentences } from "./text.mjs";

export const EXIT = Object.freeze({
  OK: 0,
  USAGE: 1,
  COMMIT_REJECTED: 3,
});

const HOUR = 3_600_000;
const LT_DOWN_NOTICE_EVERY = 6 * HOUR;
const LOG_TAIL = 256 * 1024;
const HOOK_NAMES = ["prompt", "stop", "write", "commit"];
/** Abaixo disso de prosa não dá para dizer o idioma de um arquivo. */
const MIN_PROSE_FOR_LANGUAGE = 60;

export async function readStdinText(stdin = process.stdin) {
  if (stdin.isTTY) return "";
  const chunks = [];
  for await (const chunk of stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

/** Ponto de entrada de `langcoach hook <nome>`. Devolve o exit code. */
export async function runHook(name, args = [], io = {}) {
  const env = io.env ?? process.env;
  const stdin = io.stdin ?? process.stdin;
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const cwd = io.cwd ?? process.cwd();

  if (name === "commit") {
    try {
      return await hookCommit(args, { env, cwd, stderr });
    } catch (err) {
      return crashed(name, err, { env, stderr });
    }
  }
  if (!HOOK_NAMES.includes(name)) {
    stderr.write(`langcoach: hook esperado: ${HOOK_NAMES.join(" | ")}\n`);
    return EXIT.USAGE;
  }

  let payload = {};
  try {
    payload = JSON.parse((await readStdinText(stdin)).trim() || "{}");
  } catch {
    payload = {}; // stdin vazio ou não-JSON: segue sem payload
  }
  const workspaceDir = Array.isArray(payload.workspacePaths) ? payload.workspacePaths[0] : undefined;
  const payloadDir = [payload.cwd, payload.project_dir, payload.projectDir, workspaceDir].find(
    (v) => typeof v === "string" && v,
  );
  const projectDir = env.ZCODE_PROJECT_DIR || env.CLAUDE_PROJECT_DIR || payloadDir || cwd;
  try {
    if (name === "prompt") return await hookPrompt(payload, { env, cwd: projectDir, stdout });
    if (name === "write") return await hookWrite(payload, { env, stdout });
    if (name === "stop") return await hookStop(payload, { env, cwd: projectDir, stdout });
    return EXIT.OK;
  } catch (err) {
    return crashed(name, err, { env, stderr });
  }
}

function isAntigravity(payload) {
  return Boolean(payload.conversationId || Array.isArray(payload.workspacePaths) || payload.toolCall);
}

function sessionIdOf(payload, fallback = null) {
  return payload.session_id ?? payload.sessionId ?? payload.conversationId ?? fallback;
}

/** Extrai só o texto escrito pela pessoa de um USER_INPUT do Antigravity,
 *  descartando envelopes XML (<ADDITIONAL_METADATA>, <USER_SETTINGS_CHANGE>,
 *  <SYSTEM_MESSAGE>) e boilerplate de comentários inline. */
export function extractAntigravityUserText(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  const parts = [];
  for (const m of raw.matchAll(/^The user's comment was:\s*(.+)$/gm)) {
    if (m[1].trim()) parts.push(m[1].trim());
  }
  const reqs = [...raw.matchAll(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/g)]
    .map((m) => m[1].trim())
    .filter(Boolean);
  if (reqs.length) {
    parts.push(...reqs);
    return parts.join("\n\n");
  }
  if (parts.length) return parts.join("\n\n");
  return raw
    .replace(/<(ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE)>[\s\S]*?<\/\1>/g, "")
    .trim();
}

/** Lê do fim do transcript JSONL (Antigravity) o último passo do tipo pedido. */
function lastTranscriptStep(transcriptPath, type) {
  if (typeof transcriptPath !== "string" || !transcriptPath) return null;
  try {
    const lines = readFileSync(transcriptPath, "utf8").split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      let step;
      try {
        step = JSON.parse(line);
      } catch {
        continue;
      }
      if (type === "USER_INPUT" && step?.source === "SYSTEM") continue;
      if (step?.type === type && typeof step.content === "string" && step.content.trim()) {
        const content = type === "USER_INPUT" ? extractAntigravityUserText(step.content) : step.content;
        if (!content) continue;
        return { stepIndex: step.step_index ?? null, content };
      }
    }
  } catch {
    return null;
  }
  return null;
}

function crashed(hook, err, { env, stderr }) {
  appendEvent(
    { kind: "hook", hook, error: err.code ?? err.name, detail: String(err.message).slice(0, 300) },
    env,
  );
  stderr.write(`langcoach: hook "${hook}" falhou (${err.code ?? err.name}) — registrado em ${logPath(env)}\n`);
  return EXIT.OK;
}

function noticesInWindow(env, since, predicate) {
  return readEvents({ since, env, tailBytes: LOG_TAIL }).filter(predicate);
}

// ---------------------------------------------------------------- hook prompt

async function hookPrompt(payload, { env, cwd, stdout }) {
  const agy = isAntigravity(payload);
  const replyEmpty = () => {
    if (agy) stdout.write("{}\n");
    return EXIT.OK;
  };
  let prompt = typeof payload.prompt === "string" ? payload.prompt : "";
  const session = sessionIdOf(payload);
  if (!prompt && agy && payload.transcriptPath) {
    const step = lastTranscriptStep(payload.transcriptPath, "USER_INPUT");
    if (!step) return replyEmpty();
    if (session && step.stepIndex !== null) {
      const state = readSessionState(session, env);
      if (state.lastPromptStep === step.stepIndex) return replyEmpty();
      writeSessionState(session, env, { ...state, lastPromptStep: step.stepIndex });
    }
    prompt = step.content;
  }
  const { config } = loadConfig({ cwd, env });
  if (!config.enabled || !prompt.trim()) return replyEmpty();

  const lt = new LanguageTool({ url: config.lt.url, timeoutMs: config.budgetMs });
  const meta = {
    kind: "prompt",
    project: projectName(cwd, env),
    session,
  };
  try {
    const res = await coach({ text: prompt, source: "prompt", config, lt });
    if (!res.sentences) return replyEmpty(); // "ok", "go on": nada conferido, nada a logar
    const now = Date.now();
    const notified =
      config.notify &&
      res.suggestions.length > 0 &&
      noticesInWindow(env, now - HOUR, (e) => e.notified).length < config.limits.perHour;
    // o log guarda tudo o que achou; a notificação mostra só o teto (suggestions)
    appendEvent(
      {
        ...meta,
        langs: res.langs,
        sentences: res.sentences,
        checked: res.checked,
        guessed: res.guessed,
        ms: res.ms,
        suggestions: res.found,
        shown: res.suggestions.length,
        notified,
      },
      env,
    );
    if (notified) notify(formatNotification(res), { env });
    return replyEmpty();
  } catch (err) {
    if (!(err instanceof LTUnreachable)) throw err;
    appendEvent({ ...meta, error: "lt_unreachable", detail: err.message }, env);
    const since = Date.now() - LT_DOWN_NOTICE_EVERY;
    if (
      config.notify &&
      !noticesInWindow(env, since, (e) => e.kind === "notice" && e.notice === "lt-down").length
    ) {
      appendEvent({ kind: "notice", notice: "lt-down" }, env);
      notify(
        { summary: "langcoach: LanguageTool fora do ar", body: "Sem correções até ele voltar — `pnpm lt:up` na pasta do langcoach." },
        { env },
      );
    }
    return replyEmpty();
  }
}

// ------------------------------------------------- idioma de uma resposta/texto

/** Setting nativo do ZCode: Settings → Behavior and tools → Reply language. */
function nativeReplyLanguage(env) {
  try {
    const file = join(env.ZCODE_HOME ?? join(homedir(), ".zcode"), "v2", "setting.json");
    const value = JSON.parse(readFileSync(file, "utf8")).replyLanguage;
    return typeof value === "string" && value.trim() ? value.trim() : null;
  } catch {
    return null; // sem ZCode instalado ou sem setting: não há idioma esperado
  }
}

/** Idioma dominante de um texto: palpite local; em empate, o detector do LT.
 *  null se não há prosa suficiente para dizer alguma coisa. */
export async function dominantLanguage(text, config, lt) {
  const sentences = proseSentences(text, { minWords: config.limits.minWords });
  const sample =
    sentences.length > 12 ? [...sentences.slice(0, 8), ...sentences.slice(-4)] : sentences;
  const pieces = sample.map((s) => s.detectText());
  if (pieces.reduce((n, p) => n + p.length, 0) < MIN_PROSE_FOR_LANGUAGE) return null;

  const guess = guessLanguage(pieces.join(" "));
  const share = (best, second) => best / Math.max(1, best + second);
  if (guess.base && guess.margin >= 1) {
    return { base: guess.base, share: share(guess.score, guess.score - guess.margin) };
  }
  const responses = await Promise.all(
    pieces.map((p) => lt.check({ text: p, language: "auto" }).catch(() => null)),
  );
  const chars = {};
  for (const r of responses) {
    if (r?.language.base) chars[r.language.base] = (chars[r.language.base] ?? 0) + 1;
  }
  const ranked = Object.entries(chars).sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return null;
  return { base: ranked[0][0], share: share(ranked[0][1], ranked[1]?.[1] ?? 0) };
}

// ------------------------------------------------- garantia por caminho (write/stop)
//
// Regra com `enforce: true` diz: texto gravado nesse caminho tem que estar no
// idioma da regra. O hook de escrita confere o que o agente acabou de gravar e
// anota na sessão o que saiu errado; o hook de fim de turno devolve essa nota
// ao modelo, uma única vez, para ele refazer. Nos outros caminhos, nada.

function sessionStatePath(session, env) {
  return join(dataDir(env), `session-${String(session).replace(/[^\w.-]/g, "_")}.json`);
}

function readSessionState(session, env) {
  try {
    return JSON.parse(readFileSync(sessionStatePath(session, env), "utf8")) ?? {};
  } catch {
    return {};
  }
}

function writeSessionState(session, env, state) {
  const path = sessionStatePath(session, env);
  const hasPending = Array.isArray(state.pending) && state.pending.length > 0;
  const hasPromptStep = state.lastPromptStep !== undefined && state.lastPromptStep !== null;
  if (!hasPending && !hasPromptStep) {
    if (existsSync(path)) unlinkSync(path);
    return;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(state));
}

function readPending(session, env) {
  return readSessionState(session, env).pending ?? [];
}

function writePending(session, env, pending) {
  const state = readSessionState(session, env);
  writeSessionState(session, env, { ...state, pending });
}

async function hookWrite(payload, { env, stdout }) {
  const agy = isAntigravity(payload);
  const replyEmpty = () => {
    if (agy) stdout.write("{}\n");
    return EXIT.OK;
  };
  const input = payload.tool_input ?? payload.toolInput ?? payload.toolCall?.args ?? {};
  const file = input.file_path ?? input.filePath ?? input.path ?? input.Path ?? input.TargetFile;
  if (typeof file !== "string" || !file.trim()) return replyEmpty();
  const written =
    input.new_string ??
    input.newString ??
    input.content ??
    input.newContent ??
    input.Content ??
    input.Replacement ??
    input.CodeContent ??
    input.ReplacementContent;
  if (typeof written !== "string" || !written.trim()) return replyEmpty();

  // as regras valem para o repo DO ARQUIVO, não para o diretório da sessão
  const repo = findRepoRoot(dirname(resolve(file)));
  if (!repo) return replyEmpty();
  const { config, output } = loadConfig({ cwd: repo, env });
  if (!config.enabled) return replyEmpty();
  const path = relative(repo, resolve(file)).split("\\").join("/");
  if (path.startsWith("..")) return replyEmpty();

  const session = sessionIdOf(payload, "nosession");
  const meta = { kind: "write", project: projectName(repo, env), path, session };
  const { resolution, conflict } = resolvePath(output, path);
  if (conflict.length) {
    appendEvent({ ...meta, error: "rule_conflict", detail: conflict.map((c) => `${c.scope}:${c.path}`).join(", ") }, env);
    return replyEmpty();
  }
  if (!resolution?.enforce) return replyEmpty();

  const expected = resolveLanguageName(resolution.language);
  if (!expected) return replyEmpty();
  const lt = new LanguageTool({ url: config.lt.url, timeoutMs: config.budgetMs });
  const detected = await dominantLanguage(written, config, lt);
  if (!detected) return replyEmpty(); // quase só código: nada a conferir
  const ok = detected.base === expected;
  appendEvent({ ...meta, expected, detected: detected.base, share: Number(detected.share.toFixed(2)), ok }, env);
  if (ok) return replyEmpty();

  const pending = readPending(session, env);
  if (!pending.some((p) => p.path === path)) pending.push({ path, language: resolution.language, detected: detected.base });
  writePending(session, env, pending);
  return replyEmpty();
}

// ------------------------------------------------------------------ hook stop

async function hookStop(payload, { env, cwd, stdout }) {
  const agy = isAntigravity(payload);
  const replyAllow = () => {
    if (agy) stdout.write("{}\n");
    return EXIT.OK;
  };
  const alreadyRetried = Boolean(payload.stop_hook_active || (agy && Number(payload.executionNum) > 1));
  const blockDecision = agy ? "continue" : "block";
  const session = sessionIdOf(payload, "nosession");
  const pending = readPending(session, env);
  if (pending.length) {
    writePending(session, env, []);
    const first = pending[0];
    appendEvent({ kind: "write", project: projectName(cwd, env), path: first.path, retried: !alreadyRetried }, env);
    if (alreadyRetried) return replyAllow(); // já devolveu uma vez: não entra em loop
    stdout.write(
      `${JSON.stringify({
        decision: blockDecision,
        reason: `O texto gravado em "${first.path}" está em ${first.detected}, mas esse caminho exige ${first.language}. Reescreva o conteúdo do arquivo em ${first.language} e grave de novo.`,
      })}\n`,
    );
    return EXIT.OK;
  }

  const { config, output } = loadConfig({ cwd, env });
  if (!config.enabled) return replyAllow();
  const expectedName = output.default ?? nativeReplyLanguage(env);
  let text = typeof payload.last_assistant_message === "string" ? payload.last_assistant_message : "";
  if (!text && agy && payload.transcriptPath) {
    text = lastTranscriptStep(payload.transcriptPath, "PLANNER_RESPONSE")?.content ?? "";
  }
  const expected = expectedName ? resolveLanguageName(expectedName) : null;
  if (!expected || !text.trim()) return replyAllow();

  const lt = new LanguageTool({ url: config.lt.url, timeoutMs: config.budgetMs });
  const detected = await dominantLanguage(text, config, lt);
  if (!detected) return replyAllow();
  const ok = detected.base === expected;
  appendEvent(
    {
      kind: "output",
      project: projectName(cwd, env),
      expected,
      detected: detected.base,
      share: Number(detected.share.toFixed(2)),
      ok,
    },
    env,
  );
  if (ok || alreadyRetried) return replyAllow();
  if (!output.enforceReply) {
    if (config.notify) notify(formatOutputNotice({ expected: expectedName, detected: detected.base }), { env });
    return replyAllow();
  }
  // garantia da resposta da conversa: devolve ao agente refazer, uma vez
  stdout.write(
    `${JSON.stringify({
      decision: blockDecision,
      reason: `Your last answer was written in ${detected.base}, but the reply language in this repository is ${expectedName}. Write the whole answer again in ${expectedName}, whatever language the person used.`,
    })}\n`,
  );
  return EXIT.OK;
}

// ---------------------------------------------------------------- hook commit

async function hookCommit(args, { env, cwd, stderr }) {
  const file = args[0] === "--file" ? args[1] : null;
  if (!file) {
    stderr.write("langcoach: uso: langcoach hook commit --file <mensagem-de-commit>\n");
    return EXIT.USAGE;
  }
  const message = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => !/^#/.test(line)) // linhas de comentário do git
    .join("\n");
  const { config } = loadConfig({ cwd, env });
  if (!config.enabled || config.commits === "off" || !message.trim()) return EXIT.OK;

  const lt = new LanguageTool({ url: config.lt.url, timeoutMs: config.budgetMs });
  const meta = { kind: "commit", project: projectName(cwd, env), mode: config.commits };
  try {
    const res = await coach({ text: message, source: "commit", config, lt });
    appendEvent(
      { ...meta, langs: res.langs, sentences: res.sentences, checked: res.checked, ms: res.ms, suggestions: res.found },
      env,
    );
    if (!res.found.length) return EXIT.OK;
    // terminal aguenta a lista inteira: não aplica o teto da notificação
    stderr.write(
      `${formatList(res.found)}\n${config.commits === "strict" ? "langcoach: mensagem rejeitada — reescreva e commite de novo (strict; desligue com commits: \"warn\" no .langcoach.json)\n" : ""}`,
    );
    return config.commits === "strict" ? EXIT.COMMIT_REJECTED : EXIT.OK;
  } catch (err) {
    if (!(err instanceof LTUnreachable)) throw err;
    appendEvent({ ...meta, error: "lt_unreachable", detail: err.message }, env);
    stderr.write("langcoach: LanguageTool fora do ar — a mensagem seguiu sem conferência\n");
    return EXIT.OK;
  }
}
