import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { readEvents } from "../plugins/langcoach/src/log.mjs";

import { cleanEnv, runCli, startFakeLtServer, tempDir } from "./helpers.mjs";

// Mensagens sem marcador ambíguo: a primeira é português claro, a segunda inglês claro.
const PT_ANSWER = "Enquanto estou trabalhando, gostaria de poder tentar escrever e aprender novas linguas com calma.";
const EN_ANSWER = "While I am working, I would like to be able to write and learn new languages calmly.";

/** Monta um "projeto" temporário com repo git e retorna env + caminhos. */
function setup(t, { pluginConfig } = {}) {
  const root = tempDir(t);
  const project = join(root, "proj", "unidocs");
  mkdirSync(join(project, ".git"), { recursive: true });
  if (pluginConfig) writeFileSync(join(project, ".langcoach.json"), JSON.stringify(pluginConfig));
  return { root, project, events: () => readEvents({ env: { LANGCOACH_DATA_DIR: join(root, "data") } }) };
}

async function withLt(t, options) {
  const server = await startFakeLtServer(options);
  t.after(server.close);
  return server;
}

const hookPayload = (extra) =>
  JSON.stringify({
    hook_event_name: "UserPromptSubmit",
    session_id: "sess-1",
    permission_mode: "build",
    cwd: "/home/eu/projetos/unidocs",
    transcript_path: "/tmp/zcode-hook-x/transcript.jsonl",
    ...extra,
  });

test("hook de prompt: sugere, registra e não imprime NADA no stdout", async (t) => {
  const s = setup(t);
  const lt = await withLt(t, { misspellings: { rigtht: "Right" } });
  const r = await runCli(["hook", "prompt"], {
    stdin: hookPayload({ prompt: "rigtht, small models can help me" }),
    env: cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url, ZCODE_PROJECT_DIR: s.project }),
    cwd: "/",
  });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "", "stdout de hook vira contexto do modelo: tem que ficar vazio");
  assert.equal(lt.calls.length, 1);
  const [event] = s.events();
  assert.equal(event.kind, "prompt");
  assert.equal(event.project, "unidocs", "projeto vem de ZCODE_PROJECT_DIR, não do cwd");
  assert.equal(event.session, "sess-1");
  assert.equal(event.suggestions[0].from, "rigtht");
  assert.equal(event.suggestions[0].candidates[0], "right");
  assert.equal(event.notified, false, "notificação desligada no ambiente de teste");
});

test("hook de prompt: texto só em português não vai ao LT e é contado", async (t) => {
  const s = setup(t);
  const lt = await withLt(t);
  const r = await runCli(["hook", "prompt"], {
    stdin: hookPayload({ prompt: "podemos instalar isso hoje né" }),
    env: cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url }),
    cwd: s.project,
  });
  assert.equal(r.code, 0);
  assert.equal(lt.calls.length, 0);
  assert.deepEqual(Object.keys(s.events()[0].langs), ["pt"]);
});

test("hook de prompt: 'ok' não gera evento", async (t) => {
  const s = setup(t);
  const lt = await withLt(t);
  const r = await runCli(["hook", "prompt"], { stdin: hookPayload({ prompt: "ok" }), env: cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url }), cwd: s.project });
  assert.equal(r.code, 0);
  assert.equal(s.events().length, 0);
});

test("hook de prompt: LT fora do ar não bloqueia e deixa rastro", async (t) => {
  const s = setup(t);
  const r = await runCli(["hook", "prompt"], {
    stdin: hookPayload({ prompt: "this looks good enough for me" }),
    env: cleanEnv(s.root, { LANGCOACH_LT_URL: "http://127.0.0.1:9" , LANGCOACH_BUDGET_MS: "1500" }),
    cwd: s.project,
  });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "");
  const [event] = s.events();
  assert.equal(event.error, "lt_unreachable");
  assert.match(event.detail, /127\.0\.0\.1:9/);
});

test("kill-switch LANGCOACH=off: não chama LT nem escreve log", async (t) => {
  const s = setup(t);
  const lt = await withLt(t);
  const r = await runCli(["hook", "prompt"], {
    stdin: hookPayload({ prompt: "rigtht, small models can help me" }),
    env: cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url, LANGCOACH: "off" }),
    cwd: s.project,
  });
  assert.equal(r.code, 0);
  assert.equal(lt.calls.length, 0);
  assert.equal(s.events().length, 0);
});

