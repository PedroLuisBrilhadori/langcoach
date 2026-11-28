// coach.mjs — o pipeline: prosa → idioma por frase → regras do LT → sugestões.
//
// Invariantes (vêm da conversa que originou o projeto):
//   • só vira sugestão o idioma-alvo configurado; o resto é só contado;
//   • nada é reescrito: a pessoa vê a correção e reescreve;
//   • teto de sugestões por texto — ruído demais e o coach é desligado;
//   • sugestão que toca um token técnico é descartada: o LT viu um
//     placeholder no lugar, não o texto real.
//
// Dois detectores de idioma, de propósito. O LT custa ~25 ms por frase em
// inglês, mas ~350 ms em português e ~560 ms em alemão (custo fixo do idioma,
// medido no LT 6.8 — heap maior não muda). Como só o idioma-alvo é conferido,
// um palpite local por palavras-função dispensa o LT nas frases claramente
// escritas em outro idioma. Frase ambígua ou no idioma-alvo vai pro LT, que é
// quem decide de verdade.

import { performance } from "node:perf_hooks";
import { base, placeholderFor } from "./lang.mjs";
import { foreignRank, guessLanguage, isIgnored } from "./data.mjs";
import { suggestCandidates } from "./freq.mjs";
import { proseSentences } from "./text.mjs";

/** Menor número aparece primeiro. */
const ISSUE_PRIORITY = { misspelling: 0, typing: 1, typographical: 1, grammar: 2, punctuation: 3 };
const CONCURRENCY = 8;
/** Regra "palavra fora do dicionário". É a única que passa pelo ranqueador de
 *  vizinhos: o LT também classifica como misspelling confusões entre palavras
 *  reais (a/an, no/know), e aí a substituição dele já é a resposta. */
const UNKNOWN_WORD_RULE = /^MORFOLOGIK_RULE/;
/** Um único token distintivo já dispensa o LT quando nenhum token vota no
 *  idioma-alvo (ver data.mjs → guessLanguage). */
const SKIP_MARGIN = 1;
/** Teto do que é registrado num texto: segurança para colagens enormes. */
const MAX_FOUND = 20;
/** Palavra entre as 5.000 mais comuns do outro idioma é troca de código
 *  ("uns", "obrigado"), mesmo que tenha vizinho forte no idioma-alvo. */
const FOREIGN_COMMON_RANK = 5000;
/** Hipótese de erro forte: uma edição até uma palavra do topo 10.000. */
const STRONG_TYPO_MAX_DISTANCE = 1;
const STRONG_TYPO_MAX_RANK = 10000;

/** Sigla/abreviação (tsx, npm, sql) não é palavra com erro de ortografia. */
export function looksLikeAcronym(word) {
  return !/[aeiouy]/i.test(word);
}

/** Capitalizada no meio da frase é nome (produto, pessoa, projeto) na
 *  esmagadora maioria dos prompts de trabalho — não é erro de digitação.
 *  Custa perder casos como "Quartely"; evita "Qwen → Owen" toda hora. */
export function isProperNoun(from, offset, text) {
  if (!/^\p{Lu}/u.test(from)) return false;
  return offset > text.search(/\p{L}/u);
}

