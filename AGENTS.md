# AGENTS.md — langcoach

Guia para agentes trabalhando neste projeto. Contexto do workspace: `../AGENTS.md`.
Regra da raiz que vale aqui: **clone principal na `main`; trabalho em outra
branch vai em worktree** (`../worktrees/langcoach/<branch>/`).

## O que é

Coach de idiomas passivo para quem trabalha com agentes de código. Confere o
texto que a pessoa já escreve (prompts, commits) com **regras determinísticas
locais** (LanguageTool) e mostra poucas correções curtas. Sem LLM no caminho
do hook, sem token do modelo principal, nada sai da máquina.

## Stack e comandos

- JavaScript ESM puro (`.mjs` + JSDoc), Node ≥ 20.3, **zero dependência npm**.
- Testes com `node:test`; CLI sem framework; Python só em script de dados.

```bash
pnpm lt:up        # LanguageTool em 127.0.0.1:8010 (docker compose)
pnpm test         # testes unitários — nunca tocam rede (LT falso em test/helpers.mjs)
pnpm selftest     # pipeline DE VERDADE contra o LT local: 10 casos conhecidos
pnpm lt:status    # LT no ar? config efetiva? log?
pnpm panel        # painel em 127.0.0.1:8766 (precisa de `pnpm build:web` uma vez)
node plugins/langcoach/bin/langcoach.mjs --help
```

Não há `pnpm install` nem build: o plugin instalado é uma cópia do diretório
`plugins/langcoach/`, então ele precisa ser autocontido.

## Layout

```
plugins/langcoach/          ← o plugin (dir = nome do manifest)
├── plugin.json              manifest Antigravity (raiz do plugin)
├── hooks.json               Antigravity: PreInvocation · PostToolUse (write_file|edit_file) · Stop
├── .zcode-plugin/plugin.json
├── hooks/hooks.json         ZCode/Claude: UserPromptSubmit · PostToolUse (Write/Edit) · Stop
├── web-dist/                build do painel (gerado por `pnpm build:web`)
├── skills/langcoach-review/ revisão semanal a partir do log
├── bin/langcoach.mjs        entrada do CLI
├── src/
│   ├── text.mjs             prosa × não-prosa; placeholder; offsets absolutos
│   ├── lang.mjs             tag ↔ código do LT; nome livre → idioma base
│   ├── data.mjs             listas de frequência, glossário, palpite de idioma
│   ├── freq.mjs             ranqueador de candidatos de ortografia
│   ├── languagetool.mjs     cliente HTTP (normaliza a resposta; LTUnreachable)
│   ├── coach.mjs            o pipeline
│   ├── hooks.mjs            adaptadores de hook (prompt, write, stop, commit)
│   ├── rules.mjs           regras de idioma por caminho + bloco do AGENTS.md
│   ├── server.mjs          API do painel (loopback) + estáticos
│   ├── feedback.mjs        respostas do inbox (o gabarito da pessoa)
│   ├── config.mjs           defaults ← usuário ← repo ← env
│   ├── log.mjs · notify.mjs · format.mjs · review.mjs
│   ├── install.mjs          hook commit-msg do git
│   ├── selftest.mjs · cli.mjs
│   └── data/                GERADO — não editar à mão
plugins/marketplace.json     catálogo do mercado local (dev-langcoach-57607a85)
web/                         front do painel (Vite + React + Tailwind 4)
docs/pt/api-panel.md            contrato da API do painel
test/                        node:test
scripts/                     geradores de dados + lista de termos
compose.yaml                 LanguageTool
```

## Regras duras (não negociável)

1. **O hook de prompt nunca bloqueia e nunca imprime no stdout.** O ZCode
   interpreta stdout de hook como JSON e injeta `additionalContext` no modelo
   — qualquer texto ali vira token. Feedback sai por notificação e log. Só
   `stop` (com `enforceOutput`) imprime, e é JSON de schema estrito.
2. **Nada de LLM no caminho do hook.** O modo *eco* (LLM pequeno) ainda não
   existe; quando existir, é opt-in e nunca no `UserPromptSubmit`.
3. **Só o idioma-alvo vira sugestão.** Os demais são contados em `langs`.
4. **Nada é reescrito pela ferramenta.** Ela sugere; a pessoa reescreve.
5. **Falha não é engolida.** LT fora do ar ou exceção vira evento no log
   (`error`), e aviso com limite de taxa. O hook devolve 0 mesmo assim.
