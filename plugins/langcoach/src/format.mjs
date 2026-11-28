// format.mjs — como uma sugestão aparece para a pessoa. Curto sempre: cabe
// numa notificação de desktop e não interrompe o trabalho.

const ISSUE_LABEL = {
  misspelling: "ortografia",
  typing: "digitação",
  typographical: "digitação",
  grammar: "gramática",
  punctuation: "pontuação",
  semantics: "vocabulário",
};

/** "rigtht → right · might" (ortografia mostra os candidatos) ou
 *  "my plans is → my plans are" (o resto mostra a troca com contexto). */
export function formatSuggestion(s) {
  if (s.rule.startsWith("MORFOLOGIK_RULE")) return `${s.from} → ${s.candidates.join(" · ")}`;
  if (s.to) {
    const prefix = s.before ? `${s.before} ` : "";
    return `${prefix}${s.from} → ${prefix}${s.to}`;
  }
  return `“${s.from}”: ${s.message}`;
}

export function issueLabel(s) {
  return ISSUE_LABEL[s.issueType] ?? s.issueType;
}

/** Lista numerada, para terminal (hook de commit, `langcoach check`). */
export function formatList(suggestions) {
  return suggestions.map((s) => `  ✏️  ${formatSuggestion(s)}   (${issueLabel(s)})`).join("\n");
}

/** Título e corpo da notificação de desktop. */
export function formatNotification(result) {
  const n = result.suggestions.length;
  const first = result.suggestions[0];
  const label = first.from.length > 28 ? `${first.from.slice(0, 26)}…` : first.from;
  return {
    summary: `✏️ ${n === 1 ? `"${label}"` : `${n} sugestões`} · ${first.lang}`,
    body: result.suggestions.map(formatSuggestion).join("\n"),
  };
}

/** Aviso de resposta do agente fora do idioma configurado. */
export function formatOutputNotice({ expected, detected }) {
  return {
    summary: "🌐 langcoach: resposta fora do idioma",
    body: `Esperado: ${expected} · veio: ${detected}`,
  };
}
