// notify.mjs — notificação de desktop (notify-send; KDE/GNOME/etc.).
//
// É o canal de feedback sem gastar token: o hook do ZCode não tem como mostrar
// texto à pessoa sem mandar para o modelo (ver hooks.mjs). Best-effort: se não
// houver notify-send ou ele falhar, o log continua sendo a fonte da verdade.

import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { join } from "node:path";

function findNotifySend(env) {
  for (const dir of (env.PATH ?? "").split(":")) {
    const candidate = join(dir, "notify-send");
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // não está nesse diretório do PATH
    }
  }
  return null;
}

/**
 * @param {{ summary: string, body?: string, timeoutMs?: number, env?: object }} opts
 * @returns {boolean} true se o processo foi disparado
 */
export function notify({ summary, body = "", timeoutMs = 10000, env = process.env }) {
  if (env.LANGCOACH_NOTIFY === "off") return false;
  const bin = findNotifySend(env);
  if (!bin) return false;
  const args = ["-a", "langcoach", "-u", "normal", "-t", String(timeoutMs), summary];
  if (body) args.push(body);
  // sem herdar stdio e sem esperar: o hook não pode depender do daemon de notificação
  const child = spawn(bin, args, { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
  return true;
}
