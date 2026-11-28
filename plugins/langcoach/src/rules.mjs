// rules.mjs — regras de idioma de saída por caminho.
//
// Vem de dois arquivos (o repo sombreia o global):
//
//   "output": {
//     "default": "en",
//     "rules": [
//       { "path": "docs/**",   "language": "pt-BR", "enforce": false },
//       { "path": "src/**",    "language": "en",    "enforce": true  }
//     ]
//   }
//
// Como um caminho é resolvido: entre as regras que casam, vence a mais
// específica (segmento literal > curinga > `**`; mais fundo > mais raso). Empate
// exato de especificidade com consequências diferentes é CONFLITO — nunca se
// resolve em silêncio: quem resolve devolve o conflito e a tela/aplicativo aponta.
//
// `path` é relativo à raiz do repo, sempre com `/`. `/` inicial, `..` e caminho
// absoluto são rejeitados na leitura: regra que escapa do repo não faz sentido.
//
// `enforceReply` (default true) é a garantia para a RESPOSTA DA CONVERSA: com
// um `default` configurado, resposta em outro idioma é devolvida ao agente
// refazer. Sem isso o padrão era só uma linha no AGENTS.md, que o modelo
// ignora quando a pessoa escreve em outro idioma.

import { existsSync, readFileSync, writeFileSync } from "node:fs";

export class RuleError extends Error {
  constructor(message) {
    super(message);
    this.name = "RuleError";
    this.code = "CONFIG_ERROR";
  }
}

/** Um caminho de regra válido: relativo, sem `..`, só com `*`, `**` e `?`. */
export function parseRule(raw, where = "output.rules") {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new RuleError(`${where}: cada regra é um objeto { path, language, enforce }`);
  const path = typeof raw.path === "string" ? raw.path.trim() : "";
  if (!path) throw new RuleError(`${where}.path: obrigatório`);
  if (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path))
    throw new RuleError(`${where}.path: use caminho relativo à raiz do repo, não "${path}"`);
  const segments = path.split("/").filter((s) => s !== "" && s !== ".");
  if (segments.length === 0) throw new RuleError(`${where}.path: "${path}" não aponta para nada`);
  if (segments.some((s) => s === "..")) throw new RuleError(`${where}.path: ".." não é permitido em "${path}"`);
  for (const seg of segments) {
    if (/[\\{}[\]!]/.test(seg)) throw new RuleError(`${where}.path: caractere não suportado em "${path}" (use *, ** e ?)`);
    if (seg.includes("**") && seg !== "**") throw new RuleError(`${where}.path: "**" só sozinho como segmento, em "${path}"`);
  }
  if (typeof raw.language !== "string" || !raw.language.trim())
    throw new RuleError(`${where}.language: obrigatório em "${path}"`);
  const enforce = raw.enforce ?? false;
  if (typeof enforce !== "boolean") throw new RuleError(`${where}.enforce: true ou false em "${path}"`);
  return { path: segments.join("/"), language: raw.language.trim(), enforce };
}

/** Aceita string (só o default), objeto ou ausência. */
export function normalizeOutput(output, where = "output") {
  if (output === undefined || output === null) return { default: null, enforceReply: true, rules: [] };
  if (typeof output === "string")
    return output.trim()
      ? { default: output.trim(), enforceReply: true, rules: [] }
      : { default: null, enforceReply: true, rules: [] };
  if (typeof output !== "object" || Array.isArray(output))
    throw new RuleError(`${where}: use uma string ("en") ou um objeto { default, rules }`);
  const def = output.default;
  if (def !== undefined && def !== null && (typeof def !== "string" || !def.trim()))
    throw new RuleError(`${where}.default: idioma como texto (ex.: "en" ou "English")`);
  const rules = output.rules ?? [];
  if (!Array.isArray(rules)) throw new RuleError(`${where}.rules: lista de { path, language, enforce }`);
  const enforceReply = output.enforceReply ?? true;
  if (typeof enforceReply !== "boolean") throw new RuleError(`${where}.enforceReply: true ou false`);
  return {
    default: def ? def.trim() : null,
    enforceReply,
    rules: rules.map((r, i) => parseRule(r, `${where}.rules[${i}]`)),
  };
}

