/**
 * The Jobs filter bar (improve-job-search D7, D8): pure logic, no DOM. Unit-tested in
 * frontend/test/filter-model.test.ts.
 *
 * The server says which filters are active and how many listings each hid (`active_filters`);
 * the chip's words come from the value this search uses: the quick filter when there is one, else
 * the saved preference. Removing a chip is a quick override that turns that filter off for this
 * search only (an empty list, "any", null or false); the saved preferences never change here.
 */
import type { ActiveFilter, FilterKind, FilterOrigin, JobPreferences, SearchFilters } from '../../api';

/** The filter bar re-filters this long after the last edit (D8). */
export const REFILTER_DEBOUNCE_MS = 400;

/** Each filter kind's name in chips and announcements. */
export const KIND_LABEL: Readonly<Record<string, string>> = {
  posted: 'Posted',
  salary: 'Salary',
  salary_missing: 'Only with salary',
  work_mode: 'Work mode',
  employment_type: 'Employment type',
  seniority: 'Seniority',
  visa: 'Visa sponsorship',
  must_have: 'Must mention',
  excluded_keyword: 'Excludes',
  source: 'Sources',
  eligibility: 'Where you can work',
  remote: 'Remote',
  location: 'Location',
  title_word: 'Title words',
  company: 'Companies',
};

export const POSTED_LABEL: Readonly<Record<string, string>> = {
  any: 'Any time',
  '24h': 'Past 24 hours',
  '3d': 'Past 3 days',
  '7d': 'Past week',
  '30d': 'Past month',
};

