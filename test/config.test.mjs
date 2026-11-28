import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { ConfigError, DEFAULTS, findRepoRoot, loadConfig, projectName } from "../plugins/langcoach/src/config.mjs";

import { cleanEnv, tempDir } from "./helpers.mjs";

const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value));

test("sem arquivo nenhum, valem os defaults", (t) => {
  const root = tempDir(t);
  // sem LANGCOACH_NOTIFY no ambiente: o default é notificar
  const env = { XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data") };
  const { config, sources } = loadConfig({ cwd: root, env });
  assert.deepEqual(config, structuredClone(DEFAULTS));
  assert.deepEqual(sources, [{ scope: "defaults" }]);
});

test("defaults ← usuário ← repo: objetos fundem por chave, listas substituem", (t) => {
  const root = tempDir(t);
  mkdirSync(join(root, "config/langcoach"), { recursive: true });
  writeJson(join(root, "config/langcoach/config.json"), {
    targets: ["en", "de"],
    limits: { perPrompt: 5 },
    ignore: ["Qwen"],
  });
  const repo = join(root, "proj");
  mkdirSync(join(repo, ".git"), { recursive: true });
  writeJson(join(repo, ".langcoach.json"), { limits: { perPrompt: 2, minWords: 4 }, ignore: ["Zcode"] });

  const { config, sources } = loadConfig({ cwd: join(repo, "src/deep"), env: cleanEnv(root) });
  assert.deepEqual(config.targets, ["en", "de"]);
  assert.equal(config.limits.perPrompt, 2, "repo vence usuário");
  assert.equal(config.limits.minWords, 4);
  assert.equal(config.limits.perHour, DEFAULTS.limits.perHour, "chave não citada mantém o default");
  assert.deepEqual(config.ignore, ["Zcode"], "lista substitui, não concatena");
  assert.deepEqual(
    sources.map((s) => s.scope),
    ["defaults", "user", "repo"],
  );
});

test("variável de ambiente desliga sem tocar em arquivo e URL do LT é sobrescrita", (t) => {
  const root = tempDir(t);
  const off = loadConfig({ cwd: root, env: cleanEnv(root, { LANGCOACH: "off" }) });
  assert.equal(off.config.enabled, false);
  const on = loadConfig({ cwd: root, env: cleanEnv(root, { LANGCOACH_LT_URL: "http://127.0.0.1:9999", LANGCOACH_BUDGET_MS: "900" }) });
  assert.equal(on.config.enabled, true);
  assert.equal(on.config.lt.url, "http://127.0.0.1:9999");
  assert.equal(on.config.budgetMs, 900);
});

test("config inválida vira ConfigError com o caminho do arquivo", (t) => {
  const root = tempDir(t);
  mkdirSync(join(root, "config/langcoach"), { recursive: true });
  const file = join(root, "config/langcoach/config.json");
  writeFileSync(file, "{ nao e json");
  assert.throws(() => loadConfig({ cwd: root, env: cleanEnv(root) }), (err) => err instanceof ConfigError && err.message.includes(file));
  writeJson(file, { commits: "talvez" });
  assert.throws(() => loadConfig({ cwd: root, env: cleanEnv(root) }), /commits/);
});

test("raiz do repo: .git como diretório (clone) ou como arquivo (worktree/submódulo)", (t) => {
  const root = tempDir(t);
  const clone = join(root, "clone");
  mkdirSync(join(clone, ".git/nested"), { recursive: true });
  assert.equal(findRepoRoot(join(clone, "a/b")), clone);
  const wt = join(root, "worktree");
  mkdirSync(wt);
  writeFileSync(join(wt, ".git"), "gitdir: /x/y");
  assert.equal(findRepoRoot(wt), wt);
  assert.equal(findRepoRoot(root), null, "fora de repo é null");
});

test("nome do projeto: a variável do harness vence o cwd", () => {
  assert.equal(projectName("/home/eu/projetos/unidocs/apps/api", {}), "api");
  assert.equal(projectName("/home/eu/projetos/unidocs/apps/api", { ZCODE_PROJECT_DIR: "/home/eu/projetos/unidocs" }), "unidocs");
});
