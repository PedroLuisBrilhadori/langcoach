import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { serve } from "../plugins/langcoach/src/server.mjs";

import { cleanEnv, tempDir } from "./helpers.mjs";

const json = (method, url, body, headers = {}) =>
  fetch(url, {
    method,
    headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function panel(t, { rules } = {}) {
  const root = tempDir(t);
  const repo = join(root, "proj", "unidocs");
  mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "-q", repo], { env: cleanEnv(root) });
  if (rules) writeFileSync(join(repo, ".langcoach.json"), JSON.stringify(rules));
  const env = cleanEnv(root, { LANGCOACH_WEB_PORT: "0", LANGCOACH_LT_URL: "http://127.0.0.1:9" });
  const { server, url } = await serve({ env });
  t.after(() => new Promise((r) => server.close(r)));
  const api = async (method, path, body) => {
    const res = await json(method, `${url}${path}`, body);
    return { status: res.status, body: await res.json() };
  };
  const userFile = join(root, "config", "langcoach", "config.json");
  return { root, repo, url, api, env, userFile };
}

const readUser = (p) => JSON.parse(readFileSync(p.userFile, "utf8"));

test("painel: health, estático do front e rota desconhecida", async (t) => {
  const p = await panel(t);
  assert.deepEqual(await p.api("GET", "/api/health"), { status: 200, body: { ok: true } });
  const index = await fetch(p.url);
  assert.equal(index.status, 200);
  assert.match(index.headers.get("content-type"), /text\/html/);
  const html = await index.text();
  assert.match(html, /<div id="root"><\/div>/);
  const asset = html.match(/src="([^"]+\.js)"/)[1];
  assert.equal((await fetch(`${p.url}${asset}`)).status, 200, "bundle do build é servido");
  assert.equal((await p.api("GET", "/api/review?days=x")).status, 200, "rota conhecida com query inválida usa o default");
  assert.equal((await p.api("GET", "/api/nope")).status, 404);
  assert.equal((await fetch(`${p.url}/../src/server.mjs`)).status, 404, "não serve arquivo fora de web-dist");
});

test("painel: escrita exige JSON (guard contra CSRF de outra página)", async (t) => {
  const p = await panel(t);
  const res = await fetch(`${p.url}/api/config`, { method: "PUT", body: "{}", headers: { "content-type": "text/plain" } });
  assert.equal(res.status, 415);
  assert.equal((await json("PUT", `${p.url}/api/config`, { targets: [] })).status, 400);
  const broken = await fetch(`${p.url}/api/config`, { method: "PUT", body: "{ nao e json", headers: { "content-type": "application/json" } });
  assert.equal(broken.status, 400, "corpo que não é JSON");
  const notObject = await json("PUT", `${p.url}/api/config`, [1, 2]);
  assert.equal(notObject.status, 400, "corpo que não é objeto");
});

test("painel: config global — valida, grava só o que difere do default e devolve a efetiva", async (t) => {
  const p = await panel(t);
  const bad = await p.api("PUT", "/api/config", { output: { rules: [{ path: "/etc/**", language: "en" }] } });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /relativo/);

  const ok = await p.api("PUT", "/api/config", { targets: ["en", "de"], limits: { perPrompt: 5 }, output: { default: "en", rules: [{ path: "**/*.md", language: "pt-BR" }] }, repos: [p.repo] });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.path, p.userFile);
  assert.deepEqual(ok.body.config.targets, ["en", "de"]);
  assert.equal(ok.body.config.limits.perPrompt, 5);
  assert.equal(ok.body.config.limits.perHour, 12, "chave não citada mantém o default");
  const saved = readUser(p);
  assert.deepEqual(Object.keys(saved).sort(), ["limits", "output", "repos", "targets"], "defaults não vão para o arquivo");
  assert.equal(saved.limits.perPrompt, 5);
});

