import { useEffect, useState } from 'react';

import { api, type Feedback, type InboxItem } from '../lib/api.js';
import { button, buttonPrimary, Card, ErrorBox, input, Loading, reportError } from '../lib/ui.js';

const KIND: Record<string, string> = { prompt: 'prompt', commit: 'commit', stop: 'saída' };
const ISSUE: Record<string, string> = {
  typos: 'Ortografia',
  misspelling: 'Ortografia',
  grammar: 'Gramática',
  style: 'Estilo',
  typography: 'Tipografia',
  'non-conformance': 'Conformidade',
  confusion: 'Palavra trocada',
};
const VERDICT_LABEL: Record<Exclude<Feedback, null>, string> = {
  accepted: 'corrigido',
  rejected: 'estava certo',
  ignored: 'termo seu',
};

function fmtTs(ts: string | number): string {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? String(ts) : d.toLocaleString('pt-BR');
}

function Item({ item, onDone }: { item: InboxItem; onDone: (it: InboxItem) => void }) {
  // `to` pode vir vazio quando o LT não achou candidato; aí a pessoa digita.
  const [correction, setCorrection] = useState(item.to);
  const [busy, setBusy] = useState<Feedback>(null);
  const [error, setError] = useState<string | null>(null);
  const done = item.feedback;

  async function send(verdict: Exclude<Feedback, null>, withCorrection: boolean) {
    setBusy(verdict);
    setError(null);
    try {
      const body: { id: string; verdict: Exclude<Feedback, null>; correction?: string } = {
        id: item.id,
        verdict,
      };
      const trimmed = correction.trim();
      if (withCorrection && trimmed) body.correction = trimmed;
      const r = await api<{ ok: true; item: InboxItem }>('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      onDone(r.item ?? { ...item, feedback: verdict });
    } catch (cause) {
      reportError(setError)(cause);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-zinc-500">
        <span className="font-medium text-zinc-800">{item.project || 'sem projeto'}</span>
        <span>{KIND[item.kind] ?? item.kind}</span>
        <span>idioma {item.lang}</span>
        <span>{fmtTs(item.ts)}</span>
        {done && (
          <span className="rounded bg-zinc-100 px-2 py-0.5 font-medium text-zinc-700">
            {VERDICT_LABEL[done]}
          </span>
        )}
      </div>

      <p className="whitespace-pre-wrap text-sm text-zinc-900">{item.original}</p>
      {item.message && <p className="mt-1 text-sm text-zinc-600">{item.message}</p>}

      <p className="mt-2 text-sm text-zinc-700">
        Você escreveu <span className="font-mono font-semibold text-zinc-900">{item.from}</span>
        {item.candidates.length > 0 && (
          <>
            {' '}
            → candidatos:{' '}
            {item.candidates.map((c, i) => (
              <span key={`${c}-${i}`} className="mr-1 rounded bg-zinc-100 px-1 font-mono text-zinc-900">
                {c}
              </span>
            ))}
          </>
        )}
        <span className="ml-2 rounded border border-zinc-200 px-1.5 py-0.5 text-xs text-zinc-600">
          {ISSUE[item.issueType] ?? item.issueType}
        </span>
      </p>

      {error && (
        <div className="mt-3">
          <ErrorBox error={error} />
        </div>
      )}

      {!done && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <button type="button" className={button} disabled={busy !== null} onClick={() => void send('rejected', false)}>
            Estava certo
          </button>
          <button type="button" className={button} disabled={busy !== null} onClick={() => void send('ignored', false)}>
            É termo meu
          </button>
          <label className="text-xs text-zinc-500">
            Grafia correta
            <input
              className={`${input} ml-2 w-44 font-mono`}
              value={correction}
              onChange={(e) => setCorrection(e.target.value)}
              disabled={busy !== null}
            />
          </label>
          <button type="button" className={buttonPrimary} disabled={busy !== null} onClick={() => void send('accepted', true)}>
            Corrigir
          </button>
          {busy && <span className="text-xs text-zinc-500">salvando…</span>}
        </div>
      )}
    </Card>
  );
}

export function Inbox() {
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      setItems(await api<InboxItem[]>('/api/inbox?limit=50'));
    } catch (cause) {
      reportError(setError)(cause);
      setItems(null);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const pending = items?.filter((i) => !i.feedback).length ?? 0;

  return (
    <div className="space-y-4">
      <div className="flex items-baseline gap-3">
        <p className="text-sm text-zinc-600">
          {items ? `${items.length} sugestões recentes · ${pending} sem resposta` : ''}
        </p>
        <button type="button" className={button} onClick={() => void load()}>
          Atualizar
        </button>
      </div>
      {error && <ErrorBox error={error} />}
      {items === null && !error && <Loading what="as sugestões" />}
      {items?.length === 0 && (
        <p className="py-8 text-sm text-zinc-500">Nenhuma sugestão registrada até agora.</p>
      )}
      {items?.map((item) => (
        <Item
          key={item.id}
          item={item}
          onDone={(updated) =>
            setItems((cur) => cur?.map((i) => (i.id === item.id ? updated : i)) ?? cur)
          }
        />
      ))}
    </div>
  );
}
