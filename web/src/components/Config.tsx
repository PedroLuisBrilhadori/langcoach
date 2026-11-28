import { useEffect, useState } from 'react';

import {
  api,
  type AgentsSyncResponse,
  type Config,
  type ConfigResponse,
  type OutputRule,
  type RepoResponse,
  type RulesTestResponse,
} from '../lib/api.js';
import { outputOf } from '../lib/api.js';
import {
  button,
  buttonPrimary,
  Card,
  ErrorBox,
  Field,
  input,
  LanguageSelect,
  Loading,
  OkBox,
  reportError,
  td,
  th,
} from '../lib/ui.js';

const COMMIT_MODES: Array<{ value: 'off' | 'warn' | 'strict'; label: string }> = [
  { value: 'off', label: 'off — não confere' },
  { value: 'warn', label: 'warn — avisa' },
  { value: 'strict', label: 'strict — bloqueia' },
];

/** Validação local do glob: o contrato proíbe `/` inicial, `..` e caminho absoluto. */
function rulePathProblem(path: string): string | null {
  if (!path.trim()) return 'O caminho da regra não pode ser vazio.';
  if (path.startsWith('/')) return 'O caminho é relativo à raiz do repo: sem barra inicial.';
  if (path.split('/').includes('..')) return 'O caminho não pode conter `..`.';
  return null;
}

// ───────────────────────── Config global ─────────────────────────

interface GlobalDraft {
  targets: string;
  disabledRules: string;
  perPrompt: string;
  perHour: string;
  minWords: string;
  notify: boolean;
  commits: 'off' | 'warn' | 'strict';
  ignore: string[];
  corrections: Record<string, string>;
  repos: string[];
  outputDefault: string;
  /** Regras globais que o painel não edita: vão de volta intactas. */
  globalRules: OutputRule[];
  /** Chaves que o painel não conhece: preservadas no PUT. */
  rest: Record<string, unknown>;
}

function draftFrom(config: Config): GlobalDraft {
  const known = new Set([
    'targets',
    'disabledRules',
    'limits',
    'notify',
    'commits',
    'ignore',
    'corrections',
    'repos',
    'output',
  ]);
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(config)) if (!known.has(k)) rest[k] = v;
  const output = typeof config.output === 'string' ? { default: config.output } : (config.output ?? {});
  return {
    targets: (config.targets ?? []).join(', '),
    disabledRules: (config.disabledRules ?? []).join(', '),
    perPrompt: String(config.limits?.perPrompt ?? ''),
    perHour: String(config.limits?.perHour ?? ''),
    minWords: String(config.limits?.minWords ?? ''),
    notify: config.notify === true,
    commits: config.commits ?? 'warn',
    ignore: [...(config.ignore ?? [])],
    corrections: { ...config.corrections },
    repos: [...(config.repos ?? [])],
    outputDefault: output.default ?? '',
    globalRules: (output.rules ?? []).map((r) => ({
      path: r.path,
      language: r.language,
      enforce: r.enforce === true,
    })),
    rest,
  };
}

/** Config completo para o PUT — `output` vai sempre como objeto. */
function payloadFrom(d: GlobalDraft): Config | string {
  const perPrompt = Number(d.perPrompt);
  const perHour = Number(d.perHour);
  const minWords = Number(d.minWords);
  if (!Number.isFinite(perPrompt) || !Number.isFinite(perHour) || !Number.isFinite(minWords)) {
    return 'Os limites precisam ser números.';
  }
  return {
    ...d.rest,
    targets: d.targets.split(',').map((s) => s.trim()).filter(Boolean),
    disabledRules: d.disabledRules.split(',').map((s) => s.trim()).filter(Boolean),
    limits: { perPrompt, perHour, minWords },
    notify: d.notify,
    commits: d.commits,
    ignore: d.ignore,
    corrections: d.corrections,
    repos: d.repos,
    output: { default: d.outputDefault, rules: d.globalRules },
  };
}

function splitList(text: string): string[] {
  return text.split(',').map((s) => s.trim()).filter(Boolean);
}

