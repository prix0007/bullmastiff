/**
 * Demo data for the Jobs tutorials (design D9). Everything here is fictional and fixed: invented
 * companies, reserved example domains (RFC 2606), and "Demo skill" names so no listing claims the
 * learner matches a real skill. It is never stored and never mixed into the user's data: each item
 * carries `tutorial: true` and is dropped when the sandbox turns off.
 *
 * T2a's fixtures and the in-memory demo state its mocks keep are at the end of this file.
 */
import { HUD_EVENTS } from '../../lib/events';
import { demoAddApps } from './resumes';

const FEATURE_LABELS = ['Skill coverage', 'Must-have coverage', 'Seniority fit', 'Title similarity', 'Location / remote fit', 'Recency', 'Company preference', 'Source quality'];

function features(values: readonly number[]) {
  const total = values.reduce((a, b) => a + b, 0) || 1;
  return FEATURE_LABELS.map((label, i) => {
    const value = values[i] ?? 0;
    return { label, value, points: Math.round((value / total) * 100) };
  });
}

/** The query the jobs-search tutorial suggests (Show me types it). */
export const DEMO_QUERY = 'Demo designer';
export const DEMO_LOCATION = 'Remote';

export const DEMO_LISTINGS = [
  {
    id: 'tutorial-job-1',
    title: 'Demo Product Designer',
    company: 'Demo Co',
    url: 'https://jobs.demo.example.com/product-designer',
    source: 'tutorial',
    location: 'Remote (demo)',
    remote: true,
    posted: '2026-12-05',
    description: 'A fictional listing for the tutorial: a demo team wants Demo skill A and Demo skill B. Nothing here is a real job.',
    fit: 86,
    signals: 4,
    matched: ['Demo skill A', 'Demo skill B', 'Demo skill C'],
    explanation: {
      score: 86,
      semantic: 0.72,
      features: features([0.9, 1, 0.8, 0.9, 1, 0.9, 0.5, 0.8]),
      matched: ['Demo skill A', 'Demo skill B', 'Demo skill C'],
      gaps: ['Demo skill D'],
      missing: [],
      penalties: [],
    },
    facets: { work_mode: 'remote', employment_type: 'full_time', visa: null, posted_days: 2 },
    also_on: [{ source: 'tutorial-sample', url: 'https://jobs.sample.example.com/demo-product-designer', id: 'tutorial-job-1b' }],
    tutorial: true,
  },
  {
    id: 'tutorial-job-2',
    title: 'Demo UX Researcher',
    company: 'Sample Studio',
    url: 'https://careers.sample.example.com/ux-researcher',
    source: 'tutorial',
    location: 'Demo City',
    remote: false,
    posted: '2026-12-01',
    description: 'A fictional listing for the tutorial: a demo team wants Demo skill A and Demo skill B. Nothing here is a real job.',
    fit: 64,
    signals: 2,
    matched: ['Demo skill A', 'Demo skill E'],
    explanation: {
      score: 64,
      semantic: 0.51,
      features: features([0.6, 0.5, 0.8, 0.6, 0.5, 0.6, 0.5, 0.8]),
      matched: ['Demo skill A', 'Demo skill E'],
      gaps: ['Demo skill F', 'Demo skill G'],
      missing: ['Demo skill H'],
      penalties: ['On-site only (demo)'],
    },
    facets: { work_mode: 'onsite', employment_type: 'full_time', visa: null, posted_days: 6 },
    // An unclear place restriction (CA: California or Canada?): kept, with a "Check eligibility" chip.
    // Posted 6 days ago, so the tutorial's "Past week" filter keeps it on screen.
    eligibility: { regions: ['CA'], timezones: [], confidence: 'medium', evidence: ['Team in Demo City, CA (demo)'], verdict: 'check' },
    tutorial: true,
  },
  {
    id: 'tutorial-job-3',
    title: 'Demo Visual Designer',
    company: 'Placeholder Inc',
    url: 'https://placeholder.example.test/jobs/visual-designer',
    source: 'tutorial',
    location: 'Remote (demo)',
    remote: true,
    posted: '2026-11-20',
    description: 'A fictional listing for the tutorial: a demo team wants Demo skill A and Demo skill B. Nothing here is a real job.',
    fit: 41,
    signals: 1,
    matched: ['Demo skill B'],
    explanation: {
      score: 41,
      semantic: 0.33,
      features: features([0.3, 0.2, 0.5, 0.6, 1, 0.3, 0.5, 0.8]),
      matched: ['Demo skill B'],
      gaps: ['Demo skill I', 'Demo skill J'],
      missing: [],
      penalties: [],
    },
    facets: { work_mode: 'remote', employment_type: 'contract', visa: null, posted_days: 17 },
    tutorial: true,
  },
] as const;