6. **Teste unitário não toca rede.** O LT é falso e fala o formato cru da API
   (assim o cliente real é exercitado). Verificação com rede é `selftest`.
7. **Nada sai da máquina.** O único destino de rede é a URL do LT
   (`127.0.0.1:8010`). Não adicione telemetria, nem chamada a modelo, sem
   decisão explícita do mantenedor.
8. **Segredo nunca em argv/env de comando remoto** — hoje não há nenhum; manter.
9. **Regra de idioma em conflito nunca é resolvida no chute.** Empate exato de
   especificidade com consequências diferentes vira conflito apontado; não
   acrescente desempate escondido.
10. **A única saída de hook que vai para o modelo é a devolutiva de `enforce`**
    (uma vez por turno). Nada de `additionalContext` em outro hook.

## O que o harness permite (conferido no bundle do ZCode, não na doc)

- Sete eventos: `SessionStart`, `UserPromptSubmit`, `PreToolUse`,
  `PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `Stop`.
- Saída de `UserPromptSubmit`: só `additionalContext` (vai para o modelo) ou
  bloqueio. `systemMessage` só é lido quando é bloqueio.
- Entrada (compatível com Claude Code): `hook_event_name`, `session_id`,
  `cwd`, `prompt`, `last_assistant_message`, `stop_hook_active`.
- O ZCode tem setting nativo de idioma de resposta (**Settings → Behavior and
  tools → Reply language**, chave `replyLanguage` em `~/.zcode/v2/setting.json`).
  O langcoach só completa com `output` por repo e com a verificação no `Stop`.
- Mudou o bundle do ZCode (`/opt/ZCode/resources/glm/zcode.cjs`)? Reconferir
  esse contrato antes de mexer em `hooks.mjs`.

## Constantes calibradas — de onde vêm

Números no código vêm de medição, não de achismo. Quem mexer, remede:

| Constante | Medida |
|---|---|
| `budgetMs: 2500`, `timeoutMs: 4000` no hooks.json | hook real: 62–240 ms |
| `SKIP_MARGIN`, `TOP_K` (data.mjs) | pt custa ~350 ms/frase no LT; en ~43 ms |
| `EDIT_COST = 45` (freq.mjs) | varredura 6→150 em 38 erros: certo no top-3 em 38, no topo em 34 |
| `FOREIGN_COMMON_RANK`, `STRONG_TYPO_*` (coach.mjs) | "uns"/"obrigado" (pt) × "soo"/"adn" (erro) |
| `disabledRules` | prompt de chat é escrita casual |
| `COMPOUND_PART_MAX_RANK` (freq.mjs) | self/test no topo 700 × coo/ding abaixo de 12.000 |
| `FOREIGN_COMMON_RANK`, `STRONG_TYPO_*` (coach.mjs) | "uns"/"obrigado" (pt) × "soo"/"adn" (erro) |

## Convenções

- PT-BR em docs, comentário e string de UI; identificador em inglês.
- Um módulo, uma responsabilidade; comentário explica **por quê**, não o quê.
- Dados em `data/` são gerados: `scripts/build-freq-list.py` (wordfreq,
  Apache-2.0) e `scripts/build-glossary.mjs` (sonda o LT; tem `--check`).
- Mudou o plugin? Sobe `version` em `plugins/langcoach/.zcode-plugin/plugin.json`
  **e** em `plugins/marketplace.json` — o plugin instalado é uma cópia.
- Antes de dizer que uma correção "funciona", rode nas frases reais: o
  `selftest` e os casos de `test/coach.test.mjs` nasceram de falso positivo
  que só apareceu em texto real ("corrige", "coo ding", "soo").

<!-- langcoach:begin → gerado por `langcoach sync-agents`; não edite -->
## Idioma dos textos

- `docs/pt/*.md`: português (pt-BR) — obrigatório: escreva neste idioma; se sair em outro, a escrita é devolvida para refazer.
- `docs/en/*.md`: inglês (en) — obrigatório: escreva neste idioma; se sair em outro, a escrita é devolvida para refazer.
- Todo o resto do repositório: inglês (en).
- Suas respostas na conversa: inglês (en) — obrigatório, em qualquer idioma que a pessoa usar para escrever.
<!-- langcoach:end -->
