---
name: langcoach-review
description: Use quando a pessoa pedir revisão de idioma, revisão dos erros dela, exercícios de inglês (ou de outro idioma-alvo), ou disser algo como "revisa meu inglês", "quais erros eu mais cometi", "me treina nesse vocabulário". Lê o relatório do langcoach — o que a pessoa escreveu e errou de verdade — e monta a revisão e os exercícios a partir disso.
---

# Revisão de idioma a partir do que a pessoa escreveu

O langcoach registra, localmente, cada texto que conferiu e cada sugestão que
deu. Este relatório é o gabarito real: não invente erro que não esteja nele.

## Fluxo

1. **Leia o relatório.** Rode na pasta do plugin:

   ```bash
   node bin/langcoach.mjs review --days 7 --json
   ```

   O caminho deste `SKILL.md` aparece no catálogo de skills; o `bin/` fica duas
   pastas acima dele. Use `--days` conforme o pedido (7 é o default da revisão
   semanal).

2. **Sem dados** (`"texts": 0`): diga em uma frase que ainda não há nada
   registrado e como ativar — plugin instalado, LanguageTool no ar
   (`pnpm lt:up` na pasta do langcoach) e escrever algum prompt no idioma-alvo.
   Não ofereça exercícios genéricos no lugar.

3. **Com dados**, responda no idioma da conversa (por padrão pt-BR), curto:

   - **Panorama** — 2 a 3 linhas com `chars` (quanto escreveu em cada idioma e a
     proporção), `texts`, `suggestions`.
   - **Erros recorrentes** — os 5 primeiros de `recurring`, na ordem. Para cada
     um: o que a pessoa escreveu, o candidato certo e a regra em UMA frase.
     Quando houver mais de um candidato, diga que a lista do corretor é
     ambígua sem contexto e explique a diferença entre os candidatos.
   - **Exercícios** — de 5 a 8, derivados dos erros de `recurring`: lacunas para
     completar, correção de uma frase, ou uma pergunta que force a palavra ou a
     estrutura errada. Não mostre as respostas ainda.

4. **Corrija as respostas** quando a pessoa responder, e registre o que ela
   acertou. Erro que ela acerta duas vezes seguidas sai da próxima lista.

## Regras

- Explicação duvidosa é pior que nenhuma: se não tiver certeza da regra
  gramatical, diga isso em vez de inventar.
- Não reescreva textos que a pessoa não pediu para revisar.
- Tudo roda local: o relatório não sai da máquina, e este skill só gasta token
  quando a pessoa pede a revisão.
