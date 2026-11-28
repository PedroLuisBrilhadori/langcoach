// server.mjs — o painel local: API em loopback + estáticos do front (web-dist).
//
// Só escuta em 127.0.0.1. É a interface para o que não cabe num hook:
// configurar (regras por caminho, listas), responder sugestões (inbox) e ver
// o progresso. O hook não depende dele — continua sendo CLI sem rede.
//
// Escrita só com Content-Type application/json e sem CORS: uma página de
// terceiros não faz o navegador mandar PUT/POST aqui (o preflight falha),
// então o painel não vira superfície de CSRF para quem visita outro site.
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULTS, REPO_CONFIG, dataDir, findRepoRoot, userConfig, userConfigPath, validate } from "./config.mjs";
import { appendFeedback, inbox, readFeedback, VERDICTS } from "./feedback.mjs";
import { readEvents } from "./log.mjs";
import { LanguageTool, LTUnreachable } from "./languagetool.mjs";
import { base, DEFAULT_VARIANTS } from "./lang.mjs";
import { agentsBlockIn, findConflicts, mergeOutput, normalizeOutput, resolvePath, syncAgents } from "./rules.mjs";
import { summarize } from "./review.mjs";

const WEB_DIST = fileURLToPath(new URL("../web-dist/", import.meta.url));
const DAY = 86_400_000;
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".map": "application/json",
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ------------------------------------------------------------------ config em disco

const withDefaults = (raw) => ({ ...structuredClone(DEFAULTS), ...raw, limits: { ...DEFAULTS.limits, ...(raw?.limits ?? {}) } });

/** Grava só o que difere do default: default novo passa a valer sozinho. */
function prune(config) {
  const out = {};
  for (const [key, value] of Object.entries(config)) {
    const d = DEFAULTS[key];
    if (value && typeof value === "object" && !Array.isArray(value) && d && typeof d === "object") {
      const diff = {};
      for (const [k, v] of Object.entries(value)) if (JSON.stringify(v) !== JSON.stringify(d[k])) diff[k] = v;
      if (Object.keys(diff).length) out[key] = diff;
    } else if (JSON.stringify(value) !== JSON.stringify(d)) out[key] = value;
  }
  return out;
}

function writeJson(path, value) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

const readJsonOrNull = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {});

function checked(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "config precisa ser um objeto JSON");
  try {
    validate(withDefaults(raw));
    normalizeOutput(raw.output, "output"); // as regras por caminho também são validadas
    return withDefaults(raw);
  } catch (err) {
    throw new HttpError(400, err.message);
  }
}

/** Config global: bruta (o que está no arquivo) e efetiva. */
function globalState(env) {
  const { path, raw } = userConfig(env);
  return { path, raw, config: checked(raw) };
}

function saveGlobal(env, nextRaw) {
  checked(nextRaw);
  writeJson(userConfigPath(env), prune(withDefaults(nextRaw)));
  return globalState(env);
}

/** Diretório pedido tem que ser um repo (ou estar dentro de um). */
function requireRepo(dir) {
  if (typeof dir !== "string" || !dir.startsWith("/")) throw new HttpError(400, "diretório precisa ser um caminho absoluto");
  const root = findRepoRoot(dir);
  if (!root) throw new HttpError(400, `${dir} não é um repositório git`);
  return root;
}

function repoOutput(env, repo, raw) {
  return mergeOutput(globalState(env).raw?.output, raw?.output);
}

function repoState(env, repo) {
  const file = join(repo, REPO_CONFIG);
  const raw = readJsonOrNull(file);
  let output;
  try {
    validate(withDefaults(raw));
    output = repoOutput(env, repo, raw);
  } catch (err) {
    throw new HttpError(400, `${REPO_CONFIG}: ${err.message}`);
  }
  const agents = syncAgents({ repo, merged: output }); // sem apply: só compara
  return {
    path: repo,
    name: repo.split("/").filter(Boolean).at(-1),
    config: prune(withDefaults(raw)),
    hasConfig: existsSync(file),
    conflicts: findConflicts(output),
    output,
    agents: {
      file: agents.file,
      exists: existsSync(agents.file),
      inSync: !agents.changed,
      block: agents.block,
    },
  };
}

// --------------------------------------------------------------------- idiomas

let languagesCache = { at: 0, value: null };

