/**
 * Resumes → Missions: the filter bar's pure model (missions-filter, design D1-D6). Stages, search,
 * sort and dates over the missions the HUD already has; the chips; the hash and localStorage forms.
 * No DOM, no fetch: unit-tested in frontend/test/missions-filter.test.ts.
 */
import type { AppStatus, Application } from '../../api';
import { statusLabel } from './resumes-model';

export const ALL_STAGES: readonly AppStatus[] = ['generated', 'applied', 'interview', 'offer', 'rejected', 'archived'];
/** Every stage but Archived: the default (D1). */
export const ACTIVE_STAGES: readonly AppStatus[] = ALL_STAGES.filter((s) => s !== 'archived');

export type MissionSort = 'newest' | 'oldest' | 'match' | 'company';
export const SORTS: ReadonlyArray<{ value: MissionSort; label: string }> = [
  { value: 'newest', label: 'Newest' },
  { value: 'oldest', label: 'Oldest' },
  { value: 'match', label: 'Match %' },
  { value: 'company', label: 'Company A–Z' },
];
/** The date filter (D5): 0 is any time. */
export const DAYS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 0, label: 'Any time' },
  { value: 7, label: 'Past week' },
  { value: 30, label: 'Past month' },
];

export interface MissionFilter {
  /** The stages shown, in ALL_STAGES order (never empty). */
  stages: AppStatus[];
  q: string;
  sort: MissionSort;
  /** Only missions that reached their stage in the last N days (0: any time). */
  days: number;
}

export const DEFAULT_FILTER: Readonly<MissionFilter> = Object.freeze({ stages: [...ACTIVE_STAGES], q: '', sort: 'newest', days: 0 }) as MissionFilter;
/** The list renders this many cards at a time (D7). */
export const PAGE = 50;
export const Q_MAX = 100;
export const STORAGE_KEY = 'bullmastiff.missions.filter';

const DAY_MS = 86_400_000;
const isStage = (s: unknown): s is AppStatus => typeof s === 'string' && (ALL_STAGES as readonly string[]).includes(s);
const isSort = (s: unknown): s is MissionSort => SORTS.some((x) => x.value === s);
const canon = (stages: Iterable<AppStatus>): AppStatus[] => {
  const set = new Set(stages);
  return ALL_STAGES.filter((s) => set.has(s));
};

/** Any value as a valid filter: unknown stages, sorts and windows are dropped (never thrown). */
export function normalizeFilter(raw: unknown): MissionFilter {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const stages = canon(Array.isArray(o.stages) ? o.stages.filter(isStage) : []);
  const days = validDays(o.days);
  return {
    stages: stages.length ? stages : [...ACTIVE_STAGES],
    q: typeof o.q === 'string' ? o.q.slice(0, Q_MAX) : '',
    sort: isSort(o.sort) ? o.sort : 'newest',
    days,
  };
}

/** A window of 1-365 whole days, else 0 (any time). */
const validDays = (d: unknown): number => (typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= 365 ? d : 0);

/** The assistant's `missions_filter` (its `status` list may be empty: the default stages). */
export function filterFromAssistant(t: { statuses?: readonly string[] | null; q?: string | null; sort?: string | null; days?: number | null }): MissionFilter {
  return normalizeFilter({ stages: t.statuses ?? [], q: (t.q ?? '').trim(), sort: t.sort ?? 'newest', days: t.days ?? 0 });
}

const sameStages = (a: readonly AppStatus[], b: readonly AppStatus[]) => a.length === b.length && a.every((s, i) => s === b[i]);
export const sameFilter = (a: MissionFilter, b: MissionFilter) => sameStages(a.stages, b.stages) && a.q === b.q && a.sort === b.sort && a.days === b.days;
export const isDefaultFilter = (f: MissionFilter) => sameFilter(f, DEFAULT_FILTER);

/** All is pressed: every active stage shows (Archived is its own toggle). */
export const isAll = (f: MissionFilter) => ACTIVE_STAGES.every((s) => f.stages.includes(s));
export const showsArchived = (f: MissionFilter) => f.stages.includes('archived');

/** All: every active stage, keeping the archived choice. */
export function showAll(f: MissionFilter): MissionFilter {
  return { ...f, stages: canon([...ACTIVE_STAGES, ...(showsArchived(f) ? (['archived'] as AppStatus[]) : [])]) };
}

/**
 * A stage toggle (D1): from All, only that stage; otherwise add or remove it. Removing the last
 * active stage returns to All.
 */
