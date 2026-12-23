/**
 * Settings → Preferences: hard filters and soft weights (Phase 2). The server validates and stores
 * them; this model keeps a draft so unsaved changes survive switching tabs, and answers fast at the
 * field for the checks the server would refuse anyway.
 */
export interface Rerank {
  enabled: boolean;
  top_n: number | string;
  daily_cap: number | string;
}

export interface Prefs {
  remote_ok: boolean;
  remote_only: boolean;
  locations: string[];
  seniority_min: string | null;
  seniority_max: string | null;
  exclude_title_words: string[];
  exclude_companies: string[];
  salary_floor: { amount: number | string; currency: string } | null;
  weights: Record<string, number>;
  rerank?: Rerank;
  // improve-job-search (D5): every new field has a default, so an old stored payload reads as before.
  work_regions?: string[];
  hide_ineligible?: boolean;
  posted_within?: string;
  salary_required?: boolean;
  work_modes?: string[];
  employment_types?: string[];
  visa_sponsorship?: boolean;
  must_have_keywords?: string[];
  exclude_keywords?: string[];
  sources?: string[];
  [k: string]: unknown;
}

/** The D5 defaults of the new filter fields. */
export const NEW_FIELD_DEFAULTS = {
  work_regions: [] as string[],
  hide_ineligible: true,
  posted_within: 'any',
  salary_required: false,
  work_modes: [] as string[],
  employment_types: [] as string[],
  visa_sponsorship: false,
  must_have_keywords: [] as string[],
  exclude_keywords: [] as string[],
  sources: [] as string[],
} as const;

export type FullPrefs = Prefs & { -readonly [K in keyof typeof NEW_FIELD_DEFAULTS]: (typeof NEW_FIELD_DEFAULTS)[K] extends readonly string[] ? string[] : (typeof NEW_FIELD_DEFAULTS)[K] extends boolean ? boolean : string };

/** A payload with every new field filled with its default where it is missing (an older server or stored value). */
export function withPrefDefaults(p: Prefs): FullPrefs {
  const out = { ...p } as Record<string, unknown>;
  for (const [k, v] of Object.entries(NEW_FIELD_DEFAULTS)) if (out[k] === undefined) out[k] = Array.isArray(v) ? [...v] : v;
  return out as FullPrefs;
}

/** A checkbox in a list: `value` in or out, no duplicates, kept in `order`. */
export function toggleIn(list: readonly string[], value: string, on: boolean, order: readonly string[]): string[] {
  const set = new Set(list);
  if (on) set.add(value);
  else set.delete(value);
  const rank = (x: string) => {
    const i = order.indexOf(x);
    return i < 0 ? order.length : i;
  };
  return [...set].sort((a, b) => rank(a) - rank(b));
}

/** Where the server's "where you can work" came from (GET /api/preferences, a search, a refilter). */
export interface RegionsInUse {
  codes: string[];
  basis: 'unknown' | 'work_regions' | 'locations' | 'profile_location' | 'recent_role' | (string & {});
  place: string | null;
}

/** Where profile-inferred regions came from, in words ("your profile location (Bengaluru)"). */
export function profileSource(r: RegionsInUse | null | undefined): string {
  if (!r?.codes.length || !r.place) return '';
  if (r.basis === 'profile_location') return `your profile location (${r.place})`;
  if (r.basis === 'recent_role') return `your most recent role’s location (${r.place})`;
  return '';
}

/**
 * "Inferred from your locations: India", or, with nothing saved, the profile place the regions come
 * from ("From your profile location (Bengaluru): India. …"). Empty when nothing was inferred.
 */
export function inferredHint(codes: readonly string[], label: (code: string) => string, basis?: RegionsInUse | null): string {
  if (!codes.length) return '';
  const names = codes.map(label).join(', ');
  const from = profileSource(basis);
  if (from) return `From ${from}: ${names}. Pick countries or regions here to change it.`;
  return `Inferred from your locations: ${names}`;
}

export const WEIGHT_LABELS: Readonly<Record<string, string>> = {
  skill_coverage: 'Skill coverage',
  must_have_coverage: 'Must-have coverage',
  seniority_fit: 'Seniority fit',
  title_similarity: 'Title similarity',
  location_fit: 'Location / remote fit',
  recency: 'Recency',
  company_preference: 'Watchlist / company',
  source_quality: 'Source quality',
};

export type ChipName = 'locations' | 'titles' | 'companies' | 'must' | 'exclude';

export interface ChipField {
  key: 'locations' | 'exclude_title_words' | 'exclude_companies' | 'must_have_keywords' | 'exclude_keywords';
  what: string;
  max: number;
  maxLen: number;
}

export const CHIP_FIELDS: Readonly<Record<ChipName, ChipField>> = {
  locations: { key: 'locations', what: 'location', max: 20, maxLen: 60 },
  titles: { key: 'exclude_title_words', what: 'title word', max: 30, maxLen: 40 },
  companies: { key: 'exclude_companies', what: 'company', max: 50, maxLen: 80 },
  must: { key: 'must_have_keywords', what: 'keyword', max: 20, maxLen: 40 },
  exclude: { key: 'exclude_keywords', what: 'keyword', max: 30, maxLen: 40 },
};

export type RemoteMode = 'remote_ok' | 'remote_only' | 'onsite';

