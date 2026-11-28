import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  AGENTS_BEGIN,
  AGENTS_END,
  findConflicts,
  mergeOutput,
  normalizeOutput,
  normalizePath,
  parseRule,
  renderAgentsBlock,
  resolvePath,
  syncAgents,
} from "../plugins/langcoach/src/rules.mjs";

const rule = (path, language, enforce = false) => ({ path, language, enforce });
const res = (merged, p) => resolvePath(merged, p).resolution;
const conflict = (merged, p) => resolvePath(merged, p).conflict.map((c) => c.path);

// ------------------------------------------------------------------ leitura

test("output aceita string (só default), objeto, ou nada", () => {
  assert.deepEqual(normalizeOutput("pt-BR"), { default: "pt-BR", enforceReply: true, rules: [] });
  assert.deepEqual(normalizeOutput(undefined), { default: null, enforceReply: true, rules: [] });
  assert.deepEqual(normalizeOutput({ rules: [rule("docs/**", "pt-BR")] }), {
    default: null,
    enforceReply: true,
    rules: [rule("docs/**", "pt-BR")],
  });
  assert.throws(() => normalizeOutput(["en"]), /string .* objeto/);
  assert.throws(() => normalizeOutput({ default: 42 }), /default/);
  assert.throws(() => normalizeOutput({ rules: "docs/**" }), /rules: lista/);
});

test("enforceReply: default true; do repo quando é o repo que define o padrão", () => {
  assert.equal(normalizeOutput("en").enforceReply, true);
  assert.equal(normalizeOutput({ default: "en", enforceReply: false }).enforceReply, false);
  assert.throws(() => normalizeOutput({ default: "en", enforceReply: "sim" }), /enforceReply/);
  assert.equal(mergeOutput({ default: "en", enforceReply: false }, { default: "pt-BR" }).enforceReply, true, "repo define o padrão: vale o enforceReply do repo");
  assert.equal(mergeOutput({ default: "en", enforceReply: false }, { rules: [] }).enforceReply, false, "só o global define o padrão");
});

test("path da regra: relativo, sem .., com os curingas permitidos", () => {
  assert.equal(parseRule(rule("docs/", "pt")).path, "docs");
  assert.equal(parseRule(rule("./a//b/", "pt")).path, "a/b");
  for (const bad of ["/etc/**", "..", "a/../b", "C:\\x", "", "   "]) {
    assert.throws(() => parseRule(rule(bad, "pt")), /path/, JSON.stringify(bad));
  }
  for (const bad of ["a/**b", "docs/{en,pt}/*.md", "src/[ab].ts", "a\\b"]) {
    assert.throws(() => parseRule(rule(bad, "pt")), /path/, bad);
  }
  assert.throws(() => parseRule({ path: "docs" }), /language/);
  assert.throws(() => parseRule({ path: "docs", language: "en", enforce: "sim" }), /enforce/);
  assert.equal(parseRule(rule("docs", "en")).enforce, false, "enforce padrão é false");
});

// ------------------------------------------------------------------- casamento

test("** atravessa diretórios (inclusive zero), * fica num segmento", () => {
  const m = mergeOutput({ rules: [rule("docs/**", "pt-BR")] });
  for (const p of ["docs/a.md", "docs/pt-BR/guia/sub/x.md", "docs/x/y/z"]) assert.ok(res(m, p), p);
  assert.equal(res(m, "outros/docs/a.md"), null);
  assert.equal(res(m, "docs"), null, "o diretório em si não é arquivo");

  const one = mergeOutput({ rules: [rule("docs/*", "pt-BR")] });
  assert.ok(res(one, "docs/a.md"));
  assert.equal(res(one, "docs/sub/a.md"), null);

  const any = mergeOutput({ rules: [rule("**/*.md", "pt-BR")] });
  assert.ok(res(any, "README.md"), "** casa zero diretórios");
  assert.ok(res(any, "a/b/README.md"));
  assert.equal(res(any, "a/b/x.ts"), null);

  const q = mergeOutput({ rules: [rule("locales/??.json", "pt-BR")] });
  assert.ok(res(q, "locales/pt.json"));
  assert.equal(res(q, "locales/pt-BR.json"), null);
});

