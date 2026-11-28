// config.mjs — configuração efetiva: defaults ← usuário ← repo ← env.
//
//   usuário: $XDG_CONFIG_HOME/langcoach/config.json   (ou ~/.config/…)
//   repo:    <raiz do repo>/.langcoach.json            (git rev-parse)
//   env:     LANGCOACH=off · LANGCOACH_NOTIFY=off · LANGCOACH_LT_URL ·
//            LANGCOACH_BUDGET_MS · LANGCOACH_DATA_DIR (testes)
//
// Arrays substituem (não concatenam); objetos fundem por chave.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { mergeOutput } from "./rules.mjs";

export const DEFAULTS = Object.freeze({
  /** Kill-switch geral. */
  enabled: true,
  /** Idiomas que VOCÊ está treinando — o que você escreve. Os demais são
   *  só contabilizados no relatório (`langcoach review`). */
  targets: ["en"],
  lt: {
    url: "http://127.0.0.1:8010",
  },
  limits: {
    /** Máximo de sugestões por texto. */
    perPrompt: 3,
    /** Máximo de notificações por hora (o log continua completo). */
    perHour: 12,
    /** Frase com menos palavras que isso não é conferida: detectar idioma
     *  em duas palavras erra muito. */
    minWords: 3,
    /** Teto de prosa conferida por texto (latência do hook). */
    maxChars: 1500,
    /** Confiança mínima do detector de idioma por frase. */
    minConfidence: 0.5,
  },
  /** Categorias de problema que viram sugestão (issueType do LT). `style` e
   *  `redundancy` ficam de fora de propósito: em prompt de trabalho são ruído. */
  issueTypes: ["misspelling", "typing", "typographical", "grammar", "punctuation"],
  /** Regras do LT desligadas. Prompt de chat é escrita casual: maiúscula no
   *  começo de frase e o "i" minúsculo não são o que você quer treinar. */
  disabledRules: ["UPPERCASE_SENTENCE_START", "PUNCTUATION_PARAGRAPH_END", "I_LOWERCASE"],
  /** Palavras que o LT não conhece e você usa de verdade (nomes de produto,
   *  termos do seu stack). Some com o glossário embutido (glossary.mjs). */
  ignore: [],
  /** Correções confirmadas por você: sobrepõem a sugestão do LT.
   *  Ex.: { "acctuly": "actually" } */
  corrections: {},
  notify: true,
  /** Hook commit-msg: off | warn | strict (strict rejeita a mensagem). */
  commits: "warn",
  /** Idioma da resposta do agente: string = só o default; objeto
   *  { default, rules: [{ path, language, enforce }] } = regras por caminho.
   *  Regras vão para o AGENTS.md do repo (`langcoach sync-agents`); as com
   *  `enforce: true` são garantidas pelo hook de escrita. null = não força. */
  output: null,
  /** Diretórios cadastrados no painel (só no config global). */
  repos: [],
  /** Orçamento de tempo do hook de prompt, em ms. O LT responde em ~50 ms por
   *  frase; o resto é folga para o container esquentar. */
  budgetMs: 2500,
});

export class ConfigError extends Error {
  constructor(message, path) {
    super(path ? `${message} (em ${path})` : message);
    this.name = "ConfigError";
    this.code = "CONFIG_ERROR";
    this.path = path;
  }
}

function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined || v === null) continue;
    const cur = out[k];
    if (Array.isArray(v)) out[k] = v;
    else if (v && typeof v === "object" && cur && typeof cur === "object" && !Array.isArray(cur))
      out[k] = merge(cur, v);
    else out[k] = v;
  }
  return out;
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new ConfigError(`JSON inválido: ${err.message}`, path);
  }
}

