// feedback.mjs — a resposta da pessoa a uma sugestão. O log de eventos é só
// acréscimo (o hook nunca reescreve histórico), então a resposta vive em outro
// arquivo, também só-acréscimo, e o inbox é a junção dos dois.
//
// Vereditos:
//   accepted  a correção estava certa (com `correction` opcional se a pessoa
//             ajustou a grafia → vai para `corrections` do config global)
//   rejected  o que a pessoa escreveu estava certo
//   ignored   é termo dela (→ vai para `ignore` do config global)
//
// Esse histórico é o gabarito real da pessoa: é com ele que o modo eco
// (LLM pequeno) vai ser medido antes de ser ligado.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "./config.mjs";
import { parseEvents } from "./log.mjs";

export const VERDICTS = Object.freeze(["accepted", "rejected", "ignored"]);

export function feedbackPath(env = process.env) {
  return join(dataDir(env), "feedback.jsonl");
}

export function appendFeedback(entry, env = process.env) {
  const path = feedbackPath(env);
  mkdirSync(dataDir(env), { recursive: true });
  appendFileSync(path, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`);
}

/** id da sugestão dentro do evento → veredito mais recente. */
export function readFeedback(env = process.env) {
  const path = feedbackPath(env);
  if (!existsSync(path)) return new Map();
  const byId = new Map();
  for (const f of parseEvents(readFileSync(path, "utf8"))) {
    if (f.id && VERDICTS.includes(f.verdict)) byId.set(f.id, f);
  }
  return byId;
}

/** Itens do inbox: uma linha por sugestão dada, com a resposta da pessoa. */
export function inbox(events, feedback) {
  const items = [];
  for (const e of events) {
    (e.suggestions ?? []).forEach((s, i) => {
      const id = `${e.ts}#${i}`;
      items.push({
        id,
        ts: e.ts,
        kind: e.kind,
        project: e.project ?? null,
        lang: s.lang,
        from: s.from,
        to: s.to,
        candidates: s.candidates,
        original: s.original,
        message: s.message,
        issueType: s.issueType,
        before: s.before,
        feedback: feedback.get(id)?.verdict ?? null,
      });
    });
  }
  return items.reverse(); // mais recente primeiro
}
