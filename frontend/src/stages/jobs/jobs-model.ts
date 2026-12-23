/**
 * Jobs stage: types for the search answer and the pure logic behind the stage (dismiss/restore
 * places, rerank order, status text, "Why this ranks" wording). No DOM, no fetch: unit-tested in
 * frontend/test/jobs-model.test.ts.
 *
 * Every word shown about a listing comes from the server's answer (titles, skills, reasons) or is
 * fixed UI copy here; nothing is generated in the browser.
 */
import type { AlsoOn, Eligibility, Facets, Fit, RunRequest } from '../../api';

export interface Feature {
  label: string;
  value: number;
  points: number;
}

export interface Explanation {
  score: number;
  semantic: number;
  ranking?: string;
  features: Feature[];
  matched?: string[];
  gaps?: string[];
  missing?: string[];
  penalties?: string[];
}

export interface RerankNote {
  reason: string;
  from: number;
  to: number;
  fit?: Fit;
}

export interface JobListing {
  id: string;
  title: string;
  company: string;
  url?: string;
  source?: string;
  location?: string | null;
  remote?: boolean;
  posted?: string | null;
  description?: string;
  fit?: number;
  signals?: number;
  matched?: string[];
  notes?: string[];
  explanation?: Explanation | null;
  rerank?: RerankNote;
  /** improve-job-search: the facets the filters read (D6). */
  facets?: Facets;
  /** The same role on other portals (D12): "Also on". */
  also_on?: AlsoOn[];
  /** A place or time-zone restriction found in the listing (D2): "Check eligibility" when unclear. */
  eligibility?: Eligibility;
  /** A demo listing from a tutorial's sandbox (never a real job). */
  tutorial?: boolean;
}

export interface FilterReason {
  filter: string;
  message: string;
  origin?: string;
}

export interface FilteredListing {
  listing: JobListing;
  reasons: FilterReason[];
}

export interface SourceError {
  source: string;
  error?: string;
}

export interface AlsoLink {
  id: string;
  name: string;
  url: string;
  access: string;
  /** A demo portal from a tutorial's sandbox: shown, never followed. */
  tutorial?: boolean;
}

export interface RerankInfo {
  enabled: boolean;
  connected: boolean;
  top_n?: number;
}

export interface FeedbackIds {
  save?: string;
  dismiss?: string;
}

export interface SearchAnswer {
  results: JobListing[];
  search_id?: string | null;
  also?: AlsoLink[];
  filtered?: FilteredListing[];
  filtered_counts?: Record<string, number>;
  feedback?: Record<string, FeedbackIds>;
  dismissed?: JobListing[];
  searched?: string[];
  errors?: SourceError[];
  waiting?: SourceError[];
  watchlist_invalid?: string[];
  rerank?: RerankInfo | null;
  ranking?: string;
  /** job-index D8: the local index or the boards live. */
  mode?: 'index' | 'live' | string;
  /** job-index D13: results first seen since the previous visit to Jobs. */
  new_ids?: string[];
}

export interface RerankAnswer {
  status?: string;
  order?: string[];
  reranked?: Array<{ id: string; reason: string; from: number; to: number }>;
  message?: string;
  retry?: boolean;
  usage?: { used: number; cap: number } | null;
}

/** The result lists that Dismiss and Undo move a listing between. */
export interface ResultsState {
  /** Shown order (stage 3, or Claude's order after a rerank). */
  results: JobListing[];
  /** The match-score order, kept so a rerank can be undone. */
  stage3: JobListing[];
  dismissed: JobListing[];
  /** Where a dismissed listing sat, so Undo puts it back in the same place. */
  places: ReadonlyMap<string, { iRes: number; iStage: number }>;
}

export const emptyResults = (): ResultsState => ({ results: [], stage3: [], dismissed: [], places: new Map() });

/** Take a listing out of the results (remembering its place) and add it to Dismissed. */
export function takeOut(s: ResultsState, l: JobListing): ResultsState {
  const iRes = s.results.findIndex((x) => x.id === l.id);
  const iStage = s.stage3.findIndex((x) => x.id === l.id);
  const places = new Map(s.places);
  if (iRes >= 0) places.set(l.id, { iRes, iStage });
  return {
    results: s.results.filter((x) => x.id !== l.id),
    stage3: s.stage3.filter((x) => x.id !== l.id),
    dismissed: s.dismissed.some((x) => x.id === l.id) ? s.dismissed : [...s.dismissed, l],
    places,
  };
}

