# langcoach

A passive language coach for people who work with coding agents. You keep
writing prompts, commits and docs in whatever languages you mix, and langcoach
checks that text with deterministic rules on your machine and shows a few
short corrections.

No LLM in the hook path. No tokens from the main model. Nothing leaves the
machine.

## Install

You need:

- **Node >= 20.3** and **pnpm**
- **Docker** (LanguageTool runs in a container)
- **ZCode**, if you want the plugin

There is no `pnpm install` at the project root: it has no npm dependencies.
Only the panel front end (`web/`) has dependencies, and step 3 installs them.

```bash
# 1. clone the repo
git clone <repo-url> langcoach
cd langcoach

# 2. LanguageTool on 127.0.0.1:8010
pnpm lt:up            # first run pulls the image (~434 MB); the container uses ~1.2 GB of RAM
pnpm lt:status        # must say the server is up

# 3. panel: installs the front end dependencies and builds it
pnpm build:web

# 4. end-to-end check against the real LanguageTool
pnpm test             # unit tests, no network
pnpm selftest         # the real pipeline: 10 known cases
```

If `pnpm selftest` passes, the base is installed. What follows is optional:

```bash
# 5. local panel (Inbox · Settings · Progress)
pnpm panel            # http://127.0.0.1:8766 — Ctrl+C stops it

# 6. commit hook in a repo (any harness; it is a git hook)
node plugins/langcoach/bin/langcoach.mjs install --repo ~/projects/my-app --check
node plugins/langcoach/bin/langcoach.mjs install --repo ~/projects/my-app
```

The **ZCode plugin** is installed from the UI. The steps are in the full
README, section "ZCode plugin".

### Where things live

| What | Where |
|---|---|
| The project | `langcoach/` |
| The installable plugin | `langcoach/plugins/langcoach` (self-contained) |
| The panel | `langcoach/web` (source) and `langcoach/plugins/langcoach/web-dist` (build) |
| Your settings | `~/.config/langcoach/config.json` |
| Rules for one repo | `<repo>/.langcoach.json` |
| Log and inbox answers | `~/.local/share/langcoach/` |

## Documentation

| Path | Language | Contents |
|---|---|---|
| [`docs/en/`](docs/en/) | English | Full README, panel API contract |
| [`docs/pt/`](docs/pt/) | Portuguese (pt-BR) | README completo, contrato da API do painel |

Start with the full README: [English](docs/en/README.md) ·
[Português](docs/pt/README.md).