/**
 * The "Filter your results" tutorial's extra demo listing: it hires only in the US, so with the demo
 * "Where you can work: India" it is hidden as "Only US" (seeded by that tutorial's first step only, so
 * the other Jobs tutorials keep their three listings).
 */
export const DEMO_US_ONLY = {
  id: 'tutorial-job-4',
  title: 'Demo Interaction Designer',
  company: 'Example Labs',
  url: 'https://jobs.example.test/interaction-designer',
  source: 'tutorial',
  location: 'Remote (US only)',
  remote: true,
  posted: '2026-12-06',
  description: 'A fictional listing for the tutorial. Remote (US only): you must be authorised to work in the United States (demo). Nothing here is a real job.',
  fit: 0,
  signals: 0,
  matched: [],
  facets: { work_mode: 'remote', employment_type: 'full_time', visa: null, posted_days: 1 },
  eligibility: { regions: ['US'], timezones: [], confidence: 'high', evidence: ['Remote (US only)'], verdict: 'excluded' },
  tutorial: true,
} as const;

/** The demo search answer, shaped like `POST /api/jobs/search` (rerank off, nothing hidden). */
export function demoSearchAnswer() {
  return {
    search_id: 'tutorial-search',
    results: DEMO_LISTINGS.map((l) => structuredClone(l) as unknown as { id: string; tutorial: true; [k: string]: unknown }),
    also: [],
    filtered: [],
    filtered_counts: {},
    feedback: {},
    dismissed: [],
    searched: ['tutorial'],
    errors: [],
    waiting: [],
    watchlist_invalid: [],
    rerank: { enabled: false, connected: false },
    ranking: 'hand',
    active_filters: [],
    did_you_mean: [],
    query: null,
    grouped: 0,
    has_more: false,
    exhausted: { tutorial: true },
    rank_step: { will_run: false, skipped: 'off', top_n: 20, cached: 0, to_send: 0, timeout_ms: 20000, usage: { used: 0, cap: 20 }, applied: null },
    rerank_offer: { show: false },
  };
}

// ====================================================================== T2a: Jobs & discovery

/**
 * "Also search on…" in a tutorial: fictional portals on example domains. `tutorial: true` makes
 * Jobs show them but never follow them (a click says it is a demo link).
 */
export const DEMO_ALSO = [
  { id: 'tutorial-board', name: 'Demo Board', url: 'https://board.demo.example.com/search?q=demo', access: 'search', tutorial: true },
  { id: 'tutorial-sample', name: 'Sample Jobs', url: 'https://jobs.sample.example.com/', access: 'browse', tutorial: true },
  { id: 'tutorial-placeholder', name: 'Placeholder Careers', url: 'https://careers.placeholder.example.test/', access: 'browse', tutorial: true },
] as const;

/** Why a listing is hidden by "Remote only" in the demo (the reason chip Jobs shows). */
export const DEMO_HIDDEN_REASON = { filter: 'remote', message: 'On-site in Demo City: you asked for remote only (demo)' } as const;

/** The demo rerank: a fixed order with a reason for each move. Never a model call, never a claim about the learner. */
export const DEMO_RERANK = {
  order: ['tutorial-job-2', 'tutorial-job-1', 'tutorial-job-3'],
  reranked: [
    { id: 'tutorial-job-2', reason: 'Demo reason: the listing asks for Demo skill A first, which the demo search names.', from: 2, to: 1, fit: 'strong' },
    { id: 'tutorial-job-1', reason: 'Demo reason: a strong match, moved one place for the research focus above.', from: 1, to: 2, fit: 'good' },
    { id: 'tutorial-job-3', reason: 'Demo reason: kept in place; it needs Demo skill I and Demo skill J.', from: 3, to: 3, fit: 'fair' },
  ],
} as const;