/** Put a dismissed listing back: at its old place, or (dismissed earlier) before the first lower score. */
export function putBack(s: ResultsState, l: JobListing): ResultsState {
  const dismissed = s.dismissed.filter((x) => x.id !== l.id);
  if (s.results.some((x) => x.id === l.id)) return { ...s, dismissed };
  const place = s.places.get(l.id);
  const insert = (list: JobListing[], i: number | undefined): JobListing[] => {
    const at = i != null && i >= 0 ? Math.min(i, list.length) : (() => {
      const j = list.findIndex((x) => (x.fit ?? 0) < (l.fit ?? 0));
      return j < 0 ? list.length : j;
    })();
    return [...list.slice(0, at), l, ...list.slice(at)];
  };
  const places = new Map(s.places);
  places.delete(l.id);
  return { results: insert(s.results, place?.iRes), stage3: insert(s.stage3, place?.iStage), dismissed, places };
}

/**
 * Claude's order for the top of the list, with each reason, then the rest in match-score order.
 * Null when the answer names a listing we don't have (the match-score order stays).
 */
export function applyRerank(stage3: readonly JobListing[], dismissed: readonly JobListing[], r: RerankAnswer): JobListing[] | null {
  const byId = new Map(stage3.map((l) => [l.id, l]));
  const notes = new Map((r.reranked ?? []).map((x) => [x.id, x]));
  const gone = new Set(dismissed.map((l) => l.id));
  const order = (r.order ?? []).filter((id) => !gone.has(id));
  const top: JobListing[] = [];
  for (const id of order) {
    const l = byId.get(id);
    const n = notes.get(id);
    if (!l || !n) return null;
    top.push({ ...l, rerank: { reason: n.reason, from: n.from, to: n.to } });
  }
  if (!top.length) return null;
  return [...top, ...stage3.filter((l) => !notes.has(l.id))];
}

/** Filter names as the server reports them (matching::filter::FilterKind). */
export const FILTER_LABELS: Readonly<Record<string, string>> = {
  remote: 'remote',
  location: 'location',
  seniority: 'seniority',
  title_word: 'title word',
  company: 'company',
  salary: 'salary',
  eligibility: 'where you can work',
  posted: 'posted',
  salary_missing: 'salary not stated',
  work_mode: 'work mode',
  employment_type: 'employment type',
  visa: 'visa sponsorship',
  must_have: 'must mention',
  excluded_keyword: 'excluded word',
  source: 'source',
};

export const countsText = (counts: Record<string, number> | undefined): string =>
  Object.entries(counts ?? {})
    .map(([k, n]) => `${FILTER_LABELS[k] ?? k} ${n}`)
    .join(' · ');

export function fmtPosted(p: string | null | undefined, now = Date.now()): string {
  if (!p) return '';
  const d = new Date(p.length === 10 ? `${p}T00:00:00Z` : p);
  if (Number.isNaN(d.getTime())) return '';
  const days = Math.floor((now - d.getTime()) / 86_400_000);
  return days <= 0 ? 'today' : days === 1 ? '1 day ago' : days < 60 ? `${days} days ago` : d.toISOString().slice(0, 10);
}

export const jobName = (l: Pick<JobListing, 'company' | 'title'>): string => `${l.company} ${l.title}`.replace(/\s+/g, ' ').trim().slice(0, 120);

/** A real description is the JD; otherwise build from the listing link like any job link. */
export function buildBody(l: JobListing): RunRequest {
  const jd = (l.description ?? '').trim();
  if (jd.length >= 80) return { jd: l.description ?? '', job: jobName(l), source_url: l.url ?? null, source_title: l.title, source_company: l.company };
  return { url: l.url ?? '', job: '' };
}