export function toggleStage(f: MissionFilter, s: AppStatus): MissionFilter {
  if (s === 'archived') return toggleArchived(f);
  const arch = showsArchived(f) ? (['archived'] as AppStatus[]) : [];
  if (isAll(f)) return { ...f, stages: canon([s, ...arch]) };
  const active = f.stages.filter((x) => x !== 'archived');
  const next = active.includes(s) ? active.filter((x) => x !== s) : [...active, s];
  return next.length ? { ...f, stages: canon([...next, ...arch]) } : showAll(f);
}

export function toggleArchived(f: MissionFilter): MissionFilter {
  if (!showsArchived(f)) return { ...f, stages: canon([...f.stages, 'archived']) };
  const rest = f.stages.filter((x) => x !== 'archived');
  return { ...f, stages: rest.length ? rest : [...ACTIVE_STAGES] };
}

/** A funnel row: exactly that stage. */
export const onlyStage = (f: MissionFilter, s: AppStatus): MissionFilter => ({ ...f, stages: [s] });

/** Clear filters keeps the sort (it is an order, not a filter). */
export const clearFilters = (f: MissionFilter): MissionFilter => ({ ...DEFAULT_FILTER, stages: [...ACTIVE_STAGES], sort: f.sort });

// ------------------------------------------------------------------ matching

/** Lowercase without accents, for search and the company sort. */
export const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export const companyOf = (a: Application): string => a.report?.source?.company?.trim() ?? '';
const titleOf = (a: Application): string => a.report?.source?.title?.trim() ?? '';

/** When the mission reached its current stage (D5): its last `status` event into it, else its build. */
export function stageSince(a: Application): number {
  const ev = a.events ?? [];
  for (let i = ev.length - 1; i >= 0; i--) {
    const e = ev[i]!;
    if (e.kind === 'status' && e.detail.trim().endsWith(`-> ${a.status}`)) return e.at_ms;
  }
  return a.created_ms;
}

const haystacks = new WeakMap<Application, string>();
const hay = (a: Application) => {
  let h = haystacks.get(a);
  if (h === undefined) {
    h = fold(`${a.job} ${companyOf(a)} ${titleOf(a)}`);
    haystacks.set(a, h);
  }
  return h;
};

const words = (q: string) => fold(q).split(/\s+/).filter(Boolean);
const textOk = (a: Application, ws: string[]) => ws.every((w) => hay(a).includes(w));
const dateOk = (a: Application, days: number, now: number) => !days || stageSince(a) >= now - days * DAY_MS;

const byNewest = (a: Application, b: Application) => b.updated_ms - a.updated_ms || b.created_ms - a.created_ms;
const SORTERS: Record<MissionSort, (a: Application, b: Application) => number> = {
  newest: byNewest,
  oldest: (a, b) => -byNewest(a, b),
  match: (a, b) => (b.report?.match_pct ?? 0) - (a.report?.match_pct ?? 0) || byNewest(a, b),
  company: (a, b) => fold(companyOf(a) || a.job).localeCompare(fold(companyOf(b) || b.job)) || byNewest(a, b),
};

/** The missions the filter shows, in its order. */
export function filterMissions(apps: readonly Application[], f: MissionFilter, now: number): Application[] {
  const ws = words(f.q);
  return apps.filter((a) => f.stages.includes(a.status) && textOk(a, ws) && dateOk(a, f.days, now)).sort(SORTERS[f.sort]);
}

/** Per stage, the missions the search and the date filter let through (faceted counts, D2). */
export function stageCounts(apps: readonly Application[], f: MissionFilter, now: number): Record<AppStatus, number> {
  const ws = words(f.q);
  const out = Object.fromEntries(ALL_STAGES.map((s) => [s, 0])) as Record<AppStatus, number>;
  for (const a of apps) if (out[a.status] !== undefined && textOk(a, ws) && dateOk(a, f.days, now)) out[a.status]++;
  return out;
}

// ------------------------------------------------------------------ chips

export type ChipKey = 'stages' | 'archived' | 'q' | 'days';
export interface FilterChip {
  key: ChipKey;
  label: string;
}

const daysLabel = (d: number) => DAYS.find((x) => x.value === d)?.label ?? `Past ${d} days`;