test("stdin vazio ou não-JSON não derruba o hook", async (t) => {
  const s = setup(t);
  const lt = await withLt(t);
  for (const stdin of ["", "isso nao e json"]) {
    const r = await runCli(["hook", "prompt"], { stdin, env: cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url }), cwd: s.project });
    assert.equal(r.code, 0);
  }
});

test("limite de notificações por hora é respeitado (o log continua completo)", async (t) => {
  const s = setup(t);
  const lt = await withLt(t, { misspellings: { rigtht: "Right" } });
  const log = join(s.root, "data", "log.jsonl");
  mkdirSync(join(s.root, "data"), { recursive: true });
  const past = Array.from({ length: 12 }, () => JSON.stringify({ ts: new Date().toISOString(), kind: "prompt", notified: true }));
  writeFileSync(log, `${past.join("\n")}\n`);
  await runCli(["hook", "prompt"], {
    stdin: hookPayload({ prompt: "rigtht, small models can help me" }),
    env: cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url }),
    cwd: s.project,
  });
  const last = s.events().at(-1);
  assert.equal(last.suggestions.length, 1);
  assert.equal(last.notified, false);
});

test("hook de stop: sem idioma esperado configurado, não faz nada", async (t) => {
  const s = setup(t);
  const lt = await withLt(t);
  const r = await runCli(["hook", "stop"], {
    stdin: JSON.stringify({ hook_event_name: "Stop", last_assistant_message: PT_ANSWER, stop_hook_active: false }),
    env: cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url }),
    cwd: s.project,
  });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "");
  assert.equal(s.events().length, 0);
  assert.equal(lt.calls.length, 0);
});

test("resposta da conversa: com padrão configurado, resposta em outro idioma é devolvida (uma vez)", async (t) => {
  const s = setup(t, { pluginConfig: { output: "English" } });
  const lt = await withLt(t);
  const env = cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url });
  const run = async (message, active = false) =>
    runCli(["hook", "stop"], { stdin: JSON.stringify({ last_assistant_message: message, stop_hook_active: active }), env, cwd: s.project });

  const wrong = await run(PT_ANSWER);
  const out = JSON.parse(wrong.stdout);
  assert.equal(out.decision, "block");
  assert.match(out.reason, /English/);
  assert.equal((await run(PT_ANSWER, true)).stdout, "", "já devolvido uma vez: não entra em loop");
  assert.equal((await run(EN_ANSWER)).stdout, "", "resposta certa passa");
  assert.deepEqual(
    s.events().filter((e) => e.kind === "output").map((e) => e.ok),
    [false, false, true],
  );
});

test("resposta da conversa: enforceReply false só registra; sem padrão nada acontece", async (t) => {
  const s = setup(t, { pluginConfig: { output: { default: "English", enforceReply: false } } });
  const lt = await withLt(t);
  const env = cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url });
  const r = await runCli(["hook", "stop"], { stdin: JSON.stringify({ last_assistant_message: PT_ANSWER }), env, cwd: s.project });
  assert.equal(r.stdout, "");
  assert.equal(s.events().find((e) => e.kind === "output").ok, false, "ainda fica registrado");

  const none = setup(t);
  const quiet = await runCli(["hook", "stop"], { stdin: JSON.stringify({ last_assistant_message: PT_ANSWER }), env: cleanEnv(none.root, { LANGCOACH_LT_URL: lt.url }), cwd: none.project });
  assert.equal(quiet.stdout, "");
  assert.equal(none.events().length, 0);
});

test("resposta da conversa: o Reply language nativo do ZCode também é garantido", async (t) => {
  const s = setup(t);
  const lt = await withLt(t);
  mkdirSync(join(s.root, "zcode/v2"), { recursive: true });
  writeFileSync(join(s.root, "zcode/v2/setting.json"), JSON.stringify({ replyLanguage: "English" }));
  const env = cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url, ZCODE_HOME: join(s.root, "zcode") });
  const r = await runCli(["hook", "stop"], { stdin: JSON.stringify({ last_assistant_message: PT_ANSWER }), env, cwd: s.project });
  assert.equal(JSON.parse(r.stdout).decision, "block");
  assert.equal((await runCli(["hook", "stop"], { stdin: JSON.stringify({ last_assistant_message: EN_ANSWER }), env, cwd: s.project })).stdout, "");
});

