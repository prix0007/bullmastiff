/**
 * The AI provider endpoints (desktop-ai-provider D1, D2, D6): the provider, the key kept in the
 * system keychain, its check against Anthropic's Models API, and the usage estimate. Answers are
 * read leniently (missing fields get safe defaults), so an older server never breaks the card.
 */
import { ApiError, request, type CallOptions } from '../api';

export type AiProvider = 'api' | 'claude-code' | 'off';
/** `tutorial`: a tutorial's demo provider (the sandbox answers, no model is called). */
export type AiProviderState = AiProvider | 'tutorial';
export type KeyCheck = 'ok' | 'invalid_key' | 'no_credit' | 'rate_limited' | 'offline' | 'timeout';

export interface AiKey {
  stored: boolean;
  /** The key's last four characters; the key itself never leaves the server. */
  last4: string | null;
  source: 'keychain' | 'env' | null;
  /** Saved while Anthropic could not be reached (offline or timeout), not checked yet. */
  unchecked: boolean;
}

export interface AiCli {
  found: boolean;
  signed_in: boolean;
  version: string | null;
  plan: string | null;
  outdated: boolean;
}

export interface AiStatus {
  provider: AiProviderState;
  model: string | null;
  key: AiKey;
  cli: AiCli;
  /** `invalid`: the key stopped working during use (401 or no credit). */
  state: 'ok' | 'invalid';
  /** The API can be chosen without pasting a key (a stored or environment key). */
  api_ready?: boolean;
}

export interface AiUsage {
  api_usd_estimate: number;
  calls: number;
  tokens: number;
  cli_equivalent_usd: number | null;
  as_of: string;
  cap: number | null;
}

export interface KeyCheckResult {
  code: KeyCheck | string;
  models: string[];
}

export interface KeySaveResult {
  ok: boolean;
  check: KeyCheck | string;
  unchecked: boolean;
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

const PROVIDERS: readonly string[] = ['api', 'claude-code', 'off', 'tutorial'];

/** A status from the server, with safe defaults for anything missing. */
export function normaliseStatus(raw: unknown): AiStatus {
  const r = rec(raw);
  const k = rec(r.key);
  const c = rec(r.cli);
  const p = str(r.provider);
  const last4 = str(k.last4) ?? str(r.key_last4);
  const source = str(k.source);
  return {
    provider: (p && PROVIDERS.includes(p) ? p : 'off') as AiProviderState,
    model: str(r.model),
    key: {
      stored: k.stored === true || !!last4,
      last4,
      source: source === 'env' || source === 'keychain' ? source : last4 ? 'keychain' : null,
      unchecked: k.unchecked === true,
    },
    cli: { found: c.found === true, signed_in: c.signed_in === true, version: str(c.version), plan: str(c.plan), outdated: c.outdated === true },
    state: r.state === 'invalid' ? 'invalid' : 'ok',
    // Kept only when the server says it (older servers omit it; the card then asks about the key).
    ...(typeof r.api_ready === 'boolean' ? { api_ready: r.api_ready } : {}),
  };
}

/** The status the chat endpoint gives (before the AI endpoints existed): enough to know on or off. */
export function statusFromChat(raw: unknown): AiStatus {
  const r = rec(raw);
  const p = str(r.provider);
  const provider: AiProviderState = r.available === true && p && PROVIDERS.includes(p) ? (p as AiProviderState) : 'off';
  return {
    provider,
    model: null,
    key: { stored: provider === 'api', last4: null, source: provider === 'api' ? 'env' : null, unchecked: false },
    cli: { found: r.can_connect === true || provider === 'claude-code', signed_in: provider === 'claude-code', version: null, plan: str(r.plan), outdated: false },
    state: 'ok',
  };
}

export function normaliseUsage(raw: unknown): AiUsage {
  const r = rec(raw);
  // The server sends the cap as `{usd, reached, resumes}` (desktop-ai-provider D6); a bare number
  // is read too.
  const cap = typeof r.cap === 'number' ? r.cap : rec(r.cap).usd;
  const cli = r.cli_equivalent_usd;
  return {
    api_usd_estimate: num(r.api_usd_estimate),
    calls: num(r.calls),
    tokens: num(r.tokens),
    cli_equivalent_usd: typeof cli === 'number' ? cli : null,
    as_of: str(r.as_of) ?? '',
    cap: typeof cap === 'number' && cap > 0 ? cap : null,
  };
}

/** The machine code of a refusal (`code` in its body), or ''. */
export function refusalCode(e: unknown): string {
  return e instanceof ApiError ? e.code : '';
}

export const aiApi = {
  status: async (o?: CallOptions) => normaliseStatus(await request<unknown>('GET', '/api/ai/status', undefined, o)),
  /** Switch the provider live; a 409 carries `code`: no_key, cli_missing, cli_signed_out, cli_outdated. */
  setProvider: async (provider: AiProvider, o?: CallOptions) => normaliseStatus(await request<unknown>('PUT', '/api/ai/provider', { provider }, o)),
  /** Check, then keep the key in the keychain (and select the API key). An invalid key is refused. */
  saveKey: async (key: string, o?: CallOptions): Promise<KeySaveResult> => {
    const r = rec(await request<unknown>('PUT', '/api/ai/key', { key }, o));
    return { ok: r.ok !== false, check: str(r.check) ?? str(r.code) ?? 'ok', unchecked: r.unchecked === true };
  },
  removeKey: (o?: CallOptions) => request<unknown>('DELETE', '/api/ai/key', undefined, o),
  /** Check a pasted key, or the saved one when `key` is omitted (no tokens are spent). */
  checkKey: async (key: string | null, o?: CallOptions): Promise<KeyCheckResult> => {
    const r = rec(await request<unknown>('POST', '/api/ai/key/validate', key ? { key } : {}, o));
    return { code: str(r.code) ?? str(r.result) ?? '', models: Array.isArray(r.models) ? r.models.filter((m): m is string => typeof m === 'string') : [] };
  },
  usage: async (range: 'today' | 'month', o?: CallOptions) => normaliseUsage(await request<unknown>('GET', `/api/ai/usage?range=${range}`, undefined, o)),
  /** The optional monthly limit in USD; null removes it. */
  setCap: (monthly_cap_usd: number | null, o?: CallOptions) => request<unknown>('PUT', '/api/ai/settings', { monthly_cap_usd }, o),
};