export function sourceLabel(src: string | undefined, names: ReadonlyMap<string, string>): string {
  if (!src) return '';
  const name = names.get(src);
  return name ? `via ${name}` : src;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The line under the search bar after a search: what was searched, what failed, what is waiting. */
export function searchStatusText(r: Pick<SearchAnswer, 'results' | 'searched' | 'errors' | 'waiting' | 'watchlist_invalid' | 'filtered' | 'dismissed' | 'mode'>, names: ReadonlyMap<string, string>): string {
  const errors = r.errors ?? [];
  const waiting = r.waiting ?? [];
  const sources = (r.searched ?? []).length - errors.length;
  // job-index D8: an index search asked no source; its listings come from the local index.
  const parts = [r.mode === 'index' ? `${plural(r.results.length, 'listing')} from your job index` : `${plural(r.results.length, 'listing')} from ${plural(sources, 'source')}`];
  if (errors.length) parts.push(`unavailable: ${errors.map((x) => names.get(x.source) ?? x.source).join(', ')}`);
  // Held back by the app's own per-minute limit: not a portal failure, so say when to retry.
  for (const w of waiting) {
    const wait = /try again in (\d+) s/.exec(w.error ?? '');
    parts.push(`${names.get(w.source) ?? w.source}: rate limit reached, try again${wait ? ` in ${wait[1]} s` : ' in a minute'}`);
  }
  if ((r.watchlist_invalid ?? []).length) parts.push(`watchlist lines ignored: ${(r.watchlist_invalid ?? []).length}`);
  if ((r.filtered ?? []).length) parts.push(`${(r.filtered ?? []).length} hidden by your preferences`);
  if ((r.dismissed ?? []).length) parts.push(`${(r.dismissed ?? []).length} dismissed`);
  return parts.join(' · ');
}

export type SortKey = 'fit' | 'date';

export function sortResults(list: readonly JobListing[], by: SortKey): JobListing[] {
  const out = [...list];
  if (by === 'date') out.sort((a, b) => String(b.posted ?? '').localeCompare(String(a.posted ?? '')));
  return out;
}

export const fitTone = (fit: number): 'ok' | 'neutral' | 'bad' => (fit >= 70 ? 'ok' : fit < 40 ? 'bad' : 'neutral');

export const unitPct = (v: number | undefined): string => `${Math.round((Number(v) || 0) * 100)}%`;

export function whySummary(e: Explanation): string {
  const top = e.features.slice(0, 3).map((f) => f.label).join(', ');
  return e.ranking === 'learned'
    ? `Score ${Math.round(e.score)} of 100: the learned model's estimate that you'd want this listing. It leans most on ${top}. Text similarity to your profile: ${unitPct(e.semantic)}.`
    : `Score ${Math.round(e.score)} of 100. Most of it comes from ${top}. Text similarity to your profile: ${unitPct(e.semantic)}.`;
}

export function featurePoints(f: Feature, learned: boolean): string {
  const v = Number(f.points) || 0;
  return learned ? `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)}` : `+${v.toFixed(1)} pts`;
}

// ---------------------------------------------------------------- a search always ends (round 13 b2-3)
/**
 * The HUD stops a search that has not answered by then and says so, with Retry. Each source
 * already times out on the server after 20 s, so this only catches a stuck request or server.
 */
export const SEARCH_TIMEOUT_MS = 45_000;
/**
 * From then on the searching line says the job sites are slow and when the search stops (Cancel is
 * shown for the whole search). Round 14 (c2-3): 20 s and 45 s, not 30 s and 90 s.
 */
export const SEARCH_SLOW_MS = 20_000;

const sourceList = (errors: readonly SourceError[], names: ReadonlyMap<string, string>): string =>
  errors.map((x) => names.get(x.source) ?? x.source).join(', ');

/**
 * Every source failed and nothing came back (no network, or the portals are down): that is an
 * error to retry, not "no listings matched". The message for the alert, or null.
 */
export function searchOutage(r: Pick<SearchAnswer, 'results' | 'searched' | 'errors'>, names: ReadonlyMap<string, string>): string | null {
  const errors = r.errors ?? [];
  if (r.results.length || !errors.length || (r.searched ?? []).length > errors.length) return null;
  return `Couldn't reach any job source (${sourceList(errors, names)}). Check your internet connection, then retry.`;
}

/** The empty state for zero matches: when some sources failed, say which, so Retry makes sense. */
export function emptySearchText(errors: readonly SourceError[], names: ReadonlyMap<string, string>): string {
  if (!errors.length) return 'No listings matched. Try fewer or broader words.';
  return `No listings matched, but ${sourceList(errors, names)} could not be searched. Retry, or try fewer or broader words.`;
}
