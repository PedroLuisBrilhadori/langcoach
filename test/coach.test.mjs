import assert from "node:assert/strict";
import { test } from "node:test";

import { coach } from "../plugins/langcoach/src/coach.mjs";
import { DEFAULTS } from "../plugins/langcoach/src/config.mjs";
import { LTUnreachable } from "../plugins/langcoach/src/languagetool.mjs";

import { fakeLt } from "./helpers.mjs";

const config = (over = {}) => {
  const c = structuredClone(DEFAULTS);
  return Object.assign(c, over);
};
/** Como a pessoa vê (format.mjs): ortografia mostra candidatos, o resto a troca com contexto. */
const shown = (res) =>
  res.suggestions.map((s) => {
    if (s.rule.startsWith("MORFOLOGIK_RULE")) return `${s.from} → ${s.candidates.join("|")}`;
    const prefix = s.before ? `${s.before} ` : "";
    return `${prefix}${s.from} → ${prefix}${s.to}`;
  });

test("sugestão vem com candidato ranqueado, contexto e offset no original", async () => {
  const { lt } = fakeLt({ misspellings: { acctuly: "Acutely" }, grammar: [{ from: "is", to: "are" }] });
  const text = "acctuly my plans is finishing today";
  const res = await coach({ text, config: config(), lt });
  assert.deepEqual(shown(res), ["acctuly → actually|acutely|account", "my plans is → my plans are"]);
  assert.equal(res.suggestions[0].offset, 0);
  assert.equal(res.suggestions[0].issueType, "misspelling");
  assert.equal(res.suggestions[0].original, text);
  assert.equal(res.suggestions[1].before, "my plans");
});

test("sugestão que toca um token técnico é descartada; palavra sua não é placeholder", async () => {
  const { lt } = fakeLt({ grammar: [{ from: "thing is", to: "things are" }] });
  const res = await coach({ text: "my GLM is ready to go now", config: config(), lt });
  assert.deepEqual(shown(res), [], "GLM virou placeholder: a regra viu o buraco, não o texto");
  const own = await coach({ text: "my thing is ready to go now", config: config(), lt });
  assert.deepEqual(shown(own), ["my thing is → my things are"], "'thing' escrito por você é prosa");
});

test("nome próprio no meio da frase, sigla, glossário e lista pessoal não viram sugestão", async () => {
  const { lt } = fakeLt({ misspellings: { Zcode: "Code", tsx: "tax", cron: "iron", Bento: "Bent", rigtht: "Right" } });
  const res = await coach({
    text: "i use Zcode with tsx and cron near Bento because rigtht matters",
    config: config({ ignore: ["Bento"] }),
    lt,
  });
  assert.deepEqual(shown(res), ["rigtht → right|might|night"]);
});

test("palavra válida em outro idioma embutido é troca de código, não erro de ortografia", async () => {
  const { lt } = fakeLt({ misspellings: { corrige: "corrie", rigtht: "Right" } });
  const res = await coach({ text: "fix: corrige the rigtht place in the handler", config: config(), lt });
  assert.deepEqual(
    res.found.map((s) => s.from),
    ["rigtht"],
    "'corrige' é palavra portuguesa: não é erro de inglês");
});

test("troca de código × erro de digitação: decide a força das duas hipóteses", async () => {
  const { lt } = fakeLt({ misspellings: { corrige: "corrie", soo: "so", uns: "us", obrigado: "obligated" } });
  const res = await coach({
    text: "fix corrige the flow, i paid uns 280 reais and said obrigado, but spent soo much time",
    config: config(),
    lt,
  });
  assert.deepEqual(
    res.found.map((s) => `${s.from} → ${s.to}`),
    ["soo → so"],
    "'corrige'/'obrigado' são português; 'uns' é português comum; 'soo' é erro com vizinho forte",
  );
});

test("categoria fora da lista configurada é ignorada", async () => {
  const { lt } = fakeLt({ grammar: [{ from: "plan", to: "roadmap", issueType: "style", rule: "STYLE_RULE" }] });
  const res = await coach({ text: "we need a plan for the work", config: config(), lt });
  assert.deepEqual(shown(res), []);
});

test("regra desligada não vira sugestão e o teto por texto é respeitado", async () => {
  const { lt } = fakeLt({
    misspellings: { rigtht: "Right", acctuly: "Acutely", submmited: "summited" },
    grammar: [{ from: "is", to: "are", rule: "PLURAL_VERB" }],
  });
  const res = await coach({
    text: "rigtht, acctuly and submmited here, my plans is finishing",
    config: config({
      disabledRules: ["MORFOLOGIK_RULE_EN_US"],
      limits: { ...DEFAULTS.limits, perPrompt: 1 },
    }),
    lt,
  });
  assert.deepEqual(shown(res), ["my plans is → my plans are"]);
});

test("na mesma categoria, vale a ordem no texto", async () => {
  const { lt } = fakeLt({ misspellings: { rigtht: "Right", acctuly: "Acutely", submmited: "summited" } });
  const res = await coach({
    text: "submmited first, then acctuly, then rigtht at the end",
    config: config({ limits: { ...DEFAULTS.limits, perPrompt: 2 } }),
    lt,
  });
  assert.deepEqual(
    res.suggestions.map((s) => s.from),
    ["submmited", "acctuly"],
  );
});

test("frase claramente em outro idioma não vai ao LT; ambígua vai", async () => {
  const { lt, calls } = fakeLt();
  const res = await coach({
    text: "podemos instalar isso hoje né\n\nthis looks good enough",
    config: config(),
    lt,
  });
  assert.equal(calls.length, 1, "só a frase em inglês vai ao LT");
  assert.ok(res.langs.pt > res.langs.en, `pt contado localmente: ${JSON.stringify(res.langs)}`);
  assert.equal(res.guessed, 1);
  assert.equal(res.checked, 1);
});

test("idioma-alvo diferente muda quem é conferido", async () => {
  const { lt } = fakeLt({ grammar: [{ from: "contruido", to: "construído" }] });
  // o LT fake devolve pt quando vê marcador português
  const res = await coach({
    text: "o plugin pode ser contruido pra me ajudar com isso",
    config: config({ targets: ["pt-BR"] }),
    lt,
  });
  assert.equal(res.suggestions.length, 1);
  assert.equal(res.suggestions[0].from, "contruido");
  assert.equal(res.suggestions[0].to, "construído");
  assert.equal(res.suggestions[0].lang, "pt");
});

test("correção confirmada (`corrections`) vence o ranqueador", async () => {
  const { lt } = fakeLt({ misspellings: { cooding: "cooking" } });
  const res = await coach({ text: "the cooding plan is almost done", config: config({ corrections: { cooding: "coding" } }), lt });
  assert.deepEqual(shown(res), ["cooding → coding"]);
});

test("texto sem prosa suficiente não chama o LT", async () => {
  const { lt, calls } = fakeLt();
  const res = await coach({ text: "ok\n\n```js\nconst a = 1;\n```", config: config(), lt });
  assert.equal(calls.length, 0);
  assert.equal(res.sentences, 0);
  assert.deepEqual(res.suggestions, []);
});

test("LT fora do ar propaga LTUnreachable (o hook decide o que fazer)", async () => {
  const { lt } = fakeLt({ down: true });
  await assert.rejects(coach({ text: "this looks good enough", config: config(), lt }), LTUnreachable);
});