test("ponto e outros metacaracteres são literal, não regex", () => {
  const m = mergeOutput({ rules: [rule("a.b/*.md", "pt")] });
  assert.ok(res(m, "a.b/x.md"));
  assert.equal(res(m, "axb/x.md"), null);
});

test("o caminho do arquivo é normalizado (separador, ./, barra final)", () => {
  assert.equal(normalizePath("./docs//guia.md/"), "docs/guia.md");
  assert.equal(normalizePath("docs\\guia.md"), "docs/guia.md");
  const m = mergeOutput({ rules: [rule("docs/**", "pt")] });
  assert.equal(res(m, "./docs/guia.md").language, "pt");
});

// ---------------------------------------------------------------- especificidade

test("vence a mais específica: literal > curinga > **, mais fundo > mais raso", () => {
  const m = mergeOutput({
    rules: [
      rule("**/*.md", "en"),
      rule("docs/**", "pt-BR"),
      rule("docs/*.md", "es"),
      rule("docs/guias/**", "de"),
      rule("docs/guias/inicio.md", "fr"),
    ],
  });
  assert.equal(res(m, "README.md").language, "en");
  assert.equal(res(m, "docs/x/y.md").language, "pt-BR", "** vence *.md de raiz? não: docs/** é mais fundo");
  assert.equal(res(m, "docs/abc.txt").language, "pt-BR");
  assert.equal(res(m, "docs/top.md").language, "es", "docs/*.md é mais específico que docs/**");
  assert.equal(res(m, "docs/guias/a/b.md").language, "de");
  assert.equal(res(m, "docs/guias/inicio.md").language, "fr", "arquivo único vence tudo");
});

test("default entra quando nada casa; sem default e sem regra é null", () => {
  assert.equal(res(mergeOutput({ rules: [] }), "a.md"), null);
  const d = res(mergeOutput("en"), "a.md");
  assert.deepEqual(d, { language: "en", enforce: false, source: "default", pattern: null, scope: "global" });
});

test("enforce só vem da regra, nunca do default", () => {
  const m = mergeOutput({ default: "en", rules: [rule("src/**", "en", true)] });
  assert.equal(res(m, "a.md").enforce, false);
  assert.equal(res(m, "src/a.ts").enforce, true);
});

// -------------------------------------------------------------------- conflito

test("empate exato com consequências diferentes é conflito, não chute", () => {
  // mesma especificidade, mas literais diferentes: nunca casam o mesmo arquivo
  const noOverlap = mergeOutput({ rules: [rule("docs/*/a.md", "pt-BR"), rule("docs/*/b.md", "en")] });
  assert.deepEqual(conflict(noOverlap, "docs/x/a.md"), []);

  // empate de verdade: "*.ts" e "*-*.ts" têm a mesma especificidade e os dois casam
  const tie = mergeOutput({ rules: [rule("src/*.ts", "pt-BR"), rule("src/*-*.ts", "en")] });
  assert.deepEqual(conflict(tie, "src/a-b.ts"), ["src/*.ts", "src/*-*.ts"]);
  assert.deepEqual(conflict(tie, "src/a.ts"), [], "só um dos dois casa: sem conflito");

  const deep = mergeOutput({ rules: [rule("**/*.md", "pt-BR"), rule("**/*", "en")] });
  assert.deepEqual(conflict(deep, "x/a.md"), ["**/*.md", "**/*"]);
});

test("regras iguais em resultado não são conflito (idioma compara em minúsculas)", () => {
  const same = mergeOutput({ rules: [rule("docs/**", "PT-br"), rule("docs/**", "pt-BR")] });
  assert.deepEqual(conflict(same, "docs/a.md"), []);
  const diff = mergeOutput({ rules: [rule("docs/**", "pt-BR"), rule("docs/**", "pt-BR", true)] });
  assert.equal(conflict(diff, "docs/a.md").length, 2, "enforce diferente é consequência diferente");
});

test("empate real: resolução é null e o conflito lista as regras", () => {
  const m = mergeOutput({ rules: [rule("src/*.ts", "pt-BR"), rule("src/*-*.ts", "en", true)] });
  const r = resolvePath(m, "src/a-b.ts");
  assert.equal(r.resolution, null);
  assert.deepEqual(new Set(r.conflict.map((c) => c.path)), new Set(["src/*.ts", "src/*-*.ts"]));
});

