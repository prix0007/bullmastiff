import { ago, every, matchesText, plural, until } from '../../lib/format';

/** A saved search's last run (GET /api/saved-searches → items[].last_run). */
export interface LastRun {
  status: string;
  new_count: number;
  result_count: number;
  errors?: unknown[];
  note?: string | null;
  started_ms: number;
  finished_ms?: number | null;
}

export interface Backoff {
  source: string;
  failures: number;
  error: string;
  retry_at_ms: number;
}

export interface SavedItem {
  id: string | number;
  query: { q: string; location?: string | null; remote_only?: boolean };
  interval_hours: number;
  min_score: number;
  enabled: boolean;
  next_run_ms: number;
  last_run?: LastRun | null;
  backoff?: Backoff[];
}

export function lastRunText(r: LastRun | null | undefined, now = Date.now()): { text: string; fail: boolean } {
  if (!r) return { text: 'Not run yet.', fail: false };
  const when = ago(r.finished_ms || r.started_ms, now);
  if (r.status === 'running') return { text: 'Running now…', fail: false };
  if (r.status === 'cancelled') return { text: `Last run ${when}: cancelled, nothing from it was stored.`, fail: false };
  if (r.status === 'failed') return { text: `Last run ${when} failed: ${r.note || 'unknown error'}.`, fail: true };
  const failed = (r.errors ?? []).length;
  const src = failed ? ` · ${plural(failed, 'source')} failed` : '';
  return { text: `Last run ${when}: ${r.new_count ? matchesText(r.new_count) : 'no new matches'} · ${plural(r.result_count, 'listing')}${src}.`, fail: false };
}

export function metaText(it: Pick<SavedItem, 'interval_hours' | 'min_score'>): string {
  return `Every ${every(it.interval_hours)} · notify me about new matches scoring ${it.min_score}+`;
}

export function nextRunText(it: Pick<SavedItem, 'enabled' | 'next_run_ms'>, background: boolean, now = Date.now()): string {
  if (!it.enabled) return 'Paused: it does not run on its own (Run now still works).';
  // Round 11 (Y9): no next-run time for a run that will not happen, in the panel's own words.
  if (!background) return 'Runs only with Run now.';
  return `Next run ${until(it.next_run_ms, now)}.`;
}

export function backoffText(list: readonly Backoff[] | undefined, now = Date.now()): string {
  if (!list?.length) return '';
  const parts = list.map((b) => `${b.source} failed ${plural(b.failures, 'time')} (${b.error}); tried again ${b.retry_at_ms <= now ? 'on the next run' : until(b.retry_at_ms, now)}`);
  return `${parts.join('. ')}. The other sources still run.`;
}

/** What Run now reports when it returns. */
export function runResultText(q: string, run: { status?: string; new_count?: number; result_count?: number; note?: string | null } | null | undefined): { text: string; ok: boolean } {
  const st = run?.status ?? 'ok';
  if (st === 'ok') return { text: `“${q}”: ${run?.new_count ? matchesText(run.new_count) : 'no new matches'} in ${plural(run?.result_count ?? 0, 'listing')}.`, ok: true };
  if (st === 'cancelled') return { text: 'Run cancelled. Nothing from it was stored.', ok: false };
  return { text: `Run failed: ${run?.note || 'unknown error'}.`, ok: false };
}

export const INTERVALS: ReadonlyArray<readonly [number, string]> = [
  [1, '1 hour'],
  [6, '6 hours'],
  [12, '12 hours'],
  [24, '24 hours'],
  [72, '3 days'],
  [168, '7 days'],
];