export const WORK_MODE_LABEL: Readonly<Record<string, string>> = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site' };
export const EMPLOYMENT_LABEL: Readonly<Record<string, string>> = { full_time: 'Full-time', contract: 'Contract', part_time: 'Part-time', internship: 'Internship' };

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
const orList = (xs: readonly string[]) => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}`);

/** The values a search uses: each quick filter over its saved preference. */
type Effective = Required<Omit<SearchFilters, 'salary_floor' | 'seniority_min' | 'seniority_max'>> & Pick<SearchFilters, 'salary_floor' | 'seniority_min' | 'seniority_max'> & { work_regions: string[] };

function effective(prefs: Partial<JobPreferences> | null, quick: SearchFilters): Effective {
  const p = prefs ?? {};
  const pick = <K extends keyof SearchFilters>(k: K, fallback: NonNullable<SearchFilters[K]>) => (quick[k] !== undefined ? quick[k] : ((p as Partial<Record<K, SearchFilters[K]>>)[k] ?? fallback));
  return {
    posted_within: pick('posted_within', 'any') as string,
    salary_floor: pick('salary_floor', null as never),
    salary_required: !!pick('salary_required', false),
    work_modes: pick('work_modes', []) as string[],
    employment_types: pick('employment_types', []) as string[],
    seniority_min: pick('seniority_min', null as never),
    seniority_max: pick('seniority_max', null as never),
    visa_sponsorship: !!pick('visa_sponsorship', false),
    must_have_keywords: pick('must_have_keywords', []) as string[],
    exclude_keywords: pick('exclude_keywords', []) as string[],
    sources: pick('sources', []) as string[],
    hide_ineligible: pick('hide_ineligible', true) as boolean,
    work_regions: (p.work_regions ?? []) as string[],
  };
}

/** The value part of a chip ("past week", "remote or hybrid"), or '' when the kind has none to show. */
function chipValue(kind: FilterKind, e: Effective, regionLabel: (code: string) => string): string {
  switch (kind) {
    case 'posted':
      return lower(POSTED_LABEL[e.posted_within] ?? e.posted_within);
    case 'salary':
      return e.salary_floor ? `at least ${Number(e.salary_floor.amount).toLocaleString('en-US')} ${e.salary_floor.currency}` : '';
    case 'work_mode':
      return orList(e.work_modes.map((m) => lower(WORK_MODE_LABEL[m] ?? m)));
    case 'employment_type':
      return orList(e.employment_types.map((t) => lower(EMPLOYMENT_LABEL[t] ?? t)));
    case 'seniority': {
      const [a, b] = [e.seniority_min, e.seniority_max];
      return a && b ? `${a} to ${b}` : a ? `${a} or above` : b ? `up to ${b}` : '';
    }
    case 'must_have':
      return e.must_have_keywords.join(', ');
    case 'excluded_keyword':
      return e.exclude_keywords.join(', ');
    case 'source':
      return e.sources.length ? `${e.sources.length} chosen` : '';
    case 'eligibility':
      return e.work_regions.map(regionLabel).join(', ');
    default:
      return '';
  }
}

export interface FilterChip {
  kind: FilterKind;
  origin: FilterOrigin;
  hidden: number;
  /** "Posted: past week" (no count). */
  label: string;
  /** "Posted: past week · 3 hidden". */
  text: string;
  /** A search can turn it off (the filters only Preferences can change are not). */
  removable: boolean;
}

/** One chip per active filter, in the server's order. */
export function chipsFrom(active: readonly ActiveFilter[], prefs: Partial<JobPreferences> | null, quick: SearchFilters, regionLabel: (code: string) => string = (c) => c): FilterChip[] {
  const e = effective(prefs, quick);
  return active.map((a) => {
    const name = KIND_LABEL[a.kind] ?? a.kind;
    const value = chipValue(a.kind, e, regionLabel);
    const label = value ? `${name}: ${value}` : name;
    return { kind: a.kind, origin: a.origin, hidden: a.hidden, label, text: a.hidden ? `${label} · ${a.hidden} hidden` : label, removable: filterOff(a.kind) !== null };
  });
}

/** The quick override that turns `kind` off for this search, or null when a search cannot. */
export function filterOff(kind: FilterKind): SearchFilters | null {
  switch (kind) {
    case 'posted':
      return { posted_within: 'any' };
    case 'salary':
      return { salary_floor: null };
    case 'salary_missing':
      return { salary_required: false };
    case 'work_mode':
      return { work_modes: [] };
    case 'employment_type':
      return { employment_types: [] };
    case 'seniority':
      return { seniority_min: null, seniority_max: null };
    case 'visa':
      return { visa_sponsorship: false };
    case 'must_have':
      return { must_have_keywords: [] };
    case 'excluded_keyword':
      return { exclude_keywords: [] };
    case 'source':
      return { sources: [] };
    case 'eligibility':
      return { hide_ineligible: false };
    default:
      return null;
  }
}

export function removeChip(quick: SearchFilters, kind: FilterKind): SearchFilters {
  return { ...quick, ...(filterOff(kind) ?? {}) };
}

/** Clear all: every removable active filter off for this search, quick or saved. */
export function clearAll(quick: SearchFilters, active: readonly ActiveFilter[]): SearchFilters {
  let out: SearchFilters = {};
  for (const k of Object.keys(quick) as Array<keyof SearchFilters>) {
    const kind = KIND_OF_FIELD[k];
    if (kind) out = { ...out, ...(filterOff(kind) ?? {}) };
  }
  for (const a of active) out = { ...out, ...(filterOff(a.kind) ?? {}) };
  return out;
}

const KIND_OF_FIELD: Readonly<Record<keyof SearchFilters, FilterKind>> = {
  posted_within: 'posted',
  salary_floor: 'salary',
  salary_required: 'salary_missing',
  work_modes: 'work_mode',
  employment_types: 'employment_type',
  seniority_min: 'seniority',
  seniority_max: 'seniority',
  visa_sponsorship: 'visa',
  must_have_keywords: 'must_have',
  exclude_keywords: 'excluded_keyword',
  sources: 'source',
  hide_ineligible: 'eligibility',
};

/** Whether a quick value filters (true) or turns its filter off / leaves it unset (false). */
export function isActive(quick: SearchFilters, kind: FilterKind): boolean {
  const off = filterOff(kind);
  if (!off) return false;
  return (Object.keys(off) as Array<keyof SearchFilters>).some((k) => {
    const v = quick[k];
    if (v === undefined || v === null || v === false || v === 'any') return false;
    return !(Array.isArray(v) && v.length === 0);
  });
}

/** After removing a chip: a saved preference stays saved, and the line says so. */
export function removedNote(kind: FilterKind, origin: FilterOrigin): string {
  const name = KIND_LABEL[kind] ?? kind;
  return origin === 'preferences' ? `${name} · Removed for this search · Edit preferences to remove it for good` : `${name} filter removed`;
}

/** "3 hidden by Posted": announced after a filter change. */
export function hiddenText(kind: FilterKind, n: number): string {
  return `${n} hidden by ${KIND_LABEL[kind] ?? kind}`;
}

/** "40 shown · 12 hidden by your filters" (every page of the search). */
export function countsLine(t: { shown: number; hidden: number }): string {
  return t.hidden ? `${t.shown} shown · ${t.hidden} hidden by your filters` : `${t.shown} shown`;
}

/** The quick-filter name a 400 names ("filters.seniority_min" -> "seniority_min"), or null. */
export function filterField(field: string | undefined | null): string | null {
  return field?.startsWith('filters.') ? field.slice('filters.'.length) : null;
}

const CONTROL: Readonly<Record<string, string>> = {
  posted_within: 'jobs-filter-posted',
  salary_floor: 'jobs-filter-salary',
  salary_required: 'jobs-filter-salary-required',
  work_modes: 'jobs-filter-workmode',
  employment_types: 'jobs-filter-employment',
  seniority_min: 'jobs-filter-seniority-min',
  seniority_max: 'jobs-filter-seniority-max',
  visa_sponsorship: 'jobs-filter-visa',
  must_have_keywords: 'jobs-filter-must',
  exclude_keywords: 'jobs-filter-exclude',
  sources: 'jobs-filter-sources',
  hide_ineligible: 'jobs-filters',
};

/** The test id of the control a filter field lives in (the bar itself when unknown). */
export function controlFor(field: string): string {
  return CONTROL[field.split('.')[0] ?? ''] ?? 'jobs-filters';
}

/** The controls inside "More filters" (a 400 on one opens it). */
export const MORE_FIELDS: ReadonlySet<string> = new Set(['employment_types', 'seniority_min', 'seniority_max', 'visa_sponsorship', 'must_have_keywords', 'exclude_keywords', 'sources']);

/** "Save as my preferences": the quick filters over the saved preferences. */
export function mergeQuick(prefs: JobPreferences, quick: SearchFilters): JobPreferences {
  const out = { ...prefs } as JobPreferences & Record<string, unknown>;
  for (const [k, v] of Object.entries(quick)) if (v !== undefined) out[k] = Array.isArray(v) ? [...v] : v;
  return out;
}

/** Runs the last scheduled call `ms` after the last `schedule` (the 400 ms refilter debounce). */
export class Debouncer {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private fn: (() => void) | null = null;

  constructor(private readonly ms: number) {}

  get pending(): boolean {
    return this.timer !== null;
  }

  schedule(fn: () => void): void {
    this.fn = fn;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.ms);
  }

  flush(): void {
    const fn = this.fn;
    this.cancel();
    fn?.();
  }

  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.fn = null;
  }
}

/** One filter in the "every listing hidden" panel (fix-job-search-visa D5). */
export interface ZeroResultRow {
  kind: FilterKind;
  /** "Visa sponsorship". */
  label: string;
  /** Listings it hid (a listing hidden by two filters counts for both). */
  hidden: number;
  /** Listings turning it off alone would show (hidden by this filter and no other). */
  alone: number;
  /** The quick override that turns it off for this search, or null when only Preferences can. */
  off: SearchFilters | null;
}

/** Each filter that hid something, most hidden first (ties by name), with what turning it off alone shows. */
export function zeroResultRows(filtered: readonly { reasons: readonly { filter: string }[] }[], counts: Readonly<Record<string, number>>): ZeroResultRow[] {
  return Object.entries(counts)
    .filter(([, n]) => n > 0)
    .map(([kind, hidden]) => ({
      kind: kind as FilterKind,
      label: KIND_LABEL[kind] ?? kind,
      hidden,
      alone: filtered.filter((f) => f.reasons.length > 0 && f.reasons.every((r) => r.filter === kind)).length,
      off: filterOff(kind as FilterKind),
    }))
    .sort((a, b) => b.hidden - a.hidden || a.label.localeCompare(b.label));
}

/** "All 3 listings were hidden by your filters." */
export function allHiddenText(n: number): string {
  return n === 1 ? 'The 1 listing was hidden by your filters.' : `All ${n} listings were hidden by your filters.`;
}