/** The demo preferences a tutorial starts from (the user's own are never read or changed). */
export const DEMO_PREFS = {
  remote_ok: true,
  remote_only: false,
  locations: ['Demo City'],
  seniority_min: null,
  seniority_max: null,
  exclude_title_words: [],
  exclude_companies: [],
  salary_floor: null,
  weights: { skill_coverage: 0.25, must_have_coverage: 0.2, seniority_fit: 0.1, title_similarity: 0.15, location_fit: 0.1, recency: 0.08, company_preference: 0.07, source_quality: 0.05 },
  rerank: { enabled: false, top_n: 20, daily_cap: 20 },
  // improve-job-search (D22): the demo learner can work in India; the other D5 fields at their defaults.
  work_regions: ['IN'],
  hide_ineligible: true,
  posted_within: 'any',
  salary_required: false,
  work_modes: [],
  employment_types: [],
  visa_sponsorship: false,
  must_have_keywords: [],
  exclude_keywords: [],
  sources: [],
} as const;

const DEMO_LEVELS = ['intern', 'junior', 'mid', 'senior', 'staff', 'principal'] as const;
const DEMO_CURRENCIES = ['USD', 'EUR', 'GBP'] as const;

/** Demo notifications the bell tutorial starts with (seeded by its first step). */
export const DEMO_NOTIFICATIONS = [
  { id: 'tutorial-n1', query: 'Demo designer', count: 2, run_id: 'tutorial-run-seed-1', ageMs: 60 * 60 * 1000, top: { title: 'Demo Product Designer', company: 'Demo Co', score: 86 } },
  { id: 'tutorial-n2', query: 'Demo researcher', count: 1, run_id: 'tutorial-run-seed-2', ageMs: 26 * 60 * 60 * 1000, top: { title: 'Demo UX Researcher', company: 'Sample Studio', score: 64 } },
] as const;

/** Demo applications the Pipeline tutorial puts on the board (seeded by its first step). */
export const DEMO_APPLICATIONS = [
  { id: 'tutorial-app-1', job: 'Demo Product Designer · Demo Co', company: 'Demo Co', status: 'generated', match: 86 },
  { id: 'tutorial-app-2', job: 'Demo Visual Designer · Placeholder Inc', company: 'Placeholder Inc', status: 'generated', match: 41 },
  { id: 'tutorial-app-3', job: 'Demo UX Researcher · Sample Studio', company: 'Sample Studio', status: 'applied', match: 64 },
  { id: 'tutorial-app-4', job: 'Demo Service Designer · Demo Co', company: 'Demo Co', status: 'interview', match: 72 },
] as const;

type Json = Record<string, unknown>;
type Prefs = Json & { remote_only?: boolean; hide_ineligible?: boolean; posted_within?: string; work_regions?: string[]; rerank?: { enabled?: boolean; top_n?: number | string; daily_cap?: number | string } };
type Quick = { posted_within?: string; hide_ineligible?: boolean; [k: string]: unknown };
type DemoListing = Json & { id: string; remote: boolean; facets?: { posted_days: number | null }; eligibility?: { verdict: string } };

const POSTED_DAYS: Readonly<Record<string, number>> = { '24h': 1, '3d': 3, '7d': 7, '30d': 30 };
const POSTED_WORDS: Readonly<Record<string, string>> = { '24h': 'the past 24 hours', '3d': 'the past 3 days', '7d': 'the past 7 days', '30d': 'the past 30 days' };

interface DemoNotification {
  id: string;
  kind: string;
  read: boolean;
  count: number;
  query: string;
  created_ms: number;
  run_id: string;
  saved_search_id: string | null;
  top: { job_id: string | null; title: string; company: string; score: number };
  tutorial: true;
}

interface DemoSaved {
  id: string;
  query: { q: string; location: string | null; remote_only: boolean };
  interval_hours: number;
  min_score: number;
  enabled: boolean;
  created_ms: number;
  updated_ms: number;
  next_run_ms: number;
  running: boolean;
  last_run: Json | null;
  backoff: unknown[];
  tutorial: true;
}