/** The active filters, as removable chips (sort is an order, not a filter). */
export function filterChips(f: MissionFilter): FilterChip[] {
  const out: FilterChip[] = [];
  const active = f.stages.filter((s) => s !== 'archived');
  if (!active.length) out.push({ key: 'stages', label: 'Stage: Archived' });
  else {
    if (!isAll(f)) out.push({ key: 'stages', label: `Stage: ${active.map(statusLabel).join(', ')}` });
    if (showsArchived(f)) out.push({ key: 'archived', label: 'Archived shown' });
  }
  if (f.q.trim()) out.push({ key: 'q', label: `“${f.q.trim()}”` });
  if (f.days) out.push({ key: 'days', label: daysLabel(f.days) });
  return out;
}

export function removeChip(f: MissionFilter, key: ChipKey): MissionFilter {
  switch (key) {
    case 'stages':
      return showsArchived(f) && f.stages.length > 1 ? showAll(f) : { ...f, stages: [...ACTIVE_STAGES] };
    case 'archived':
      return toggleArchived(f);
    case 'q':
      return { ...f, q: '' };
    case 'days':
      return { ...f, days: 0 };
  }
}

/** One line for announcements: "Interview, Offer · “acme” · Past week". */
export function filterSummary(f: MissionFilter): string {
  const chips = filterChips(f).map((c) => c.label.replace(/^Stage: /, ''));
  return chips.length ? chips.join(' · ') : 'every stage but Archived';
}

// ------------------------------------------------------------------ hash and storage (D6)

/** `#resumes`, or `#resumes?stage=…&q=…&sort=…&days=…` with only what differs from the default. */
export function filterHash(f: MissionFilter): string {
  const p = new URLSearchParams();
  if (!sameStages(f.stages, DEFAULT_FILTER.stages)) p.set('stage', f.stages.join(','));
  if (f.q) p.set('q', f.q);
  if (f.sort !== 'newest') p.set('sort', f.sort);
  if (f.days) p.set('days', String(f.days));
  const s = p.toString().replace(/%2C/g, ',');
  return s ? `#resumes?${s}` : '#resumes';
}

/** The filter in a Missions hash, or null when the hash carries none. */
export function decodeFilter(hash: string): MissionFilter | null {
  const m = /^#\/?resumes\?(.*)$/.exec(hash);
  if (!m) return null;
  const p = new URLSearchParams(m[1]);
  if (!['stage', 'q', 'sort', 'days'].some((k) => p.has(k))) return null;
  return normalizeFilter({
    stages: (p.get('stage') ?? '').split(',').filter(Boolean),
    q: p.get('q') ?? '',
    sort: p.get('sort') ?? 'newest',
    days: Number(p.get('days') ?? 0),
  });
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** The saved filter, or null (none, the default, unreadable, or no storage). */
export function loadStoredFilter(s: Storage | null = storage()): MissionFilter | null {
  if (!s) return null;
  try {
    const raw = s.getItem(STORAGE_KEY);
    if (!raw) return null;
    const f = normalizeFilter(JSON.parse(raw));
    return isDefaultFilter(f) ? null : f;
  } catch {
    return null;
  }
}

export function storeFilter(f: MissionFilter, s: Storage | null = storage()): void {
  if (!s) return;
  try {
    if (isDefaultFilter(f)) s.removeItem(STORAGE_KEY);
    else s.setItem(STORAGE_KEY, JSON.stringify(f));
  } catch {
    // Private mode or a full quota: the hash still carries it.
  }
}

/** A per-browser on/off (Compact list), in try/catch like the filter. */
export function loadFlag(key: string, s: Storage | null = storage()): boolean {
  try {
    return s?.getItem(key) === '1';
  } catch {
    return false;
  }
}

export function storeFlag(key: string, on: boolean, s: Storage | null = storage()): void {
  try {
    if (on) s?.setItem(key, '1');
    else s?.removeItem(key);
  } catch {
    // ignored
  }
}

// ------------------------------------------------------------------ labels

export const rebuildAllLabel = (total: number, hidden: number) => `Rebuild all stale (${total}${hidden ? ` · ${hidden} hidden` : ''})`;

/** The Rebuild all stale tooltip: the whole story, the total and how many the filters hide (no-hidden-text resumes-3). */
export function rebuildAllTip(total: number, hidden: number): string {
  if (total === 1) return `Build the 1 out-of-date resume again${hidden ? ', hidden by filters' : ''}`;
  return `Build all ${total} out-of-date resumes again, one at a time${hidden ? `, ${hidden} hidden by filters included` : ''}`;
}

export const showingText = (shown: number, total: number) => (shown === total ? `${total} mission${total === 1 ? '' : 's'}` : `Showing ${shown} of ${total}`);