export function remoteMode(p: Prefs): RemoteMode {
  return p.remote_only ? 'remote_only' : p.remote_ok ? 'remote_ok' : 'onsite';
}

export function withRemoteMode(p: Prefs, mode: RemoteMode): Prefs {
  return { ...p, remote_ok: mode !== 'onsite', remote_only: mode === 'remote_only' };
}

export interface ChipResult {
  list: string[];
  added?: string;
  duplicate?: string;
  error?: string;
}

/** Add what was typed: commas become spaces, whitespace collapses; a duplicate is ignored. */
export function addChip(list: readonly string[], raw: string, name: ChipName): ChipResult {
  const f = CHIP_FIELDS[name];
  const v = raw.replace(/,/g, ' ').split(/\s+/).filter(Boolean).join(' ');
  if (!v) return { list: [...list] };
  if (v.length > f.maxLen) return { list: [...list], error: `Each ${f.what} can be at most ${f.maxLen} characters.` };
  if (list.some((x) => x.toLowerCase() === v.toLowerCase())) return { list: [...list], duplicate: v };
  if (list.length >= f.max) return { list: [...list], error: `At most ${f.max} entries.` };
  return { list: [...list, v], added: v };
}

/** The first problem as [server field, message], or null. `salaryRaw` is the amount as typed. */
export function checkPrefs(d: Prefs, levels: readonly string[], salaryRaw: string): [string, string] | null {
  if (d.seniority_min && d.seniority_max && levels.indexOf(d.seniority_min) > levels.indexOf(d.seniority_max)) {
    return ['seniority_min', `"From" (${d.seniority_min}) is above "To" (${d.seniority_max}). Pick a lower From or a higher To.`];
  }
  const amount = salaryRaw.trim();
  if (amount && !(/^\d+$/.test(amount) && Number(amount) >= 1 && Number(amount) <= 1e9)) {
    return ['salary_floor.amount', 'Enter a yearly amount in whole units (above 0), or leave it empty for no floor.'];
  }
  if (Object.values(d.weights).every((v) => Number(v) === 0)) return ['weights', 'At least one weight must be above 0.'];
  const rr = d.rerank;
  if (rr) {
    if (!(Number.isInteger(rr.top_n) && Number(rr.top_n) >= 2 && Number(rr.top_n) <= 50)) return ['rerank.top_n', 'Rerank between 2 and 50 listings.'];
    if (!(Number.isInteger(rr.daily_cap) && Number(rr.daily_cap) >= 1 && Number(rr.daily_cap) <= 500)) return ['rerank.daily_cap', 'Allow between 1 and 500 rerank requests a day.'];
  }
  return null;
}

export const clonePrefs = <T>(p: T): T => JSON.parse(JSON.stringify(p)) as T;

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * A draft taken from `base`, moved onto `saved` (a save made elsewhere since): every field the
 * draft did not change follows `saved`; the fields it changed keep the draft's value (weights one
 * weight at a time). Where both changed a field the draft wins: it is what the user sees and edits.
 */
export function rebasePrefs(draft: Prefs, base: Prefs, saved: Prefs): Prefs {
  const out = clonePrefs(saved);
  for (const k of new Set([...Object.keys(draft), ...Object.keys(base)])) {
    if (k === 'weights') continue;
    if (!same(draft[k], base[k])) {
      if (draft[k] === undefined) delete out[k];
      else out[k] = clonePrefs(draft[k]);
    }
  }
  const w = { ...out.weights };
  for (const k of new Set([...Object.keys(draft.weights ?? {}), ...Object.keys(base.weights ?? {})])) {
    if (draft.weights?.[k] !== base.weights?.[k]) {
      if (draft.weights?.[k] === undefined) delete w[k];
      else w[k] = draft.weights[k]!;
    }
  }
  out.weights = w;
  return out;
}

export function isDirty(draft: Prefs | null, saved: Prefs | null): boolean {
  return !!draft && JSON.stringify(draft) !== JSON.stringify(saved);
}

export function prefsStateText(s: { loading: boolean; saving: boolean; dirty: boolean; savedFlag: boolean }): string {
  if (s.loading) return 'Loading…';
  if (s.saving) return 'Saving…';
  if (s.dirty) return 'Unsaved changes';
  return s.savedFlag ? 'Saved' : 'Nothing filtered yet';
}

/** Which error slot (and control) a server field belongs to. */
export function errorSlot(field: string): string | null {
  if (field === 'remote_only' || field === 'remote_ok') return 'remote';
  if (field === 'locations') return 'locations';
  if (field === 'exclude_title_words') return 'titles';
  if (field === 'exclude_companies') return 'companies';
  if (field === 'seniority_min' || field === 'seniority_max') return 'seniority';
  if (field.startsWith('salary_floor')) return 'salary';
  if (field === 'weights' || field.startsWith('weights.')) return 'weights';
  if (field.startsWith('rerank')) return 'rerank';
  if (field.startsWith('work_regions') || field === 'hide_ineligible') return 'regions';
  if (field === 'posted_within') return 'posted';
  if (field.startsWith('work_modes')) return 'workmodes';
  if (field.startsWith('employment_types')) return 'employment';
  if (field === 'salary_required') return 'salary';
  if (field === 'visa_sponsorship') return 'visa';
  if (field.startsWith('must_have_keywords')) return 'must';
  if (field.startsWith('exclude_keywords')) return 'exclude';
  if (field.startsWith('sources')) return 'sources';
  return null;
}
