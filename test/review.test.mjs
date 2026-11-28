import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { readEvents } from "../plugins/langcoach/src/log.mjs";
import { formatSummary, summarize } from "../plugins/langcoach/src/review.mjs";

import { tempDir } from "./helpers.mjs";

const DAY = 86_400_000;
const now = Date.parse("2026-11-27T23:00:00.000Z");
const at = (daysAgo) => new Date(now - daysAgo * DAY).toISOString();
const sug = (from, candidates) => ({ from, candidates, to: candidates[0], issueType: "misspelling", rule: "MORFOLOGIK_RULE_EN_US" });

const events = [
  { ts: at(9), kind: "prompt", langs: { en: 100 }, suggestions: [sug("rigtht", ["right"])] }, // fora da janela
  { ts: at(3), kind: "prompt", project: "unidocs", langs: { en: 300, pt: 100 }, suggestions: [sug("rigtht", ["right"])] },
  { ts: at(2), kind: "prompt", project: "unidocs", langs: { pt: 400 }, suggestions: [] },
  { ts: at(1), kind: "prompt", project: "uniscraper", langs: { en: 200 }, suggestions: [sug("rigtht", ["right"]), sug("soo", ["so", "too"])] },
  { ts: at(1), kind: "commit", project: "unidocs", langs: { en: 50 }, suggestions: [sug("soo", ["so", "too"])] },
  { ts: at(1), kind: "output", expected: "en", detected: "pt", share: 0.9, ok: false },
  { ts: at(0.5), kind: "output", expected: "en", detected: "en", share: 0.9, ok: true },
  { ts: at(0.5), kind: "prompt", project: "unidocs", langs: {}, suggestions: [], error: "lt_unreachable", detail: "recusou conexão" },
];

test("resumo conta texto por idioma, sugestões e erros recorrentes só da janela", () => {
  const s = summarize(events, { since: now - 7 * DAY, now });
  assert.equal(s.days, 7);
  assert.equal(s.prompts, 4, "prompt que falhou também é um prompt conferido");
  assert.equal(s.commits, 1);
  assert.equal(s.texts, 5);
  assert.equal(s.withSuggestions, 3);
  assert.equal(s.suggestions, 4);
  assert.deepEqual(s.chars, { en: 550, pt: 500 });
  assert.equal(s.total, 1050);
  assert.deepEqual(
    s.recurring.map((r) => `${r.count}x ${r.from}`),
    ["2x rigtht", "2x soo"],
  );
  assert.deepEqual(s.outputs, { checked: 2, violations: 1 });
  assert.equal(s.errors, 1);
  assert.deepEqual(s.failures, [{ ts: at(0.5), kind: "prompt", error: "lt_unreachable", detail: "recusou conexão" }]);
});

test("relatório em texto mostra o que importa e cabe numa tela", () => {
  const s = summarize(events, { since: now - 7 * DAY, now });
  const text = formatSummary(s);
  assert.match(text, /langcoach · últimos 7 dias/);
  assert.match(text, /550 car\. em en \(52%\)/);
  assert.match(text, /4 conferidos · 3 com sugestão · 4 sugestões/);
  assert.match(text, /2×  rigtht → right/);
  assert.match(text, /1 fora do idioma/);
  assert.match(text, /1 falha\(s\) registrada\(s\)/);
});

test("sem nada no período, o relatório diz isso em vez de tabela vazia", () => {
  const text = formatSummary(summarize([], { since: now - DAY, now }));
  assert.match(text, /Nada conferido/);
  const clean = formatSummary(summarize([{ ts: at(0), kind: "prompt", langs: { en: 80 }, suggestions: [] }], { since: now - DAY, now }));
  assert.match(clean, /Nenhum erro recorrente/);
});

test("idioma indeterminado não entra na proporção", () => {
  const s = summarize([{ ts: at(0), kind: "prompt", langs: { en: 100, und: 900 }, suggestions: [] }], { since: now - DAY, now });
  assert.deepEqual(s.chars, { en: 100 });
  assert.equal(s.total, 100);
});

test("log: eventos lidos do disco, cauda parcial e linha corrompida", (t) => {
  const root = tempDir(t);
  mkdirSync(root, { recursive: true });
  const env = { LANGCOACH_DATA_DIR: root };
  assert.deepEqual(readEvents({ env }), []);
  const file = join(root, "log.jsonl");
  writeFileSync(
    file,
    [
      JSON.stringify({ ts: at(0.1), kind: "notice", notice: "lt-down" }),
      "{ cortado no meio",
      JSON.stringify({ ts: at(0.05), kind: "prompt", notified: true }),
      "",
    ].join("\n"),
  );
  const all = readEvents({ env });
  assert.deepEqual(all.map((e) => e.kind), ["notice", "prompt"]);
  assert.deepEqual(readEvents({ env, since: now - 0.06 * DAY }).map((e) => e.kind), ["prompt"]);
  // cauda de 100 bytes: começa no meio da 1ª linha (descartada), passa pela
  // linha corrompida (ignorada) e termina na última linha inteira
  const tail = readEvents({ env, tailBytes: 100 });
  assert.deepEqual(tail.map((e) => e.kind), ["prompt"]);
});
