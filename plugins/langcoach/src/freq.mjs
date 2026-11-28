// freq.mjs — ranking local de candidatos de ortografia.
//
// O corretor do LT propõe por distância de edição e põe em primeiro uma
// palavra rara: "acctuly" → "Acutely" (e "actually" nem entra na lista),
// "submmited" → "summited". Apresentar isso como correção ensina o erro.
//
// Aqui os candidatos — os do LT mais os vizinhos da lista de frequência — são
// pontuados por  log(frequência relativa) + distância × log(EDIT_COST):  cada
// edição a mais só compensa se a palavra for ~EDIT_COST vezes mais comum que a
// rival. Os valores foram calibrados numa lista de 38 erros reais e clássicos
// (varredura de EDIT_COST 6→150): com 45 a palavra certa aparece entre os três
// primeiros em 38 de 38, e em primeiro em 34. Casos que motivam o desenho:
//
//   acctuly   → actually   (3 edições, comum)   vence acutely (2, rara)
//   submmited → submitted  (2 edições, comum)   vence summited (1, raríssima)
//   recieve   → receive    (1: transposição)    vence believe (2)
//   cooding   → cooking · cooling · coding      (empata na distância; decide a
//                                                frequência — sem contexto é
//                                                ambíguo, então mostram-se as três)
//
// Tudo determinístico e local; a lista vem de wordfreq (Apache-2.0).

import { frequencyBuckets, frequencyIndex, letterCounts } from "./data.mjs";

/** Quantas vezes mais comum uma palavra precisa ser para valer uma edição a mais. */
const EDIT_COST = 45;
/** Suavização: evita que "the" (posição 0) esmague tudo no log. */
const RANK_SMOOTHING = 50;
/** Posição presumida de uma palavra de dicionário que está fora da lista
 *  (menos frequente que a de posição 50.000, mas não tanto quanto "inexistente"). */
const ABSENT_RANK = 250000;
const MAX_SHOWN = 3;
const MIN_LEN_FOR_NEIGHBORS = 3;
/** Cada parte de um composto precisa estar pelo menos aqui para o composto
 *  contar como palavra conhecida. */
const COMPOUND_PART_MAX_RANK = 5000;
const LETTERS_ONLY = /^[\p{L}'-]+$/u;

/** Damerau-Levenshtein (optimal string alignment) com cota: devolve a
 *  distância se for ≤ max, senão Infinity. */
export function distanceAtMost(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return Infinity;
  const n = b.length;
  let prevPrev = null;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, prevPrev[j - 2] + 1);
      }
      cur.push(v);
      if (v < best) best = v;
    }
    if (best > max) return Infinity;
    prevPrev = prev;
    prev = cur;
  }
  return prev[n] <= max ? prev[n] : Infinity;
}

const score = (rank, distance) =>
  Math.log(rank + RANK_SMOOTHING) + distance * Math.log(EDIT_COST);

/** Soma das diferenças por letra entre a consulta e a palavra em
 *  `counts[at..at+26]`. Uma edição muda esse total em no máximo 2, logo
 *  distância ≥ diff / 2: se diff > 2 × max, nem adianta medir a distância. */
export function countDiff(query, counts, at, max) {
  let diff = 0;
  for (let i = 0; i < 26; i++) diff += Math.abs(query[i] - counts[at + i]);
  return diff > 2 * max ? Infinity : diff;
}

function matchCase(original, candidate) {
  if (/^\p{Lu}/u.test(original)) return candidate[0].toUpperCase() + candidate.slice(1);
  return candidate;
}

/** Candidatos do LT que valem como palavra: sem vazios, sem siglas em caixa
 *  alta (a não ser que a original seja), sem diferença só de caixa. */
function cleanLtCandidates(word, ltCandidates) {
  const originalIsCaps = word === word.toUpperCase();
  const out = [];
  for (const raw of ltCandidates) {
    const c = String(raw ?? "").trim();
    if (!c || !LETTERS_ONLY.test(c)) continue;
    if (!originalIsCaps && c === c.toUpperCase() && c.length > 1) continue; // YAML, TSX
    out.push(c.toLowerCase());
  }
  return out;
}

