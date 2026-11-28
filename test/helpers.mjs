// helpers.mjs — utilitários dos testes. Nada aqui toca rede real.
//
// O LT falso fala o formato cru da API do LanguageTool. Assim os testes
// exercitam o cliente de verdade (languagetool.mjs: normalização, timeout,
// erros) — injetando um `fetch` falso, ou servindo por HTTP para os testes que
// sobem o CLI como processo.

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LanguageTool } from "../plugins/langcoach/src/languagetool.mjs";

export const BIN = fileURLToPath(new URL("../plugins/langcoach/bin/langcoach.mjs", import.meta.url));
export const SRC = fileURLToPath(new URL("../plugins/langcoach/src/", import.meta.url));

/** Diretório temporário que some no fim do teste. */
export function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "langcoach-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** LT de mentira: idioma por marcador, correções por tabela. Calcula offset
 *  sobre o texto recebido, como o LT real — assim o teste exercita o
 *  mapeamento de offsets e placeholders de verdade. */
export function fakeLtHandler({ misspellings = {}, grammar = [], down = false } = {}) {
  const calls = [];
  const handle = async ({ method, path, params }) => {
    if (down) throw new TypeError("fetch failed");
    if (method === "GET" && path === "/v2/languages") {
      return { status: 200, json: [{ code: "en", name: "English" }, { code: "pt", name: "Portuguese (Brazil)" }] };
    }
    if (path !== "/v2/check") return { status: 404, body: "Unsupported action" };

    const text = params.get("text");
    calls.push(text);
    const disabled = new Set((params.get("disabledRules") ?? "").split(",").filter(Boolean));
    const pt = params.get("language") === "auto" && /\b(?:não|para|com|está|vamos|meu)\b/u.test(text);
    const matches = [];
    const push = (from, replacements, rule) => {
      if (disabled.has(rule.id)) return; // respeita disabledRules como o LT real
      for (let i = text.indexOf(from); i !== -1; i = text.indexOf(from, i + 1)) {
        matches.push({
          message: rule.description,
          shortMessage: "",
          replacements: replacements.map((value) => ({ value })),
          offset: i,
          length: from.length,
          context: { text, offset: i, length: from.length },
          sentence: text,
          type: { typeName: "Other" },
          rule: { ...rule, category: { id: "TEST", name: "Test" }, confidence: null },
        });
      }
    };
    for (const [wrong, right] of Object.entries(misspellings)) {
      push(wrong, [right], { id: "MORFOLOGIK_RULE_EN_US", description: "Possible spelling mistake found.", issueType: "misspelling" });
    }
    for (const g of grammar) {
      push(g.from, g.to ? [g.to] : [], {
        id: g.rule ?? "SOME_GRAMMAR_RULE",
        description: g.message ?? "Grammar issue.",
        issueType: g.issueType ?? "grammar",
      });
    }
    return {
      status: 200,
      json: {
        software: { name: "FakeLanguageTool", version: "0", apiVersion: 1 },
        warnings: { incompleteResults: false },
        language: {
          name: pt ? "Portuguese (Brazil)" : "English (US)",
          code: pt ? "pt-BR" : "en-US",
          detectedLanguage: { name: pt ? "Portuguese (Brazil)" : "English (US)", code: pt ? "pt-BR" : "en-US", confidence: 0.99, source: "fake" },
        },
        matches,
      },
    };
  };
  return { handle, calls };
}

/** Cliente LT real em cima de um fetch falso — para injetar direto no coach. */
export function fakeLt(options) {
  const fake = fakeLtHandler(options);
  const fetchImpl = async (url, { method = "GET", body } = {}) => {
    const { pathname, searchParams } = new URL(url);
    const params = body instanceof URLSearchParams ? body : searchParams;
    const res = await fake.handle({ method, path: pathname, params });
    if (res.body !== undefined) return new Response(res.body, { status: res.status });
    return new Response(JSON.stringify(res.json), { status: res.status, headers: { "content-type": "application/json" } });
  };
  return { calls: fake.calls, lt: new LanguageTool({ fetchImpl }) };
}

/** Mesmo LT falso servido por HTTP, para os testes que sobem o CLI. */
export async function startFakeLtServer(options) {
  const fake = fakeLtHandler(options);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let out;
    try {
      out = await fake.handle({ method: req.method, path: url.pathname, params: new URLSearchParams(Buffer.concat(chunks).toString("utf8")) });
    } catch {
      req.socket.destroy();
      return;
    }
    res.statusCode = out.status;
    res.end(out.body ?? JSON.stringify(out.json));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    calls: fake.calls,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Ambiente limpo para o CLI: HOME/XDG temporários, sem notificação. */
export function cleanEnv(root, extra = {}) {
  return {
    PATH: process.env.PATH,
    HOME: root,
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_DATA_HOME: join(root, "data"),
    LANGCOACH_NOTIFY: "off",
    LANGCOACH_DATA_DIR: join(root, "data"),
    ...extra,
  };
}

/** Roda o CLI como processo, com stdin e ambiente controlados. Assíncrono de
 *  propósito: o LT falso roda no MESMO processo do teste, e um spawn síncrono
 *  bloquearia o event loop que atende o pedido do filho. */
export function runCli(args, { stdin = "", env, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    const timer = setTimeout(() => child.kill("SIGKILL"), 20000);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.end(stdin);
  });
}