/** Idiomas que o LT conhece, para o select do painel: [{ tag, name }] com a
 *  tag base ("en", "pt") e o nome em pt-BR. Com o LT fora do ar, cai na lista
 *  de variantes padrão do próprio langcoach — o select nunca fica vazio. */
async function availableLanguages(env, now = Date.now()) {
  if (languagesCache.list && now - languagesCache.at < 3600_000) return languagesCache;
  const tags = new Set(Object.keys(DEFAULT_VARIANTS));
  let source = "default";
  try {
    for (const l of await new LanguageTool({ url: globalState(env).config.lt.url, timeoutMs: 3000 }).languages())
      if (l.tag) tags.add(l.tag);
    source = "languagetool";
  } catch (err) {
    if (!(err instanceof LTUnreachable)) throw err;
  }
  let names;
  try {
    names = new Intl.DisplayNames(["pt"], { type: "language" });
  } catch {
    names = null;
  }
  // o LT lista código base e variantes repetidos: fica só a base ("en")
  const list = [...new Set([...tags].map(base))]
    .filter((t) => /^[a-z]{2,3}$/.test(t))
    .sort()
    .map((tag) => {
      let name = tag;
      try {
        name = names?.of(tag) ?? tag;
      } catch {
        name = tag; // código que o Intl não conhece
      }
      return { tag, name };
    });
  languagesCache = { at: now, list, source };
  return languagesCache;
}

// ---------------------------------------------------------------------- rotas

async function route({ method, path, query, body }, env) {
  const json = (data, status = 200) => ({ status, json: data });

  if (path === "/api/health") return json({ ok: true });

  if (path === "/api/languages" && method === "GET") return json((await availableLanguages(env)).list);

  if (path === "/api/status") {
    const { config } = globalState(env);
    let lt = { url: config.lt.url, ok: false, version: null };
    try {
      const res = await new LanguageTool({ url: config.lt.url, timeoutMs: 3000 }).check({ text: "status check", language: "en-US" });
      lt = { url: config.lt.url, ok: true, version: res.software.version };
    } catch (err) {
      if (!(err instanceof LTUnreachable)) throw err;
    }
    return json({ lt, dataDir: dataDir(env), repos: config.repos, logEvents: readEvents({ env }).length });
  }

  if (path === "/api/config") {
    if (method === "GET") return json(globalState(env));
    if (method === "PUT") return json(saveGlobal(env, body));
    throw new HttpError(405, "use GET ou PUT");
  }

  if (path === "/api/repos" && method === "GET") {
    return json(
      globalState(env).config.repos.map((dir) => {
        const root = findRepoRoot(dir);
        if (!root) return { path: dir, name: dir.split("/").filter(Boolean).at(-1), exists: existsSync(dir), hasConfig: false, agents: { file: null, exists: false, inSync: false } };
        const st = repoState(env, root);
        return { path: root, name: st.name, exists: true, hasConfig: st.hasConfig, agents: { file: st.agents.file, exists: st.agents.exists, inSync: st.agents.inSync } };
      }),
    );
  }

  if (path === "/api/repo") {
    const repo = requireRepo(query.get("path"));
    if (method === "GET") return json(repoState(env, repo));
    if (method === "DELETE") {
      const { raw } = globalState(env);
      saveGlobal(env, { ...raw, repos: (raw.repos ?? []).filter((r) => r !== repo) });
      return json({ ok: true, path: repo });
    }
    if (method === "PUT") {
      const file = join(repo, REPO_CONFIG);
      const next = { ...readJsonOrNull(file), ...body };
      delete next.repos; // lista de diretórios é só global
      checked(next);
      writeJson(file, prune(withDefaults(next)));
      const { raw } = globalState(env);
      if (!(raw.repos ?? []).includes(repo)) saveGlobal(env, { ...raw, repos: [...(raw.repos ?? []), repo] });
      return json(repoState(env, repo));
    }
    throw new HttpError(405, "use GET, PUT ou DELETE");
  }

  if (path === "/api/rules/test" && method === "POST") {
    if (typeof body.path !== "string" || !body.path.trim()) throw new HttpError(400, "informe o caminho a testar");
    const repo = body.repo ? requireRepo(body.repo) : null;
    const output = repo
      ? repoOutput(env, repo, readJsonOrNull(join(repo, REPO_CONFIG)))
      : mergeOutput(globalState(env).raw?.output);
    return json(resolvePath(output, body.path));
  }

  if (path === "/api/agents/sync" && method === "POST") {
    const repo = requireRepo(body.repo);
    const result = syncAgents({ repo, merged: repoOutput(env, repo, readJsonOrNull(join(repo, REPO_CONFIG))), apply: body.apply === true });
    return json({ changed: result.changed, file: result.file, written: result.written, plan: result.plan });
  }

  if (path === "/api/inbox" && method === "GET") {
    const limit = Math.min(Number(query.get("limit")) || 50, 500);
    return json(inbox(readEvents({ env }), readFeedback(env)).slice(0, limit));
  }

  if (path === "/api/feedback" && method === "POST") {
    const { id, verdict, correction } = body ?? {};
    if (!VERDICTS.includes(verdict)) throw new HttpError(400, `verdict deve ser ${VERDICTS.join("|")}`);
    const [ts, index] = String(id ?? "").split("#");
    const suggestion = readEvents({ env }).find((e) => e.ts === ts)?.suggestions?.[Number(index)];
    if (!suggestion) throw new HttpError(404, "sugestão não encontrada");
    const word = suggestion.from.toLowerCase();
    const fix = correction ? String(correction).trim() : "";
    appendFeedback({ id, from: suggestion.from, verdict, ...(fix ? { correction: fix } : {}) }, env);
    if (verdict === "ignored" || (verdict === "accepted" && fix)) {
      const { raw } = globalState(env);
      const next = { ...raw };
      if (verdict === "ignored") next.ignore = [...new Set([...(raw.ignore ?? []), word])];
      else next.corrections = { ...(raw.corrections ?? {}), [word]: fix };
      saveGlobal(env, next);
    }
    return json({ ok: true, item: { id, verdict, feedback: verdict, from: suggestion.from, to: suggestion.to, candidates: suggestion.candidates } });
  }

  if (path === "/api/review" && method === "GET") {
    const days = Math.max(1, Number(query.get("days")) || 7);
    const since = Date.now() - days * DAY;
    return json(summarize(readEvents({ since, env }), { since }));
  }

  if (!path.startsWith("/api/")) return staticFile(path);
  throw new HttpError(404, `rota desconhecida: ${path}`);
}

