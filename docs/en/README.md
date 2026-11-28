# langcoach

A **passive** language coach for people who work with coding agents. You keep
writing prompts, commits and descriptions as you always have, in whatever mix
of languages — and langcoach checks that text with deterministic rules, on your
machine, and shows you one to three short corrections.

**No LLM in the path. No tokens from the main model. Nothing leaves the machine.**

> On the 11 English sentences of a real work conversation (29 errors marked
> by hand): 15 suggestions, 15 right, none wrong. It doesn't catch everything —
> see [What it catches and what it doesn't](#what-it-catches-and-what-it-doesnt).

## Why

Whoever wants to practice English at work already produces enough material:
prompts, commit messages, PR descriptions. What's missing is *feedback* on it,
without stopping what you're doing or paying for it. The idea came from a
conversation about training a language in the agent workflow; the design rules:

- **Never rewrites for you.** You see the correction and rewrite — that's where
  you learn.
- **Only the target language is checked.** The rest is counted, not corrected.
- **Cap on suggestions.** Too much noise and the coach gets switched off.
- **Deterministic first.** Local rules; a small LLM only later, and only for
  what rules can't solve.

## How it works

```
  you write ──► harness ──► langcoach ──► LanguageTool (docker, loopback)
                  │            │
                  │            ├─► desktop notification   (what you see)
                  │            └─► log.jsonl              (source of truth)
                  │                                 │
                  └── the agent never knows          └─► `langcoach review`
                                                                and exercises
```

1. **Separates prose from non-prose.** Code, paths, URLs, flags, identifiers,
   pasted logs and shell lines are left out. Each technical token becomes a
   neutral *placeholder* in the sentence's language ("thing"/"coisa"), so the
   grammar rule doesn't see a hole in the middle of the sentence.
2. **Decides the language per sentence.** A local guess (top of the frequency
   lists) skips LanguageTool for sentences clearly written in another language.
   A sentence in the target language, or ambiguous, goes to the LT detector.
3. **Checks with rules.** Only the spelling, typing, grammar and punctuation
   categories; `style` and `redundancy` are left out.
4. **Filters what would be noise.** Technical term (built-in glossary), acronym,
   proper name in the middle of the sentence, code switch, case-only change, and
   any suggestion that touches a placeholder.
5. **Reranks spelling candidates.** The LT corrector proposes by edit distance
   and puts rare words first ("acctuly → Acutely"). langcoach scores by
   distance × frequency: "acctuly → actually".

## What it catches and what it doesn't

Measured in this repository, against the local LanguageTool 6.8.

**Catches well** — spelling, a/an, agreement, verb form, "no" for "know":

| you wrote | langcoach |
|---|---|
| `rigtht, small models can help me` | rigtht → **right** · might · night |
| `acctuly i use GLM models on Zcode` | acctuly → **actually** · acutely · account |
| `my plans is finishing` | my plans is → my plans **are** |
| `I need a option to practice more` | I need a → I need **an** |
| `submmited for review` | submmited → **submitted** · summited · summit |

On the candidate ranker (38 real, classic errors): the right word appears among
the top three in 38 and first in 34.

**Doesn't catch** — and it's good to know before trusting it:

- **Word order**: "how i can practice".
- **Real word in place of another**: "worlds" for "words", "its" for "it's",
  "off" for "of". Confusable pairs depend on the LT's optional n-grams
  (~8 GB for English), which are not installed.
- **False friend**: "expansive" for "expensive", "resumes" for "summaries".
- **Sentences that need context**: "in some my hardware", "can be help me".

These are the use case for *echo* mode (a small local LLM reranking the LT's
candidates) — on the [roadmap](#roadmap), not implemented yet.

## Installation

What you need beforehand:

- **Node ≥ 20.3** and **pnpm**
- **Docker** (LanguageTool runs in a container)
- **ZCode**, if you want the plugin

The project has no npm dependencies at the root: there is no `pnpm install` at
that level. Only the panel front end (`web/`) has dependencies, installed in step 3.

### Step by step

```bash
# 1. clone the repo (here, in the workspace, it lives at projetos/langcoach)
git clone <url-do-repo> langcoach
cd langcoach

# 2. LanguageTool locally, on 127.0.0.1:8010
pnpm lt:up            # first run downloads the image (~434 MB); the container uses ~1,2 GB of RAM
pnpm lt:status        # it must say "no ar · LanguageTool 6.8"

# 3. panel: installs the front-end dependencies and builds it
pnpm build:web

# 4. end-to-end check, against the real LanguageTool
pnpm test             # unit tests, no network
pnpm selftest         # the real pipeline: 10 known cases
```

If `pnpm selftest` passes, the base is installed. What comes next is optional
and depends on what you want to use:

```bash
# 5. local panel (Inbox · Configuração · Progresso)
pnpm panel            # http://127.0.0.1:8766 — Ctrl+C stops it

# 6. commit hook in a repo (any harness; it belongs to git)
node plugins/langcoach/bin/langcoach.mjs install --repo ~/programing/projetos/unidocs --check
node plugins/langcoach/bin/langcoach.mjs install --repo ~/programing/projetos/unidocs
```

The **ZCode plugin** is the step that sits between the two: [below](#zcode-plugin).

### Where things live

| What | Where |
|---|---|
| The project | `projetos/langcoach` |
| The installable plugin | `langcoach/plugins/langcoach` (self-contained) |
| The panel | `langcoach/web` (source) and `langcoach/plugins/langcoach/web-dist` (build) |
| Your configuration | `~/.config/langcoach/config.json` |
| Rules for a repo | `<repo>/.langcoach.json` |
| Log and inbox responses | `~/.local/share/langcoach/` |

### After updating the code

The panel and the plugin are copies of the code: they don't reload on their own.

```bash
git pull
pnpm build:web        # if web/ changed
```

Then, in ZCode: refresh the `dev-langcoach-57607a85` marketplace and click
**Update** on the plugin.

### Uninstall

```bash
pnpm lt:down                       # stops and removes the LanguageTool container
docker rmi erikvl87/languagetool:6.8-dockerupdate-1   # frees up the ~434 MB image
```

The plugin is removed in **Settings → Plugins**. Your settings stay in
`~/.config/langcoach/` and `~/.local/share/langcoach/` — delete by hand if you want.

### ZCode plugin

The plugin is the thin shell: three hooks that call this same CLI.

1. **Plugin Marketplace → Add → Add Plugin Marketplace** and paste:
   `<repo-dir>/plugins` (the clone of this repo)
2. In **Personal → dev-langcoach-57607a85 → langcoach → Install**
   (`langcoach@dev-langcoach-57607a85`; the version shown is the one in `plugins/marketplace.json`).
3. After changing the code: bump the version in
   `plugins/langcoach/.zcode-plugin/plugin.json` and in `plugins/marketplace.json`,
   refresh the marketplace and click **Update** on the plugin — the installed
   plugin is a copy, it isn't reloaded on its own.

After installing, write a prompt in English with an error in it: the suggestion
shows up in the panel's inbox (and in a notification, if `notify` is on).

### Panel

```bash
pnpm build:web   # once, and after changing something in web/
pnpm panel       # http://127.0.0.1:8766
```

Three tabs: **Inbox** (the suggestions given, with the "estava certo", "é termo
meu" and "corrigir" buttons), **Configuração** (global config and, per
registered directory, the output language rules by path) and **Progresso** (the
review). Loopback only; writes need `Content-Type: application/json`; no CORS.

### Commit hook

Works in any harness, because it belongs to git:

```bash
node plugins/langcoach/bin/langcoach.mjs install --repo ~/programing/projetos/unidocs --check   # plan only
node plugins/langcoach/bin/langcoach.mjs install --repo ~/programing/projetos/unidocs           # installs
```

Idempotent, and it never overwrites another program's `commit-msg` hook. In a
worktree, the hook goes to the main repo's hooks directory. The mode comes from
`strict` (rejects the message — you rewrite it).

## Usage

| Command | What it does |
|---|---|
| `check [texto] [--stdin] [--json]` | checks a text and prints the suggestions |
| `hook prompt\|stop\|start\|commit` | hook entry point (stdin JSON; commit uses `--file`) |
| `review [--days N] [--json]` | how much you wrote in each language and the recurring errors |
| `ignore <palavra>...` | adds to the personal dictionary |
| `rules test <caminho> [--repo <dir>]` | which output language rule applies to a path; points out conflicts |
| `sync-agents [--repo <dir>] [--check]` | writes the rules into a block of the repo's `AGENTS.md` |
| `install [--repo <dir>] [--check]` | installs the commit hook |
| `panel` | starts the local panel |
| `status` | LanguageTool, effective config, log |
| `selftest` | end-to-end pipeline against the real LT |

Exit codes: `0` ok · `1` invalid usage · `2` LanguageTool down · `3` commit
rejected (`strict`) · `4` missing prerequisite.

Variables: `LANGCOACH=off` (kill-switch) · `LANGCOACH_NOTIFY=off` ·
`LANGCOACH_LT_URL` · `LANGCOACH_BUDGET_MS` · `LANGCOACH_DATA_DIR`.

### Weekly review

`langcoach review` shows the overview and the recurring errors from the log.
With the plugin installed, ask the agent "revisa meu inglês da semana": the
`langcoach-review` skill reads that report and builds exercises from your actual
errors. It's the only point that spends main-model tokens — and only when you
ask.

## Configuration

Defaults ← `~/.config/langcoach/config.json` (you) ← `<repo>/.langcoach.json`
(repo) ← environment variable. Lists replace; objects merge by key.

```json
{
  "targets": ["en"],
  "limits": { "perPrompt": 3, "perHour": 12, "minWords": 3, "maxChars": 1500, "minConfidence": 0.5 },
  "issueTypes": ["misspelling", "typing", "typographical", "grammar", "punctuation"],
  "disabledRules": ["UPPERCASE_SENTENCE_START", "PUNCTUATION_PARAGRAPH_END", "I_LOWERCASE"],
  "ignore": [],
  "corrections": { "acctuly": "actually" },
  "notify": true,
  "commits": "warn",
  "repos": ["/home/voce/projetos/app"],
  "output": {
    "default": "en",
    "enforceReply": true,
    "rules": [
      { "path": "docs/**/*.md", "language": "pt-BR", "enforce": true },
      { "path": "locales/**", "language": "pt-BR" }
    ]
  },
  "budgetMs": 2500
}
```

| Key | What it's for |
|---|---|
| `targets` | the languages **you** are training. Only they are checked |
| `limits.perPrompt` | suggestions shown per text (the log keeps them all) |
| `limits.perHour` | cap on notifications per hour |
| `limits.minWords` | a sentence with fewer words than this isn't even detected |
| `disabledRules` | LT rules switched off. The default drops the case rules: chat prompts are casual writing |
| `ignore` | terms the LT doesn't know and you use (`langcoach ignore Qwen`) |
| `corrections` | a correction confirmed by you; beats the ranker |
| `commits` | `off` · `warn` · `strict` in the commit hook |
| `repos` | directories registered in the panel (global only) |
| `output` | agent output language: a string (`"en"` = default only) or `{ default, enforceReply, rules }`. See below |
| `output.enforceReply` | `true` (default) = a conversation reply outside the `default` is sent back for the agent to redo |

### Agent output language, by path

**ZCode already has a native global reply language**: **Settings → Behavior
and tools → Reply language**. It isn't in the docs; it's in the bundle
(`zcode.cjs`) and it means "follow the conversation" as long as you don't touch
it.

What the native one can't do is **per path inside a repo**. For that there are
file-based rules, at two levels (the repo shadows the global one):

```json
{ "path": "docs/**/*.md", "language": "pt-BR", "enforce": true }
```

- `path`: relative to the repo root, as a glob (`*` within a segment, `**`
  across directories). A leading `/`, `..` and absolute paths are rejected.
- Among the rules that match, the most specific wins (literal > wildcard > `**`;
  deeper > shallower). **An exact tie with different consequences is a
  conflict**: `langcoach rules test` and the configuration screen point it out,
  nothing is resolved silently.
- Rules are **not** sent to the model on every prompt. They go into a generated
  block in the repo's `AGENTS.md`, between markers (`langcoach sync-agents`, or
  the button on the screen, which shows the plan first): it gets into the cache
  and costs a few tokens per session. A conflict with the native Reply language
  is on you: use one or the other.

`enforce` is where the language is **enforced**, not just requested:

| | `enforce: false` (default) | `enforce: true` |
|---|---|---|
| The agent writes text in another language at the path | nothing happens | the hook checks what was written |
| End of turn | — | sends it back for the agent to redo, **once** |
| Token cost | zero | one continuation per error |

The check looks at the prose of what was written (fenced code doesn't count) and
requires at least 60 characters; a file that is almost only code isn't evaluated.
Without `enforce` on any rule, no tokens are spent on this.

**The conversation reply** has its own guarantee, `enforceReply` (on by default
when there is a `default`): if the agent replies in another language — even if
you wrote in Portuguese —, the reply is sent back for it to redo, once per turn.
Without it the `default` was just a line in the `AGENTS.md`, which the model
ignores when you write in another language. With `enforceReply: false` the
language becomes a preference and the diverging output is only recorded in the
log. It also applies to ZCode's native Reply language.

## How the harness fits in

### ZCode

Seven hook events: `SessionStart`, `UserPromptSubmit`, `PreToolUse`,
`PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `Stop`; three are used:

| Hook | Receives | Does |
|---|---|---|
| `UserPromptSubmit` | `prompt` | checks, logs, notifies |
| `PostToolUse` (Write, Edit, ApplyPatch) | the file and the text written | checks the language against the rules with `enforce` |
| `Stop` | `last_assistant_message` | sends back to the agent what came out in the wrong language; checks the reply's language against the default |

**What a ZCode hook can output**: only inject `additionalContext` into the model
(becomes tokens) or block. There is no message to the user without going through
the model. That's why the feedback goes to the panel's inbox and the desktop
notification, and the prompt hook prints **nothing** to stdout — text there would
be parsed as JSON or injected into the context.

Input payload (compatible with Claude Code's; checked in the bundle and in a
captured payload): `hook_event_name`, `session_id`, `cwd`/`project_dir`,
`prompt`, `tool_name`/`tool_input`, `last_assistant_message`, `stop_hook_active`.

### Antigravity

Not adapted yet. According to the official docs (`antigravity.google/docs/hooks`
and `/plugins` — not tested here): there are `PreInvocation` hooks (receives
`lastUserInput`, can inject `systemMessage`), `Stop` and `SessionStart`; plugins
in `~/.gemini/config/plugins/<name>/`; rules with `trigger: glob`. The CLI is the
same — their `hooks.json` still has to be written. Two differences that change
the design: rules are **not** read from subfolders, and there is no documented
reply-language setting (langcoach's per-repo `output` covers that case).

### git

`langcoach install` is harness-independent.

## Cost and privacy

| | measured on this machine |
|---|---|
| LanguageTool, English sentence | ~43 ms |
| LanguageTool, Portuguese / German sentence | ~350 ms / ~560 ms (fixed cost of the language; a bigger heap doesn't change it) |
| Container RAM (`Java_Xmx=1g`) | 1,1–1,3 GiB |
| Prompt hook, whole process | 62 ms (Portuguese only) · 170–240 ms (with English) |
| Spelling ranker | ~78 ms on the 1st call (loads the list), 1–11 ms after that |

The hook runs inline and delays the prompt; that's why sentences in another
language don't even go to the LT, and there is a 2,5 s budget with fail-open. If
the LT is down, the hook blocks nothing and warns (once every 6 h).

Everything stays local: the text goes only to `127.0.0.1:8010`; the log lives in
`~/.local/share/langcoach/log.jsonl` and stores the sentences with suggestions,
not the whole prompt.

## Known limitations

- A capitalized word in the middle of a sentence is treated as a proper name:
  "Qwen → Owen" doesn't show up, but neither does "Quartely".
- A technical term outside the glossary becomes a false positive until you add
  it (`langcoach ignore`). The built-in glossary covers 279 terms — the ones the
  LT flagged, out of 463 tested.
- In `warn` mode, the commit hook's warning only shows up in the terminal; in a
  graphical git client it's invisible — there, use `strict`.
- The desktop notification was triggered with the KDE service running, but I
  haven't visually confirmed how it appears.
- There are frequency lists only for `en` and `pt`. Another target language
  needs a list (`scripts/build-freq-list.py <language>`) for the ranker and the
  local guess to work; without it, only the LT detector decides.
- A sentence that mixes two languages **without** punctuation in between is
  detected by the dominant language and the stretch in the other language isn't
  checked.
- The reply language check (`Stop`) ignores replies with fewer than 60
  characters of prose — a reply that is almost only code isn't evaluated.

## Roadmap

- [x] Deterministic: local LT, prompt hook, commit hook, review
- [x] Local panel: inbox with the person's response, configuration, language
      rules by path with enforcement (`enforce`), progress
- [ ] **echo** — a small local LLM choosing among the LT's candidates for the
      errors that rules don't catch. Measure before turning it on: I haven't
      found a public evaluation of ≤ 14B models on grammar correction; the
      answer key has to be yours.
- [ ] **boost** — batch jobs on Colab (`colab run --gpu T4`; official CLI,
      Apache-2.0), with a privacy filter before sending and a cap on
      `colab usage`. The Colab FAQ forbids "web service offerings" and
      "connecting to remote proxies"; a one-off job is the use the CLI sets out
      to serve, but there is no specific term for use by agents — confirm
      before automating in a loop.
- [ ] Antigravity adapter (`hooks.json` with `PreInvocation`)
- [ ] Colab jobs screen (depends on boost mode)

## Data and licenses

- **LanguageTool**: LGPL-2.1. Image `erikvl87/languagetool` — one of the three
  community images listed in the project's README; there is no official
  `languagetool/languagetool` image. It embeds the fastText `lid.176` detector
  (CC BY-SA 3.0), which langcoach uses only indirectly, via the API.
- **Frequency lists** (`plugins/langcoach/data/*-freq.txt`): top 50,000 words
  from [wordfreq](https://github.com/rspeer/wordfreq) (Apache-2.0), extracted
  with `uv run --with wordfreq scripts/build-freq-list.py <idioma> 50000`.
- **Glossary** (`glossary-en.txt`): the terms from `scripts/dev-terms.txt`
  (463, development vocabulary) that the LT flagged as spelling errors — 279.
  Regenerable: `node scripts/build-glossary.mjs en [--check]` with the LT up.

## Development

```
plugins/langcoach/        ← the installable plugin is self-contained
├── .zcode-plugin/plugin.json
├── hooks/hooks.json       UserPromptSubmit · PostToolUse (Write/Edit) · Stop
├── skills/langcoach-review/SKILL.md
├── web-dist/              panel build (generated by `pnpm build:web`)
├── bin/langcoach.mjs      ← CLI entry point
├── src/
│   ├── text.mjs           prose × non-prose, placeholders, offsets
│   ├── lang.mjs           language tags, name resolution
│   ├── data.mjs           frequency lists, glossary, language guess
│   ├── freq.mjs           spelling candidate ranker
│   ├── languagetool.mjs   LT HTTP client
│   ├── coach.mjs          the pipeline
│   ├── rules.mjs          language rules by path + AGENTS.md block
│   ├── hooks.mjs          hook adapters (prompt, write, stop, commit)
│   ├── server.mjs         panel API + static files
│   ├── feedback.mjs       inbox responses
│   ├── config.mjs · log.mjs · notify.mjs · format.mjs · review.mjs
│   ├── install.mjs · selftest.mjs · cli.mjs
│   └── data/              generated lists (don't edit by hand)
web/                       panel front end (Vite + React + Tailwind 4)
docs/pt/api-panel.md          panel API contract (pt-BR)
docs/en/api-panel.md          panel API contract
plugins/marketplace.json   ← local marketplace catalog
test/                      ← node:test, no network (fake LT)
scripts/build-freq-list.py ← generates data/<idioma>-freq.txt (wordfreq)
scripts/build-glossary.mjs ← generates data/glossary-en.txt (probes the LT)
scripts/dev-terms.txt      ← terms probed by the script above
compose.yaml               ← LanguageTool
```

```bash
pnpm test       # unit tests, no network
pnpm selftest   # real pipeline against the LT
pnpm lt:logs
node scripts/build-glossary.mjs en --check   # glossary up to date?
```

See `AGENTS.md` for the contribution rules.
