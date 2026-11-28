// selftest.mjs — roda o pipeline DE VERDADE contra o LanguageTool local, com
// frases de mistura e de erro conhecidos. É a verificação ponta a ponta: os
// testes unitários (test/) não tocam rede; este toca.
//
// Exit: 0 tudo certo · 1 alguma expectativa falhou · 2 LanguageTool fora do ar.

import { coach } from "./coach.mjs";
import { loadConfig } from "./config.mjs";
import { LanguageTool, LTUnreachable } from "./languagetool.mjs";

const CASES = [
  {
    name: "erro de ortografia real (da conversa que originou o projeto)",
    text: "rigtht, small models can help me",
    lang: "en",
    expect: [["rigtht", "right"]],
  },
  {
    name: "o LT sugere errado e o ranqueador corrige",
    text: "acctuly i use small models for that",
    lang: "en",
    expect: [["acctuly", "actually"]],
  },
  {
    name: "gramática: a/an",
    text: "I need a option to practice more",
    lang: "en",
    expect: [["a", "an"]],
  },
  {
    name: "gramática: concordância",
    text: "my plans is finishing tomorrow morning",
    lang: "en",
    expect: [["is", "are"]],
  },
  {
    name: "português não é conferido com regra de inglês",
    text: "assim está bom, não precisamo deixar o tunnel como servidor",
    lang: "pt",
    expect: [],
  },
  {
    name: "mistura pt + en na mesma mensagem: só o inglês é conferido",
    text: "Vou ficar com o meu plano atual. the jobs can be submmited for review",
    lang: "en",
    expect: [["submmited", "submitted"]],
  },
  {
    name: "palavra portuguesa no meio de frase em inglês não é erro (troca de código)",
    text: "fix: corrige the login flow before the release",
    lang: "en",
    expect: [],
  },
  {
    name: "termo técnico não vira falso positivo",
    text: "we need to check the cron configuration again",
    lang: "en",
    expect: [],
  },
  {
    name: "nome próprio no meio da frase não vira sugestão",
    text: "i use GLM models on Zcode today",
    lang: "en",
    expect: [],
  },
  {
    name: "código e caminho não são checados",
    text: "run `pnpm cli get src/index.ts` now please",
    lang: "en",
    expect: [],
  },
];

const firstCandidate = (s) => s.candidates[0] ?? s.to;

/**
 * @param {{ cwd?: string, env?: object, log?: (line: string) => void }} [io]
 * @returns {Promise<number>} exit code
 */
export async function selftest({ cwd = process.cwd(), env = process.env, log = console.log } = {}) {
  const { config } = loadConfig({ cwd, env });
  const lt = new LanguageTool({ url: config.lt.url, timeoutMs: config.budgetMs });
  let failures = 0;
  let slowest = 0;

  for (const c of CASES) {
    let res;
    try {
      res = await coach({ text: c.text, source: "selftest", config, lt });
    } catch (err) {
      if (err instanceof LTUnreachable) {
        log(`✘ ${err.message} — rode \`pnpm lt:up\` na pasta do langcoach`);
        return 2;
      }
      throw err;
    }
    slowest = Math.max(slowest, res.ms);

    const shown = res.suggestions.map((s) => `${s.from} → ${firstCandidate(s)}`);
    const problems = [];
    for (const [from, to] of c.expect) {
      const hit = res.suggestions.find((s) => s.from.toLowerCase() === from.toLowerCase());
      if (!hit) problems.push(`faltou "${from} → ${to}"`);
      else if (firstCandidate(hit)?.toLowerCase() !== to.toLowerCase())
        problems.push(`"${from}": veio "${firstCandidate(hit)}", esperado "${to}"`);
    }
    if (!c.expect.length && shown.length) problems.push(`não deveria sugerir nada, sugeriu ${shown.join("; ")}`);
    if (!res.langs[c.lang]) problems.push(`idioma ${c.lang} não detectado (langs: ${JSON.stringify(res.langs)})`);

    failures += problems.length;
    log(
      `${problems.length ? "✘" : "✔"} ${c.name.padEnd(62)} ${String(res.ms).padStart(4)}ms  ${JSON.stringify(res.langs)}  ${shown.join("  ·  ") || "—"}`,
    );
    for (const p of problems) log(`     ${p}`);
  }

  log(
    `\n${failures ? `✘ ${failures} expectativa(s) falharam` : `✔ ${CASES.length} casos ok`} · mais lento ${slowest}ms · LanguageTool ${config.lt.url}`,
  );
  return failures ? 1 : 0;
}