const writePayload = (file, content, session = "sess-w", extra = {}) =>
  JSON.stringify({
    hook_event_name: "PostToolUse",
    session_id: session,
    cwd: "/x",
    tool_name: "Write",
    tool_input: { file_path: file, content, ...(extra.new_string ? { new_string: extra.new_string, content: undefined } : {}) },
  });
const stopPayload = (active = false, session = "sess-w") =>
  JSON.stringify({ hook_event_name: "Stop", session_id: session, last_assistant_message: "", stop_hook_active: active });

const enforced = { output: { default: "en", rules: [{ path: "docs/**", language: "pt-BR", enforce: true }, { path: "src/**", language: "en", enforce: true }] } };

test("garantia por caminho: escrita em idioma errado é devolvida ao agente no fim do turno, uma vez", async (t) => {
  const s = setup(t, { pluginConfig: enforced });
  const lt = await withLt(t);
  const env = cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url });
  const file = join(s.project, "docs", "sub", "guia.md");

  const write = await runCli(["hook", "write"], { stdin: writePayload(file, `# Guia\n\n${EN_ANSWER}\n`), env, cwd: "/" });
  assert.equal(write.code, 0);
  assert.equal(write.stdout, "", "escrita nunca imprime: só o stop devolve ao modelo");
  const event = s.events().find((e) => e.kind === "write");
  assert.equal(event.path, "docs/sub/guia.md", "caminho relativo ao repo do arquivo");
  assert.equal(event.ok, false);
  assert.equal(event.expected, "pt");
  assert.equal(event.detected, "en");

  const stop = await runCli(["hook", "stop"], { stdin: stopPayload(), env, cwd: "/" });
  assert.equal(stop.code, 0);
  assert.deepEqual(Object.keys(JSON.parse(stop.stdout)), ["decision", "reason"], "schema estrito do ZCode");
  const out = JSON.parse(stop.stdout);
  assert.equal(out.decision, "block");
  assert.match(out.reason, /docs\/sub\/guia\.md/);
  assert.match(out.reason, /pt-BR/);

  const again = await runCli(["hook", "stop"], { stdin: stopPayload(true), env, cwd: "/" });
  assert.equal(again.stdout, "", "a nota da sessão foi consumida: não entra em loop");
});

test("garantia por caminho: idioma certo não deixa nota; stop não imprime nada", async (t) => {
  const s = setup(t, { pluginConfig: enforced });
  const lt = await withLt(t);
  const env = cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url });
  await runCli(["hook", "write"], { stdin: writePayload(join(s.project, "docs/guia.md"), `# Guia\n\n${PT_ANSWER}\n`), env, cwd: "/" });
  const stop = await runCli(["hook", "stop"], { stdin: stopPayload(), env, cwd: "/" });
  assert.equal(stop.stdout, "");
  assert.equal(s.events().find((e) => e.kind === "write").ok, true);
});

test("garantia por caminho: sem enforce só registra; com stop_hook_active não devolve de novo", async (t) => {
  const s = setup(t, { pluginConfig: { output: { default: "en", rules: [{ path: "docs/**", language: "pt-BR" }] } } });
  const lt = await withLt(t);
  const env = cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url });
  await runCli(["hook", "write"], { stdin: writePayload(join(s.project, "docs/guia.md"), EN_ANSWER), env, cwd: "/" });
  assert.equal(s.events().filter((e) => e.kind === "write").length, 0, "regra sem enforce não registra");
  assert.equal((await runCli(["hook", "stop"], { stdin: stopPayload(), env, cwd: "/" })).stdout, "");

  await runCli(["hook", "write"], { stdin: writePayload(join(s.project, "docs/guia.md"), EN_ANSWER, "sess-x"), env, cwd: "/" });
  const quiet = await runCli(["hook", "stop"], { stdin: stopPayload(true, "sess-x"), env, cwd: "/" });
  assert.equal(quiet.stdout, "", "já devolvido uma vez: silêncio");
});

