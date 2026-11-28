# langcoach panel API

Contract between the server (`plugins/langcoach/src/server.mjs`) and the front
end (`web/`). Everything is JSON, on loopback: `http://127.0.0.1:8766/api/…`.
Validation error → `400 { "error": "<mensagem pt-BR>" }`; unknown route → `404`.

## Configuration model

Two files, same shape:

- **global** (you): `~/.config/langcoach/config.json`
- **repo**: `<repo>/.langcoach.json`

The repo shadows the global one. Keys relevant to the panel:

```jsonc
{
  "targets": ["en"],                     // languages YOU are training
  "limits": { "perPrompt": 3, "perHour": 12, "minWords": 3 },
  "disabledRules": ["UPPERCASE_SENTENCE_START"],
  "ignore": ["Qwen"],                    // your terms
  "corrections": { "acctuly": "actually" },
  "notify": true,
  "commits": "warn",                     // off | warn | strict
  "repos": ["/abs/projeto"],             // GLOBAL only: registered directories
  // agent output language. String = default only; object = default + rules by path
  "output": {
    "default": "en",                     // tag ("en", "pt-BR") or name ("English")
    "enforceReply": true,                // a conversation reply outside the default is sent back (default true)
    "rules": [
      { "path": "docs/**", "language": "pt-BR", "enforce": false },
      { "path": "src/**", "language": "en", "enforce": true }
    ]
  }
}
```

`path` is relative to the repo root, as a glob (`*` within a segment, `**`
across directories). No leading `/`, no `..`, no absolute path.
`enforce: true` = if the agent writes text in another language at that path, the
write is sent back for it to redo.

## Routes

| Method and route | Input | Output |
|---|---|---|
| `GET /api/health` | — | `{ ok: true }` |
| `GET /api/languages` | — | `[{ tag, name }]` — languages for the selects (from the LT; default list if it's down) |
| `GET /api/status` | — | `{ lt: { url, ok, version }, dataDir, repos: [string], logEvents: number }` |
| `GET /api/config` | — | `{ path, config }` — effective global config (file over the defaults) |
| `PUT /api/config` | full global config | `{ path, config }` |
| `GET /api/repos` | — | `[{ path, name, exists, hasConfig, agents: { file, exists, inSync } }]` |
| `GET /api/repo?path=/abs` | — | `{ path, name, config, hasConfig, conflicts: [{ path, rules: [{ path, language, scope }] }], agents: { file, exists, inSync, block } }` |
| `PUT /api/repo?path=/abs` | contents of `.langcoach.json` | same as the GET |
| `DELETE /api/repo?path=/abs` | — | `{ ok: true }` — removes it from the directory list (doesn't delete the file) |
| `POST /api/rules/test` | `{ repo?: "/abs", path: "docs/a.md" }` | `{ resolution: { language, enforce, source, pattern, scope } \| null, conflict: [...] }` |
| `POST /api/agents/sync` | `{ repo: "/abs", apply: boolean }` | `{ changed, file, written, plan: [string] }` — without `apply`, the plan only |
| `GET /api/inbox?limit=50` | — | `[{ id, ts, kind, project, lang, from, to, candidates, original, message, issueType, before, feedback }]` |
| `POST /api/feedback` | `{ id, verdict: "accepted"\|"rejected"\|"ignored", correction?: "palavra" }` | `{ ok: true, item }` |
| `GET /api/review?days=7` | — | summary of `langcoach review --json` |

In `resolution`: `source` is `"rule"` or `"default"`, `scope` is `"repo"` or
`"global"`, `pattern` is the glob that matched (or `null` in the default).
`conflict` lists the tied rules when the path matches two of equal specificity
with different consequences.

`feedback` on an inbox item: `null` (no response) or `"accepted"` /
`"rejected"` / `"ignored"`.
`"accepted"` + `correction` writes to `corrections`; `"ignored"` writes the
word to `ignore` (both in the global config).

## Screens

1. **Inbox** — recent suggestions, with accept / rejected / "é termo meu", and
   a field to type the correct spelling when accepting with an adjustment.
2. **Configuração** — global (target languages, limits, notification, commit
   mode, lists) and per directory (output language rules by path, with
   `enforce`; a "testar um caminho" box; conflicts highlighted; a button that
   syncs the block in the `AGENTS.md`, showing the plan first).
3. **Progresso** — the review summary (text written by language, recurring
   errors).
