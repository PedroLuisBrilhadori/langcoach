import assert from "node:assert/strict";
import { test } from "node:test";

import { guessLanguage, isIgnored, letterCounts } from "../plugins/langcoach/src/data.mjs";
import { countDiff, distanceAtMost, rankCandidates } from "../plugins/langcoach/src/freq.mjs";

const rank = (word, lt = [], opts = {}) => rankCandidates(word, lt, { baseTag: "en", ...opts });

test("distância de edição com cota: transposição vale 1 e o limite corta", () => {
  assert.equal(distanceAtMost("teh", "the", 1), 1, "transposição é uma edição");
  assert.equal(distanceAtMost("recieve", "receive", 1), 1);
  assert.equal(distanceAtMost("acctuly", "actually", 2), Infinity, "são três edições");
  assert.equal(distanceAtMost("acctuly", "actually", 3), 3);
  assert.equal(distanceAtMost("kitten", "sitting", 2), Infinity);
  assert.equal(distanceAtMost("kitten", "sitting", 3), 3);
  assert.equal(distanceAtMost("abc", "abcdef", 2), Infinity, "diferença de tamanho já elimina");
});

test("filtro por multiconjunto nunca descarta palavra dentro da cota", () => {
  const q = letterCounts("acctuly");
  const ok = letterCounts("actually");
  assert.ok(Number.isFinite(countDiff(q, ok, 0, 3)));
  const far = letterCounts("zzzzzzz");
  assert.equal(countDiff(q, far, 0, 3), Infinity);
});

test("ranqueador corrige a primeira sugestão do LT quando ela é palavra rara", () => {
  assert.equal(rank("acctuly", ["Acutely"])[0], "actually");
  assert.equal(rank("submmited", ["summited"])[0], "submitted");
  assert.equal(rank("rigtht", ["Right"])[0], "right");
  assert.equal(rank("recieve")[0], "receive");
  assert.equal(rank("teh", ["the", "tech"])[0], "the");
});

test("quando é ambíguo sem contexto, os candidatos aparecem lado a lado", () => {
  const out = rank("cooding", ["cooking", "cooling", "coding"]);
  assert.deepEqual([...out].sort(), ["coding", "cooking", "cooling"]);
  assert.ok(rank("mixe", ["mile", "mixed", "Mike", "mine", "mix"]).includes("mix"));
});

test("LT só mudando caixa ou espaço não gera vizinhos (json → Jason seria invenção)", () => {
  assert.deepEqual(rank("english", ["English"]), []);
  assert.deepEqual(rank("typescript", ["TypeScript", "type script"]), []);
});

test("composto de palavras comuns não é erro; quebra em palavras raras não conta", () => {
  assert.deepEqual(rank("selftest", ["self test"]), [], "self + test estão no topo: a pessoa sabe o que escreveu");
  assert.deepEqual(rank("worktree", ["work tree"]), []);
  assert.deepEqual(rank("cooding", ["cooking", "cooling", "coding"]), ["cooking", "cooling", "coding"]);
});

test("sigla em caixa alta e o próprio digitado não entram como candidato", () => {
  assert.ok(!rank("soo", ["so", "too", "SOS", "SEO"]).some((c) => c === c.toUpperCase()));
  assert.ok(!rank("wierd", ["weird", "wierd"]).includes("wierd"));
});

test("correção confirmada pela pessoa sobrepõe o ranqueador e herda a caixa", () => {
  assert.deepEqual(rank("cooding", ["cooking"], { corrections: { cooding: "coding" } }), ["coding"]);
  assert.deepEqual(rank("Cooding", [], { corrections: { cooding: "coding" } }), ["Coding"]);
});

test("nunca devolve mais de três candidatos", () => {
  assert.ok(rank("destinantion").length <= 3);
  assert.ok(rank("beleive", ["believe", "relieve"]).length <= 3);
});

test("palpite local de idioma conta só token distintivo", () => {
  assert.equal(guessLanguage("top, vamos utilizar").base, "pt", "'top' é inglês, mas 'vamos' decide");
  assert.equal(guessLanguage("podemos instalar isso hoje né").base, "pt");
  assert.equal(guessLanguage("need to update the config").base, "en");
  assert.equal(guessLanguage("no a me do").base, null, "palavras comuns aos dois idiomas não votam");
});

test("glossário embutido e lista pessoal dispensam o termo", () => {
  assert.equal(isIgnored("cron"), true);
  assert.equal(isIgnored("pnpm"), true);
  assert.equal(isIgnored("right"), false);
  assert.equal(isIgnored("Bento", { ignore: ["bento"] }), true);
});
