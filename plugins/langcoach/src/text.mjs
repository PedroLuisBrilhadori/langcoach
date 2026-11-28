// text.mjs — separa prosa (texto natural que a pessoa escreveu) de tudo que
// não é prosa: código, caminhos, URLs, flags, identificadores, logs colados.
//
// Por que placeholder e não apagar: "i use GLM models on Zcode" sem os tokens
// técnicos vira "i use  models on" — a regra gramatical enxerga um buraco no
// meio da frase e erra. Cada token técnico vira um substantivo neutro no
// idioma do trecho ("thing" em inglês, "coisa" em português), e qualquer
// sugestão que toque um placeholder é descartada (ver coach.mjs). A detecção
// de idioma roda no texto SEM placeholders, para um prompt cheio de nome de
// produto não pender para o inglês.
//
// Contrato:
//   proseSentences(text, opts) → Sentence[]   offsets absolutos no original
//   Sentence.detectText()      → string       só palavras naturais
//   Sentence.checkText(word)   → { text, map } map[i] = offset absoluto no
//                                           original, ou -1 se for placeholder

/** Linhas que são colagem de log/diff/shell/JSON, não escrita da pessoa. */
const SKIPPED_LINE = [
  /^diff --git|^@@ -|^\+\+\+ |^--- /,
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/, // timestamp de log
  /^at [\w.$<>]+\(.*:\d+\)/, // stack trace
  /^[\w.$]*(?:Error|Exception|Warning):/,
  /^(?:ERROR|WARN|WARNING|INFO|DEBUG|FATAL|TRACE)\b/,
  /^\$ /, // transcrição de shell
  /^[{[]/, // JSON colado
  /^"[^"]*"\s*:\s/, // par "chave": valor
  /^[A-Za-z_][\w.-]*=\S*$/, // CHAVE=valor
  /^\|/, // tabela markdown
];

/** Linha que começa com um comando: é shell colado, não escrita — mesmo que
 *  traga palavras soltas no meio ("sed -n 1,80p file --check the log for me"). */
const SHELL_LINE =
  /^\s*(?:\$\s+)?(?:sudo\s+)?(?:git|docker|podman|pnpm|npm|npx|yarn|bun|deno|node|tsx|python3?|uv|uvx|pipx?|curl|wget|sed|awk|g?awk|grep|rg|fd|find|fzf|ls|ll|cat|bat|cd|cp|mv|rm|mkdir|touch|chmod|chown|ssh|scp|sftp|rsync|systemctl|journalctl|kubectl|helm|jq|yq|make|cargo|go|java|tar|zip|unzip|diff|echo|export|exec|eval|source|brew|pacman|paru|yay|apt|apt-get|dnf|nix|docker-compose|code|nvim|vim|tmux|zoxide|starship|zellij|xargs|tee|head|tail|wc|sort|uniq|tr|cut|xargs)\s/;

/** Tokens técnicos. A ordem importa: URL antes de caminho, e-mail antes de
 *  domínio (o "@" de um e-mail não é menção). */
const TECH = [
  /`[^`\n]*`/g, // código inline
  /\b(?:https?|ftp|file|ssh|git|sftp):\/\/[^\s<>"'`]+/gi, // URL
  /\bwww\.[^\s<>"'`]+/gi,
  /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, // e-mail
  /(?<![\w@.-])(?:[a-z0-9-]+\.)+(?:com|br|net|org|io|dev|ai|app|co|edu|gov|me|sh|so|xyz|cloud|tech|local|internal|site|online|info)\b(?:\/[^\s<>"'`]*)?/gi, // domínio
  /[^\s<>"'`]*[\\/][^\s<>"'`]*/g, // caminho, glob, barra solta
  /(^|[\s([{,;:!?])\.[\w-]{2,}(?=$|[\s),.:;!?])/g, // dotfile: .env, .zcode
  /\b[\w.-]+\.(?:tsx?|jsx?|mjs|cjs|mts|cts|json|jsonc|json5|ya?ml|toml|ini|conf|cfg|env|mdx?|rst|txt|log|sh|bash|zsh|fish|py|rb|go|rs|java|kt|cs|php|sql|db|sqlite3?|lock|csv|tsv|xml|html?|css|scss|less|svg|png|jpe?g|gif|webp|ico|pdf|zip|gz|tar|xz|7z|deb|rpm|service|timer)\b/gi, // arquivo
  /(?<![\w./\\-])--?[A-Za-z][\w-]*/g, // flag/option
  /\$\{[^}\n]*\}|\$[A-Za-z_]\w*/g, // $VAR, ${VAR}
  /(?<![\w@])@[\w.-]+/g, // menção
  /(?<![\w&])#\d+\b/g, // #123 (issue/PR)
  /<\/?[A-Za-z][^<>\n]*>/g, // tag
  /\b\w+(?:_\w+)+\b/g, // snake_case, ENV_VAR
  /[\w.]*\d[\w.]*/g, // qualquer token com dígito
  /\b[a-z]+[A-Z][A-Za-z0-9]*\b/g, // camelCase, macOS
  /\b[A-Z]{2,}[a-z][A-Za-z0-9]*\b/g, // JavaScript, GitHub
  /\b[A-Z]{2,}s?\b/g, // acrônimo: API, LLM, GPU
];

const SEPARATOR = /[*_#>|~^`=]/g;
const FENCE = /^\s*(`{3,}|~{3,})/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;
const SENTENCE_END = /(?<=[.!?;…])["')\]]*\s+/gu;

export class Sentence {
  /** @param {string} raw trecho do original @param {Uint8Array} mask 1 = prosa */
  constructor(raw, mask, start) {
    this.raw = raw;
    this.mask = mask;
    this.start = start;
    this.words = 0;
  }

  /** Prosa sem tokens técnicos (espaço no lugar), para detectar idioma. */
  detectText() {
    let out = "";
    for (let i = 0; i < this.raw.length; i++) {
      if (this.mask[i]) out += this.raw[i];
      else if (!/\s/.test(this.raw[i])) out += " ";
    }
    return out.replace(/\s+/g, " ").trim();
  }

  /** Prosa com `word` no lugar de cada token técnico, para o LT checar.
   *  Pura pontuação (asterisco de markdown, por exemplo) some sem deixar
   *  placeholder. `map[i]` aponta para o offset absoluto no texto original;
   *  -1 = placeholder. */
  checkText(word) {
    let text = "";
    const map = [];
    for (let i = 0; i < this.raw.length; i++) {
      if (this.mask[i]) {
        // colapsa espaços em branco (e pula os que tocam um placeholder)
        if (/\s/.test(this.raw[i])) {
          if (text && !/\s/.test(text.at(-1))) {
            text += " ";
            map.push(i + this.start);
          }
        } else {
          text += this.raw[i];
          map.push(i + this.start);
        }
        continue;
      }
      let j = i;
      while (j < this.raw.length && !this.mask[j]) j++;
      const run = this.raw.slice(i, j);
      if (/[\p{L}\p{N}]/u.test(run) && text && !/\s/.test(text.at(-1))) {
        text += " ";
        map.push(-1);
      }
      if (/[\p{L}\p{N}]/u.test(run)) {
        text += word;
        for (let k = 0; k < word.length; k++) map.push(-1);
      }
      i = j - 1;
    }
    return { text, map };
  }
}

/** Marca cada caractere do texto como prosa (1) ou não-prosa (0). */
function buildMask(text) {
  const mask = new Uint8Array(text.length).fill(1);
  const mark = (start, end) => {
    for (let i = Math.max(0, start); i < Math.min(end, text.length); i++) mask[i] = 0;
  };

  // 1. Linhas inteiras: blocos de código cercado e colagem de log.
  let offset = 0;
  let fence = null;
  for (const line of text.split(/(?<=\n)/)) {
    const m = FENCE.exec(line);
    if (fence) {
      mark(offset, offset + line.length);
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
    } else if (m) {
      fence = m[1];
      mark(offset, offset + line.length);
    } else if (
      /^\s*>/.test(line) ||
      SHELL_LINE.test(line) ||
      (/^[ \t]*(?:\t| {4,})/.test(line) && !LIST_ITEM.test(line)) ||
      (line.trim() !== "" && SKIPPED_LINE.some((re) => re.test(line.trim())))
    ) {
      mark(offset, offset + line.length);
    }
    offset += line.length;
  }

  // 2. Tokens técnicos dentro das linhas de prosa.
  for (const re of TECH) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) mark(m.index, m.index + m[0].length);
  }

  // 3. Pontuação de markdown: separa palavras, não é escrita de ninguém.
  for (const m of text.matchAll(SEPARATOR)) mark(m.index, m.index + 1);
  return mask;
}

/**
 * Divide o texto em frases de prosa. Frases curtas demais (menos de
 * `minWords` palavras com 2+ letras) são descartadas: detectar idioma em duas
 * palavras erra muito, e não há o que corrigir.
 *
 * @param {string} text
 * @param {{ minWords?: number }} [opts]
 * @returns {Sentence[]}
 */
export function proseSentences(text, opts = {}) {
  const minWords = opts.minWords ?? 3;
  if (!text || typeof text !== "string") return [];
  const mask = buildMask(text);
  const out = [];
  let lineStart = 0;
  for (const line of text.split(/(?<=\n)/)) {
    let sentenceStart = lineStart;
    const cut = (end) => {
      push(out, text, mask, sentenceStart, end, minWords);
      sentenceStart = end;
    };
    for (const m of line.matchAll(SENTENCE_END)) cut(lineStart + (m.index ?? 0) + m[0].length);
    cut(lineStart + line.length);
    lineStart += line.length;
  }
  return out;
}

function push(out, text, mask, start, end, minWords) {
  // Apara tudo que não é letra no começo e no fim do trecho.
  while (start < end && !(mask[start] && /\p{L}/u.test(text[start]))) start++;
  while (end > start && !(mask[end - 1] && /\p{L}/u.test(text[end - 1]))) end--;
  if (start >= end) return;
  const s = new Sentence(text.slice(start, end), mask.slice(start, end), start);
  s.words = countWords(s.detectText());
  if (s.words >= minWords) out.push(s);
}

export function countWords(s) {
  return (s.match(/[\p{L}]{2,}/gu) ?? []).length;
}