interface JobsDemoState {
  seq: number;
  prefs: Prefs;
  saved: DemoSaved[];
  cancelled: Set<string>;
  notifications: DemoNotification[];
  runs: Map<string, { q: string; location: string | null; remote_only: boolean; started_ms: number; new: string[] }>;
  reranks: number;
  /** Saved searches whose Run now takes long on purpose (Settings → Saved searches teaches Cancel). */
  slow: Set<string>;
  /** The "Filter your results" tutorial added its US-only demo listing. */
  usOnly: boolean;
  /** The ids the last demo search or refilter showed, in order (the demo rerank orders only these). */
  shown: string[];
}

/** The two demo saved searches Settings → Saved searches starts with (T2c; one store since T3). */
function seededSaved(now: number): DemoSaved[] {
  const base = { enabled: true, created_ms: now - 9 * 86_400_000, updated_ms: now - 9 * 86_400_000, running: false, backoff: [], tutorial: true as const };
  return [
    {
      ...base,
      id: 'tutorial-saved-1',
      query: { q: 'Demo designer', location: 'Remote (demo)', remote_only: true },
      interval_hours: 24,
      min_score: 60,
      next_run_ms: now + 20 * 3_600_000,
      last_run: { status: 'done', new_count: 2, result_count: 9, errors: [], note: null, started_ms: now - 4 * 3_600_000, finished_ms: now - 4 * 3_600_000 + 40_000 },
    },
    { ...base, id: 'tutorial-saved-2', query: { q: 'Demo researcher', location: null, remote_only: false }, interval_hours: 72, min_score: 70, next_run_ms: now + 2 * 86_400_000, last_run: null },
  ];
}

const fresh = (): JobsDemoState => {
  const saved = seededSaved(Date.now());
  return { seq: 0, prefs: structuredClone(DEMO_PREFS) as unknown as Prefs, saved, cancelled: new Set(), notifications: [], runs: new Map(), reranks: 0, slow: new Set(saved.map((x) => x.id)), usOnly: false, shown: [] };
};
let st = fresh();
const nextId = (what: string) => `tutorial-${what}-${++st.seq}`;
const sleep = (ms: number) => new Promise<void>((r) => (ms > 0 ? setTimeout(r, ms) : queueMicrotask(r)));
const listings = () => DEMO_LISTINGS.map((l) => structuredClone(l) as unknown as DemoListing);

/**
 * The demo stage 1 (D7, D8), computed from the fixed demo facets: Remote only (saved), the
 * eligibility filter ("Only US", saved) and Posted (quick or saved). A quick filter wins over the
 * saved one, and an explicit "any" or false turns it off for the search.
 */
function demoFilter(prefs: Prefs, quick: Quick) {
  const all = [...listings(), ...(st.usOnly ? [structuredClone(DEMO_US_ONLY) as unknown as DemoListing] : [])];
  const posted = (quick.posted_within ?? prefs.posted_within ?? 'any') as string;
  const hideInelig = (quick.hide_ineligible ?? prefs.hide_ineligible ?? true) && (prefs.work_regions ?? []).length > 0;
  const results: DemoListing[] = [];
  const filtered: Array<{ listing: DemoListing; reasons: Array<{ filter: string; message: string; origin: string }> }> = [];
  const counts: Record<string, number> = {};
  for (const l of all) {
    const reasons: Array<{ filter: string; message: string; origin: string }> = [];
    if (prefs.remote_only === true && !l.remote) reasons.push({ ...DEMO_HIDDEN_REASON, origin: 'preferences' });
    if (hideInelig && l.eligibility?.verdict === 'excluded') reasons.push({ filter: 'eligibility', message: 'Only US', origin: 'preferences' });
    const days = l.facets?.posted_days;
    if (posted in POSTED_DAYS && days != null && days > POSTED_DAYS[posted]!) reasons.push({ filter: 'posted', message: `posted ${days} days ago; you chose ${POSTED_WORDS[posted]} (demo)`, origin: quick.posted_within !== undefined ? 'quick' : 'preferences' });
    for (const r of reasons) counts[r.filter] = (counts[r.filter] ?? 0) + 1;
    if (reasons.length) filtered.push({ listing: l, reasons });
    else results.push(l.eligibility?.verdict === 'excluded' ? { ...l, eligibility: { ...l.eligibility, verdict: 'check' } } : l);
  }
  const active: Array<{ kind: string; origin: string; hidden: number }> = [];
  if (prefs.remote_only === true) active.push({ kind: 'remote', origin: 'preferences', hidden: counts.remote ?? 0 });
  if (hideInelig) active.push({ kind: 'eligibility', origin: 'preferences', hidden: counts.eligibility ?? 0 });
  if (posted in POSTED_DAYS) active.push({ kind: 'posted', origin: quick.posted_within !== undefined ? 'quick' : 'preferences', hidden: counts.posted ?? 0 });
  st.shown = results.map((l) => l.id);
  return { results, filtered, filtered_counts: counts, active_filters: active };
}

