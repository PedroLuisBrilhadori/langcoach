import assert from "node:assert/strict";
import { test } from "node:test";

import { countWords, proseSentences } from "../plugins/langcoach/src/text.mjs";

const texts = (s) => s.map((x) => x.raw);
const check = (s, word = "thing") => s.checkText(word);

test("código cercado, citação e linha de log não são prosa", () => {
  const text = [
    "Podemos instalar localmente né? É muito pesado para rodar?",
    "",
    "```bash",
    "docker run -d --name languagetool -p 8081:8010 erikvl87/languagetool",
    "this line is inside the fence and has words enough to count",
    "```",
    "",
    "> this is a quoted line with enough words to be checked",
    "",
    "2026-11-27 22:00:01 ERROR Something failed in the handler module today",
    "    this line is indented like pasted content with words enough",
    "    - but a nested list item is still prose written by the person",
  ].join("\n");
  assert.deepEqual(texts(proseSentences(text)), [
    "Podemos instalar localmente né",
    "É muito pesado para rodar",
    "but a nested list item is still prose written by the person",
  ]);
});

test("linha que começa com comando de shell é colagem, não escrita", () => {
  const out = proseSentences("sed -n '1,80p' scripts/file.mjs --check the log for me");
  assert.equal(out.length, 0);
});

test("tokens técnicos viram placeholder; offsets do map são absolutos", () => {
  const text = "i use GLM models on Zcode with a RTX 3060 today";
  const [s] = proseSentences(text, { minWords: 3 });
  assert.equal(s.raw, "i use GLM models on Zcode with a RTX 3060 today");
  assert.equal(s.detectText(), "i use models on Zcode with a today");
  const { text: checked, map } = check(s);
  // GLM, RTX e 3060 são três tokens: três placeholders ("Zcode" fica — é prosa)
  assert.equal(checked, "i use thing models on Zcode with a thing thing today");
  // cada caractere de "thing" aponta para -1; o resto, para o offset no original
  assert.deepEqual([...map.slice(0, 8)], [0, 1, 2, 3, 4, 5, -1, -1]);
  assert.ok(map.slice(6, 11).every((i) => i === -1), "placeholder inteiro é -1");
  assert.equal(text[map[12]], "m", "o map devolve offset absoluto no texto original");
});

test("URL, caminho, flag, e-mail e dotfile somem da prosa", () => {
  const text = "see https://example.com/a?b=1 and docs/pt-BR/readme.md with --dry-run then email me at a@b.co about the .env file";
  const [s] = proseSentences(text);
  assert.equal(
    s.detectText(),
    "see and with then email me at about the file",
  );
});

test("frase com menos de três palavras de 2+ letras não é conferida", () => {
  assert.equal(proseSentences("ok go").length, 0);
  assert.equal(proseSentences("a 1 x 42").length, 0);
  assert.equal(proseSentences("this looks good").length, 1);
  assert.equal(countWords("the a 1 x"), 1, "só conta sequência de 2+ letras");
});

test("sentenças são cortadas em pontuação e quebra de linha", () => {
  const out = proseSentences("I need a option here. And another thing!\nNew line starts now; and continues here");
  assert.deepEqual(texts(out), [
    "I need a option here",
    "And another thing",
    "New line starts now",
    "and continues here",
  ]);
});

test("acentos e outros alfabetos contam como palavra", () => {
  const [s] = proseSentences("não tenho intenção de parar agora");
  assert.equal(s.words, 6);
});
