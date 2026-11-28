import { useEffect, useState } from 'react';

import { api, type Review } from '../lib/api.js';
import { Card, ErrorBox, Loading, reportError, th, td } from '../lib/ui.js';

const DAYS = [1, 7, 30];
const ISSUE: Record<string, string> = {
  typos: 'Ortografia',
  misspelling: 'Ortografia',
  grammar: 'Gramática',
  style: 'Estilo',
  typography: 'Tipografia',
};

function fmtInt(n: number): string {
  return n.toLocaleString('pt-BR');
}

export function Progress() {
  const [days, setDays] = useState(7);
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setReview(null);
    setError(null);
    api<Review>(`/api/review?days=${days}`)
      .then((r) => {
        if (!cancelled) setReview(r);
      })
      .catch((cause) => {
        if (!cancelled) reportError(setError)(cause);
      });
    return () => {
      cancelled = true;
    };
  }, [days]);

  const chars = Object.entries(review?.chars ?? {});
  const totalChars = chars.reduce((n, [, v]) => n + v, 0);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-sm text-zinc-600">
        <span>Período:</span>
        {DAYS.map((d) => (
          <button
            key={d}
            type="button"
            aria-pressed={days === d}
            onClick={() => setDays(d)}
            className={
              'rounded border px-3 py-1 ' +
              (days === d
                ? 'border-zinc-800 bg-zinc-800 text-white'
                : 'border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-100')
            }
          >
            {d} {d === 1 ? 'dia' : 'dias'}
          </button>
        ))}
      </div>

      {error && <ErrorBox error={error} />}
      {!review && !error && <Loading what="o progresso" />}
      {review && (
        <>
          <Card title="Últimos {days} dias">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-xs text-zinc-500">Prompts conferidos</dt>
                <dd className="text-lg font-semibold text-zinc-900">{fmtInt(review.prompts)}</dd>
              </div>
              <div>
                <dt className="text-xs text-zinc-500">Commits conferidos</dt>
                <dd className="text-lg font-semibold text-zinc-900">{fmtInt(review.commits)}</dd>
              </div>
              <div>
                <dt className="text-xs text-zinc-500">Sugestões</dt>
                <dd className="text-lg font-semibold text-zinc-900">{fmtInt(review.suggestions)}</dd>
              </div>
              <div>
                <dt className="text-xs text-zinc-500">Textos com sugestão</dt>
                <dd className="text-lg font-semibold text-zinc-900">
                  {fmtInt(review.withSuggestions ?? 0)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-zinc-500">Falhas (LT fora do ar, erros)</dt>
                <dd className="text-lg font-semibold text-zinc-900">{fmtInt(review.failures.length)}</dd>
              </div>
            </dl>
          </Card>

          <Card title="Texto escrito por idioma">
            {chars.length === 0 ? (
              <p className="text-sm text-zinc-500">Nada registrado neste período.</p>
            ) : (
              <table className="w-full">
                <thead>
                  <tr>
                    <th className={th}>Idioma</th>
                    <th className={th}>Caracteres</th>
                    <th className={th}>Participação</th>
                  </tr>
                </thead>
                <tbody>
                  {chars.map(([lang, n]) => (
                    <tr key={lang} className="border-t border-zinc-100">
                      <td className={td}>{lang}</td>
                      <td className={td}>{fmtInt(n)}</td>
                      <td className={`${td} text-zinc-500`}>
                        {totalChars ? `${Math.round((n / totalChars) * 100)}%` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>

          <Card title="Erros recorrentes (top 8)">
            {review.recurring.length === 0 ? (
              <p className="text-sm text-zinc-500">Nenhum erro recorrente neste período.</p>
            ) : (
              <table className="w-full">
                <thead>
                  <tr>
                    <th className={th}>Vezes</th>
                    <th className={th}>Você escreveu</th>
                    <th className={th}>Candidatos</th>
                    <th className={th}>Tipo</th>
                  </tr>
                </thead>
                <tbody>
                  {review.recurring.slice(0, 8).map((r, i) => (
                    <tr key={`${r.from}-${i}`} className="border-t border-zinc-100">
                      <td className={td}>{r.count}</td>
                      <td className={`${td} font-mono font-semibold`}>{r.from}</td>
                      <td className={`${td} font-mono`}>{r.candidates.join(' · ')}</td>
                      <td className={`${td} text-zinc-500`}>{ISSUE[r.issueType] ?? r.issueType}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