function GlobalConfig({
  saved,
  selected,
  onSelect,
  onSaved,
  onRepoRemoved,
}: {
  saved: ConfigResponse | null;
  selected: string | null;
  onSelect: (path: string) => void;
  onSaved: (c: ConfigResponse) => void;
  onRepoRemoved: () => void;
}) {
  const [draft, setDraft] = useState<GlobalDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newRepo, setNewRepo] = useState('');
  const [newFrom, setNewFrom] = useState('');
  const [newTo, setNewTo] = useState('');

  // `saved` vem do servidor; o rascunho local nasce dele e ignora atualizações
  // enquanto a pessoa edita (o botão "Descartar" re-carrega).
  useEffect(() => {
    setDraft(draftFrom(saved!.config));
  }, [saved]);

  function patch(p: Partial<GlobalDraft>) {
    setDraft((cur) => (cur ? { ...cur, ...p } : cur));
    setNotice(null);
  }

  async function save(next?: GlobalDraft): Promise<ConfigResponse | null> {
    const source = next ?? draft;
    if (!source) return null;
    const payload = payloadFrom(source);
    if (typeof payload === 'string') {
      setError(payload);
      return null;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api<ConfigResponse>('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      onSaved(res);
      return res;
    } catch (cause) {
      reportError(setError)(cause);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function addRepo() {
    const path = newRepo.trim();
    if (!path.startsWith('/')) {
      setError('O diretório precisa ser um caminho absoluto (começa com `/`).');
      return;
    }
    if (draft!.repos.includes(path)) {
      setError('Este diretório já está cadastrado.');
      return;
    }
    const next = { ...draft!, repos: [...draft!.repos, path] };
    setDraft(next);
    const res = await save(next);
    if (res) {
      setNewRepo('');
      onSelect(path);
    }
  }

  async function removeRepo(path: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api<{ ok: true }>(`/api/repo?path=${encodeURIComponent(path)}`, { method: 'DELETE' });
      onRepoRemoved();
    } catch (cause) {
      reportError(setError)(cause);
    } finally {
      setBusy(false);
    }
  }

  if (!draft) return null;

  const correctionRows = Object.entries(draft.corrections);

  return (
    <div className="space-y-4">
      {error && <ErrorBox error={error} />}
      {notice && <OkBox>{notice}</OkBox>}

      <Card title="Config global">
        <p className="mb-3 font-mono text-xs text-zinc-500">{saved!.path}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Idiomas-alvo (tags, separadas por vírgula)">
            <input
              className={input}
              value={draft.targets}
              placeholder="en, es"
              onChange={(e) => patch({ targets: e.target.value })}
            />
          </Field>
          <Field label="Idioma de saída do agente (padrão)">
            <LanguageSelect
              value={draft.outputDefault}
              allowEmpty
              emptyLabel="— sem padrão (segue o idioma da conversa)"
              onChange={(tag) => patch({ outputDefault: tag })}
            />
          </Field>
          <Field label="Limite por prompt">
            <input
              type="number"
              className={input}
              value={Number.isFinite(Number(draft.perPrompt)) ? draft.perPrompt : ''}
              onChange={(e) => patch({ perPrompt: e.target.value })}
            />
          </Field>
          <Field label="Limite por hora">
            <input
              type="number"
              className={input}
              value={Number.isFinite(Number(draft.perHour)) ? draft.perHour : ''}
              onChange={(e) => patch({ perHour: e.target.value })}
            />
          </Field>
          <Field label="Mínimo de palavras para conferir">
            <input
              type="number"
              className={input}
              value={Number.isFinite(Number(draft.minWords)) ? draft.minWords : ''}
              onChange={(e) => patch({ minWords: e.target.value })}
            />
          </Field>
          <Field label="Modo de commit">
            <select
              className={input}
              value={draft.commits}
              onChange={(e) => patch({ commits: e.target.value as GlobalDraft['commits'] })}
            >
              {COMMIT_MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </Field>
          <label className="flex items-center gap-2 text-sm text-zinc-700 sm:col-span-2">
            <input
              type="checkbox"
              checked={draft.notify}
              onChange={(e) => patch({ notify: e.target.checked })}
            />
            Notificar (fora do terminal)
          </label>
          <Field label="Regras desativadas do LanguageTool (separadas por vírgula)">
            <input
              className={`${input} font-mono`}
              value={draft.disabledRules}
              onChange={(e) => patch({ disabledRules: e.target.value })}
            />
          </Field>
        </div>

        <h3 className="mt-5 mb-2 text-sm font-medium text-zinc-800">Termos seus (ignore)</h3>
        <TermList
          values={draft.ignore}
          onChange={(ignore) => patch({ ignore })}
          placeholder="Qwen, zcode"
          label="termo a ignorar"
        />

        <h3 className="mt-5 mb-2 text-sm font-medium text-zinc-800">Correções fixas</h3>
        <p className="mb-2 text-xs text-zinc-500">
          Escreveu → correção. Usado antes do LanguageTool.
        </p>
        <div className="space-y-2">
          {correctionRows.map(([from, to]) => (
            <div key={from} className="flex items-center gap-2">
              <input
                className={`${input} w-40 font-mono`}
                value={from}
                aria-label="Você escreveu"
                onChange={(e) => {
                  const corrections = { ...draft.corrections };
                  delete corrections[from];
                  corrections[e.target.value] = to;
                  patch({ corrections });
                }}
              />
              <span className="text-zinc-400">→</span>
              <input
                className={`${input} w-40 font-mono`}
                value={to}
                aria-label="Correção"
                onChange={(e) =>
                  patch({ corrections: { ...draft.corrections, [from]: e.target.value } })
                }
              />
              <button
                type="button"
                className={button}
                onClick={() => {
                  const corrections = { ...draft.corrections };
                  delete corrections[from];
                  patch({ corrections });
                }}
              >
                Remover
              </button>
            </div>
          ))}
          {correctionRows.length === 0 && (
            <p className="text-xs text-zinc-500">Nenhuma correção fixa.</p>
          )}
          <div className="flex items-center gap-2">
            <input
              className={`${input} w-40 font-mono`}
              value={newFrom}
              placeholder="palavra como você escreve"
              aria-label="Nova correção: você escreveu"
              onChange={(e) => setNewFrom(e.target.value)}
            />
            <span className="text-zinc-400">→</span>
            <input
              className={`${input} w-40 font-mono`}
              value={newTo}
              placeholder="grafia certa"
              aria-label="Nova correção: grafia certa"
              onChange={(e) => setNewTo(e.target.value)}
            />
            <button
              type="button"
              className={button}
              disabled={!newFrom.trim() || !newTo.trim()}
              onClick={() => {
                patch({ corrections: { ...draft.corrections, [newFrom.trim()]: newTo.trim() } });
                setNewFrom('');
                setNewTo('');
              }}
            >
              Adicionar correção
            </button>
          </div>
          {splitList(draft.targets).length === 0 && (
            <p className="mt-2 text-xs text-amber-700">Sem idiomas-alvo, nada é sugerido.</p>
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={buttonPrimary}
            disabled={busy}
            onClick={async () => {
              const res = await save();
              if (res) setNotice('Config global salvo.');
            }}
          >
            Salvar config global
          </button>
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() => {
              setDraft(draftFrom(saved!.config));
              setError(null);
            }}
          >
            Descartar alterações
          </button>
          {busy && <span className="text-xs text-zinc-500">salvando…</span>}
        </div>
      </Card>

      <Card title="Diretórios">
        <ul className="divide-y divide-zinc-100">
          {draft.repos.length === 0 && (
            <li className="py-2 text-sm text-zinc-500">
              Nenhum diretório cadastrado. Adicione um abaixo para configurar regras por caminho.
            </li>
          )}
          {draft.repos.map((path) => (
            <li
              key={path}
              className="flex flex-wrap items-center gap-2 py-2"
            >
              <button
                type="button"
                className={
                  'truncate rounded px-2 py-1 text-left font-mono text-sm hover:bg-zinc-100 ' +
                  (path === selected ? 'bg-zinc-100 font-semibold text-zinc-900' : 'text-zinc-700')
                }
                onClick={() => onSelect(path)}
              >
                {path}
              </button>
              <button
                type="button"
                className={`${button} ml-auto`}
                disabled={busy}
                onClick={() => void removeRepo(path)}
              >
                Remover
              </button>
            </li>
          ))}
        </ul>
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <Field label="Novo diretório (caminho absoluto)">
            <input
              className={`${input} w-80 font-mono`}
              value={newRepo}
              placeholder="/home/voce/projetos/app"
              onChange={(e) => setNewRepo(e.target.value)}
            />
          </Field>
          <button
            type="button"
            className={button}
            disabled={busy || newRepo.trim() === ''}
            onClick={() => void addRepo()}
          >
            Adicionar
          </button>
          <span className="text-xs text-zinc-500">
            Adicionar salva o config global e cadastra o diretório na lista.
          </span>
        </div>
      </Card>
    </div>
  );
}

function TermList({
  values,
  onChange,
  placeholder,
  label,
}: {
  values: string[];
  onChange: (v: string[]) => void;
  placeholder: string;
  label: string;
}) {
  const [text, setText] = useState('');
  return (
    <div className="flex flex-wrap items-center gap-2">
      {values.length === 0 && <span className="text-xs text-zinc-500">Lista vazia.</span>}
      {values.map((v, i) => (
        <span
          key={`${v}-${i}`}
          className="flex items-center gap-1 rounded bg-zinc-100 px-2 py-1 font-mono text-sm text-zinc-800"
        >
          {v}
          <button
            type="button"
            aria-label={`Remover ${v}`}
            className="px-1 text-zinc-400 hover:text-red-700"
            onClick={() => onChange(values.filter((_, j) => j !== i))}
          >
            ×
          </button>
        </span>
      ))}
      <input
        className={`${input} w-40 font-mono`}
        value={text}
        placeholder={placeholder}
        aria-label={label}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && text.trim()) {
            onChange([...values, text.trim()]);
            setText('');
          }
        }}
      />
      <button
        type="button"
        className={button}
        disabled={!text.trim()}
        onClick={() => {
          onChange([...values, text.trim()]);
          setText('');
        }}
      >
        Adicionar
      </button>
      <span className="text-xs text-zinc-500">Enter adiciona.</span>
    </div>
  );
}

