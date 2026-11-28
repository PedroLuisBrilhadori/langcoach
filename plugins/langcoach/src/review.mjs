// review.mjs — o que o log diz sobre a sua escrita: quanto escreveu em cada
// idioma e o que errou com mais frequência. É o insumo da revisão semanal — e
// dos exercícios que um agente monta a partir dele (skill langcoach-review).

const DAY = 86_400_000;

/**
 * @param {object[]} events eventos do log (log.mjs)
 * @param {{ since: number, now?: number }} opts
 */
export function summarize(events, { since, now = Date.now() }) {
  const recent = events.filter((e) => Date.parse(e.ts) >= since);
  const texts = recent.filter((e) => e.kind === "prompt" || e.kind === "commit");
  const outputs = recent.filter((e) => e.kind === "output");

  const chars = {};
  for (const e of texts) {
    for (const [lang, n] of Object.entries(e.langs ?? {})) chars[lang] = (chars[lang] ?? 0) + n;
  }
  const checked = Object.entries(chars).filter(([lang]) => lang !== "und");
  const total = checked.reduce((n, [, v]) => n + v, 0);

  const recurring = new Map();
  for (const e of texts) {
    for (const s of e.suggestions ?? []) {
      const key = `${s.from.toLowerCase()}|${s.candidates.join("|")}`;
      const entry = recurring.get(key) ?? { from: s.from, candidates: s.candidates, issueType: s.issueType, count: 0 };
      entry.count++;
      recurring.set(key, entry);
    }
  }

  return {
    days: Math.max(1, Math.round((now - since) / DAY)),
    prompts: recent.filter((e) => e.kind === "prompt").length,
    commits: recent.filter((e) => e.kind === "commit").length,
    texts: texts.length,
    withSuggestions: texts.filter((e) => e.suggestions?.length).length,
    suggestions: texts.reduce((n, e) => n + (e.suggestions?.length ?? 0), 0),
    chars: Object.fromEntries(checked.sort((a, b) => b[1] - a[1])),
    total,
    recurring: [...recurring.values()].sort((a, b) => b.count - a.count || a.from.localeCompare(b.from)),
    outputs: { checked: outputs.length, violations: outputs.filter((o) => !o.ok).length },
    errors: recent.filter((e) => e.error).length,
    // detalhe só no --json: o texto resumido só conta
    failures: recent
      .filter((e) => e.error)
      .map((e) => ({ ts: e.ts, kind: e.hook ? `hook:${e.hook}` : e.kind, error: e.error, detail: e.detail ?? null })),
  };
}

const pct = (n, total) => (total ? `${Math.round((n / total) * 100)}%` : "—");

/** Relatório em texto (pt-BR), o que `langcoach review` imprime. */
export function formatSummary(s, { top = 8 } = {}) {
  const lines = [`langcoach · últimos ${s.days} dias`, ""];
  if (!s.texts) {
    lines.push("  Nada conferido nesse período ainda.");
    return lines.join("\n");
  }
  const written = Object.entries(s.chars).map(([lang, n]) => `${n} car. em ${lang} (${pct(n, s.total)})`);
  lines.push(`  Escrito         ${written.join(" · ") || "—"}`);
  lines.push(`  Prompts         ${s.prompts} conferidos · ${s.withSuggestions} com sugestão · ${s.suggestions} sugestões`);
  if (s.commits) lines.push(`  Commits         ${s.commits} conferidos`);
  if (s.outputs.checked) {
    lines.push(`  Saída do agente ${s.outputs.checked} respostas · ${s.outputs.violations} fora do idioma configurado`);
  }
  if (s.recurring.length) {
    lines.push("", "  Erros recorrentes:");
    for (const r of s.recurring.slice(0, top)) {
      lines.push(`    ${String(r.count).padStart(3)}×  ${r.from} → ${r.candidates.join(" · ")}`);
    }
  } else {
    lines.push("", "  Nenhum erro recorrente no período. 🎉");
  }
  if (s.errors) lines.push("", `  ⚠️  ${s.errors} falha(s) registrada(s) — veja com \`langcoach review --json\``);
  return lines.join("\n");
}
