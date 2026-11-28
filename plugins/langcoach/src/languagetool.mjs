// languagetool.mjs — cliente mínimo da API HTTP do LanguageTool local.
//
// Fala só com a URL configurada (default 127.0.0.1:8010); nada sai da máquina.
// Não existe endpoint de detecção: `language=auto` no `/v2/check` devolve
// `language.detectedLanguage` junto com as sugestões — uma request por frase.
//
// Falha de rede, timeout e HTTP fora do 2xx viram LTUnreachable: o chamador
// decide (hook faz fail-open e registra; CLI devolve exit code 2).

import { base, DEFAULT_VARIANTS } from "./lang.mjs";

export class LTUnreachable extends Error {
  constructor(message, { cause } = {}) {
    super(message, { cause });
    this.name = "LTUnreachable";
    this.code = "LT_UNREACHABLE";
  }
}

function toMatch(m) {
  return {
    message: m.message ?? "",
    shortMessage: m.shortMessage ?? "",
    replacements: (m.replacements ?? []).map((r) => r.value ?? ""),
    offset: m.offset,
    length: m.length,
    context: m.context?.text ?? "",
    rule: {
      id: m.rule?.id ?? "",
      description: m.rule?.description ?? "",
      issueType: m.rule?.issueType ?? "uncategorized",
      category: m.rule?.category?.id ?? "",
      confidence: m.rule?.confidence ?? null,
    },
  };
}

export class LanguageTool {
  constructor({ url = "http://127.0.0.1:8010", timeoutMs = 2500, fetchImpl = globalThis.fetch } = {}) {
    this.url = String(url).replace(/\/$/, "");
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
  }

  async request(path, { params, signal, method = "POST" } = {}) {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let res;
    try {
      res = await this.fetchImpl(`${this.url}${path}`, { method, body: params, signal: combined });
    } catch (err) {
      const why = err?.name === "TimeoutError" || err?.name === "AbortError" ? "não respondeu a tempo" : "recusou conexão";
      throw new LTUnreachable(`LanguageTool em ${this.url} ${why}`, { cause: err });
    }
    if (!res.ok) {
      throw new LTUnreachable(`LanguageTool em ${this.url} respondeu HTTP ${res.status}`, {
        cause: new Error((await res.text().catch(() => "")).slice(0, 200)),
      });
    }
    return res.json();
  }

  /**
   * Confere um texto. Com `language: "auto"` (default) o LT detecta o idioma e
   * devolve `language.detectedLanguage`.
   *
   * @returns {Promise<{ language: { code: string|null, base: string|null, confidence: number|null, source: string|null }, matches: object[] }>}
   */
  async check(
    { text, language = "auto", preferredVariants, disabledRules, signal } = {},
  ) {
    const body = new URLSearchParams({ text, language });
    if (language === "auto") {
      // o LT exige variante com traço ("en-GB"); idioma sem variante fica de fora
      const variants = (preferredVariants ?? Object.values(DEFAULT_VARIANTS)).filter((v) =>
        v.includes("-"),
      );
      if (variants.length) body.set("preferredVariants", variants.join(","));
    }
    if (disabledRules?.length) body.set("disabledRules", disabledRules.join(","));
    const json = await this.request("/v2/check", { params: body, signal });
    if (!json || !Array.isArray(json.matches)) {
      throw new LTUnreachable("LanguageTool devolveu uma resposta sem `matches`");
    }
    const detected = json.language?.detectedLanguage ?? null;
    const code = detected?.code ?? (language !== "auto" ? json.language?.code : null);
    return {
      software: { name: json.software?.name ?? null, version: json.software?.version ?? null },
      language: {
        code: code ?? null,
        base: base(code) || null,
        confidence: detected?.confidence ?? null,
        source: detected?.source ?? null,
      },
      matches: json.matches.map(toMatch),
    };
  }

  /** Idiomas suportados: [{ tag, name }]. */
  async languages(signal) {
    const list = await this.request("/v2/languages", { method: "GET", signal });
    return list.map((l) => ({ tag: l.code ?? l.shortCode, name: l.name }));
  }
}
