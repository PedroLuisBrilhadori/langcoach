// cli.mjs — linha de comando do langcoach. `--help` lista os comandos.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { coach } from "./coach.mjs";
import { findRepoRoot, loadConfig, REPO_CONFIG, repoConfigPath, userConfigPath } from "./config.mjs";
import { formatList } from "./format.mjs";
import { readStdinText, runHook } from "./hooks.mjs";
import { installGitHook } from "./install.mjs";
import { LanguageTool, LTUnreachable } from "./languagetool.mjs";
import { logPath, readEvents } from "./log.mjs";
import { formatSummary, summarize } from "./review.mjs";
import { mergeOutput, resolvePath, syncAgents } from "./rules.mjs";
import { serve } from "./server.mjs";
import { selftest } from "./selftest.mjs";

export const EXIT = Object.freeze({
  OK: 0,
  USAGE: 1,
  LT_DOWN: 2,
  COMMIT_REJECTED: 3,
  PREREQ: 4,
});

const DAY = 86_400_000;

const USAGE = `langcoach — coach de idiomas passivo para quem trabalha com agentes de código

Confere o texto que você já escreve (prompts, commits) com regras locais do
LanguageTool. Sem LLM, sem token do modelo principal, nada sai da máquina.

Uso: langcoach <comando> [opções]

  check [texto] [--stdin] [--json]     confere um texto e imprime as sugestões
  hook prompt|write|stop|commit        entrada de hook (stdin JSON do harness;
                                       commit usa --file <arquivo>)
  review [--days N] [--json]           quanto escreveu em cada idioma e os
                                       erros recorrentes do log
  ignore <palavra>...                  adiciona ao dicionário pessoal
  rules test <caminho> [--repo <dir>]  qual regra de idioma de saída vale para
                                       um caminho (aponta conflito)
  sync-agents [--repo <dir>] [--check] grava as regras num bloco do AGENTS.md
                                       (--check só diz se está em dia)
  install [--repo <dir>] [--check]     instala o hook commit-msg num repo
                                       (--check só mostra o plano)
  panel                                sobe o painel local (127.0.0.1:8766)
  status                               LanguageTool no ar? config efetiva? log?
  selftest                             roda o pipeline de verdade contra o
                                       LanguageTool local

Exit codes: 0 ok · 1 uso inválido · 2 LanguageTool fora do ar ·
            3 commit rejeitado (commits: "strict") · 4 pré-requisito ausente

Ambiente: LANGCOACH=off · LANGCOACH_NOTIFY=off · LANGCOACH_LT_URL=<url> ·
          LANGCOACH_DATA_DIR=<dir> · LANGCOACH_BUDGET_MS=<ms>
`;

/** Flags simples: `--flag` booleana ou `--flag valor`; o resto é posicional.
 *  Flag de valor ausente não entra no resultado (quem chama põe o default). */
function parseFlags(args) {
  const flags = { positional: [] };
  const valueFlags = new Set(["days", "repo"]);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      if (valueFlags.has(key)) flags[key] = args[++i];
      else flags[key] = true;
    } else flags.positional.push(a);
  }
  return flags;
}

const hint = (io, text) => {
  io.stderr.write(`langcoach: ${text}\n`);
  return EXIT.USAGE;
};

async function cmdCheck(args, io) {
  const flags = parseFlags(args);
  const text = flags.stdin ? await readStdinText(io.stdin) : flags.positional.join(" ");
  if (!text.trim()) return hint(io, "uso: langcoach check <texto> | --stdin [--json]");
  const { config } = loadConfig({ cwd: io.cwd, env: io.env });
  if (!config.enabled) {
    io.stdout.write("langcoach está desligado (LANGCOACH=off ou \"enabled\": false)\n");
    return EXIT.OK;
  }
  try {
    const res = await coach({ text, source: "check", config, lt: new LanguageTool({ url: config.lt.url }) });
    if (flags.json) io.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    else if (!res.suggestions.length)
      io.stdout.write(`✔ nada a sugerir · ${JSON.stringify(res.langs)} · ${res.ms}ms\n`);
    else io.stdout.write(`${formatList(res.suggestions)}\n`);
    return EXIT.OK;
  } catch (err) {
    if (err instanceof LTUnreachable) {
      io.stderr.write(`langcoach: ${err.message} — rode \`pnpm lt:up\` na pasta do langcoach\n`);
      return EXIT.LT_DOWN;
    }
    throw err;
  }
}

