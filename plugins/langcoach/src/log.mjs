// log.mjs — o log de eventos (JSONL em $XDG_DATA_HOME/langcoach/log.jsonl).
// É a fonte da verdade: notificação é best-effort, o log nunca é.
// Cada linha é um evento; a última linha pode estar cortada se o processo
// morrer no meio do append — ler ignora o que não é JSON.

import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { dataDir } from "./config.mjs";

export function logPath(env = process.env) {
  return join(dataDir(env), "log.jsonl");
}

export function appendEvent(event, env = process.env) {
  const path = logPath(env);
  mkdirSync(dataDir(env), { recursive: true });
  appendFileSync(path, `${JSON.stringify({ ts: new Date().toISOString(), ...event })}\n`);
}

export function parseEvents(text) {
  const events = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      // linha cortada (crash no meio do append) é ignorada
    }
  }
  return events;
}

/**
 * Eventos desde `since` (epoch ms). Com `tailBytes`, lê só o final do arquivo
 * — o que basta para limite de taxa e não cresce com o histórico.
 */
export function readEvents({ since = 0, env = process.env, tailBytes = 0 } = {}) {
  const path = logPath(env);
  if (!existsSync(path)) return [];
  const size = statSync(path).size;
  let text;
  if (tailBytes && size > tailBytes) {
    const fd = openSync(path, "r");
    try {
      const buf = Buffer.alloc(tailBytes);
      const n = readSync(fd, buf, 0, tailBytes, size - tailBytes);
      text = buf.subarray(0, n).toString("utf8");
    } finally {
      closeSync(fd);
    }
    const firstNewline = text.indexOf("\n"); // a primeira linha é parcial
    text = firstNewline >= 0 ? text.slice(firstNewline + 1) : "";
  } else {
    text = readFileSync(path, "utf8");
  }
  return parseEvents(text).filter((e) => Date.parse(e.ts) >= since);
}