/**
 * The in-memory demo state behind the Jobs-area mocks (sandbox.ts): demo preferences, saved
 * searches, their runs, notifications and Pipeline applications. Nothing here is ever sent or
 * stored; it starts empty with every sandbox and is dropped when the sandbox turns off.
 * `scale` is the sandbox's mock delay (0 in unit tests), so long demo calls stay instant there.
 */
export const jobsDemo = {
  reset(): void {
    st = fresh();
  },

  // ---------------------------------------------------------------- preferences
  preferences(): Json {
    return {
      preferences: structuredClone(st.prefs),
      saved: true,
      defaults: structuredClone(DEMO_PREFS),
      levels: [...DEMO_LEVELS],
      currencies: [...DEMO_CURRENCIES],
      rerank_usage: { used: st.reranks, cap: Number(st.prefs.rerank?.daily_cap ?? 20) || 20, connected: true },
    };
  },

  savePreferences(body: unknown): Json {
    st.prefs = { ...st.prefs, ...((body ?? {}) as Prefs) };
    return { ok: true, preferences: structuredClone(st.prefs), saved: true };
  },

  // ---------------------------------------------------------------- search and rerank
  /** "Filter your results" adds its US-only demo listing (idempotent; the sandbox's end drops it). */
  seedFilters(): void {
    st.usOnly = true;
  },

  /** The demo search with the demo preferences and quick filters applied (demo facets, D22). */
  search(body?: unknown): Json {
    const answer = demoSearchAnswer() as unknown as Json;
    const quick = ((body as { filters?: Quick } | undefined)?.filters ?? {}) as Quick;
    const f = demoFilter(st.prefs, quick);
    const rr = st.prefs.rerank ?? {};
    const on = !!rr.enabled && f.results.length >= 2;
    const top = Number(rr.top_n) || 20;
    return {
      ...answer,
      search_id: nextId('search'),
      ...f,
      also: DEMO_ALSO.map((a) => ({ ...a })),
      rerank: { enabled: !!rr.enabled, connected: true, top_n: top },
      totals: { shown: f.results.length, hidden: f.filtered.length },
      // Claude ranking in the demo (D16): the step runs, then the fixed demo order.
      rank_step: on
        ? { will_run: true, skipped: null, top_n: top, cached: 0, to_send: Math.min(top, f.results.length), timeout_ms: 20000, usage: { used: st.reranks, cap: 20 }, applied: null }
        : { will_run: false, skipped: rr.enabled ? 'too_few' : 'off', top_n: top, cached: 0, to_send: 0, timeout_ms: 20000, usage: { used: st.reranks, cap: 20 }, applied: null },
    };
  },

  /** The demo refilter (D8): the same demo listings through the new quick filters; no portal, no Claude. */
  refilter(body: unknown): Json {
    const b = (body ?? {}) as { search_id?: string; filters?: Quick };
    const f = demoFilter(st.prefs, b.filters ?? {});
    return { search_id: b.search_id ?? 'tutorial-search', ...f, did_you_mean: [], unjudged_top: 0, dismissed: [], feedback: {} };
  },

  /** Load more in a tutorial: the demo has one page. */
  more(body: unknown): Json {
    return { search_id: (body as { search_id?: string } | undefined)?.search_id ?? 'tutorial-search', results: [], filtered: [], filtered_counts: {}, active_filters: [], grouped: 0, has_more: false, exhausted: { tutorial: true }, totals: { shown: st.shown.length, hidden: 0 }, errors: [], waiting: [], searched: ['tutorial'], dismissed: [], feedback: {} };
  },

  /**
   * The demo rerank: a fixed order with "Demo reason" text (never a model call). The first takes a
   * few seconds so the ranking step can be watched; later ones long enough to press "Show without
   * Claude". Only the listings the last demo search showed are ordered.
   */
  async rerank(scale: number): Promise<Json> {
    st.reranks += 1;
    await sleep(scale ? (st.reranks === 1 ? 4000 : 12_000) : 0);
    const shown = st.shown.length ? st.shown : DEMO_LISTINGS.map((l) => l.id);
    const order = DEMO_RERANK.order.filter((id) => shown.includes(id));
    const reranked = DEMO_RERANK.reranked.filter((r) => order.includes(r.id)).map((r) => ({ ...r, from: shown.indexOf(r.id) + 1, to: order.indexOf(r.id) + 1, fit: r.fit }));
    return { status: 'applied', message: 'Demo ranking', retry: false, top_n: 20, order, reranked, usage: { used: st.reranks, cap: 20 }, fallback: false, notice: null, elapsed_ms: 0, sent: order.length, cached: 0 };
  },

  // ---------------------------------------------------------------- saved searches and runs
  savedList(): Json {
    return { items: st.saved.map((s) => structuredClone(s)), limit: 20, scheduler: { background: false } };
  },

  createSaved(body: unknown): DemoSaved {
    const b = (body ?? {}) as { q?: string; location?: string | null; remote_only?: boolean; interval_hours?: number; min_score?: number };
    const now = Date.now();
    const hours = Number(b.interval_hours) || 24;
    const item: DemoSaved = {
      id: nextId('new-search'),
      query: { q: String(b.q ?? DEMO_QUERY), location: b.location ?? null, remote_only: !!b.remote_only },
      interval_hours: hours,
      min_score: Number(b.min_score ?? 60),
      enabled: true,
      created_ms: now,
      updated_ms: now,
      next_run_ms: now + hours * 3_600_000,
      running: false,
      last_run: null,
      backoff: [],
      tutorial: true,
    };
    // Newest first, so the search just saved is the first row (and the first Run now) in Settings.
    st.saved = [item, ...st.saved];
    return structuredClone(item);
  },

  /** Run now: a short visible run, then two new demo matches and a notification for them. */
  async runSaved(path: string, scale: number): Promise<Json> {
    const id = decodeURIComponent(path.split('/').at(-2) ?? '');
    st.cancelled.delete(id);
    const started = Date.now();
    await sleep(scale ? (st.slow.has(id) ? scale * 80 : 1500) : 0);
    const s = st.saved.find((x) => x.id === id);
    const q = s?.query ?? { q: DEMO_QUERY, location: null, remote_only: false };
    if (st.cancelled.has(id)) return { run: { id: null, status: 'cancelled', result_count: 0, new_count: 0, errors: [], skipped: [] }, notification: null, item: s ?? null };
    const runId = nextId('run');
    const fresh = ['tutorial-job-1', 'tutorial-job-3'];
    st.runs.set(runId, { ...q, started_ms: started, new: fresh });
    const run = { id: runId, saved_search_id: id, query: q, status: 'ok', started_ms: started, finished_ms: Date.now(), result_count: DEMO_LISTINGS.length, new_count: fresh.length, errors: [], skipped: [], note: null };
    const n = this.addNotification({ id: nextId('n'), query: q.q, count: fresh.length, run_id: runId, ageMs: 0, top: { title: DEMO_LISTINGS[0].title, company: DEMO_LISTINGS[0].company, score: DEMO_LISTINGS[0].fit } }, s?.id ?? null);
    if (s) {
      s.last_run = run;
      s.updated_ms = Date.now();
    }
    return { run, notification: n, item: s ? structuredClone(s) : null };
  },

  /** Edit and pause (Settings → Saved searches): only the demo row changes. */
  updateSaved(path: string, body: unknown): Json {
    const id = decodeURIComponent(path.split('?')[0]?.split('/').at(-1) ?? '');
    const b = (body ?? {}) as { interval_hours?: unknown; min_score?: unknown; enabled?: unknown };
    st.saved = st.saved.map((x) =>
      x.id === id
        ? {
            ...x,
            interval_hours: typeof b.interval_hours === 'number' ? b.interval_hours : x.interval_hours,
            min_score: typeof b.min_score === 'number' ? b.min_score : x.min_score,
            enabled: typeof b.enabled === 'boolean' ? b.enabled : x.enabled,
            updated_ms: Date.now(),
          }
        : x,
    );
    const hit = st.saved.find((x) => x.id === id);
    return hit ? (structuredClone(hit) as unknown as Json) : { ok: true };
  },

  removeSaved(path: string): Json {
    const id = decodeURIComponent(path.split('?')[0]?.split('/').at(-1) ?? '');
    st.saved = st.saved.filter((x) => x.id !== id);
    return { ok: true };
  },

  cancelSaved(path: string): Json {
    st.cancelled.add(decodeURIComponent(path.split('/').at(-2) ?? ''));
    return { cancelled: true };
  },

  /** A demo run's listings, the new ones marked (Open in Jobs from the bell). */
  runResults(path: string): Json {
    const id = decodeURIComponent(path.split('?')[0]?.split('/').at(-1) ?? '');
    const r = st.runs.get(id) ?? { q: DEMO_QUERY, location: null, remote_only: false, started_ms: Date.now() - 3_600_000, new: ['tutorial-job-1', 'tutorial-job-2'] };
    return {
      run: { id, status: 'ok', query: { q: r.q, location: r.location, remote_only: r.remote_only }, started_ms: r.started_ms },
      results: listings(),
      dismissed: [],
      feedback: {},
      new: [...r.new],
      ranking: 'hand',
    };
  },

  // ---------------------------------------------------------------- notifications
  addNotification(n: { id: string; query: string; count: number; run_id: string; ageMs: number; top: { title: string; company: string; score: number } }, saved: string | null = null): DemoNotification {
    const item: DemoNotification = { id: n.id, kind: 'new_matches', read: false, count: n.count, query: n.query, created_ms: Date.now() - n.ageMs, run_id: n.run_id, saved_search_id: saved, top: { job_id: null, ...n.top }, tutorial: true };
    st.notifications = [item, ...st.notifications];
    if (!st.runs.has(n.run_id)) st.runs.set(n.run_id, { q: n.query, location: null, remote_only: false, started_ms: item.created_ms, new: ['tutorial-job-1', 'tutorial-job-2'].slice(0, n.count) });
    return { ...item };
  },

  /** The bell tutorial's two demo notifications (idempotent: a step's setup may run again). */
  seedNotifications(): void {
    for (const n of [...DEMO_NOTIFICATIONS].reverse()) if (!st.notifications.some((x) => x.id === n.id)) this.addNotification({ ...n, top: { ...n.top } });
  },

  notifications(): Json {
    return { items: st.notifications.map((n) => ({ ...n, top: { ...n.top } })), unread: st.notifications.filter((n) => !n.read).length };
  },

  readOne(path: string): Json {
    const id = decodeURIComponent(path.split('/').at(-2) ?? '');
    st.notifications = st.notifications.map((n) => (n.id === id ? { ...n, read: true } : n));
    return { ok: true, unread: st.notifications.filter((n) => !n.read).length };
  },

  readAll(): Json {
    st.notifications = st.notifications.map((n) => ({ ...n, read: true }));
    return { ok: true, unread: 0 };
  },

  // ---------------------------------------------------------------- Pipeline
  /** The Pipeline tutorial's demo cards, added to the one demo application store (idempotent). */
  seedApplications(): void {
    demoAddApps(DEMO_APPLICATIONS.map((a) => ({ id: a.id, job: a.job, company: a.company, status: a.status, match: a.match })));
  },
};

// Every sandbox starts and ends with an empty demo state (the sandbox emits this on start and stop).
if (typeof window !== 'undefined') window.addEventListener(HUD_EVENTS.sandbox, () => jobsDemo.reset());
