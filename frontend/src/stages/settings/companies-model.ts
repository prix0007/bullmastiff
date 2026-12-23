import { plural } from '../../lib/format';

/** One company of GET /api/companies (job-index phase A). */
export interface CompanyItem {
  id: number;
  name: string;
  ats: string;
  ats_label: string;
  slug: string;
  category: string;
  region: string;
  origin: 'seed' | 'user' | string;
  enabled: boolean;
  watched: boolean;
  /** enabled, paused, failing, gone or suspect. */
  status: string;
  board_url: string;
  open_count: number;
  last_fetch: { at_ms: number; status: string | null; error: string | null; ok_ms: number | null } | null;
  failures: number;
  retry_at_ms: number | null;
}

/** A board found by POST /api/companies/resolve, shown for confirmation before it is saved. */
export interface Candidate {
  ats: string;
  ats_label: string;
  slug: string;
  name: string;
  open_roles: number | null;
  board_url: string;
  found_by: string;
}

export interface RefreshProgress {
  total: number;
  done: number;
  started_ms: number;
  new: number;
  closed: number;
  errors: number;
}

export interface IndexRun {
  status: string;
  started_ms: number;
  finished_ms: number | null;
  boards: number;
  new_count: number;
  closed_count: number;
  errors: Record<string, string>;
}

export const COMPANY_CATEGORY_LABEL: Readonly<Record<string, string>> = {
  'india-product': 'India product',
  'india-fintech': 'India fintech',
  'india-saas': 'India SaaS',
  'india-services': 'India IT services',
  'global-india-office': 'Global, India office',
  'remote-first': 'Remote-first',
  devtools: 'Developer tools',
  ai: 'AI',
  web3: 'Web3',
  other: 'Added by you',
};

export const categoryLabel = (c: string): string => COMPANY_CATEGORY_LABEL[c] ?? c;

/** The Status filter: all, on (fetched), paused, failing (failing or gone). */
export type StatusFilter = '' | 'on' | 'paused' | 'failing';

export function companyMatches(c: CompanyItem, needle: string, cat: string, status: StatusFilter | string): boolean {
  if (cat && c.category !== cat) return false;
  if (status === 'on' && !c.enabled) return false;
  if (status === 'paused' && c.enabled) return false;
  if (status === 'failing' && !(c.status === 'failing' || c.status === 'gone')) return false;
  const n = needle.trim().toLowerCase();
  if (!n) return true;
  const hay = [c.name, c.slug, c.ats, c.ats_label, c.region, c.category, categoryLabel(c.category)].join(' ').toLowerCase();
  return n.split(/\s+/).every((w) => hay.includes(w));
}

/** Groups in the server's category order, then any other category; names A-Z inside a group. */
export function groupCompanies(items: readonly CompanyItem[], categories: readonly string[]): Array<[string, CompanyItem[]]> {
  const groups = new Map<string, CompanyItem[]>(categories.map((c) => [c, []]));
  for (const c of items) {
    if (!groups.has(c.category)) groups.set(c.category, []);
    groups.get(c.category)!.push(c);
  }
  return [...groups].filter(([, xs]) => xs.length > 0).map(([k, xs]) => [k, [...xs].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))]);
}

/** "just now", "5 min ago", "2 h ago", "3 d ago". */
export function since(ms: number, now = Date.now()): string {
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}

/** "in 5 min", "in 6 h", "in 2 d". */
export function inTime(ms: number, now = Date.now()): string {
  const s = Math.max(0, (ms - now) / 1000);
  if (s < 3600) return `in ${Math.max(1, Math.round(s / 60))} min`;
  if (s < 86_400) return `in ${Math.round(s / 3600)} h`;
  return `in ${Math.round(s / 86_400)} d`;
}

const MAX_LINE = 90;

/** A board's state in one short line; the whole error in `full` when the line cuts it. */
export function statusLine(c: CompanyItem, now = Date.now()): { text: string; tone: 'none' | 'ok' | 'warn' | 'fail'; full?: string } {
  if (!c.enabled || c.status === 'paused') return { text: 'Paused', tone: 'none' };
  const f = c.last_fetch;
  if (c.status === 'gone') return { text: 'Gone: the board no longer answers', tone: 'fail', ...(f?.error ? { full: f.error } : {}) };
  if (c.status === 'failing') {
    const err = f?.error || 'no answer';
    const next = c.retry_at_ms ? ` · next try ${inTime(c.retry_at_ms, now)}` : '';
    const head = 'Failing: ';
    const room = MAX_LINE - head.length - next.length;
    const short = err.length > room ? `${err.slice(0, room - 1)}…` : err;
    return { text: `${head}${short}${next}`, tone: 'fail', ...(short !== err ? { full: err } : {}) };
  }
  const roles = plural(c.open_count, 'open role');
  if (c.status === 'suspect') return { text: `${roles} · held back: most roles vanished at once`, tone: 'warn' };
  if (!f) return { text: 'Not fetched yet', tone: 'none' };
  const word = f.status === '304' ? 'unchanged' : 'fetched';
  return { text: `${roles} · ${word} ${since(f.at_ms, now)}`, tone: 'ok' };
}

/** "12 of 237 boards · 0:42". */
export function progressText(p: RefreshProgress, now = Date.now()): string {
  const s = Math.max(0, Math.floor((now - p.started_ms) / 1000));
  const clock = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  return `${p.done} of ${plural(p.total, 'board')} · ${clock}`;
}

/** "Refreshed 2 min ago: 120 new, 3 closed, 2 failed". */
export function lastRunText(run: IndexRun | null, now = Date.now()): string {
  if (!run) return 'Never refreshed';
  const word = run.status === 'cancelled' ? 'Cancelled' : run.status === 'failed' ? 'Refresh failed' : 'Refreshed';
  const failed = Object.keys(run.errors ?? {}).length;
  const parts = [`${run.new_count} new`];
  if (run.closed_count) parts.push(`${run.closed_count} closed`);
  if (failed) parts.push(`${failed} failed`);
  return `${word} ${since(run.finished_ms ?? run.started_ms, now)}: ${parts.join(', ')}`;
}

/** "Lumen Demo on Ashby · 2 open roles". */
export function confirmText(c: Pick<Candidate, 'name' | 'ats_label' | 'open_roles'>): string {
  const head = `${c.name} on ${c.ats_label}`;
  return typeof c.open_roles === 'number' ? `${head} · ${plural(c.open_roles, 'open role')}` : head;
}
