import { plural } from '../../lib/format';

/** GET /api/jobs/index/status `index` (job-index phase B, D8/D15). */
export interface IndexSummary {
  open: number;
  companies: number;
  sources: number;
  last_refresh_ms: number | null;
  interval_hours: number;
  stale: boolean;
}

/** A running refresh's progress. */
export interface IndexProgress {
  trigger: string;
  started_ms: number;
  total: number;
  done: number;
  requests: number;
  not_modified: number;
  new: number;
  closed: number;
  errors: number;
  skipped: number;
  details?: number;
  current?: Record<string, string>;
}

export interface IndexStatus {
  running: boolean;
  cancelling: boolean;
  progress: IndexProgress | null;
  last_run: { status: string; started_ms: number; finished_ms: number | null; new_count: number; closed_count: number; errors: Record<string, string> } | null;
  index?: IndexSummary;
  next_due_ms?: number | null;
  background?: boolean;
  new_since_visit?: number;
}

/** "just now", "5m ago", "2h ago", "3d ago". */
export function agoShort(ms: number, now = Date.now()): string {
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86_400)}d ago`;
}

/** "in 5m", "in 4h", "in 2d". */
export function inShort(ms: number, now = Date.now()): string {
  const s = Math.max(0, (ms - now) / 1000);
  if (s < 3600) return `in ${Math.max(1, Math.round(s / 60))}m`;
  if (s < 86_400) return `in ${Math.round(s / 3600)}h`;
  return `in ${Math.round(s / 86_400)}d`;
}

const count = (n: number): string => n.toLocaleString('en-US');

/** The index was never filled: Jobs offers "Build your job index". */
export function isEmptyIndex(s: Pick<IndexStatus, 'index' | 'running'>): boolean {
  return !s.running && !!s.index && !s.index.last_refresh_ms && s.index.open === 0;
}

/** "19,519 jobs indexed · refreshed 2h ago". */
export function indexLine(s: IndexSummary, now = Date.now()): string {
  const jobs = `${count(s.open)} ${s.open === 1 ? 'job' : 'jobs'} indexed`;
  if (!s.last_refresh_ms) return `${jobs} · not refreshed yet`;
  return `${jobs} · refreshed ${agoShort(s.last_refresh_ms, now)}`;
}

/** The status line's info tip: the long version. */
export function indexTip(st: IndexStatus, now = Date.now()): string {
  const s = st.index;
  if (!s) return '';
  const parts = [
    `Searches read your local job index: ${count(s.open)} open ${s.open === 1 ? 'listing' : 'listings'} from ${count(s.companies)} ${s.companies === 1 ? 'company' : 'companies'} and ${plural(s.sources, 'source')}, so results come back at once.`,
    `It refreshes every ${s.interval_hours} h in the background${st.background === false ? ' (off in this run: use Refresh now)' : ''}${st.next_due_ms && st.background !== false ? `, next ${inShort(st.next_due_ms, now)}` : ''}. Change it in Settings → Job sources.`,
    'Refresh now asks every company board and job site again; closed roles leave your results.',
  ];
  return parts.join(' ');
}

/** "Refreshing · 120 of 300 · 1:05". */
export function progressLine(p: IndexProgress, now = Date.now()): string {
  const secs = Math.max(0, Math.floor((now - p.started_ms) / 1000));
  const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  const head = p.total ? `${count(p.done)} of ${count(p.total)}` : 'starting';
  const extra = p.new ? ` · ${count(p.new)} new` : '';
  return `Refreshing · ${head}${extra} · ${clock}`;
}

/** 0-100 for a progress bar (0 while the total is unknown). */
export function progressPct(p: IndexProgress): number {
  return p.total ? Math.min(100, Math.round((p.done / p.total) * 100)) : 0;
}

/** The stale warning, or null. */
export function staleLine(s: IndexSummary | undefined, now = Date.now()): string | null {
  if (!s?.stale || !s.last_refresh_ms) return null;
  return `Out of date: last refreshed ${agoShort(s.last_refresh_ms, now)}.`;
}

/** What a finished refresh did, for the screen-reader announcement and the toast. */
export function doneLine(run: IndexStatus['last_run']): string {
  if (!run) return 'Refresh finished.';
  if (run.status === 'cancelled') return 'Refresh cancelled: everything fetched so far is kept.';
  if (run.status === 'failed') return 'Refresh failed: no board answered. Check your connection and try again.';
  const failed = Object.keys(run.errors ?? {}).length;
  const parts = [`${count(run.new_count)} new`];
  if (run.closed_count) parts.push(`${count(run.closed_count)} closed`);
  if (failed) parts.push(`${failed} failed`);
  return `Index refreshed: ${parts.join(', ')}.`;
}

/** The New-since chip's label. */
export const newChipLabel = (n: number): string => `New since your last visit (${count(n)})`;

/** Refresh interval choices in Settings (hours). */
export const INTERVAL_CHOICES: readonly number[] = [1, 2, 3, 4, 6, 8, 12, 24, 48];

/** Aggregator cards' attribution (job-index phase E): the text and link each provider asks for. */
export const AGGREGATOR_ATTRIBUTION: Readonly<Record<string, { text: string; url: string }>> = {
  adzuna: { text: 'Jobs by Adzuna', url: 'https://www.adzuna.in/' },
  jooble: { text: 'Jobs via Jooble', url: 'https://in.jooble.org/' },
};
