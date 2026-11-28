import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { BIN, cleanEnv, runCli, tempDir } from "./helpers.mjs";

const MARKER = "# langcoach: gerado por `langcoach install`";
const FOREIGN = "#!/bin/sh\nexec commitlint --edit \"$1\"\n";
const isExecutable = (file) => (statSync(file).mode & 0o111) !== 0;

function gitRepo(t) {
  const root = tempDir(t);
  const repo = join(root, "repo");
  execFileSync("git", ["init", "-q", repo], { env: cleanEnv(root) });
  return { root, repo, env: cleanEnv(root), hooks: join(repo, ".git", "hooks", "commit-msg") };
}

test("instala o hook commit-msg num repo novo", async (t) => {
  const { repo, env, hooks } = gitRepo(t);
  const r = await runCli(["install", "--repo", repo], { env, cwd: repo });
  assert.equal(r.code, 0);
  assert.match(r.stdout, /PLANO[\s\S]*\[1\/3\][\s\S]*\[2\/3\][\s\S]*\[3\/3\]/, "plano numerado antes de aplicar");
  assert.ok(existsSync(hooks));
  assert.ok(isExecutable(hooks));
  const content = readFileSync(hooks, "utf8");
  assert.ok(content.startsWith("#!/bin/sh\n"));
  assert.ok(content.includes(MARKER));
  assert.ok(content.includes(`node "${BIN}" hook commit --file "$1"`), "caminho absoluto do CLI no momento da instalação");
});

test("--check mostra o plano e não escreve nada", async (t) => {
  const { repo, env, hooks } = gitRepo(t);
  const r = await runCli(["install", "--repo", repo, "--check"], { env, cwd: repo });
  assert.equal(r.code, 0);
  assert.match(r.stdout, /nada foi escrito/);
  assert.equal(existsSync(hooks), false);
});

test("hook commit-msg de outro programa nunca é sobrescrito", async (t) => {
  const { repo, env, hooks } = gitRepo(t);
  writeFileSync(hooks, FOREIGN);
  const r = await runCli(["install", "--repo", repo], { env, cwd: repo });
  assert.equal(r.code, 4, "pré-requisito ausente tem exit code próprio");
  assert.match(r.stdout, /não sobrescrevo/);
  assert.equal(readFileSync(hooks, "utf8"), FOREIGN);
});

test("reinstalar reescreve só o hook do langcoach", async (t) => {
  const { repo, env, hooks } = gitRepo(t);
  assert.equal((await runCli(["install", "--repo", repo], { env, cwd: repo })).code, 0);
  writeFileSync(hooks, `#!/bin/sh\n${MARKER}\n# versão antiga\n`);
  const r = await runCli(["install", "--repo", repo], { env, cwd: repo });
  assert.equal(r.code, 0);
  assert.match(r.stdout, /será reescrito/);
  assert.ok(readFileSync(hooks, "utf8").includes("hook commit --file"));
});

test("fora de um repo git é pré-requisito ausente", async (t) => {
  const root = tempDir(t);
  const r = await runCli(["install", "--repo", root], { env: cleanEnv(root), cwd: root });
  assert.equal(r.code, 4);
  assert.match(r.stdout, /não é um repositório git/);
});

test("em worktree, o hook vai para o diretório de hooks do repo principal", async (t) => {
  const { root, repo, env } = gitRepo(t);
  const g = (args) => execFileSync("git", args, { cwd: repo, env, stdio: "ignore" });
  g(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"]);
  const worktree = join(root, "wt");
  g(["worktree", "add", "-q", "-b", "wt", worktree]);
  const r = await runCli(["install", "--repo", worktree], { env, cwd: worktree });
  assert.equal(r.code, 0);
  assert.ok(existsSync(join(repo, ".git", "hooks", "commit-msg")), "hooks são compartilhados entre worktrees");
  assert.equal(existsSync(join(worktree, ".git", "hooks")), false);
});