/** Valida uma config já fundida com os defaults. Lança ConfigError. */
export function validate(config) {
  if (!Array.isArray(config.targets) || config.targets.length === 0)
    throw new ConfigError('`targets` precisa ser uma lista não vazia de idiomas (ex.: ["en"])');
  if (!["off", "warn", "strict"].includes(config.commits))
    throw new ConfigError('`commits` precisa ser "off", "warn" ou "strict"');
  for (const [obj, keys] of [
    [config, ["budgetMs"]],
    [config.limits, ["perPrompt", "perHour", "minWords", "maxChars"]],
  ]) {
    for (const key of keys) {
      if (typeof obj?.[key] !== "number" || obj[key] <= 0)
        throw new ConfigError(`\`${key}\` precisa ser um número positivo`);
    }
  }
  const conf = config.limits.minConfidence;
  if (typeof conf !== "number" || conf < 0 || conf > 1)
    throw new ConfigError("`limits.minConfidence` precisa estar entre 0 e 1");
  for (const key of ["issueTypes", "disabledRules", "ignore"]) {
    if (!Array.isArray(config[key])) throw new ConfigError(`\`${key}\` precisa ser uma lista`);
  }
  if (!config.corrections || typeof config.corrections !== "object" || Array.isArray(config.corrections))
    throw new ConfigError('`corrections` precisa ser um objeto { "errado": "certo" }');
  if (!Array.isArray(config.repos) || config.repos.some((r) => typeof r !== "string" || !r.startsWith("/")))
    throw new ConfigError("`repos` precisa ser uma lista de caminhos absolutos");
  return config;
}

export function xdgDir(env, kind, fallback) {
  const home = env.HOME || homedir();
  return env[`XDG_${kind}_HOME`] || join(home, fallback);
}

export function dataDir(env = process.env) {
  return env.LANGCOACH_DATA_DIR || join(xdgDir(env, "DATA", ".local/share"), "langcoach");
}

export function userConfigPath(env = process.env) {
  return join(xdgDir(env, "CONFIG", ".config"), "langcoach", "config.json");
}

export const REPO_CONFIG = ".langcoach.json";

/** Raiz do repo (ou do worktree) procurando o `.git` de baixo pra cima. */
export function findRepoRoot(cwd) {
  let dir = resolve(cwd);
  for (;;) {
    if (existsSync(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function repoConfigPath(cwd) {
  const root = findRepoRoot(cwd);
  return root ? join(root, REPO_CONFIG) : null;
}

/**
 * Config efetiva. Além de `config` fundida, devolve `output`: as regras de
 * idioma por caminho já resolvidas entre global e repo (regras se somam com
 * sombreamento — diferente da fusão por chave, que substituiria a lista).
 *
 * @returns {{ config: object, output: object, sources: Array<{ scope: string, path?: string }> }}
 */
export function loadConfig({ cwd = process.cwd(), env = process.env } = {}) {
  let config = structuredClone(DEFAULTS);
  const sources = [{ scope: "defaults" }];
  const layers = {};
  for (const [scope, path] of [
    ["user", userConfigPath(env)],
    ["repo", repoConfigPath(cwd)],
  ]) {
    if (!path || !existsSync(path)) continue;
    layers[scope] = readJson(path);
    config = merge(config, layers[scope]);
    sources.push({ scope, path });
  }
  if (env.LANGCOACH === "off") config.enabled = false;
  if (env.LANGCOACH_NOTIFY === "off") config.notify = false;
  if (env.LANGCOACH_LT_URL) config.lt.url = env.LANGCOACH_LT_URL;
  if (env.LANGCOACH_BUDGET_MS) config.budgetMs = Number(env.LANGCOACH_BUDGET_MS);
  let output;
  try {
    output = mergeOutput(layers.user?.output, layers.repo?.output);
  } catch (err) {
    throw new ConfigError(err.message, sources.at(-1)?.path);
  }
  return { config: validate(config), output, sources };
}

/** Config efetiva de um diretório que não é o cwd (painel, hooks por arquivo). */
export function userConfig(env = process.env) {
  const path = userConfigPath(env);
  const raw = existsSync(path) ? readJson(path) : {};
  return { path, raw, config: validate(merge(structuredClone(DEFAULTS), raw)) };
}

export function projectName(cwd, env = process.env) {
  const dir = env.ZCODE_PROJECT_DIR || env.CLAUDE_PROJECT_DIR || cwd;
  return basename(resolve(dir));
}
