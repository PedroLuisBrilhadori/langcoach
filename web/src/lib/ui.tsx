import { useEffect, useState, type ReactNode } from 'react';

import { api, errorMessage } from './api.js';

export const input =
  'rounded border border-zinc-300 bg-white px-2 py-1 text-sm text-zinc-900 ' +
  'focus:border-zinc-500 focus:outline-none disabled:bg-zinc-100 disabled:text-zinc-500';
const buttonShape = 'rounded border px-3 py-1 text-sm disabled:cursor-not-allowed disabled:opacity-50';
// Cor de fundo e de texto definidas por variante, sem sobrepor classes `text-*`:
// duas delas de mesma especificidade brigam pela ordem na folha do Tailwind.
export const button = `${buttonShape} border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-100`;
export const buttonPrimary = `${buttonShape} border-zinc-800 bg-zinc-800 text-white hover:bg-zinc-700`;
export const th = 'px-2 py-1 text-left text-xs font-medium text-zinc-500';
export const td = 'px-2 py-1 text-sm text-zinc-800';

export function Loading({ what }: { what: string }) {
  return <p className="py-8 text-sm text-zinc-500">Carregando {what}…</p>;
}

export function ErrorBox({ error }: { error: string }) {
  return (
    <p role="alert" className="rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
      {error}
    </p>
  );
}

export function OkBox({ children }: { children: ReactNode }) {
  return (
    <p className="rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
      {children}
    </p>
  );
}

export function Card({ title, children }: { title?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-zinc-200 bg-white p-4">
      {title && <h2 className="mb-3 text-base font-semibold text-zinc-900">{title}</h2>}
      {children}
    </section>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block text-sm text-zinc-700">
      <span className="mb-1 block text-xs font-medium text-zinc-500">{label}</span>
      {children}
    </label>
  );
}

/** `catch` padronizado: nunca engole a falha, mostra para a pessoa. */
export function reportError(setError: (m: string) => void) {
  return (cause: unknown) => setError(errorMessage(cause));
}

export interface LanguageOption {
  tag: string;
  name: string;
}

/** Variantes que vale a pena oferecer além da base (o servidor lista só a base). */
const VARIANTS: Record<string, string[]> = {
  en: ['en-US', 'en-GB'],
  pt: ['pt-BR', 'pt-PT'],
  de: ['de-AT', 'de-CH'],
  es: ['es-AR', 'es-MX'],
  fr: ['fr-CA'],
  zh: ['zh-CN', 'zh-TW'],
};

let languagesPromise: Promise<LanguageOption[]> | null = null;

function loadLanguages(): Promise<LanguageOption[]> {
  if (!languagesPromise) {
    // falha aqui não derruba a tela: o select fica só com o valor atual
    languagesPromise = api<LanguageOption[]>('/api/languages').catch(() => []);
  }
  return languagesPromise;
}

/** Select de idioma. O valor é a tag; um valor que não está na lista
 *  (ex.: "English", escrito à mão) continua aparecendo como opção. */
export function LanguageSelect({
  value,
  onChange,
  allowEmpty = false,
  emptyLabel = '—',
  className = '',
}: {
  value: string;
  onChange: (tag: string) => void;
  allowEmpty?: boolean;
  emptyLabel?: string;
  className?: string;
}) {
  const [options, setOptions] = useState<LanguageOption[]>([]);
  useEffect(() => {
    void loadLanguages().then(setOptions);
  }, []);
  const known = options.some((o) => o.tag === value);
  return (
    <select
      className={`${input} ${className}`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {allowEmpty && <option value="">{emptyLabel}</option>}
      {value && !known && <option value={value}>{value}</option>}
      {options.map((o) => (
        <optgroup key={o.tag} label={`${o.name} (${o.tag})`}>
          <option value={o.tag}>{o.name}</option>
          {(VARIANTS[o.tag] ?? []).map((v) => (
            <option key={v} value={v}>
              {o.name} — {v}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}
