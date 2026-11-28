/** Tipos espelhando o servidor (plugins/langcoach/src/server.mjs) — não inventar payloads. */

export interface OutputRule {
  path: string;
  language: string;
  enforce?: boolean;
}

/** `output` normalizado: o arquivo aceita string, o painel sempre trabalha com objeto. */
export interface OutputConfig {
  default: string;
  /** Garantia do idioma nas respostas da conversa (default true no servidor). */
  enforceReply?: boolean;
  rules: OutputRule[];
}

export interface Limits {
  perPrompt: number;
  perHour: number;
  minWords: number;
}

export interface Config {
  targets?: string[];
  limits?: Partial<Limits>;
  disabledRules?: string[];
  ignore?: string[];
  corrections?: Record<string, string>;
  notify?: boolean;
  commits?: 'off' | 'warn' | 'strict';
  repos?: string[];
  output?: string | Partial<OutputConfig>;
  [key: string]: unknown;
}

export interface ConfigResponse {
  path: string;
  config: Config;
}

export interface Conflict {
  path: string;
  rules: Array<{ path: string; language: string; scope: string }>;
}

export interface RepoResponse {
  path: string;
  name: string;
  config: Config | null;
  hasConfig: boolean;
  conflicts: Conflict[];
  agents: { file: string; exists: boolean; inSync: boolean; block: string };
}

export interface Resolution {
  language: string;
  enforce: boolean;
  source: 'rule' | 'default';
  pattern: string | null;
  scope: 'repo' | 'global';
}

export interface RulesTestResponse {
  resolution: Resolution | null;
  conflict: Conflict[];
}

export interface AgentsSyncResponse {
  changed: boolean;
  file: string;
  written: boolean;
  plan: string[];
}

export type Feedback = 'accepted' | 'rejected' | 'ignored' | null;

export interface InboxItem {
  id: string;
  ts: string | number;
  kind: string;
  project: string;
  lang: string;
  from: string;
  to: string;
  candidates: string[];
  original: string;
  message: string;
  issueType: string;
  before: string;
  feedback: Feedback;
}

export interface Recurring {
  from: string;
  candidates: string[];
  issueType: string;
  count: number;
}

export interface Review {
  days?: number;
  total?: number;
  chars: Record<string, number>;
  prompts: number;
  commits: number;
  withSuggestions?: number;
  suggestions: number;
  recurring: Recurring[];
  failures: unknown[];
}

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const OFFLINE_MESSAGE =
  'não foi possível conectar ao langcoach — rode `pnpm panel`';

function describeCause(cause: unknown): string {
  if (cause instanceof ApiError) return cause.message;
  if (cause instanceof TypeError) return OFFLINE_MESSAGE;
  return cause instanceof Error ? cause.message : String(cause);
}

/** `fetch` com erro de API (`400 {error}`) virando mensagem legível. */
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: { Accept: 'application/json', ...init?.headers },
    });
  } catch {
    throw new ApiError(0, OFFLINE_MESSAGE);
  }
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: unknown };
      if (typeof body.error === 'string') message = body.error;
    } catch {
      // corpo não-JSON: fica o status
    }
    throw new ApiError(res.status, message);
  }
  return (await res.json()) as T;
}

export function errorMessage(cause: unknown): string {
  return describeCause(cause);
}

export function outputOf(config: Config | null | undefined): OutputConfig {
  const o = config?.output;
  if (typeof o === 'string') return { default: o, rules: [] };
  return {
    default: o?.default ?? '',
    rules: (o?.rules ?? []).map((r) => ({
      path: r.path,
      language: r.language,
      enforce: r.enforce === true,
    })),
  };
}