/** `**` = segmento inteiro; `*` e `?` dentro de um segmento. */
function segmentToRegex(segment) {
  if (segment === "**") return null;
  let out = "";
  for (const ch of segment) {
    if (ch === "*") out += "[^/]*";
    else if (ch === "?") out += "[^/]";
    else out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return out;
}

/** Score de especificidade: um número por segmento (literal 2, curinga 1, `**` 0). */
const scoreOf = (path) => path.split("/").map((s) => (s === "**" ? 0 : /[*?]/.test(s) ? 1 : 2));

function compareScore(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? -1;
    const y = b[i] ?? -1;
    if (x !== y) return x - y;
  }
  return 0;
}

export function compileRule(rule, scope) {
  const segments = rule.path.split("/");
  let pattern = "";
  segments.forEach((segment, i) => {
    const last = i === segments.length - 1;
    const part = segmentToRegex(segment);
    if (part !== null) pattern += last ? part : `${part}/`;
    // `**` no meio casa zero ou mais diretórios; no fim, zero ou mais segmentos
    // (inclui o próprio nome do arquivo — "docs/**" tem que casar "docs/a.md")
    else if (!last) pattern += "(?:[^/]+/)*";
    else if (pattern) pattern += "(?:[^/]+(?:/[^/]+)*)?";
    else pattern += "[^/]+(?:/[^/]+)*";
  });
  return {
    ...rule,
    scope,
    score: scoreOf(rule.path),
    regex: new RegExp(`^${pattern}$`),
  };
}

const outcome = (r) => `${r.language.toLowerCase().replace(/_/g, "-")}|${r.enforce}`;

/** Global + repo. Regra do repo com o mesmo `path` sombreia a global. */
export function mergeOutput(globalOutput, repoOutput) {
  const g = normalizeOutput(globalOutput, "output (global)");
  const r = normalizeOutput(repoOutput, "output (repo)");
  const repoPaths = new Set(r.rules.map((rule) => rule.path));
  return {
    default: r.default ?? g.default,
    enforceReply: r.default !== undefined && r.default !== null ? r.enforceReply : g.enforceReply,
    defaultScope: r.default !== undefined && r.default !== null ? "repo" : "global",
    rules: [
      ...r.rules.map((rule) => compileRule(rule, "repo")),
      ...g.rules.filter((rule) => !repoPaths.has(rule.path)).map((rule) => compileRule(rule, "global")),
    ],
  };
}

/** Caminho de arquivo relativo à raiz do repo, sempre com `/` e sem `./`. */
export function normalizePath(filePath) {
  return String(filePath ?? "")
    .split(/[\\/]/)
    .filter((s) => s !== "" && s !== ".")
    .join("/");
}

const strip = ({ path, language, enforce, scope }) => ({ path, language, enforce, scope });

/** Um caminho qualquer que a regra casa — para sondar conflitos. */
function samplePath(rule) {
  return rule.path
    .split("/")
    .map((s) => (s === "**" ? "x/y" : s.replace(/\*/g, "x").replace(/\?/g, "x")))
    .join("/");
}

/**
 * Resolve um caminho.
 *
 * @returns {{ resolution: object | null, conflict: object[] }}
 *   `resolution: null` sem regra nem default; `conflict` lista as regras
 *   empatadas quando não dá para desempatar.
 */
export function resolvePath(merged, filePath) {
  const file = normalizePath(filePath);
  const matches = merged.rules.filter((rule) => rule.regex.test(file));
  if (!matches.length) {
    if (!merged.default) return { resolution: null, conflict: [] };
    return {
      resolution: { language: merged.default, enforce: false, source: "default", pattern: null, scope: merged.defaultScope ?? "global" },
      conflict: [],
    };
  }
  let best = matches[0];
  for (const m of matches) if (compareScore(m.score, best.score) > 0) best = m;
  const winners = matches.filter((m) => compareScore(m.score, best.score) === 0);
  const distinct = new Set(winners.map(outcome));
  if (distinct.size > 1) return { resolution: null, conflict: winners.map(strip) };
  const winner = winners.find((w) => w.scope === "repo") ?? winners[0];
  return {
    resolution: { ...strip(winner), source: "rule" },
    conflict: [],
  };
}

