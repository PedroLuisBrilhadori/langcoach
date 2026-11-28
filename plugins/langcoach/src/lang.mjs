// lang.mjs — códigos de idioma: tag (ex.: "pt-BR") ↔ código do LanguageTool,
// mais dois utilitários locais e baratos: um palpite de idioma por
// palavras-função e a resolução de um nome livre ("English") para a base.

/** Variante padrão por idioma base. O LT aceita só a base ("en"), mas fixar a
 *  variante deixa a checagem determinística (en-US, e não en-GB). */
export const DEFAULT_VARIANTS = {
  en: "en-US",
  pt: "pt-BR",
  de: "de-DE",
  es: "es-ES",
  fr: "fr-FR",
  it: "it-IT",
  nl: "nl-NL",
  pl: "pl-PL",
  ru: "ru-RU",
  uk: "uk-UA",
  zh: "zh-CN",
  ja: "ja-JP",
  ko: "ko-KR",
  sv: "sv-SE",
  da: "da-DK",
  fi: "fi-FI",
  nb: "nb-NO",
  el: "el-GR",
  ca: "ca",
};

/** Substantivo neutro por idioma, usado no lugar de cada token técnico
 *  (ver text.mjs). Precisa ser palavra comum no idioma — é isso que mantém a
 *  frase gramaticalmente inteira para o LT. */
const PLACEHOLDERS = {
  en: "thing",
  pt: "coisa",
  es: "cosa",
  it: "cosa",
  fr: "chose",
  de: "Ding",
  nl: "ding",
  ru: "вещь",
  ja: "もの",
  zh: "东西",
};

const TAG_RE = /^[a-z]{2,3}(?:[-_][A-Za-z]{2,4})*$/;

const norm = (s) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

/** Nome sem a variante entre parênteses: "Portuguese (Brazil)" → "portuguese". */
const nameHead = (s) => norm(s).replace(/\s*\(.*\)$/, "");

/** Idioma base de uma tag: "pt-BR" → "pt". */
export function base(tag) {
  return String(tag ?? "")
    .trim()
    .toLowerCase()
    .split(/[-_]/)[0];
}

/** Código que o LT entende: mantém a variante se a tag já trouxer uma. */
export function ltCode(tag) {
  const t = String(tag ?? "").trim();
  const b = base(t);
  if (!b || b === t.toLowerCase()) return DEFAULT_VARIANTS[b] ?? b;
  return t;
}

export function placeholderFor(baseTag) {
  return PLACEHOLDERS[base(baseTag)] ?? PLACEHOLDERS.en;
}

export function isLanguageTag(value) {
  return TAG_RE.test(String(value ?? "").trim());
}

/**
 * Resolve um nome livre ("English", "Português (Brasil)", "Deutsch") para o
 * idioma base: primeiro pelos nomes que o LT informa em `/v2/languages`,
 * depois pelo `Intl.DisplayNames` do próprio Node.
 *
 * @param {string} name
 * @param {Array<{ tag: string, name: string }>} [ltLanguages]
 * @returns {string | null} idioma base ("en") ou null se não resolver.
 */
export function resolveLanguageName(name, ltLanguages = []) {
  const q = norm(name);
  if (!q) return null;
  if (isLanguageTag(q)) return base(q); // "pt-BR" → "pt": comparação é sempre na base
  for (const lang of ltLanguages) {
    if (q === norm(lang.name) || q === nameHead(lang.name)) return base(lang.tag);
  }
  for (const lang of ltLanguages) {
    const head = nameHead(lang.name);
    if (head.length >= 3 && q.length >= 3 && (head.startsWith(q) || q.startsWith(head)))
      return base(lang.tag);
  }
  return resolveWithIntl(q);
}

function resolveWithIntl(q) {
  const codes = [
    "en", "pt", "de", "es", "fr", "it", "nl", "pl", "ru", "uk", "sv", "da", "fi", "nb", "no",
    "cs", "sk", "ro", "ca", "el", "tr", "ar", "ja", "zh", "ko", "hi", "id", "tl", "vi",
  ];
  try {
    const byLocale = ["en", "pt", "es", "de", "fr"].map(
      (locale) => new Intl.DisplayNames([locale], { type: "language" }),
    );
    for (const code of codes) {
      for (const names of byLocale) {
        const n = norm(names.of(code));
        if (n.length >= 3 && q.length >= 3 && (n === q || n.startsWith(q) || q.startsWith(n)))
          return code;
      }
    }
  } catch {
    return null;
  }
  return null;
}