test("painel: regras por diretório — conflito apontado, teste de caminho, AGENTS.md com plano antes", async (t) => {
  const p = await panel(t);
  assert.equal((await p.api("GET", `/api/repo?path=${p.root}`)).status, 400, "diretório que não é repo");
  assert.equal((await p.api("GET", "/api/repo?path=relativo")).status, 400);

  const put = await p.api("PUT", `/api/repo?path=${p.repo}`, {
    output: { default: "en", rules: [{ path: "src/*.ts", language: "pt-BR", enforce: true }, { path: "src/*-*.ts", language: "en" }] },
  });
  assert.equal(put.status, 200);
  assert.equal(put.body.name, "unidocs");
  assert.equal(put.body.conflicts.length, 1, "o par empatado aparece na resposta");
  assert.deepEqual(put.body.conflicts[0].rules.map((r) => r.path), ["src/*.ts", "src/*-*.ts"]);
  assert.equal(put.body.agents.inSync, false);
  assert.ok(readUser(p).repos.includes(p.repo), "salvar um repo o cadastra nos diretórios");
  assert.ok(!("repos" in JSON.parse(readFileSync(join(p.repo, ".langcoach.json"), "utf8"))), "lista de diretórios nunca vai para o repo");

  const hit = await p.api("POST", "/api/rules/test", { repo: p.repo, path: "./src/a.ts" });
  assert.deepEqual(hit.body.resolution, { path: "src/*.ts", language: "pt-BR", enforce: true, scope: "repo", source: "rule" });
  const tie = await p.api("POST", "/api/rules/test", { repo: p.repo, path: "src/a-b.ts" });
  assert.equal(tie.body.resolution, null);
  assert.equal(tie.body.conflict.length, 2);
  const globalOnly = await p.api("POST", "/api/rules/test", { path: "x/y.md" });
  assert.equal(globalOnly.body.resolution, null, "sem repo e sem config global: nada");

  const plan = await p.api("POST", "/api/agents/sync", { repo: p.repo, apply: false });
  assert.equal(plan.body.changed, true);
  assert.equal(plan.body.written, false);
  assert.equal(existsSync(join(p.repo, "AGENTS.md")), false, "sem apply nada é gravado");
  const applied = await p.api("POST", "/api/agents/sync", { repo: p.repo, apply: true });
  assert.equal(applied.body.written, true);
  const agents = readFileSync(join(p.repo, "AGENTS.md"), "utf8");
  assert.match(agents, /`src\/\*\.ts`: português \(pt-BR\) — obrigatório/);
  assert.equal((await p.api("POST", "/api/agents/sync", { repo: p.repo, apply: true })).body.changed, false, "idempotente");
  assert.equal((await p.api("GET", `/api/repo?path=${p.repo}`)).body.agents.inSync, true);

  const list = await p.api("GET", "/api/repos");
  assert.deepEqual(list.body.map((r) => [r.name, r.hasConfig, r.agents.inSync]), [["unidocs", true, true]]);

  assert.equal((await p.api("DELETE", `/api/repo?path=${p.repo}`, {})).body.ok, true, "com corpo vazio JSON");
  await p.api("PUT", "/api/config", { repos: [p.repo] });
  assert.equal((await p.api("DELETE", `/api/repo?path=${p.repo}`)).body.ok, true, "sem corpo");
  assert.deepEqual(readUser(p).repos ?? [], [], "lista vazia não é gravada no arquivo");
  assert.ok(existsSync(join(p.repo, ".langcoach.json")), "remover do painel não apaga o arquivo do repo");
});

test("painel: config inválida no repo devolve 400 com o arquivo na mensagem", async (t) => {
  const p = await panel(t, { rules: { output: { rules: [{ path: "a/**b", language: "en" }] } } });
  const r = await p.api("GET", `/api/repo?path=${p.repo}`);
  assert.equal(r.status, 400);
  assert.match(r.body.error, /\.langcoach\.json/);
});

test("painel: inbox junta sugestões e respostas; feedback grava no config global", async (t) => {
  const p = await panel(t);
  const log = join(p.root, "data", "log.jsonl");
  mkdirSync(join(p.root, "data"), { recursive: true });
  const s = (from, to) => ({ from, to, candidates: [to], lang: "en", issueType: "misspelling", rule: "MORFOLOGIK_RULE_EN_US", original: `i typed ${from}`, message: "", before: "" });
  writeFileSync(
    log,
    [
      JSON.stringify({ ts: "2026-11-28T10:00:00.000Z", kind: "prompt", project: "unidocs", suggestions: [s("rigtht", "right"), s("Qwen", "Owen")] }),
      JSON.stringify({ ts: "2026-11-28T11:00:00.000Z", kind: "commit", project: "unidocs", suggestions: [] }),
    ].join("\n") + "\n",
  );
  const inbox = await p.api("GET", "/api/inbox");
  assert.deepEqual(
    inbox.body.map((i) => [i.id, i.from, i.feedback]),
    [
      ["2026-11-28T10:00:00.000Z#1", "Qwen", null],
      ["2026-11-28T10:00:00.000Z#0", "rigtht", null],
    ],
    "mais recente primeiro, uma linha por sugestão, sem sugestão não vira item",
  );
  assert.equal(inbox.body[1].original, "i typed rigtht");

  assert.equal((await p.api("POST", "/api/feedback", { id: "x#0", verdict: "accepted" })).status, 404);
  assert.equal((await p.api("POST", "/api/feedback", { id: "2026-11-28T10:00:00.000Z#0", verdict: "talvez" })).status, 400);

  await p.api("POST", "/api/feedback", { id: "2026-11-28T10:00:00.000Z#0", verdict: "accepted", correction: "write" });
  await p.api("POST", "/api/feedback", { id: "2026-11-28T10:00:00.000Z#1", verdict: "ignored" });
  const saved = readUser(p);
  assert.deepEqual(saved.corrections, { rigtht: "write" }, "aceitar com ajuste vira correção confirmada");
  assert.deepEqual(saved.ignore, ["qwen"], "'é termo meu' vai para o glossário pessoal");
  const after = await p.api("GET", "/api/inbox");
  assert.deepEqual(after.body.map((i) => i.feedback), ["ignored", "accepted"]);
  const review = await p.api("GET", "/api/review?days=7");
  assert.equal(review.body.prompts, 1);
});

test("painel: lista de idiomas para o select — do LT, ou o padrão com o LT fora do ar", async (t) => {
  const p = await panel(t); // LANGCOACH_LT_URL aponta para uma porta fechada
  const r = await p.api("GET", "/api/languages");
  assert.equal(r.status, 200);
  const tags = r.body.map((l) => l.tag);
  for (const tag of ["en", "pt", "de", "ja"]) assert.ok(tags.includes(tag), tag);
  assert.ok(r.body.every((l) => typeof l.name === "string" && l.name.length > 0));
  assert.equal(new Set(tags).size, tags.length, "sem repetição");
});