/** Todos os candidatos viáveis, do mais provável para o menos. */
function scoreCandidates(word, ltCandidates, baseTag, corrections) {
  const w = word.toLowerCase();
  const fixed = corrections[w] ?? corrections[word];
  if (fixed) return [{ candidate: String(fixed), distance: 0, rank: 0, confirmed: true }];

  const index = frequencyIndex(baseTag);
  const scored = new Map(); // candidato → { distance, rank }
  // Palavra longa admite 3 edições: "acctuly" → "actually" são três. Em
  // palavra curta a vizinhança a 3 edições já é o dicionário inteiro.
  const maxDistance = w.length >= 7 ? 3 : 2;

  // O LT só queria mudança de caixa (english → English, typescript →
  // TypeScript): para prompt de trabalho isso é ruído, e procurar vizinhos
  // aqui inventaria correção que não existe. Só caixa — "coo ding" (quebra
  // em duas palavras que o LT oferece para palavra desconhecida) não conta…
  // a não ser que as duas partes sejam palavras comuns: aí é composto de
  // verdade ("selftest" → "self test", "worktree" → "work tree") e a pessoa
  // sabe o que escreveu. O limiar separa pelos ranks medidos: self/test estão
  // no topo 700; coo/ding, abaixo de 12.000 — "cooding" continua sendo erro.
  if (ltCandidates.some((c) => String(c).trim().toLowerCase() === w)) return [];
  if (index) {
    const isCommonCompound = ltCandidates.some((c) => {
      const parts = String(c).toLowerCase().trim().split(/[\s-]+/).filter(Boolean);
      return parts.length > 1 && parts.every((p) => (index.get(p) ?? Infinity) <= COMPOUND_PART_MAX_RANK);
    });
    if (isCommonCompound) return [];
  }

  const add = (candidate, distance, rank) => {
    if (distance === 0 || !Number.isFinite(distance)) return;
    const prev = scored.get(candidate);
    if (!prev || rank < prev.rank) scored.set(candidate, { distance, rank });
  };

  cleanLtCandidates(word, ltCandidates).forEach((c, i) => {
    add(c, distanceAtMost(w, c, maxDistance), index?.get(c) ?? ABSENT_RANK + i);
  });

  if (w.length >= MIN_LEN_FOR_NEIGHBORS) {
    const counts = letterCounts(w);
    for (let len = Math.max(1, w.length - maxDistance); len <= w.length + maxDistance; len++) {
      const bucket = frequencyBuckets(baseTag).get(len);
      if (!bucket) continue;
      for (let i = 0; i < bucket.words.length; i++) {
        // filtro barato antes da distância de edição (que é cara)
        if (!Number.isFinite(countDiff(counts, bucket.counts, i * 26, maxDistance))) continue;
        add(bucket.words[i], distanceAtMost(w, bucket.words[i], maxDistance), bucket.ranks[i]);
      }
    }
  }

  return [...scored]
    .sort(
      (a, b) =>
        score(a[1].rank, a[1].distance) - score(b[1].rank, b[1].distance) || a[1].rank - b[1].rank,
    )
    .map(([candidate, s]) => ({ candidate, ...s, confirmed: false }));
}

/**
 * Candidatos de ortografia para `word`: a lista curta que a pessoa vê, e o
 * melhor deles com a força da hipótese de erro de digitação — `distance`
 * (edições até a palavra digitada) e `rank` (posição na lista de frequência).
 * `confirmed` = veio de `corrections`, não do ranqueador.
 *
 * @param {string} word a palavra que o LT não reconheceu
 * @param {string[]} ltCandidates substituições que o LT sugeriu
 * @param {{ baseTag?: string, corrections?: Record<string, string> }} [opts]
 * @returns {{ best: { candidate: string, distance: number, rank: number, confirmed: boolean } | null, candidates: string[] }}
 */
export function suggestCandidates(word, ltCandidates = [], { baseTag = "en", corrections = {} } = {}) {
  const scored = scoreCandidates(word, ltCandidates, baseTag, corrections);
  const best = scored[0] ? { ...scored[0], candidate: matchCase(word, scored[0].candidate) } : null;
  return {
    best,
    candidates: scored.slice(0, MAX_SHOWN).map((c) => matchCase(word, c.candidate)),
  };
}

/** Só a lista, do mais provável para o menos (até 3). */
export function rankCandidates(word, ltCandidates = [], opts = {}) {
  return suggestCandidates(word, ltCandidates, opts).candidates;
}
