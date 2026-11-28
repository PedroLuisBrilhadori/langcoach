#!/usr/bin/env node
// scripts/build-glossary.mjs — regenera plugins/langcoach/data/glossary-<idioma>.txt:
// os termos técnicos de scripts/dev-terms.txt que o dicionário do LanguageTool
// marca como erro de ortografia. No coach, termo do glossário não vira sugestão.
//
// Precisa do LanguageTool no ar (pnpm lt:up).
//
// Uso: node scripts/build-glossary.mjs [idioma] [--check]
//   idioma   tag base (en, pt, de...); default en
//   --check  só compara com o arquivo atual; nada é escrito
//
// Exit: 0 ok · 1 glossário desatualizado (--check) · 2 uso inválido · 3 LT fora do ar

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { LanguageTool, LTUnreachable } from "../plugins/langcoach/src/languagetool.mjs";
import { base, ltCode } from "../plugins/langcoach/src/lang.mjs";

const TERMS = fileURLToPath(new URL("./dev-terms.txt", import.meta.url));
const DATA = fileURLToPath(new URL("../plugins/langcoach/data/", import.meta.url));
const LT_URL = process.env.LANGCOACH_LT_URL ?? "http://127.0.0.1:8010";
const CONCURRENCY = 12;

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

async function main(argv) {
  const check = argv.includes("--check");
  const tag = base(argv.find((a) => !a.startsWith("--")) ?? "en") || "en";
  if (tag !== "en") {
    // a frase-porta e a lista de termos estão em inglês
    console.error(`build-glossary: idioma não suportado "${tag}" (só en por enquanto)`);
    return 2;
  }
  const terms = [...new Set(readFileSync(TERMS, "utf8").split("\n").map((t) => t.trim()).filter(Boolean))];
  const lt = new LanguageTool({ url: LT_URL, timeoutMs: 15000 });
  let results;
  try {
    results = await mapLimit(terms, CONCURRENCY, async (term) => {
      const res = await lt.check({ text: `we need to check the ${term} configuration again today.`, language: ltCode(tag) });
      return res.matches.some((m) => m.rule.id.startsWith("MORFOLOGIK_RULE"));
    });
  } catch (err) {
    if (!(err instanceof LTUnreachable)) throw err;
    console.error(`build-glossary: ${err.message} — rode \`pnpm lt:up\``);
    return 3;
  }
  const flagged = terms.filter((_, i) => results[i]).sort();
  const target = `${DATA}glossary-${tag}.txt`;
  const current = (() => {
    try {
      return readFileSync(target, "utf8");
    } catch {
      return null;
    }
  })();
  const next = `${flagged.join("\n")}\n`;

  console.log(`build-glossary: ${terms.length} termos sondados · ${flagged.length} marcados pelo LT · ${target}`);
  if (current === next) {
    console.log("glossário já está atualizado.");
    return 0;
  }
  if (check) {
    const was = current === null ? [] : current.split("\n").filter(Boolean);
    const added = flagged.filter((t) => !was.includes(t));
    const removed = was.filter((t) => !flagged.includes(t));
    console.log(`glossário DESATUALIZADO: +${added.length} (${added.slice(0, 8).join(" ")}${added.length > 8 ? "…" : ""}) · -${removed.length} (${removed.slice(0, 8).join(" ")}${removed.length > 8 ? "…" : ""})`);
    return 1;
  }
  writeFileSync(target, next);
  console.log("glossário regravado.");
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
