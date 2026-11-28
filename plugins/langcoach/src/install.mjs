// install.mjs — instala o hook commit-msg do git num repo.
//
// Idempotente e sem sobrescrever nada alheio: já existe hook commit-msg que
// não é o nosso → recusa (exit 4) e diz como chamar o langcoach à mão.
// `--check` só mostra o plano numerado e nada escreve.

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MARKER = "# langcoach: gerado por `langcoach install`";
const CLI = fileURLToPath(new URL("../bin/langcoach.mjs", import.meta.url));

export const EXIT = Object.freeze({ OK: 0, PREREQ: 4 });

function gitHooksDir(repo) {
  // --git-path resolve também worktree e submódulo, onde .git é um arquivo
  const out = execFileSync("git", ["rev-parse", "--git-path", "hooks"], {
    cwd: repo,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return resolve(repo, out.trim());
}

function render() {
  return `#!/bin/sh
${MARKER}
# Reescreva a mensagem em vez de deixar o agente corrigir por você.
exec node "${CLI}" hook commit --file "$1"
`;
}

/**
 * @param {{ repo: string, check?: boolean }} opts
 * @param {(line: string) => void} say
 * @returns {number} exit code
 */
export function installGitHook({ repo, check = false }, say) {
  if (!existsSync(join(repo, ".git"))) {
    say(`✘ ${repo} não é um repositório git (sem .git)`);
    return EXIT.PREREQ;
  }
  let hooksDir;
  try {
    hooksDir = gitHooksDir(repo);
  } catch (err) {
    say(`✘ git não disponível para resolver o diretório de hooks: ${err.message}`);
    return EXIT.PREREQ;
  }
  const target = join(hooksDir, "commit-msg");

  say("PLANO");
  say(`  [1/3] hook commit-msg em ${target}`);
  if (existsSync(target)) {
    const current = readFileSync(target, "utf8");
    if (current.includes(MARKER)) {
      say("  [2/3] hook do langcoach já instalado — será reescrito com a versão atual");
    } else {
      say("  [2/3] ✘ já existe um hook commit-msg de outro programa: não sobrescrevo.");
      say(`        Para integrar, adicione ao seu hook:  node "${CLI}" hook commit --file "$1"`);
      return EXIT.PREREQ;
    }
  } else {
    say("  [2/3] nenhum hook commit-msg anterior");
  }
  say('  [3/3] modo de commit efetivo vem do .langcoach.json do repo (default: warn)');
  if (check) {
    say("\n(--check: nada foi escrito)");
    return EXIT.OK;
  }

  if (!existsSync(hooksDir)) mkdirSync(hooksDir, { recursive: true });
  writeFileSync(target, render());
  chmodSync(target, 0o755);
  say(`\n✔ hook instalado em ${target}`);
  say("  teste: git commit com uma mensagem sua em inglês com um erro — ele aponta (warn) ou rejeita (strict).");
  return EXIT.OK;
}
