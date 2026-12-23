/**
 * Claude ranking before results (improve-job-search D16-D20): the step's pure model. No DOM, no
 * fetch: unit-tested in frontend/test/rank-step-model.test.ts.
 *
 * Progress is honest (D17): what the server's plan says (saved judgments, listings sent) and the
 * elapsed time against the server's own limit, never a simulated percentage. Every fallback (D19)
 * has its notice and one action: Retry, Raise the limit, or Connect.
 */
import type { RankStep, RerankResult } from '../../api';

const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

/** "Found 48 · ranking the top 20 (14 saved, 6 new)". */
export function stepHeadline(plan: RankStep, found: number): string {
  const top = plan.cached + plan.to_send;
  const parts = [plan.cached ? `${plan.cached} saved` : '', plan.to_send ? `${plan.to_send} new` : ''].filter(Boolean).join(', ');
  return `Found ${found} · ranking the top ${top}${parts ? ` (${parts})` : ''}`;
}

/** Phase 1 (instant) uses saved judgments; phase 2 asks Claude about the rest. */
export function phaseText(plan: RankStep): string {
  return plan.to_send > 0 ? `Asking Claude about ${n(plan.to_send, 'listing')}…` : `Using ${n(plan.cached, 'saved ranking')}`;
}

/** Elapsed over the limit, 0 to 1. */
export function progressOf(elapsedMs: number, timeoutMs: number): number {
  if (timeoutMs <= 0) return 1;
  return Math.min(1, Math.max(0, elapsedMs / timeoutMs));
}

export const limitLabel = (timeoutMs: number): string => `up to ${Math.round(timeoutMs / 1000)} s`;

/** The D19 timeout notice for a limit of `timeoutMs` ("Claude took longer than 20 s, …"). */
export const timeoutNotice = (timeoutMs: number): string => `Claude took longer than ${Math.round(timeoutMs / 1000)} s, so results are in match-score order.`;

/** The client gives up this long after the server's own limit, in case the server never answers. */
export const clientGuardMs = (plan: Pick<RankStep, 'timeout_ms'>): number => plan.timeout_ms + 2000;

export type RankAction = 'retry' | 'limit' | 'connect' | null;

export type RankOutcome = { kind: 'applied' } | { kind: 'fallback'; notice: string; action: RankAction; status: string };

const capNotice = (u: { used: number; cap: number } | null | undefined) => `Daily Claude ranking limit reached (${u ? `${u.used} of ${u.cap}` : 'the daily limit'}, resets 00:00 UTC); showing the match-score order.`;

/** The D19 notice for a status, when the server did not send one. */
function noticeFor(status: string, r: Pick<RerankResult, 'message' | 'usage'>): string {
  switch (status) {
    case 'timed_out':
      return timeoutNotice(20_000);
    case 'cap_reached':
      return capNotice(r.usage);
    case 'unavailable':
      return 'Claude isn’t connected; showing the match-score order.';
    default:
      return `Claude’s ranking couldn’t be used (${r.message || status}); showing the match-score order.`;
  }
}

const actionFor = (status: string): RankAction => (status === 'cap_reached' ? 'limit' : status === 'unavailable' ? 'connect' : 'retry');

/** What a rerank answer means for the screen. */
export function outcomeOf(r: RerankResult): RankOutcome {
  if (!r.fallback && (r.status === 'applied' || r.status === 'cached')) return { kind: 'applied' };
  // The cap is the server's notice when it sent one; otherwise ours, with the usage.
  const notice = r.status === 'cap_reached' && !r.notice ? capNotice(r.usage) : r.notice || noticeFor(r.status, r);
  return { kind: 'fallback', notice, action: actionFor(r.status), status: r.status };
}

/** A plan the server skipped at the daily limit is a fallback without Retry; other skips are silent. */
export function skippedOutcome(plan: RankStep): RankOutcome | null {
  if (plan.skipped !== 'cap_reached') return null;
  return { kind: 'fallback', notice: capNotice(plan.usage), action: 'limit', status: 'cap_reached' };
}

/** "Show without Claude": the match-score order, and a way to rank with Claude after all. */
export function afterSkip(): { note: string; action: string } {
  return { note: 'Showing the match-score order.', action: 'Rank with Claude' };
}

/** After a refilter brought listings without a Claude judgment into the top N. */
export const unrankedText = (k: number): string => `${n(k, 'new listing')} not ranked by Claude`;
export const rankMoreLabel = (k: number): string => `Rank ${k} more with Claude`;

interface Ranked {
  id: string;
  rerank?: { from: number } | undefined;
}

/**
 * The match-score order behind a Claude order (D20): each judged listing goes back to its stage-3
 * place (`from`, 1-based) and unjudged listings keep their slots (the bounded order never moves
 * them). A note that does not fit leaves the list as it is.
 */
export function stage3Of<T extends Ranked>(list: readonly T[]): T[] {
  if (!list.some((l) => l.rerank)) return [...list];
  const out: Array<T | undefined> = new Array(list.length).fill(undefined);
  const free: T[] = [];
  for (let i = 0; i < list.length; i++) {
    const l = list[i]!;
    const at = l.rerank ? l.rerank.from - 1 : i;
    if (!Number.isInteger(at) || at < 0 || at >= list.length || out[at] !== undefined) return [...list];
    if (l.rerank) out[at] = l;
    else free.push(l);
  }
  // Unjudged listings fill the remaining places in their own order (their slots, by construction).
  let k = 0;
  for (let i = 0; i < out.length; i++) if (out[i] === undefined) out[i] = free[k++];
  return out.some((x) => x === undefined) ? [...list] : (out as T[]);
}