/** Pares de regras de especificidade igual que podem casar o mesmo caminho. */
export function findConflicts(merged) {
  const seen = new Set();
  const out = [];
  for (const rule of merged.rules) {
    const { conflict } = resolvePath(merged, samplePath(rule));
    if (!conflict.length) continue;
    const key = conflict
      .map((c) => `${c.scope}:${c.path}`)
      .sort()
      .join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ path: samplePath(rule), rules: conflict });
  }
  return out;
}

// ------------------------------------------------------------ bloco no AGENTS.md

export const AGENTS_BEGIN = "<!-- langcoach:begin → gerado por `langcoach sync-agents`; não edite -->";
export const AGENTS_END = "<!-- langcoach:end -->";

const languageLabel = (language) => {
  const tag = language.toLowerCase().replace(/_/g, "-");
  try {
    const name = new Intl.DisplayNames(["pt"], { type: "language" }).of(tag.split("-")[0]);
    return name ? `${name} (${language})` : language;
  } catch {
    return language;
  }
};

/** O bloco de texto que vai para o AGENTS.md. Vazio se não há o que dizer. */
export function renderAgentsBlock(merged) {
  if (!merged.default && !merged.rules.length) return "";
  const lines = ["## Idioma dos textos", ""];
  for (const rule of merged.rules) {
    const how = rule.enforce
      ? "obrigatório: escreva neste idioma; se sair em outro, a escrita é devolvida para refazer"
      : "preferência";
    lines.push(`- \`${rule.path}\`: ${languageLabel(rule.language)} — ${how}.`);
  }
  if (merged.default) {
    lines.push(`- Todo o resto do repositório: ${languageLabel(merged.default)}.`);
    lines.push(
      merged.enforceReply
        ? `- Suas respostas na conversa: ${languageLabel(merged.default)} — obrigatório, em qualquer idioma que a pessoa usar para escrever.`
        : `- Suas respostas na conversa: de preferência ${languageLabel(merged.default)}.`,
    );
  }
  if (!merged.rules.some((r) => r.enforce)) {
    lines.push("", "Nenhuma regra é obrigatória: resposta em outro idioma só é registrada.");
  }
  return `${lines.join("\n")}\n`;
}

export function agentsBlockIn(file) {
  const text = readFileSync(file, "utf8");
  const start = text.indexOf(AGENTS_BEGIN);
  const end = text.indexOf(AGENTS_END);
  if (start < 0 || end < start) return null;
  return text.slice(start, end + AGENTS_END.length);
}

/** Aplica (ou só planeja) o bloco no AGENTS.md do repo. Idempotente: o texto
 *  desejado é exatamente o que a função comparou da outra vez. */
export function syncAgents({ repo, merged, apply = false }) {
  const file = `${repo.replace(/\/$/, "")}/AGENTS.md`;
  const current = existsSync(file) ? readFileSync(file, "utf8") : null;
  const block = renderAgentsBlock(merged);
  const desired = block ? `${AGENTS_BEGIN}\n${block}${AGENTS_END}` : "";
  const existing = current === null ? null : agentsBlockIn(file);
  let next;
  let action;
  if (current === null) {
    next = desired ? `${desired}\n` : null;
    action = "será criado";
  } else if (existing !== null) {
    // removendo, leva junto a linha em branco que separava o bloco do resto
    next = desired
      ? current.replace(existing, desired)
      : current.replace(new RegExp(`\\n*${escapeRe(existing)}\\n?`), "\n");
    action = desired ? "bloco langcoach será substituído" : "bloco langcoach será removido";
  } else {
    next = desired ? `${current.trimEnd()}\n\n${desired}\n` : current;
    action = "bloco langcoach será adicionado ao final";
  }
  next = next?.replace(/\n{3,}/g, "\n\n");
  const changed = next !== current;
  const plan = [
    `[1/2] ${file}: ${action}`,
    `[2/2] ${changed ? (apply ? "gravado" : "pronto para gravar") : "já está em dia — nada a fazer"}`,
  ];
  if (changed && apply) writeFileSync(file, next);
  return { file, changed, written: changed && apply, plan, block: desired };
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
