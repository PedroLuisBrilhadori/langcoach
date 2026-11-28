# API do painel langcoach

Contrato entre o servidor (`plugins/langcoach/src/server.mjs`) e o front
(`web/`). Tudo é JSON, em loopback: `http://127.0.0.1:8766/api/…`.
Erro de validação → `400 { "error": "<mensagem pt-BR>" }`; rota desconhecida → `404`.

## Modelo de configuração

Dois arquivos, mesma forma:

- **global** (você): `~/.config/langcoach/config.json`
- **repo**: `<repo>/.langcoach.json`

O repo sombreia o global. Chaves relevantes para o painel:

```jsonc
{
  "targets": ["en"],                     // idiomas que VOCÊ treina
  "limits": { "perPrompt": 3, "perHour": 12, "minWords": 3 },
  "disabledRules": ["UPPERCASE_SENTENCE_START"],
  "ignore": ["Qwen"],                    // termos seus
  "corrections": { "acctuly": "actually" },
  "notify": true,
  "commits": "warn",                     // off | warn | strict
  "repos": ["/abs/projeto"],             // SÓ no global: diretórios cadastrados
  // idioma de saída do agente. String = só o default; objeto = default + regras por caminho
  "output": {
    "default": "en",                     // tag ("en", "pt-BR") ou nome ("English")
    "enforceReply": true,                // resposta da conversa fora do default é devolvida (default true)
    "rules": [
      { "path": "docs/**", "language": "pt-BR", "enforce": false },
      { "path": "src/**", "language": "en", "enforce": true }
    ]
  }
}
```

`path` é relativo à raiz do repo, em glob (`*` dentro de um segmento, `**`
atravessa diretórios). Sem `/` inicial, sem `..`, sem caminho absoluto.
`enforce: true` = se o agente gravar texto em outro idioma nesse caminho, a
escrita é devolvida para ele refazer.

## Rotas

| Método e rota | Entrada | Saída |
|---|---|---|
| `GET /api/health` | — | `{ ok: true }` |
| `GET /api/languages` | — | `[{ tag, name }]` — idiomas para os selects (do LT; lista padrão se ele estiver fora do ar) |
| `GET /api/status` | — | `{ lt: { url, ok, version }, dataDir, repos: [string], logEvents: number }` |
| `GET /api/config` | — | `{ path, config }` — config global efetiva (arquivo sobre os defaults) |
| `PUT /api/config` | config global completa | `{ path, config }` |
| `GET /api/repos` | — | `[{ path, name, exists, hasConfig, agents: { file, exists, inSync } }]` |
| `GET /api/repo?path=/abs` | — | `{ path, name, config, hasConfig, conflicts: [{ path, rules: [{ path, language, scope }] }], agents: { file, exists, inSync, block } }` |
| `PUT /api/repo?path=/abs` | conteúdo do `.langcoach.json` | igual ao GET |
| `DELETE /api/repo?path=/abs` | — | `{ ok: true }` — tira da lista de diretórios (não apaga arquivo) |
| `POST /api/rules/test` | `{ repo?: "/abs", path: "docs/a.md" }` | `{ resolution: { language, enforce, source, pattern, scope } \| null, conflict: [...] }` |
| `POST /api/agents/sync` | `{ repo: "/abs", apply: boolean }` | `{ changed, file, written, plan: [string] }` — sem `apply` só o plano |
| `GET /api/inbox?limit=50` | — | `[{ id, ts, kind, project, lang, from, to, candidates, original, message, issueType, before, feedback }]` |
| `POST /api/feedback` | `{ id, verdict: "accepted"\|"rejected"\|"ignored", correction?: "palavra" }` | `{ ok: true, item }` |
| `GET /api/review?days=7` | — | resumo do `langcoach review --json` |

Em `resolution`: `source` é `"rule"` ou `"default"`, `scope` é `"repo"` ou
`"global"`, `pattern` é o glob que casou (ou `null` no default). `conflict`
lista as regras empatadas quando o caminho casa com duas de especificidade
igual e consequências diferentes.

`feedback` do item de inbox: `null` (sem resposta) ou `"accepted"` /
`"rejected"` / `"ignored"`.
`"accepted"` + `correction` grava em `corrections`; `"ignored"` grava a
palavra em `ignore` (ambos no config global).

## Telas

1. **Inbox** — sugestões recentes, com aceitar / rejeitou / "é termo meu", e
   campo para digitar a grafia certa ao aceitar com ajuste.
2. **Configuração** — global (idiomas-alvo, limites, notificação, modo de
   commit, listas) e por diretório (regras de idioma de saída por caminho,
   com `enforce`; caixa "testar um caminho"; conflitos destacados; botão que
   sincroniza o bloco no `AGENTS.md`, mostrando o plano antes).
3. **Progresso** — o resumo da revisão (texto escrito por idioma, erros
   recorrentes).
