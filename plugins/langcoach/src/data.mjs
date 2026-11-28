// data.mjs — dados locais carregados sob demanda (uma vez por processo):
//
//   data/glossary-<idioma>.txt   termos técnicos que o dicionário do LT não
//                                conhece (279 de 463 testados viram falso
//                                positivo de ortografia — ver README)
//   data/<idioma>-freq.txt       palavras mais frequentes, da mais para a
//                                menos frequente (scripts/build-freq-list.py)
//
// Além de carregar, este módulo dá o palpite local de idioma (guessLanguage),
// que usa o topo dessas listas.

import { closeSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { base } from "./lang.mjs";

const DATA_DIR = fileURLToPath(new URL("../data/", import.meta.url));
const cache = new Map();

/** Tamanho do topo usado no palpite de idioma: cobre palavras-função e os
 *  verbos de prompt mais comuns ("vamos", "podemos", "preciso"). */
const TOP_K = 2000;

/** Contadores das 26 letras de uma palavra (sem acento), para o filtro
 *  barato de freq.mjs. Letras fora de a–z são ignoradas. */
export function letterCounts(word) {
  const counts = new Uint8Array(26);
  for (const ch of word.normalize("NFD").toLowerCase()) {
    const code = ch.charCodeAt(0) - 97;
    if (code >= 0 && code < 26) counts[code]++;
  }
  return counts;
}

function readLines(name) {
  try {
    return readFileSync(`${DATA_DIR}${name}`, "utf8").split("\n").filter(Boolean);
  } catch {
    return null; // arquivo ausente: quem chamou segue sem esse dado
  }
}

/** Primeiras `k` linhas de um arquivo de dados, lendo só o começo do arquivo. */
function readHead(name, k) {
  try {
    const fd = openSync(`${DATA_DIR}${name}`, "r");
    try {
      const buf = Buffer.alloc(64 * 1024);
      const n = readSync(fd, buf, 0, buf.length, 0);
      return buf.subarray(0, n).toString("utf8").split("\n").filter(Boolean).slice(0, k);
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

function cached(key, build) {
  if (!cache.has(key)) cache.set(key, build());
  return cache.get(key);
}

/** Idiomas que têm lista de frequência embarcada. */
export function frequencyLanguages() {
  return cached("languages", () => {
    try {
      return readdirSync(DATA_DIR)
        .filter((f) => f.endsWith("-freq.txt"))
        .map((f) => f.slice(0, -"-freq.txt".length))
        .sort();
    } catch {
      return [];
    }
  });
}

/** Lista de frequência do idioma: palavra → posição (0 = mais frequente). */
export function frequencyIndex(baseTag) {
  const tag = base(baseTag);
  return cached(`index:${tag}`, () => {
    const words = readLines(`${tag}-freq.txt`);
    return words ? new Map(words.map((w, i) => [w, i])) : null;
  });
}

/** A mesma lista agrupada por tamanho de palavra, para a busca por vizinhos
 *  (freq.mjs) olhar só o que está a até 3 letras de distância. Cada grupo
 *  traz os contadores de letra pré-computados do filtro barato. */
export function frequencyBuckets(baseTag) {
  const tag = base(baseTag);
  return cached(`buckets:${tag}`, () => {
    const index = frequencyIndex(tag);
    const buckets = new Map();
    if (index) {
      const byLen = new Map();
      for (const [word, rank] of index) {
        if (!byLen.has(word.length)) byLen.set(word.length, []);
        byLen.get(word.length).push([word, rank]);
      }
      for (const [len, entries] of byLen) {
        const words = entries.map(([w]) => w);
        const counts = new Uint8Array(words.length * 26);
        words.forEach((w, i) => counts.set(letterCounts(w), i * 26));
        buckets.set(len, { words, ranks: Int32Array.from(entries, ([, r]) => r), counts });
      }
    }
    return buckets;
  });
}

function topWords(baseTag) {
  const tag = base(baseTag);
  return cached(`top:${tag}`, () => new Set(readHead(`${tag}-freq.txt`, TOP_K) ?? []));
}

/**
 * Palpite local e barato do idioma de um trecho — sem rede, ~1 ms.
 *
 * Conta token *distintivo*: está no topo da lista de um idioma e no de nenhum
 * outro. Assim "no" e "a" (frequentes em inglês e em português) não votam, e
 * "vamos" vota português mesmo com um "top" na frase.
 *
 * @returns {{ base: string | null, score: number, margin: number }}
 *   `base` é null quando nenhum token é distintivo; `margin` é a vantagem
 *   sobre o segundo colocado.
 */
export function guessLanguage(text) {
  const tokens = new Set(String(text ?? "").toLowerCase().match(/[\p{L}']+/gu) ?? []);
  const langs = frequencyLanguages().map((code) => ({ base: code, set: topWords(code) }));
  if (!langs.length || tokens.size === 0) return { base: null, score: 0, margin: 0 };
  const hits = langs
    .map((l) => ({
      base: l.base,
      score: [...tokens].filter((t) => l.set.has(t) && langs.every((o) => o === l || !o.set.has(t)))
        .length,
    }))
    .sort((a, b) => b.score - a.score);
  return {
    base: hits[0].score > 0 ? hits[0].base : null,
    score: hits[0].score,
    margin: hits[0].score - (hits[1]?.score ?? 0),
  };
}

/** O termo está no glossário embutido ou na lista pessoal `ignore`? */
export function isIgnored(word, { baseTag = "en", ignore = [] } = {}) {
  const w = word.toLowerCase();
  const tag = base(baseTag);
  const glossary = cached(`glossary:${tag}`, () => new Set(readLines(`glossary-${tag}.txt`) ?? []));
  return glossary.has(w) || ignore.some((term) => String(term).toLowerCase() === w);
}

/** Em qual outro idioma embarcado essa palavra aparece, e com que
 *  frequência? Pode ser troca de código ("corrige the login flow") — mas a
 *  lista vem de corpus e tem ruído ("soo", "adn"), então sozinha ela não
 *  decide: coach.mjs pesa isso contra a força da hipótese de erro de
 *  digitação.
 *
 * @returns {{ language: string, rank: number } | null} ou null se não aparecer. */
export function foreignRank(word, { except } = {}) {
  const w = word.toLowerCase();
  const skip = base(except);
  for (const code of frequencyLanguages()) {
    if (code === skip) continue;
    const rank = frequencyIndex(code)?.get(w);
    if (rank !== undefined) return { language: code, rank };
  }
  return null;
}