test("findConflicts aponta o par sem depender de alguém passar o caminho", () => {
  assert.deepEqual(findConflicts(mergeOutput({ rules: [rule("docs/**", "pt"), rule("src/**", "en")] })), []);
  const bad = mergeOutput({ rules: [rule("src/*.ts", "pt"), rule("src/*-*.ts", "en")] });
  assert.equal(findConflicts(bad).length, 1);
  assert.equal(findConflicts(bad)[0].rules.length, 2);
});

test("dois defaults diferentes: o do repo vence; regra do repo vence a global no mesmo path", () => {
  const m = mergeOutput({ default: "en", rules: [rule("docs/**", "pt-BR"), rule("src/**", "en")] }, { default: "pt-BR", rules: [rule("docs/**", "de", true)] });
  assert.equal(m.default, "pt-BR");
  assert.equal(m.defaultScope, "repo");
  const docs = res(m, "docs/a.md");
  assert.equal(docs.language, "de", "mesmo path: repo sombreia global");
  assert.equal(docs.enforce, true);
  assert.equal(docs.scope, "repo");
  assert.equal(res(m, "src/a.ts").scope, "global", "regra só do global continua valendo");
  assert.equal(res(m, "x.md").scope, "repo");
});

// ------------------------------------------------------------------ AGENTS.md

test("bloco do AGENTS.md: lista as regras, o resto e diz se algo é obrigatório", () => {
  const m = mergeOutput({ default: "en", rules: [rule("docs/**", "pt-BR"), rule("src/**", "en", true)] });
  const block = renderAgentsBlock(m);
  assert.match(block, /^## Idioma dos textos\n/);
  assert.match(block, /- `docs\/\*\*`: português \(pt-BR\) — preferência\./);
  assert.match(block, /- `src\/\*\*`: inglês \(en\) — obrigatório/);
  assert.match(block, /- Todo o resto do repositório: inglês \(en\)\./);
  assert.doesNotMatch(block, /Nenhuma regra é obrigatória/);
  assert.match(renderAgentsBlock(mergeOutput("en")), /Nenhuma regra é obrigatória/);
  assert.equal(renderAgentsBlock(mergeOutput(undefined)), "", "nada configurado, nada a escrever");
});

function repo(t) {
  const dir = mkdtempSync(join(tmpdir(), "langcoach-rules-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("sync-agents: cria, é idempotente, substitui só o bloco e tem modo só-plano", (t) => {
  const dir = repo(t);
  const m = mergeOutput({ default: "en", rules: [rule("docs/**", "pt-BR")] });

  const plan = syncAgents({ repo: dir, merged: m });
  assert.equal(plan.changed, true);
  assert.equal(plan.written, false, "sem apply nada é gravado");
  assert.match(plan.plan.join("\n"), /\[1\/2\].*será criado/);

  syncAgents({ repo: dir, merged: m, apply: true });
  const first = syncAgents({ repo: dir, merged: m });
  assert.equal(first.changed, false, "segunda vez já está em dia");

  writeFileSync(join(dir, "AGENTS.md"), `# Guias\n\nTexto do mantenedor.\n\n${AGENTS_BEGIN}\nvelho\n${AGENTS_END}\n`);
  syncAgents({ repo: dir, merged: mergeOutput({ default: "en", rules: [rule("docs/**", "de", true)] }), apply: true });
  const text = readAgents(dir);
  assert.match(text, /^# Guias\n\nTexto do mantenedor\.\n\n/, "conteúdo alheio intacto");
  assert.match(text, /alemão \(de\)/);
  assert.doesNotMatch(text, /velho/);

  writeFileSync(join(dir, "AGENTS.md"), `# Sem bloco\n`);
  syncAgents({ repo: dir, merged: m, apply: true });
  assert.match(readAgents(dir), /# Sem bloco\n\n<!-- langcoach:begin/);
});

test("sync-agents: regras zeradas removem o bloco e não apagam o resto", (t) => {
  const dir = repo(t);
  syncAgents({ repo: dir, merged: mergeOutput("en"), apply: true });
  syncAgents({ repo: dir, merged: mergeOutput(undefined), apply: true });
  const text = readAgents(dir);
  assert.doesNotMatch(text, /langcoach:(begin|end)/);
  assert.equal(text.trim(), "", "arquivo só tinha o bloco");
});

const readAgents = (dir) => readFileSync(join(dir, "AGENTS.md"), "utf8");