function prio(s) {
  return ISSUE_PRIORITY[s.issueType] ?? 9;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/** Até duas palavras antes da ocorrência, para a sugestão ter contexto
 *  ("my plans is → my plans are"). Placeholder não entra. */
function wordsBefore(job, match) {
  const head = job.text.slice(0, match.offset).trimEnd();
  return head
    .split(/\s+/)
    .filter((w) => w && w !== job.placeholder)
    .slice(-2)
    .join(" ");
}

function toSuggestion(match, job, lang, text, config, allowed) {
  const issueType = match.rule.issueType;
  if (!allowed.has(issueType)) return null;
  const span = job.map.slice(match.offset, match.offset + match.length);
  if (!span.length || span.some((i) => i < 0)) return null; // toca placeholder
  const from = text.slice(span[0], span.at(-1) + 1).trim();
  if (!/[\p{L}]/u.test(from)) return null; // só pontuação
  const common = {
    lang,
    issueType,
    rule: match.rule.id,
    from,
    message: (match.shortMessage || match.message).slice(0, 160),
    offset: span[0],
    original: job.s.raw.length > 120 ? `${job.s.raw.slice(0, 117)}…` : job.s.raw,
  };

  if (UNKNOWN_WORD_RULE.test(match.rule.id)) {
    if (isIgnored(from, { baseTag: lang, ignore: config.ignore })) return null;
    if (looksLikeAcronym(from) || isProperNoun(from, match.offset, job.text)) return null;
    const { best, candidates } = suggestCandidates(from, match.replacements, {
      baseTag: lang,
      corrections: config.corrections,
    });
    // Lista vazia = o LT só queria mudança de caixa (english → English).
    if (!best) return null;
    // A palavra também existe em outro idioma embarcado? Pode ser troca de
    // código ("corrige the login flow") ou coincidência de corpus ("soo" →
    // "so"). Troca de código é quando ela é comum no outro idioma ("uns") ou
    // quando a hipótese de erro é fraca ("corrige" → "corrie", rara e a 2 edições).
    const foreign = best.confirmed ? null : foreignRank(from, { except: lang });
    if (foreign && (foreign.rank <= FOREIGN_COMMON_RANK || !isStrongTypo(best))) return null;
    return { ...common, to: best.candidate, candidates, before: "" };
  }

  const to = match.replacements.find((r) => r.trim())?.trim() ?? null;
  return { ...common, to, candidates: to ? [to] : [], before: to ? wordsBefore(job, match) : "" };
}

/** Hipótese de erro forte: uma edição até uma palavra razoavelmente comum. */
function isStrongTypo(best) {
  return best.distance <= STRONG_TYPO_MAX_DISTANCE && best.rank <= STRONG_TYPO_MAX_RANK;
}

/**
 * Confere um texto e devolve o resultado.
 *
 * @param {{ text: string, source?: string, config: object, lt: import("./languagetool.mjs").LanguageTool, signal?: AbortSignal }} opts
 * @returns {Promise<{ source: string, langs: Record<string, number>, sentences: number, checked: number, guessed: number, found: object[], suggestions: object[], ms: number }>}
 */
export async function coach({ text, source = "prompt", config, lt, signal }) {
  const started = performance.now();
  const deadline = AbortSignal.timeout(config.budgetMs);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const targets = new Set(config.targets.map(base));

  const all = proseSentences(text, { minWords: config.limits.minWords });
  const sentences = [];
  let chars = 0;
  for (const s of all) {
    if (sentences.length && chars + s.raw.length > config.limits.maxChars) break;
    sentences.push(s);
    chars += s.raw.length;
  }
  const result = {
    source,
    langs: {},
    sentences: all.length,
    checked: 0,
    guessed: 0,
    /** Tudo o que achou (até MAX_FOUND), na ordem de exibição. */
    found: [],
    /** O que é mostrado: `found` até `limits.perPrompt`. */
    suggestions: [],
    ms: 0,
  };
  const count = (lang, n) => {
    result.langs[lang] = (result.langs[lang] ?? 0) + n;
  };
  const finish = () => {
    result.ms = Math.round(performance.now() - started);
    return result;
  };
  if (!sentences.length) return finish();

  const jobs = sentences.map((s) => {
    const detect = s.detectText();
    const guess = guessLanguage(detect);
    const placeholder = placeholderFor(guess.base ?? "en");
    return { s, detect, guess, placeholder, ...s.checkText(placeholder) };
  });
  const locallySkipped = (job) =>
    job.guess.base !== null &&
    !targets.has(job.guess.base) &&
    job.guess.score >= SKIP_MARGIN &&
    job.guess.margin >= SKIP_MARGIN;  const pending = jobs.filter((j) => !locallySkipped(j));
  for (const job of jobs) {
    if (locallySkipped(job)) {
      count(job.guess.base, job.detect.length);
      result.guessed++;
    }
  }

  const responses = await mapLimit(pending, CONCURRENCY, (job) =>
    lt.check({ text: job.text, language: "auto", disabledRules: config.disabledRules, signal: combined }),
  );

  const allowed = new Set(config.issueTypes);
  const seen = new Set();
  for (const [i, res] of responses.entries()) {
    const job = pending[i];
    const lang = res.language.base;
    const confident = (res.language.confidence ?? 1) >= config.limits.minConfidence;
    const key = lang && confident ? lang : "und";
    count(key, job.detect.length);
    if (key === "und" || !targets.has(lang)) continue;
    result.checked++;
    for (const match of res.matches) {
      const sug = toSuggestion(match, job, lang, text, config, allowed);
      if (!sug) continue;
      const id = `${sug.from.toLowerCase()}|${sug.rule}`;
      if (seen.has(id)) continue;
      seen.add(id);
      result.found.push(sug);
    }
  }
  result.found.sort((a, b) => prio(a) - prio(b) || a.offset - b.offset);
  result.found = result.found.slice(0, MAX_FOUND);
  // o log (e o relatório) guarda tudo o que achou; o teto é só de exibição
  result.suggestions = result.found.slice(0, config.limits.perPrompt);
  return finish();
}