// ───────────────────────── Por diretório ─────────────────────────

interface RuleRow {
  path: string;
  language: string;
  enforce: boolean;
}

/** Rascunho de uma linha em edição (nova ou existente). */
interface RuleEdit {
  index: number | null;
  path: string;
  language: string;
  enforce: boolean;
}

function emptyEdit(): RuleEdit {
  return { index: null, path: '', language: '', enforce: false };
}

function RepoConfig({ path }: { path: string }) {
  const [data, setData] = useState<RepoResponse | null>(null);
  const [rules, setRules] = useState<RuleRow[]>([]);
  const [defaultLang, setDefaultLang] = useState('');
  const [enforceReply, setEnforceReply] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<RuleEdit | null>(null);

  const [testPath, setTestPath] = useState('');
  const [testResult, setTestResult] = useState<RulesTestResponse | null>(null);

  const [sync, setSync] = useState<AgentsSyncResponse | null>(null);

  async function load() {
    setBusy(true);
    setError(null);
    setNotice(null);
    setSync(null);
    setTestResult(null);
    try {
      const res = await api<RepoResponse>(`/api/repo?path=${encodeURIComponent(path)}`);
      apply(res);
    } catch (cause) {
      reportError(setError)(cause);
      setData(null);
    } finally {
      setBusy(false);
    }
  }

  function apply(res: RepoResponse) {
    setData(res);
    setRules(
      outputOf(res.config).rules.map((r) => ({
        path: r.path,
        language: r.language,
        enforce: r.enforce === true,
      })),
    );
    setDefaultLang(outputOf(res.config).default);
    const rawOutput = res.config?.output;
    setEnforceReply(!(typeof rawOutput === 'object' && rawOutput?.enforceReply === false));
    setEdit(null);
  }

  // Recarrega ao trocar de diretório; `load` só depende de `path`.
  useEffect(() => {
    setData(null);
    void load();
  }, [path]);

  const conflictPaths = new Set((data?.conflicts ?? []).map((c) => c.path));
  const savedOutput = outputOf(data?.config);
  const savedRaw = data?.config?.output;
  const dirty =
    JSON.stringify({ ...toOutput(), default: defaultLang.trim() }) !==
    JSON.stringify({
      rules: savedOutput.rules,
      default: savedOutput.default.trim(),
      ...(savedOutput.default.trim()
        ? { enforceReply: !(typeof savedRaw === 'object' && savedRaw?.enforceReply === false) }
        : {}),
    });

  /** O PUT manda o arquivo do repo inteiro: config lido + `output` como objeto.
   *  `default` vazio não vai no arquivo — senão sombrearia o default global
   *  com uma string vazia. */
  function toOutput(): { default?: string; enforceReply?: boolean; rules: RuleRow[] } {
    const trimmed = defaultLang.trim();
    // enforceReply só tem efeito com um padrão definido neste diretório
    return { ...(trimmed ? { default: trimmed, enforceReply } : {}), rules };
  }

  function commitEdit(): boolean {
    if (!edit) return false;
    const problem = rulePathProblem(edit.path);
    if (problem) {
      setError(problem);
      return false;
    }
    const row: RuleRow = { path: edit.path.trim(), language: edit.language.trim(), enforce: edit.enforce };
    if (!row.language) {
      setError('A regra precisa de um idioma.');
      return false;
    }
    const dup = rules.findIndex((r) => r.path === row.path);
    if (dup !== -1 && dup !== edit.index) {
      setError(`Já existe uma regra para "${row.path}".`);
      return false;
    }
    setRules((cur) => (edit.index === null ? [...cur, row] : cur.map((r, i) => (i === edit.index ? row : r))));
    setEdit(null);
    setError(null);
    return true;
  }

  async function save() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api<RepoResponse>(`/api/repo?path=${encodeURIComponent(path)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(data?.config ?? {}), output: toOutput() }),
      });
      apply(res);
      setNotice('Arquivo do repositório salvo.');
    } catch (cause) {
      reportError(setError)(cause);
    } finally {
      setBusy(false);
    }
  }

  async function runTest() {
    setBusy(true);
    setError(null);
    setTestResult(null);
    try {
      setTestResult(
        await api<RulesTestResponse>('/api/rules/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ repo: path, path: testPath.trim() }),
        }),
      );
    } catch (cause) {
      reportError(setError)(cause);
    } finally {
      setBusy(false);
    }
  }

  async function syncAgents(applyNow: boolean) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api<AgentsSyncResponse>('/api/agents/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repo: path, apply: applyNow }),
      });
      setSync(res);
      if (applyNow && res.written) {
        setNotice(`Bloco gravado em ${res.file}.`);
        // `inSync` e o resto vêm do GET
        const fresh = await api<RepoResponse>(`/api/repo?path=${encodeURIComponent(path)}`);
        apply(fresh);
      }
    } catch (cause) {
      reportError(setError)(cause);
    } finally {
      setBusy(false);
    }
  }

  if (!data) {
    return (
      <div className="space-y-4">
        {error && <ErrorBox error={error} />}
        {!error && <Loading what={`a configuração de ${path}`} />}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {error && <ErrorBox error={error} />}
      {notice && <OkBox>{notice}</OkBox>}

      {!data.hasConfig && (
        <p className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Este diretório ainda não tem <span className="font-mono">.langcoach.json</span>. As regras
          abaixo valem só depois de salvar.
        </p>
      )}

      <Card
        title={
          <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span>{data.name}</span>
            <span className="font-mono text-xs font-normal text-zinc-500">{data.path}</span>
          </span>
        }
      >
        <Field label="Idioma de saída padrão neste diretório">
          <LanguageSelect
            className="w-72"
            value={defaultLang}
            allowEmpty
            emptyLabel="— vazio usa o padrão global"
            onChange={setDefaultLang}
          />
          <label className="mt-2 flex items-center gap-2 text-sm text-zinc-800">
            <input
              type="checkbox"
              checked={enforceReply}
              disabled={!defaultLang.trim()}
              onChange={(e) => setEnforceReply(e.target.checked)}
            />
            Garantir este idioma nas respostas da conversa
          </label>
          <p className="mt-1 text-xs text-zinc-500">
            Com a garantia, resposta em outro idioma é devolvida ao agente refazer (uma vez por turno; gasta
            token só nesse caso). Desligado, o idioma é só preferência e fica registrado quando sair diferente.
          </p>
        </Field>

        <h3 className="mt-5 mb-2 text-sm font-medium text-zinc-800">
          Regras de idioma de saída por caminho
        </h3>
        <table className="w-full">
          <thead>
            <tr>
              <th className={th}>Caminho (glob, relativo à raiz)</th>
              <th className={th}>Idioma</th>
              <th className={th}>Exigir</th>
              <th className={th} aria-label="Ações" />
            </tr>
          </thead>
          <tbody>
            {rules.map((r, i) =>
              edit?.index === i ? (
                <RuleEditor key={r.path} edit={edit} setEdit={setEdit} onConfirm={commitEdit} onCancel={() => setEdit(null)} />
              ) : (
                <tr
                  key={r.path}
                  className={
                    'border-t border-zinc-100 ' +
                    (conflictPaths.has(r.path) ? 'bg-amber-50' : '')
                  }
                >
                  <td className={`${td} font-mono`}>
                    {r.path}
                    {conflictPaths.has(r.path) && (
                      <span className="ml-2 rounded bg-amber-200 px-1.5 py-0.5 font-sans text-xs text-amber-900">
                        conflito
                      </span>
                    )}
                  </td>
                  <td className={td}>{r.language}</td>
                  <td className={td}>{r.enforce ? 'sim' : 'não'}</td>
                  <td className={`${td} whitespace-nowrap text-right`}>
                    <button
                      type="button"
                      className={button}
                      disabled={edit !== null}
                      onClick={() => setEdit({ index: i, path: r.path, language: r.language, enforce: r.enforce })}
                    >
                      Editar
                    </button>
                    <button
                      type="button"
                      className={`${button} ml-2`}
                      disabled={edit !== null}
                      onClick={() => setRules((cur) => cur.filter((_, j) => j !== i))}
                    >
                      Remover
                    </button>
                  </td>
                </tr>
              ),
            )}
            {edit?.index === null && (
              <RuleEditor key="__new" edit={edit} setEdit={setEdit} onConfirm={commitEdit} onCancel={() => setEdit(null)} />
            )}
          </tbody>
        </table>
        {rules.length === 0 && edit === null && (
          <p className="py-2 text-xs text-zinc-500">Sem regras: tudo usa o idioma padrão.</p>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {edit === null && (
            <button type="button" className={button} disabled={busy} onClick={() => setEdit(emptyEdit())}>
              Adicionar regra
            </button>
          )}
          <button
            type="button"
            className={buttonPrimary}
            disabled={busy || edit !== null || !dirty}
            onClick={() => void save()}
          >
            Salvar regras
          </button>
          <button
            type="button"
            className={button}
            disabled={busy || !dirty}
            onClick={() => apply(data)}
          >
            Descartar alterações
          </button>
          {edit !== null && (
            <span className="text-xs text-zinc-500">Confirme ou cancele a regra em edição.</span>
          )}
          {busy && <span className="text-xs text-zinc-500">aguardando o servidor…</span>}
        </div>
      </Card>

      {(data.conflicts?.length ?? 0) > 0 && (
        <Card title="Conflitos">
          <p className="mb-2 text-sm text-zinc-600">
            O caminho casa com duas regras de mesma especificidade e consequências diferentes.
            Ajuste os globs até só uma casar.
          </p>
          <ul className="space-y-2 text-sm">
            {data.conflicts.map((c, i) => (
              <li key={`${c.path}-${i}`}>
                <span className="font-mono font-semibold">{c.path}</span>
                <ul className="ml-4 list-disc">
                  {c.rules.map((r, j) => (
                    <li key={j}>
                      <span className="font-mono">{r.path}</span> → {r.language} ({r.scope})
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Testar um caminho">
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Caminho de arquivo relativo à raiz do diretório">
            <input
              className={`${input} w-80 font-mono`}
              value={testPath}
              placeholder="docs/runbook.md"
              onChange={(e) => setTestPath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && testPath.trim()) void runTest();
              }}
            />
          </Field>
          <button type="button" className={button} disabled={busy || !testPath.trim()} onClick={() => void runTest()}>
            Testar
          </button>
          <span className="text-xs text-zinc-500">Confere as regras salvas no arquivo.</span>
        </div>
        {testResult && (
          <div className="mt-3 rounded bg-zinc-50 p-3 text-sm">
            {testResult.conflict.length > 0 ? (
              <>
                <p className="font-medium text-amber-800">Conflito: o caminho casa com mais de uma regra.</p>
                <ul className="ml-4 mt-1 list-disc">
                  {testResult.conflict.flatMap((c) =>
                    c.rules.map((r, j) => (
                      <li key={`${r.path}-${j}`}>
                        <span className="font-mono">{r.path}</span> → {r.language} ({r.scope})
                      </li>
                    )),
                  )}
                </ul>
              </>
            ) : testResult.resolution ? (
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                <dt className="text-zinc-500">Idioma</dt>
                <dd className="font-semibold">{testResult.resolution.language || '(não definido)'}</dd>
                <dt className="text-zinc-500">Exigir</dt>
                <dd>{testResult.resolution.enforce ? 'sim' : 'não'}</dd>
                <dt className="text-zinc-500">Origem</dt>
                <dd>
                  {testResult.resolution.source === 'rule' ? 'regra' : 'padrão'}
                  {testResult.resolution.pattern && (
                    <>
                      {' '}
                      — <span className="font-mono">{testResult.resolution.pattern}</span>
                    </>
                  )}
                  {' · '}
                  {testResult.resolution.scope === 'repo' ? 'repo' : 'global'}
                </dd>
              </dl>
            ) : (
              <p className="text-zinc-600">Nenhuma resolução para este caminho.</p>
            )}
          </div>
        )}
      </Card>

      <Card title="AGENTS.md">
        <p className="mb-2 text-sm text-zinc-600">
          Gera o bloco de idioma de saída no{' '}
          <span className="font-mono">{data.agents.file}</span>. Primeiro o plano; só grava no
          segundo clique.
        </p>
        <ul className="mb-2 text-xs text-zinc-500">
          <li>arquivo: {data.agents.exists ? 'existe' : 'ainda não existe'}</li>
          <li>bloco: {data.agents.inSync ? 'em dia' : 'fora de sincronia'}</li>
        </ul>
        {sync && (
          <div className="mb-3 rounded bg-zinc-50 p-3 text-sm">
            <p className="font-medium text-zinc-800">
              {sync.changed ? 'O bloco será alterado:' : 'Nada a alterar — plano:'}
            </p>
            {sync.plan.length === 0 ? (
              <p className="text-zinc-500">Plano vazio.</p>
            ) : (
              <ol className="ml-4 mt-1 list-decimal">
                {sync.plan.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={button} disabled={busy} onClick={() => void syncAgents(false)}>
            Ver plano
          </button>
          {sync?.changed && (
            <button type="button" className={buttonPrimary} disabled={busy} onClick={() => void syncAgents(true)}>
              Aplicar
            </button>
          )}
        </div>
      </Card>
    </div>
  );
}

function RuleEditor({
  edit,
  setEdit,
  onConfirm,
  onCancel,
}: {
  edit: RuleEdit;
  setEdit: (e: RuleEdit) => void;
  onConfirm: () => boolean;
  onCancel: () => void;
}) {
  return (
    <tr className="border-t border-zinc-100 bg-zinc-50">
      <td className={td}>
        <input
          className={`${input} w-full min-w-48 font-mono`}
          value={edit.path}
          placeholder="docs/**"
          autoFocus
          onChange={(e) => setEdit({ ...edit, path: e.target.value })}
        />
      </td>
      <td className={td}>
        <LanguageSelect
          className="w-44"
          value={edit.language}
          allowEmpty
          emptyLabel="— escolha"
          onChange={(tag) => setEdit({ ...edit, language: tag })}
        />
      </td>
      <td className={td}>
        <input
          type="checkbox"
          checked={edit.enforce}
          onChange={(e) => setEdit({ ...edit, enforce: e.target.checked })}
        />
      </td>
      <td className={`${td} whitespace-nowrap text-right`}>
        <button
          type="button"
          className={buttonPrimary}
          onClick={() => {
            onConfirm();
          }}
        >
          OK
        </button>
        <button type="button" className={`${button} ml-2`} onClick={onCancel}>
          Cancelar
        </button>
      </td>
    </tr>
  );
}

// ───────────────────────── Aba completa ─────────────────────────

const REPO_KEY = 'langcoach.repo';

export function Config() {
  const [global, setGlobal] = useState<ConfigResponse | null>(null);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(() => localStorage.getItem(REPO_KEY));

  async function loadGlobal() {
    setGlobalError(null);
    try {
      setGlobal(await api<ConfigResponse>('/api/config'));
    } catch (cause) {
      reportError(setGlobalError)(cause);
      setGlobal(null);
    }
  }

  useEffect(() => {
    void loadGlobal();
  }, []);

  function select(path: string) {
    setSelected(path);
    localStorage.setItem(REPO_KEY, path);
  }

  const repos = global?.config.repos ?? [];
  // Seleção guardada que saiu da lista volta para a primeira entrada.
  const effective: string | null =
    selected && repos.includes(selected) ? selected : (repos[0] ?? null);

  if (globalError) {
    return (
      <div className="space-y-4">
        <ErrorBox error={globalError} />
        <button type="button" className={button} onClick={() => void loadGlobal()}>
          Tentar de novo
        </button>
      </div>
    );
  }
  if (!global) return <Loading what="o config global" />;

  return (
    <div className="space-y-4">
      <GlobalConfig
        saved={global}
        selected={effective}
        onSelect={select}
        onSaved={setGlobal}
        onRepoRemoved={() => void loadGlobal()}
      />
      {effective ? (
        <RepoConfig path={effective} />
      ) : null}
    </div>
  );
}