test("garantia por caminho: payload de Edit (new_string), arquivo fora do repo e quase só código", async (t) => {
  const s = setup(t, { pluginConfig: enforced });
  const lt = await withLt(t);
  const env = cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url });

  const edit = await runCli(["hook", "write"], {
    stdin: JSON.stringify({ session_id: "e1", tool_name: "Edit", tool_input: { file_path: join(s.project, "docs/a.md"), old_string: "x", new_string: PT_ANSWER } }),
    env,
    cwd: "/",
  });
  assert.equal(edit.code, 0);
  assert.equal(s.events().find((e) => e.kind === "write").ok, true, "Edit: o idioma do new_string");

  const before = s.events().length;
  await runCli(["hook", "write"], { stdin: writePayload("/tmp/fora/do/repo.md", EN_ANSWER), env, cwd: "/" });
  assert.equal(s.events().length, before, "arquivo fora de qualquer repo: nada a aplicar");

  const code = "```ts\nexport const a = 1;\n```\n";
  await runCli(["hook", "write"], { stdin: writePayload(join(s.project, "src/a.ts"), code), env, cwd: "/" });
  assert.equal(s.events().length, before, "sem prosa suficiente não há idioma a conferir");
});

test("garantia por caminho: regras em conflito são registradas, nunca resolvidas no chute", async (t) => {
  const s = setup(t, { pluginConfig: { output: { rules: [{ path: "src/*.ts", language: "pt-BR", enforce: true }, { path: "src/*-*.ts", language: "en", enforce: true }] } } });
  const lt = await withLt(t);
  const env = cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url });
  await runCli(["hook", "write"], { stdin: writePayload(join(s.project, "src/a-b.ts"), PT_ANSWER), env, cwd: "/" });
  const event = s.events().find((e) => e.kind === "write");
  assert.equal(event.error, "rule_conflict");
  assert.match(event.detail, /src\/\*\.ts/);
  assert.equal((await runCli(["hook", "stop"], { stdin: stopPayload(), env, cwd: "/" })).stdout, "");
});

test("hook de start não existe mais: as regras vão pelo AGENTS.md", async (t) => {
  const s = setup(t);
  const r = await runCli(["hook", "start"], { stdin: "{}", env: cleanEnv(s.root), cwd: s.project });
  assert.equal(r.code, 1);
});

test("hook de commit: warn aponta e deixa passar; strict rejeita", async (t) => {
  const s = setup(t, { pluginConfig: { commits: "strict" } });
  const lt = await withLt(t, { misspellings: { rigtht: "Right" } });
  const env = cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url });
  const file = join(s.root, "COMMIT_EDITMSG");
  writeFileSync(file, "fix: corrige the rigtht place in the handler\n\n# comentário do git com rigtht também\n");

  const strict = await runCli(["hook", "commit", "--file", file], { env, cwd: s.project });
  assert.equal(strict.code, 3);
  assert.match(strict.stderr, /rigtht → right/);
  assert.match(strict.stderr, /rejeitada/);

  writeFileSync(join(s.project, ".langcoach.json"), JSON.stringify({ commits: "warn" }));
  const warn = await runCli(["hook", "commit", "--file", file], { env, cwd: s.project });
  assert.equal(warn.code, 0);
  assert.match(warn.stderr, /rigtht → right/);
  assert.equal(s.events()[0].kind, "commit");
  assert.equal(s.events()[0].suggestions.length, 1, "linha de comentário do git não é conferida");
});

test("hook de commit sem --file é uso inválido; LT fora do ar não barra o commit", async (t) => {
  const s = setup(t, { pluginConfig: { commits: "strict" } });
  const env = cleanEnv(s.root, { LANGCOACH_LT_URL: "http://127.0.0.1:9" });
  assert.equal((await runCli(["hook", "commit"], { env, cwd: s.project })).code, 1);
  const file = join(s.root, "msg");
  writeFileSync(file, "fix the rigtht place in the handler today");
  const r = await runCli(["hook", "commit", "--file", file], { env, cwd: s.project });
  assert.equal(r.code, 0, "coach nunca impede um commit");
  assert.match(r.stderr, /LanguageTool fora do ar/);
});