function staticFile(pathname) {
  const rel = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
  const file = resolve(WEB_DIST, rel);
  const index = join(WEB_DIST, "index.html");
  if (!file.startsWith(WEB_DIST)) throw new HttpError(404, "arquivo não encontrado");
  if (existsSync(file) && statSync(file).isFile())
    return { status: 200, file, type: MIME[extname(file)] ?? "application/octet-stream" };
  if (extname(rel)) throw new HttpError(404, "arquivo não encontrado");
  if (!existsSync(index)) throw new HttpError(503, "painel não compilado — rode `pnpm build` em web/");
  return { status: 200, file: index, type: MIME[".html"] };
}

// -------------------------------------------------------------------- servidor

export async function handle(req, res, { env = process.env } = {}) {
  const url = new URL(req.url ?? "/", "http://langcoach.local");
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("utf8");
    // pedido sem corpo (um DELETE) passa: método não-simple já exige preflight
    if (raw.trim() && !/^application\/json/i.test(req.headers["content-type"] ?? ""))
      throw new HttpError(415, "escrita com corpo exige Content-Type: application/json");
    const out = await route(
      { method: req.method, path: url.pathname, query: url.searchParams, body: raw.trim() ? JSON.parse(raw) : {} },
      env,
    );
    if (out.file) {
      res.writeHead(out.status, { "content-type": out.type, "cache-control": "no-cache" });
      res.end(req.method === "HEAD" ? undefined : readFileSync(out.file));
      return;
    }
    res.writeHead(out.status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(out.json));
  } catch (err) {
    const status = err instanceof HttpError ? err.status : err.code === "CONFIG_ERROR" ? 400 : err instanceof SyntaxError ? 400 : 500;
    if (status === 500) console.error("langcoach panel:", err);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: err.message }));
  }
}

/** Sobe o painel. Devolve o servidor já escutando. */
export function serve({ env = process.env, host = env.LANGCOACH_WEB_HOST ?? "127.0.0.1", port = Number(env.LANGCOACH_WEB_PORT ?? 8766) } = {}) {
  const server = createServer((req, res) => handle(req, res, { env }));
  return new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolvePromise({ server, url: `http://${host}:${server.address().port}` }));
  });
}