async function cmdReview(args, io) {
  const flags = parseFlags(args);
  const days = Number(flags.days ?? 7);
  if (!(days > 0)) return hint(io, "--days precisa ser um número de dias");
  const since = Date.now() - days * DAY;
  const summary = summarize(readEvents({ since, env: io.env }), { since });
  io.stdout.write(flags.json ? `${JSON.stringify(summary, null, 2)}\n` : `${formatSummary(summary)}\n`);
  return EXIT.OK;
}

function cmdIgnore(args, io) {
  if (!args.length) return hint(io, "uso: langcoach ignore <palavra>...");
  const path = userConfigPath(io.env);
  const current = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  if (!current || typeof current !== "object" || Array.isArray(current))
    return hint(io, `config de usuário inválida em ${path}`);
  current.ignore = [...new Set([...(current.ignore ?? []), ...args.map((w) => w.toLowerCase())])];
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(current, null, 2)}\n`);
  io.stdout.write(`✔ dicionário pessoal em ${path}\n  ${current.ignore.join(", ")}\n`);
  return EXIT.OK;
}

function cmdInstall(args, io) {
  const flags = parseFlags(args);
  return installGitHook({ repo: resolve(flags.repo ?? io.cwd), check: Boolean(flags.check) }, (line) =>
    io.stdout.write(`${line}\n`),
  );
}

async function cmdStatus(_args, io) {
  const { config, output, sources } = loadConfig({ cwd: io.cwd, env: io.env });
  const lt = new LanguageTool({ url: config.lt.url, timeoutMs: 3000 });
  let ltState;
  try {
    const res = await lt.check({ text: "status check", language: "en-US" });
    ltState = `no ar · LanguageTool ${res.software.version ?? "?"}`;
  } catch {
    ltState = "fora do ar — rode `pnpm lt:up` na pasta do langcoach";
  }
  const events = readEvents({ env: io.env });
  const last = events.at(-1);
  const row = (label, value) => io.stdout.write(`  ${label.padEnd(18)}${value}\n`);

  io.stdout.write("langcoach status\n");
  row("LanguageTool", `${config.lt.url} · ${ltState}`);
  row("Alvo", config.targets.join(", "));
  row(
    "Config",
    sources.map((s) => (s.path ? `${s.scope}: ${s.path}` : s.scope)).join(" · ") +
      (io.env.LANGCOACH === "off" ? " · LANGCOACH=off" : ""),
  );
  row("Modo", config.enabled ? "habilitado" : "desligado");
  row(
    "Feedback",
    `${config.limits.perPrompt} sugestões por texto · até ${config.limits.perHour} notificações/hora · desktop: ${
      config.notify ? "ligada" : "desligada"
    }`,
  );
  row("Commits", config.commits);
  const repo = repoConfigPath(io.cwd);
  const enforced = output.rules.filter((r) => r.enforce).map((r) => r.path);
  row(
    "Idioma de saída",
    output.default
      ? `padrão ${output.default} · ${output.rules.length} regra(s) por caminho${enforced.length ? ` · obrigatórias em ${enforced.join(", ")}` : ""}`
      : "sem regra nem padrão (vale o Reply language do ZCode ou o idioma da conversa)",
  );
  row(
    "Log",
    `${logPath(io.env)} · ${events.length} evento(s)${last ? ` · último em ${last.ts}` : ""}`,
  );
  if (repo && !existsSync(repo)) row("Dica", `este repo ainda não tem ${repo.split("/").pop()} — crie um para configurar por repo`);
  if (sources.every((s) => !s.path)) row("Dica", `config pessoal ainda não existe em ${userConfigPath(io.env)}`);
  return EXIT.OK;
}

/** Regras de saída de um repo qualquer (sem ser o cwd): global + repo. */
function outputFor(repo, env) {
  const root = repo ? findRepoRoot(resolve(repo)) : null;
  if (repo && !root) throw new Error(`não é um repositório git: ${repo}`);
  const user = readJsonSafe(userConfigPath(env));
  const file = root ? readJsonSafe(join(root, REPO_CONFIG)) : {};
  return mergeOutput(user.output, file.output);
}

const readJsonSafe = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {});

function cmdRulesTest(args, io) {
  const flags = parseFlags(args);
  const path = flags.positional[0];
  if (!path) return hint(io, "uso: langcoach rules test <caminho> [--repo <dir>]");
  const { resolution, conflict } = resolvePath(outputFor(flags.repo ?? io.cwd, io.env), path);
  if (conflict.length) {
    io.stdout.write(`✘ conflito em "${path}" — regras empatadas:\n`);
    for (const c of conflict) io.stdout.write(`     ${c.scope}: ${c.path} → ${c.language}${c.enforce ? " (obrigatória)" : ""}\n`);
    return EXIT.OK;
  }
  if (!resolution) io.stdout.write(`— "${path}": nenhuma regra nem padrão configurado\n`);
  else io.stdout.write(`${resolution.source === "default" ? "padrão" : `${resolution.scope}: ${resolution.path ?? resolution.pattern}`} → ${resolution.language}${resolution.enforce ? " (obrigatória)" : ""}\n`);
  return EXIT.OK;
}

function cmdSyncAgents(args, io) {
  const flags = parseFlags(args);
  const root = findRepoRoot(resolve(flags.repo ?? io.cwd));
  if (!root) {
    io.stdout.write(`✘ ${flags.repo ?? io.cwd} não é um repositório git\n`);
    return EXIT.PREREQ;
  }
  const result = syncAgents({ repo: root, merged: outputFor(root, io.env), apply: !flags.check });
  io.stdout.write(`${result.plan.join("\n")}\n`);
  if (flags.check && result.changed) {
    io.stdout.write("\n(--check: nada foi escrito)\n");
    return 1;
  }
  return EXIT.OK;
}

async function cmdPanel(_args, io) {
  const { url } = await serve({ env: io.env });
  io.stdout.write(`langcoach panel em ${url} — Ctrl+C para encerrar\n`);
  return new Promise(() => {}); // roda até o processo ser encerrado
}

/**
 * @param {string[]} argv
 * @param {{ stdout?: { write: (s: string) => unknown }, stderr?: { write: (s: string) => unknown }, stdin?: object, env?: object, cwd?: string }} [io]
 * @returns {Promise<number>} exit code
 */
export async function main(argv, io = {}) {
  const ctx = { stdout: io.stdout ?? process.stdout, stderr: io.stderr ?? process.stderr, stdin: io.stdin, env: io.env ?? process.env, cwd: io.cwd ?? process.cwd() };
  const [cmd, ...rest] = argv;
  try {
    switch (cmd) {
      case undefined:
      case "help":
      case "--help":
      case "-h":
        ctx.stdout.write(USAGE);
        return EXIT.OK;
      case "check":
        return await cmdCheck(rest, ctx);
      case "hook":
        if (!rest[0]) return hint(ctx, `uso: langcoach hook prompt|write|stop|commit\n\n${USAGE}`);
        return await runHook(rest[0], rest.slice(1), ctx);
      case "review":
        return await cmdReview(rest, ctx);
      case "ignore":
        return cmdIgnore(rest, ctx);
      case "install":
        return cmdInstall(rest, ctx);
      case "status":
        return await cmdStatus(rest, ctx);
      case "rules":
        if (rest[0] !== "test") return hint(ctx, "uso: langcoach rules test <caminho> [--repo <dir>]");
        return cmdRulesTest(rest.slice(1), ctx);
      case "sync-agents":
        return cmdSyncAgents(rest, ctx);
      case "panel":
        return await cmdPanel(rest, ctx);
      case "selftest":
        return await selftest({ cwd: ctx.cwd, env: ctx.env, log: (line) => ctx.stdout.write(`${line}\n`) });
      default:
        ctx.stderr.write(`langcoach: comando desconhecido "${cmd}"\n\n${USAGE}`);
        return EXIT.USAGE;
    }
  } catch (err) {
    ctx.stderr.write(`langcoach: ${err.code === "CONFIG_ERROR" ? err.message : `erro inesperado: ${err.message}`}\n`);
    return EXIT.USAGE;
  }
}
