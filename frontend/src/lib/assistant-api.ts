/**
 * Typed client for the global assistant (OpenSpec change add-assistant, design D3, D4, D10, D13).
 * Every call goes through `request()` from api.ts, so the tutorial sandbox can answer it (D15)
 * and an abort is an `ApiError` 'aborted'. Errors are `{error, code}`; `AssistantApiError`
 * carries the code.
 */
import { ApiError, request, type CallOptions } from '../api';

export type AssistantErrorCode =
  | 'bad_request'
  | 'not_found'
  | 'not_connected'
  | 'assistant_cap'
  | 'provider_failed'
  | 'session_expired'
  | 'blocked'
  | 'stale'
  | 'already_applied'
  | 'remove_alone'
  | 'nothing_to_undo'
  | 'tutorial_sandbox'
  | 'user_gated'
  | 'not_done';

export interface AssistantUsage {
  used: number;
  cap: number;
  day: string;
}

export interface AssistantStatus {
  available: boolean;
  provider: string | null;
  plan: string | null;
  can_connect: boolean;
  usage: AssistantUsage;
  web: { search: boolean; fetch: boolean };
  /** The Auto-accept switch (add-assistant-auto-accept AA1), saved on the server. */
  auto_accept?: boolean;
  /** Cards Auto-accept applied today, and its daily cap. */
  auto_usage?: AssistantUsage;
}

export type CardStatus = 'open' | 'applied' | 'rejected' | 'stale';

export interface ActionCard {
  id: string;
  name: string;
  area: string;
  title: string;
  summary: string;
  before: string | null;
  after: string | null;
  /** A remove: never part of Accept all. */
  destructive: boolean;
  /** Accepted only on its own, never by Accept all (one listing or company at a time). */
  alone?: boolean;
  source: { kind: 'message' | 'profile' | 'web'; url: string | null; label: string };
  reason: string;
  guard: { status: 'ok' } | { status: 'blocked'; reason: string };
  status: CardStatus;
  can_undo: boolean;
  /** An applied card's outcome, e.g. "Draft saved, open Outreach to review and send". */
  done?: string;
  /** Where the applied change lives in the app (an Outreach draft): a hash route. */
  link?: string;
  /** What Accept writes to (letters, recommenders, documents): an open editor's unsaved edits hold the card. */
  target?: { kind: string; id: string } | null;
  /** An open card whose target changed since it was made (a line edited in Resumes): why it can't be accepted. */
  stale?: string | null;
  /** Where Go to item leads (lib/goto); null: nowhere. */
  goto?: import('./goto').GotoTarget | null;
  /** Auto-accept applied it (the server decided; add-assistant-auto-accept AA2). */
  auto?: boolean;
  /** Auto-accept was on and this card still asks: why ("it removes or replaces something"). */
  needs_ok?: string | null;
  /** The reason's code ("destructive", "blocked", "alone", "stale", "held", "daily_cap", …). */
  needs_ok_kind?: string | null;
  /** What accepting it turned from approved back into a draft (decided when it applied; said on the card). */
  demotes?: string | null;
  /** Auto-accept applies it once the panel confirms what is unsaved now (harden-assistant H4a). */
  auto_deferred?: boolean;
  /** assistant-full-coverage: `edit` (the server writes it), `stage` (the HUD runs it once accepted) or
   * `user_gated` (a send, submit, approval or delete: only its own confirm button runs it). */
  kind?: 'edit' | 'stage' | 'user_gated';
  /** A user-gated card's gate: what happens, the intent, the preview, the version (C3). */
  gate?: import('./assistant-gate').Gate | null;
  /** An accepted stage action: what the HUD runs (C2). */
  client?: ClientAction | null;
  /** An applied user-gated card's status word ("Sent", "Deleted"). */
  applied_label?: string | null;
}

/** What an accepted stage action asks the HUD to run (assistant-full-coverage C2). */
export type ClientAction =
  | { kind: 'jobs_run'; op: 'search' | 'refilter' | 'more' | 'rerank'; q?: string; location?: string | null; remote_only?: boolean }
  | { kind: 'tutorial'; id: string }
  | { kind: 'copy'; text: string; label?: string }
  | { kind: 'inbox_check' }
  | { kind: 'apply_start'; id: string }
  | { kind: 'missions_filter'; status: string[]; q?: string; sort?: string; days?: number | null };

export type WebChip =
  | { kind: 'searched'; query: string; results: Array<{ title: string; url: string }> }
  | { kind: 'read'; url: string; ok: boolean; error: string | null };

export interface AssistantContextItem {
  kind: string;
  id: string;
  label: string;
}