test("Antigravity PreInvocation: lê último USER_INPUT do transcript, deduplica por step_index e responde {}", async (t) => {
  const s = setup(t);
  const lt = await withLt(t, { misspellings: { rigtht: "Right" } });
  const transcript = join(s.root, "transcript.jsonl");
  writeFileSync(
    transcript,
    [
      JSON.stringify({ step_index: 1, type: "USER_INPUT", content: "rigtht, small models can help me" }),
      JSON.stringify({ step_index: 2, type: "PLANNER_RESPONSE", content: "working..." }),
    ].join("\n") + "\n",
  );
  const payload = JSON.stringify({
    conversationId: "conv-agy-1",
    workspacePaths: [s.project],
    transcriptPath: transcript,
    invocationNum: 1,
  });
  const env = cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url });

  const first = await runCli(["hook", "prompt"], { stdin: payload, env, cwd: "/" });
  assert.equal(first.code, 0);
  assert.deepEqual(JSON.parse(first.stdout), {});
  assert.equal(lt.calls.length, 1);
  assert.equal(s.events().length, 1);
  assert.equal(s.events()[0].session, "conv-agy-1");

  const second = await runCli(["hook", "prompt"], { stdin: payload, env, cwd: "/" });
  assert.equal(second.code, 0);
  assert.deepEqual(JSON.parse(second.stdout), {});
  assert.equal(lt.calls.length, 1, "mesmo step_index no turno não chama LT de novo");
});

test("Antigravity PreInvocation: ignora wrappers XML (<ADDITIONAL_METADATA>, <USER_SETTINGS_CHANGE>) e source=SYSTEM", async (t) => {
  const s = setup(t);
  const lt = await withLt(t, { misspellings: { "human readable": "human-readable" } });
  const transcript = join(s.root, "transcript.jsonl");
  writeFileSync(
    transcript,
    [
      JSON.stringify({
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        content: [
          "<USER_REQUEST>",
          "acho que não fui eu que escrevi isso",
          "</USER_REQUEST>",
          "<ADDITIONAL_METADATA>",
          "The user has uploaded 1 image(s): /tmp/x.png",
          "</ADDITIONAL_METADATA>",
          "<USER_SETTINGS_CHANGE>",
          "If reporting what model you are, please use a human readable name instead of the exact string.",
          "</USER_SETTINGS_CHANGE>",
        ].join("\n"),
      }),
      JSON.stringify({
        step_index: 1,
        source: "SYSTEM",
        type: "USER_INPUT",
        content: "<SYSTEM_MESSAGE>subagent reply with rigtht</SYSTEM_MESSAGE>",
      }),
    ].join("\n") + "\n",
  );
  const payload = JSON.stringify({
    conversationId: "conv-agy-xml",
    workspacePaths: [s.project],
    transcriptPath: transcript,
    invocationNum: 1,
  });
  const env = cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url });

  const r = await runCli(["hook", "prompt"], { stdin: payload, env, cwd: "/" });
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.stdout), {});
  assert.equal(lt.calls.length, 0, "só havia texto pt-BR em <USER_REQUEST>; metadados em inglês não vão ao LT");
  assert.deepEqual(Object.keys(s.events()[0].langs), ["pt"]);
});

test("Antigravity PostToolUse + Stop: write_file errado devolve decision=continue uma vez e depois {}", async (t) => {
  const s = setup(t, { pluginConfig: enforced });
  const lt = await withLt(t);
  const env = cleanEnv(s.root, { LANGCOACH_LT_URL: lt.url });
  const file = join(s.project, "docs", "guia.md");

  const write = await runCli(["hook", "write"], {
    stdin: JSON.stringify({
      conversationId: "conv-agy-2",
      workspacePaths: [s.project],
      toolCall: { name: "write_file", args: { Path: file, Content: `# Guia\n\n${EN_ANSWER}\n` } },
    }),
    env,
    cwd: "/",
  });
  assert.equal(write.code, 0);
  assert.deepEqual(JSON.parse(write.stdout), {});

  const stop = await runCli(["hook", "stop"], {
    stdin: JSON.stringify({ conversationId: "conv-agy-2", workspacePaths: [s.project], executionNum: 1 }),
    env,
    cwd: "/",
  });
  assert.equal(stop.code, 0);
  const out = JSON.parse(stop.stdout);
  assert.equal(out.decision, "continue");
  assert.match(out.reason, /docs\/guia\.md/);

  const stop2 = await runCli(["hook", "stop"], {
    stdin: JSON.stringify({ conversationId: "conv-agy-2", workspacePaths: [s.project], executionNum: 2 }),
    env,
    cwd: "/",
  });
  assert.deepEqual(JSON.parse(stop2.stdout), {});
});
