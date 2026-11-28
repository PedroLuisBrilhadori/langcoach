# langcoach

Coach de idiomas **passivo** para quem trabalha com agentes de código. Você
continua escrevendo prompts, commits e descrições como sempre escreveu — nos
idiomas que misturar — e o langcoach confere esse texto com regras
determinísticas, na sua máquina, e mostra de uma a três correções curtas.

**Sem LLM no caminho. Sem token do modelo principal. Nada sai da máquina.**

> Nas 11 frases em inglês de uma conversa real de trabalho (29 erros marcados
> à mão): 15 sugestões, 15 certas, nenhuma errada. Ele não pega tudo — ver
> [O que pega e o que não pega](#o-que-pega-e-o-que-não-pega).

## Por quê

Quem quer praticar inglês durante o trabalho já produz material o suficiente:
prompt, mensagem de commit, descrição de PR. O que falta é *feedback* sobre
isso sem parar o que está fazendo e sem pagar por isso. A ideia veio de uma
conversa sobre treinar idioma dentro do fluxo de trabalho com agentes; as
regras de desenho são dela:

- **Nunca reescreve por você.** Você vê a correção e reescreve — é aí que aprende.
- **Só o idioma-alvo é conferido.** O resto é contado, não corrigido.
- **Teto de sugestões.** Ruído demais e o coach é desligado.
- **Determinístico primeiro.** Regras locais; LLM pequeno só depois, e só para
  o que regra não resolve.

## Como funciona

```
  você escreve ──► harness ──► langcoach ──► LanguageTool (docker, loopback)
                   │            │
                   │            ├─► notificação de desktop   (o que você vê)
                   │            └─► log.jsonl                (fonte da verdade)
                   │                                 │
                   └── o agente nunca fica sabendo    └─► `langcoach review`
                                                                e exercícios
```

1. **Separa prosa de não-prosa.** Código, caminhos, URLs, flags, identificadores,
   logs colados e linhas de shell ficam de fora. Cada token técnico vira um
   *placeholder* neutro no idioma da frase ("thing"/"coisa"), para a regra
   gramatical não enxergar um buraco no meio da frase.
2. **Decide o idioma por frase.** Um palpite local (topo das listas de
   frequência) dispensa o LanguageTool nas frases claramente escritas em outro
   idioma. Frase no idioma-alvo ou ambígua vai para o detector do LT.
3. **Confere com regras.** Só categoria de ortografia, digitação, gramática e
   pontuação; `style` e `redundancy` ficam de fora.
4. **Filtra o que seria ruído.** Termo técnico (glossário embutido), sigla,
   nome próprio no meio da frase, troca de código, mudança só de caixa, e
   qualquer sugestão que toque um placeholder.
5. **Reordena candidatos de ortografia.** O corretor do LT propõe por distância
   de edição e põe palavras raras na frente ("acctuly → Acutely"). O langcoach
   pontua por distância × frequência: "acctuly → actually".

## O que pega e o que não pega

Medido neste repositório, contra o LanguageTool 6.8 local.

**Pega bem** — ortografia, a/an, concordância, forma do verbo, "no" por "know":

| você escreveu | langcoach |
|---|---|
| `rigtht, small models can help me` | rigtht → **right** · might · night |
| `acctuly i use GLM models on Zcode` | acctuly → **actually** · acutely · account |
| `my plans is finishing` | my plans is → my plans **are** |
| `I need a option to practice more` | I need a → I need **an** |
| `submmited for review` | submmited → **submitted** · summited · summit |

No ranqueador de candidatos (38 erros reais e clássicos): a palavra certa
aparece entre os três primeiros em 38 e em primeiro em 34.

**Não pega** — e é bom saber antes de confiar:

- **Ordem das palavras**: "how i can practice".
- **Palavra real no lugar de outra**: "worlds" por "words", "its" por "it's",
  "off" por "of". Pares confusos dependem dos n-grams opcionais do LT
  (~8 GB para inglês), que não estão instalados.
- **Falso amigo**: "expansive" por "expensive", "resumes" por "summaries".
- **Frase que só com contexto**: "in some my hardware", "can be help me".

Esses são o caso de uso do modo *eco* (LLM pequeno local reordenando os
candidatos do LT) — no [roadmap](#roadmap), ainda não implementado.

## Instalação

O que você precisa ter antes:

- **Node ≥ 20.3** e **pnpm**
- **Docker** (o LanguageTool roda em container)
- o **ZCode**, se quiser o plugin

O projeto não tem dependência npm na raiz: não há `pnpm install` nesse nível.
Só o front do painel (`web/`) tem dependências, e o passo 3 instala.

### Passo a passo

```bash
# 1. clone do repo (aqui, no workspace, ele fica em projetos/langcoach)
git clone <url-do-repo> langcoach
cd langcoach

# 2. LanguageTool local, em 127.0.0.1:8010
pnpm lt:up            # primeira vez baixa a imagem (~434 MB); o container usa ~1,2 GB de RAM
pnpm lt:status        # tem que dizer "no ar · LanguageTool 6.8"

# 3. painel: instala as dependências do front e gera o build
pnpm build:web

# 4. conferência de ponta a ponta, contra o LanguageTool de verdade
pnpm test             # testes unitários, sem rede
pnpm selftest         # o pipeline real: 10 casos conhecidos
```

Se o `pnpm selftest` passar, a base está instalada. O que vem depois é
optativo e depende do que você quer usar:

```bash
# 5. painel local (Inbox · Configuração · Progresso)
pnpm panel            # http://127.0.0.1:8766 — Ctrl+C encerra

# 6. hook de commit num repo (qualquer harness; é do git)
node plugins/langcoach/bin/langcoach.mjs install --repo ~/programing/projetos/unidocs --check
node plugins/langcoach/bin/langcoach.mjs install --repo ~/programing/projetos/unidocs
```

O **plugin do ZCode** é o passo que fica entre os dois: [abaixo](#plugin-do-zcode).

### Onde ficam as coisas

| O quê | Onde |
|---|---|
| O projeto | `projetos/langcoach` |
| O plugin instalável | `langcoach/plugins/langcoach` (autocontido) |
| O painel | `langcoach/web` (fonte) e `langcoach/plugins/langcoach/web-dist` (build) |
| Sua configuração | `~/.config/langcoach/config.json` |
| Regras de um repo | `<repo>/.langcoach.json` |
| Log e respostas do inbox | `~/.local/share/langcoach/` |

### Depois de atualizar o código

O painel e o plugin são cópias do código: não recarregam sozinhos.

```bash
git pull
pnpm build:web        # se web/ mudou
```

Depois, no ZCode: atualize o mercado `dev-langcoach-57607a85` e clique em
**Update** no plugin.

### Desinstalar

```bash
pnpm lt:down                       # para e remove o container do LanguageTool
docker rmi erikvl87/languagetool:6.8-dockerupdate-1   # libera os ~434 MB da imagem
```

O plugin se remove em **Settings → Plugins**. Suas configurações ficam em
`~/.config/langcoach/` e `~/.local/share/langcoach/` — apague à mão se quiser.

### Plugin do ZCode

O plugin é a casca fina: três hooks que chamam este mesmo CLI.

1. **Plugin Marketplace → Add → Add Plugin Marketplace** e cole:
   `<repo-dir>/plugins` (no clone deste repo)
2. Em **Personal → dev-langcoach-57607a85 → langcoach → Install**
   (`langcoach@dev-langcoach-57607a85`; a versão mostrada é a do `plugins/marketplace.json`).
3. Depois de mudar o código: suba a versão em
   `plugins/langcoach/.zcode-plugin/plugin.json` e em `plugins/marketplace.json`,
   atualize o mercado e clique em **Update** no plugin — o plugin instalado é
   uma cópia, não é recarregado sozinho.

Depois de instalar, escreva um prompt em inglês com um erro: a sugestão
aparece no inbox do painel (e numa notificação, se `notify` estiver ligado).

### Painel

```bash
pnpm build:web   # uma vez, e depois de mudar algo em web/
pnpm panel       # http://127.0.0.1:8766
```

Três abas: **Inbox** (as sugestões dadas, com "estava certo", "é termo meu" e
"corrigir"), **Configuração** (config global e, por diretório cadastrado, as
regras de idioma de saída por caminho) e **Progresso** (a revisão). Só escuta
em loopback; escrita exige `Content-Type: application/json` e não há CORS.

### Hook de commit

Funciona em qualquer harness, porque é do git:

```bash
node plugins/langcoach/bin/langcoach.mjs install --repo ~/programing/projetos/unidocs --check   # só o plano
node plugins/langcoach/bin/langcoach.mjs install --repo ~/programing/projetos/unidocs           # instala
```

Idempotente, e nunca sobrescreve um hook `commit-msg` de outro programa. Em
worktree, o hook vai para o diretório de hooks do repo principal. O modo vem
do `.langcoach.json` do repo: `warn` (aponta e deixa passar) ou `strict`
(rejeita a mensagem — você reescreve).

## Uso

| Comando | O que faz |
|---|---|
| `check [texto] [--stdin] [--json]` | confere um texto e imprime as sugestões |
| `hook prompt\|stop\|start\|commit` | entrada de hook (stdin JSON; commit usa `--file`) |
| `review [--days N] [--json]` | quanto escreveu em cada idioma e os erros recorrentes |
| `ignore <palavra>...` | adiciona ao dicionário pessoal |
| `rules test <caminho> [--repo <dir>]` | qual regra de idioma de saída vale para um caminho; aponta conflito |
| `sync-agents [--repo <dir>] [--check]` | grava as regras num bloco do `AGENTS.md` do repo |
| `install [--repo <dir>] [--check]` | instala o hook de commit |
| `panel` | sobe o painel local |
| `status` | LanguageTool, config efetiva, log |
| `selftest` | pipeline de ponta a ponta contra o LT real |

Exit codes: `0` ok · `1` uso inválido · `2` LanguageTool fora do ar · `3`
commit rejeitado (`strict`) · `4` pré-requisito ausente.

Variáveis: `LANGCOACH=off` (kill-switch) · `LANGCOACH_NOTIFY=off` ·
`LANGCOACH_LT_URL` · `LANGCOACH_BUDGET_MS` · `LANGCOACH_DATA_DIR`.

### Revisão semanal

`langcoach review` mostra o panorama e os erros recorrentes do log. Com o
plugin instalado, peça ao agente "revisa meu inglês da semana": a skill
`langcoach-review` lê esse relatório e monta exercícios a partir dos seus erros
de verdade. É o único ponto que gasta token do modelo principal — e só quando
você pede.

## Configuração

Defaults ← `~/.config/langcoach/config.json` (você) ← `<repo>/.langcoach.json`
(repo) ← variável de ambiente. Listas substituem; objetos fundem por chave.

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

| Chave | Para quê |
|---|---|
| `targets` | idiomas que **você** está treinando. Só eles são conferidos |
| `limits.perPrompt` | sugestões mostradas por texto (o log guarda todas) |
| `limits.perHour` | teto de notificações por hora |
| `limits.minWords` | frase com menos palavras que isso nem é detectada |
| `disabledRules` | regras do LT desligadas. O default tira as de caixa: prompt de chat é escrita casual |
| `ignore` | termos que o LT não conhece e você usa (`langcoach ignore Qwen`) |
| `corrections` | correção confirmada por você; vence o ranqueador |
| `commits` | `off` · `warn` · `strict` no hook de commit |
| `repos` | diretórios cadastrados no painel (só no global) |
| `output` | idioma de saída do agente: string (`"en"` = só o padrão) ou `{ default, enforceReply, rules }`. Ver abaixo |
| `output.enforceReply` | `true` (padrão) = resposta da conversa fora do `default` é devolvida ao agente refazer |

### Idioma de saída do agente, por caminho

O **ZCode já tem um idioma de resposta global nativo**: **Settings → Behavior
and tools → Reply language**. Não está na doc; está no bundle (`zcode.cjs`) e
vale "seguir a conversa" enquanto você não mexer.

O que o nativo não faz é **por caminho dentro de um repo**. Para isso há as
regras em arquivo, nos dois níveis (o repo sombreia o global):

```json
{ "path": "docs/**/*.md", "language": "pt-BR", "enforce": true }
```

- `path`: relativo à raiz do repo, em glob (`*` num segmento, `**` através de
  diretórios). `/` inicial, `..` e caminho absoluto são rejeitados.
- Entre as regras que casam vence a mais específica (literal > curinga > `**`;
  mais fundo > mais raso). **Empate exato com consequências diferentes é
  conflito**: `langcoach rules test` e a tela de configuração apontam, nada é
  resolvido em silêncio.
- Regras **não** são enviadas ao modelo a cada prompt. Elas vão para um bloco
  gerado no `AGENTS.md` do repo, entre marcadores (`langcoach sync-agents`, ou
  o botão da tela, que mostra o plano antes): entra no cache e custa poucos
  tokens por sessão. Conflito com o Reply language nativo é com você: use um
  ou outro.

`enforce` é onde o idioma é **garantido**, não só pedido:

| | `enforce: false` (padrão) | `enforce: true` |
|---|---|---|
| O agente grava texto em outro idioma no caminho | nada acontece | o hook confere o que foi gravado |
| Fim do turno | — | devolve ao agente refazer, **uma vez** |
| Custo em token | zero | uma continuação por erro |

A conferência olha a prosa do que foi gravado (código cercado não conta) e
exige ao menos 60 caracteres; arquivo quase só código não é avaliado. Sem
`enforce` em nenhuma regra, nenhum token é gasto com isso.

**A resposta da conversa** tem a sua própria garantia, `enforceReply` (ligada
por padrão quando há um `default`): se o agente responde em outro idioma —
mesmo que você tenha escrito em português —, a resposta é devolvida para ele
refazer, uma vez por turno. Sem isso o `default` era só uma linha no
`AGENTS.md`, que o modelo ignora quando você escreve em outro idioma. Com
`enforceReply: false` o idioma vira preferência e a saída diferente só fica
registrada no log. Vale também para o Reply language nativo do ZCode.

## Como o harness se encaixa

### ZCode

Sete eventos de hook: `SessionStart`, `UserPromptSubmit`, `PreToolUse`,
`PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `Stop`. O langcoach usa três:

| Hook | Recebe | Faz |
|---|---|---|
| `UserPromptSubmit` | `prompt` | confere, registra, notifica |
| `PostToolUse` (Write, Edit, ApplyPatch) | o arquivo e o texto gravado | confere o idioma nas regras com `enforce` |
| `Stop` | `last_assistant_message` | devolve ao agente o que saiu no idioma errado; confere o idioma da resposta contra o padrão |

**O que um hook do ZCode pode fazer de saída**: só injetar `additionalContext`
no modelo (vira token) ou bloquear. Não existe mensagem ao usuário sem passar
pelo modelo. Por isso o feedback vai para o inbox do painel e a notificação de
desktop, e o hook de prompt imprime **nada** no stdout — texto ali seria
interpretado como JSON ou injetado no contexto.

Payload de entrada (compatível com o do Claude Code; conferido no bundle e num
payload capturado): `hook_event_name`, `session_id`, `cwd`/`project_dir`,
`prompt`, `tool_name`/`tool_input`, `last_assistant_message`, `stop_hook_active`.

### Antigravity

Ainda não adaptado. Segundo a doc oficial (`antigravity.google/docs/hooks` e
`/plugins` — não testado aqui): há hooks `PreInvocation` (recebe `lastUserInput`,
pode injetar `systemMessage`), `Stop` e `SessionStart`; plugins em
`~/.gemini/config/plugins/<nome>/`; regras com `trigger: glob`. O CLI é o
mesmo — falta escrever o `hooks.json` deles. Duas diferenças que mudam o
desenho: regras **não** são lidas de subpastas, e não há setting de idioma de
resposta documentado (o `output` por repo do langcoach cobre esse caso).

### git

`langcoach install` é independente de harness.

## Custo e privacidade

| | medido nesta máquina |
|---|---|
| LanguageTool, frase em inglês | ~43 ms |
| LanguageTool, frase em português / alemão | ~350 ms / ~560 ms (custo fixo do idioma; heap maior não muda) |
| RAM do container (`Java_Xmx=1g`) | 1,1–1,3 GiB |
| Hook de prompt, processo inteiro | 62 ms (só português) · 170–240 ms (com inglês) |
| Ranqueador de ortografia | ~78 ms na 1ª chamada (carrega a lista), 1–11 ms depois |

O hook roda inline e atrasa o prompt; por isso frases em outro idioma nem vão
ao LT, e há orçamento de 2,5 s com fail-open. Se o LT está fora do ar, o hook
não bloqueia nada e avisa (uma vez a cada 6 h).

Tudo fica local: o texto vai só para `127.0.0.1:8010`; o log fica em
`~/.local/share/langcoach/log.jsonl` e guarda as frases com sugestão, não o
prompt inteiro.

## Limitações conhecidas

- Capitalizada no meio da frase é tratada como nome próprio: "Qwen → Owen" não
  aparece, mas "Quartely" também não.
- Termo técnico fora do glossário vira falso positivo até você adicionar
  (`langcoach ignore`). O glossário embutido cobre 279 termos — os que o LT
  marcou, de 463 testados.
- Em modo `warn`, o aviso do hook de commit só aparece no terminal; num cliente
  gráfico de git ele fica invisível — lá, use `strict`.
- A notificação de desktop foi disparada com o serviço do KDE no ar, mas não
  confirmei visualmente como ela aparece.
- Só há lista de frequência para `en` e `pt`. Outro idioma-alvo precisa de uma
  lista (`scripts/build-freq-list.py <idioma>`) para o ranqueador e o palpite
  local funcionarem; sem ela, só o detector do LT decide.
- Frase que mistura dois idiomas **sem** pontuação no meio é detectada pelo
  idioma dominante e o trecho no outro idioma não é conferido.
- A verificação do idioma da resposta (`Stop`) ignora respostas com menos de
  60 caracteres de prosa — resposta quase só código não é avaliada.

## Roadmap

- [x] Determinístico: LT local, hook de prompt, hook de commit, revisão
- [x] Painel local: inbox com resposta da pessoa, configuração, regras de
      idioma por caminho com garantia (`enforce`), progresso
- [ ] **eco** — LLM pequeno local escolhendo entre os candidatos do LT para os
      erros que regra não pega. Medir antes de ligar: não encontrei avaliação
      pública de modelos ≤ 14B em correção gramatical; o gabarito precisa ser
      o seu.
- [ ] **boost** — jobs em lote no Colab (`colab run --gpu T4`; CLI oficial,
      Apache-2.0), com filtro de privacidade antes de enviar e teto de
      `colab usage`. A FAQ do Colab proíbe "web service offerings" e
      "connecting to remote proxies"; job avulso é o uso que o CLI se propõe a
      servir, mas não há termo específico para uso por agentes — confirmar
      antes de automatizar em loop.
- [ ] Adaptador Antigravity (`hooks.json` com `PreInvocation`)
- [ ] Tela de jobs do Colab (depende do modo boost)

## Dados e licenças

- **LanguageTool**: LGPL-2.1. Imagem `erikvl87/languagetool` — uma das três
  comunitárias listadas no README do projeto; não há imagem oficial
  `languagetool/languagetool`. Ela embute o detector fastText `lid.176`
  (CC BY-SA 3.0), que o langcoach usa só indiretamente, via API.
- **Listas de frequência** (`plugins/langcoach/data/*-freq.txt`): top 50.000
  palavras de [wordfreq](https://github.com/rspeer/wordfreq) (Apache-2.0),
  extraídas por `uv run --with wordfreq scripts/build-freq-list.py <idioma> 50000`.
- **Glossário** (`glossary-en.txt`): os termos de `scripts/dev-terms.txt`
  (463, vocabulário de desenvolvimento) que o LT marcou como erro de
  ortografia — 279. Regenerável: `node scripts/build-glossary.mjs en [--check]`
  com o LT no ar.

## Desenvolvimento

```
plugins/langcoach/        ← o plugin instalável é autocontido
├── .zcode-plugin/plugin.json
├── hooks/hooks.json       UserPromptSubmit · PostToolUse (Write/Edit) · Stop
├── skills/langcoach-review/SKILL.md
├── web-dist/              build do painel (gerado por `pnpm build:web`)
├── bin/langcoach.mjs      ← entrada do CLI
├── src/
│   ├── text.mjs           prosa × não-prosa, placeholders, offsets
│   ├── lang.mjs           tags de idioma, resolução de nome
│   ├── data.mjs           listas de frequência, glossário, palpite de idioma
│   ├── freq.mjs           ranqueador de candidatos de ortografia
│   ├── languagetool.mjs   cliente HTTP do LT
│   ├── coach.mjs          o pipeline
│   ├── rules.mjs          regras de idioma por caminho + bloco do AGENTS.md
│   ├── hooks.mjs          adaptadores de hook (prompt, write, stop, commit)
│   ├── server.mjs         API do painel + estáticos
│   ├── feedback.mjs       respostas do inbox
│   ├── config.mjs · log.mjs · notify.mjs · format.mjs · review.mjs
│   ├── install.mjs · selftest.mjs · cli.mjs
│   └── data/              listas geradas (não editar à mão)
web/                       front do painel (Vite + React + Tailwind 4)
docs/pt/api-panel.md          contrato da API do painel
docs/en/api-panel.md          o mesmo contrato, em inglês
plugins/marketplace.json   ← catálogo do mercado local
test/                      ← node:test, sem rede (LT falso)
scripts/build-freq-list.py ← gera data/<idioma>-freq.txt (wordfreq)
scripts/build-glossary.mjs ← gera data/glossary-en.txt (sonda o LT)
scripts/dev-terms.txt      ← termos sondados pelo script acima
compose.yaml               ← LanguageTool
```

```bash
pnpm test       # testes unitários, sem rede
pnpm selftest   # pipeline real contra o LT
pnpm lt:logs
node scripts/build-glossary.mjs en --check   # glossário em dia?
```

Ver `AGENTS.md` para as regras de contribuição.