export interface AssistantContext {
  stage: string | null;
  item?: AssistantContextItem | null;
  drawer?: string | null;
}

export interface UserMessage {
  role: 'user';
  content: string;
  at?: number;
  context?: { stage: string | null; item: AssistantContextItem | null } | null;
}

export interface AssistantMessage {
  role: 'assistant';
  content: string;
  at?: number;
  session?: string;
  actions?: ActionCard[];
  web?: WebChip[];
  tools?: Array<{ name: string; ok: boolean }>;
  notes?: string[];
  /** Client-only: a failed turn (not saved on the server). */
  error?: boolean;
  stopped?: boolean;
  /** A reply about an open resume that states facts the profile lacks: the guard's problem (7.1). */
  unverified?: string;
  /** Auto-accept was on for this answer: the cards it applied, the builds they started, and the
   * cards it applies once the panel confirms what is unsaved now (`deferred`, harden-assistant H4a). */
  auto?: { applied: string[]; runs: string[]; deferred?: string[] };
}

export type ThreadMessage = UserMessage | AssistantMessage;

export interface ThreadSummary {
  id: string;
  title: string;
  updated_ms: number;
  count: number;
}

export interface TurnResponse {
  thread: string;
  title: string;
  message: AssistantMessage;
  usage: AssistantUsage;
}

export interface CardsResponse {
  applied: string[];
  undone?: string[];
  actions: ActionCard[];
  profile_can_undo: boolean;
  /** Builds an accept or undo of a mission action started (add-assistant 6.1). */
  runs?: string[];
  /** Undo all: the cards it could not undo, and why. */
  failed?: Array<{ id: string; error: string }>;
}

/** The server's limits (design D13). */
export const ASSISTANT_LIMITS = { message_chars: 2000, accept_ids: 20 } as const;

export class AssistantApiError extends ApiError {
  readonly assistantCode: AssistantErrorCode | '';

  constructor(e: ApiError) {
    super({ status: e.status, kind: e.kind, message: e.message, field: e.field, body: e.body });
    this.name = e.name;
    this.assistantCode = ((e.body?.code as string) || '') as AssistantErrorCode | '';
  }
}

async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, opts?: CallOptions): Promise<T> {
  try {
    return await request<T>(method, path, body, opts);
  } catch (e) {
    if (e instanceof ApiError && e.kind !== 'aborted') throw new AssistantApiError(e);
    throw e;
  }
}

export const assistantApi = {
  status: (opts?: CallOptions) => call<AssistantStatus>('GET', '/api/assistant/status', undefined, opts),
  threads: (opts?: CallOptions) => call<{ threads: ThreadSummary[] }>('GET', '/api/assistant/threads', undefined, opts),
  thread: (id: string, opts?: CallOptions) => call<{ id: string; title: string; messages: ThreadMessage[] }>('GET', `/api/assistant/threads/${encodeURIComponent(id)}`, undefined, opts),
  deleteThread: (id: string) => call<{ ok: boolean }>('DELETE', `/api/assistant/threads/${encodeURIComponent(id)}`),
  /** `unsaved`: the items open editors hold with unsaved edits; Auto-accept leaves their cards. */
  send: (body: { thread: string | null; message: string; context: AssistantContext | null; unsaved?: string[] }, opts?: CallOptions) => call<TurnResponse>('POST', '/api/assistant', body, opts),
  settings: (body: { auto_accept: boolean }) => call<{ auto_accept: boolean }>('PUT', '/api/assistant/settings', body),
  undoAll: (body: { session: string }) => call<CardsResponse>('POST', '/api/assistant/undo-all', body),
  /** Auto-accept's deferred cards: `unsaved` is what open editors hold unsaved now (harden-assistant H4a). */
  autoConfirm: (body: { session: string; unsaved: string[] }) => call<CardsResponse>('POST', '/api/assistant/auto-confirm', body),
  accept: (body: { session: string; ids: string[] }) => call<CardsResponse>('POST', '/api/assistant/accept', body),
  reject: (body: { session: string; ids: string[] }) => call<CardsResponse>('POST', '/api/assistant/reject', body),
  undo: (body: { session: string; id: string }) => call<CardsResponse>('POST', '/api/assistant/undo', body),
  /** A user-gated card, before its own click runs the UI's request: still as shown? (C3) */
  gate: (body: { session: string; id: string }) => call<{ gate: import('./assistant-gate').Gate }>('POST', '/api/assistant/gate', body),
  /** After the UI's request answered: the server checks it happened and marks the card done. */
  gateDone: (body: { session: string; id: string }) => call<CardsResponse>('POST', '/api/assistant/gate-done', body),
};
