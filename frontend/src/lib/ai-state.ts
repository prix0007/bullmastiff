/**
 * Whether AI is on, shared by every AI-gated action (desktop-ai-provider D1, D7): Settings sets it
 * after a switch, so Polish, Rerank, the generators' polish and the assistant follow at once, with no
 * reload. `undefined` until loaded; a tutorial's sandbox answers with its demo provider.
 */
import { ApiError, api, isAbort, type CallOptions } from '../api';
import { aiApi, statusFromChat, type AiProvider, type AiStatus } from './ai-api';
import { signal } from './signal';
import { onSandboxChange } from './sandbox-events';

export const aiStatus = signal<AiStatus | null | undefined>(undefined);

/** true or false once known, null before. */
export function aiOn(s: AiStatus | null | undefined = aiStatus.get()): boolean | null {
  if (!s) return null;
  return s.provider !== 'off';
}

let inflight: Promise<AiStatus | null> | null = null;
/** The server has no /api/ai endpoints yet (before ai-core): the chat endpoints stand in. */
let legacy = false;
export const aiLegacy = (): boolean => legacy;
/** Bumped by every load and sandbox change: a late answer from an older load never lands. */
let latest = 0;

async function fetchStatus(o?: CallOptions): Promise<AiStatus> {
  try {
    const s = await aiApi.status(o);
    legacy = false;
    return s;
  } catch (e) {
    if (!(e instanceof ApiError) || e.status !== 404) throw e;
    legacy = true;
    return statusFromChat(await api.chat.status(o));
  }
}

/**
 * Switch the provider live (PUT /api/ai/provider). Before ai-core lands that endpoint is missing
 * (404): Claude Code then connects through /api/chat/connect, and API key or Off disconnect through
 * /api/chat/disconnect (the server falls back to its developer key, if any). Returns the status
 * the server now reports, which can differ from `want` on the fallback; refusals (409) throw.
 */
export async function switchAiProvider(want: AiProvider, o?: CallOptions): Promise<AiStatus> {
  if (!legacy) {
    try {
      return await aiApi.setProvider(want, o);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 404) throw e;
      legacy = true;
    }
  }
  if (want === 'claude-code') await api.chat.connect(o);
  else await api.chat.disconnect(o);
  return statusFromChat(await api.chat.status(o));
}

/** Load the status (GET /api/ai/status; the chat status before that endpoint exists). */
export async function loadAiStatus(o?: CallOptions): Promise<AiStatus | null> {
  const mine = ++latest;
  const s = await fetchStatus(o);
  if (mine === latest) aiStatus.set(s);
  return s;
}

/** Load once (gated buttons call it when they first render); never throws. */
export function ensureAiStatus(): Promise<AiStatus | null> {
  if (aiStatus.get() !== undefined) return Promise.resolve(aiStatus.get() ?? null);
  if (inflight) return inflight;
  const mine = ++latest;
  const p: Promise<AiStatus | null> = fetchStatus().then(
    (s) => {
      if (mine === latest) aiStatus.set(s);
      return s;
    },
    (e) => {
      // Unknown (null): gated actions stay usable and the server answers for itself.
      if (mine === latest && !isAbort(e)) aiStatus.set(null);
      return null;
    },
  );
  inflight = p;
  void p.finally(() => {
    if (inflight === p) inflight = null;
  });
  return p;
}

if (typeof window !== 'undefined') {
  // The sandbox answers with its demo provider; the real status comes back when it turns off.
  onSandboxChange(() => {
    latest++;
    inflight = null;
    aiStatus.set(undefined);
    void ensureAiStatus();
  });
}
