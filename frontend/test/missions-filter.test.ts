// missions-filter: the pure model of Resumes → Missions' filter bar (stages, search, sort, dates,
// chips, the hash and localStorage). Fictional data only.
import { describe, expect, it } from 'vitest';
import type { AppStatus, Application } from '../src/api';
import {
  ACTIVE_STAGES,
  ALL_STAGES,
  DEFAULT_FILTER,
  PAGE,
  clearFilters,
  decodeFilter,
  filterChips,
  filterHash,
  filterMissions,
  isAll,
  isDefaultFilter,
  loadStoredFilter,
  normalizeFilter,
  onlyStage,
  rebuildAllLabel,
  removeChip,
  showAll,
  showingText,
  stageCounts,
  stageSince,
  storeFilter,
  toggleArchived,
  toggleStage,
  type MissionFilter,
} from '../src/stages/resumes/missions-filter';

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;

function app(id: string, status: AppStatus, opts: { job?: string; company?: string | null; title?: string | null; match?: number; updated?: number; events?: Application['events'] } = {}): Application {
  return {
    id,
    job: opts.job ?? id,
    slug: id,
    status,
    notes: '',
    created_ms: opts.updated ?? NOW - DAY,
    updated_ms: opts.updated ?? NOW - DAY,
    builds: 1,
    downloads: 0,
    last_download_ms: null,
    jd_file: '',
    pdf: '',
    tex: '',
    report: { match_pct: opts.match ?? 50, source: opts.company === undefined && opts.title === undefined ? null : { url: '', strategy: 'test', title: opts.title ?? null, company: opts.company ?? null, quality: 1, checks: [] } } as unknown as Application['report'],
    events: opts.events ?? [],
  };
}

const APPS: Application[] = [
  app('a1', 'generated', { job: 'Frontend Engineer', company: 'Acme Widgets', title: 'Frontend Engineer', match: 71, updated: NOW - 1 * DAY }),
  app('a2', 'applied', { job: 'Platform Engineer', company: 'Globex', title: 'Platform Engineer II', match: 88, updated: NOW - 2 * DAY, events: [{ at_ms: NOW - 3 * DAY, kind: 'status', detail: 'generated -> applied' }] }),
  app('a3', 'interview', { job: 'Design Systems Lead', company: 'Initech', match: 64, updated: NOW - 3 * DAY, events: [{ at_ms: NOW - 20 * DAY, kind: 'status', detail: 'applied -> interview' }] }),
  app('a4', 'offer', { job: 'Staff Engineer', company: 'Zenith Labs', match: 92, updated: NOW - 4 * DAY }),
  app('a5', 'rejected', { job: 'Data Engineer', company: 'Békés Analytics', match: 40, updated: NOW - 5 * DAY }),
  app('a6', 'archived', { job: 'Old Role', company: 'Umbrella', match: 30, updated: NOW - 60 * DAY }),
  app('a7', 'applied', { job: 'Backend Engineer', company: 'acme widgets', match: 77, updated: NOW - 40 * DAY, events: [{ at_ms: NOW - 40 * DAY, kind: 'status', detail: 'generated -> applied' }] }),
];

const ids = (list: Application[]) => list.map((a) => a.id);
const f = (over: Partial<MissionFilter>): MissionFilter => ({ ...DEFAULT_FILTER, ...over });

describe('the stages', () => {
  it('has six stages; the default shows the five active ones, newest first', () => {
    expect(ALL_STAGES).toEqual(['generated', 'applied', 'interview', 'offer', 'rejected', 'archived']);
    expect(ACTIVE_STAGES).toEqual(['generated', 'applied', 'interview', 'offer', 'rejected']);
    expect(DEFAULT_FILTER).toEqual({ stages: [...ACTIVE_STAGES], q: '', sort: 'newest', days: 0 });
    expect(PAGE).toBe(50);
    expect(ids(filterMissions(APPS, DEFAULT_FILTER, NOW))).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a7']);
    expect(isAll(DEFAULT_FILTER)).toBe(true);
    expect(isDefaultFilter(DEFAULT_FILTER)).toBe(true);
  });

  it('pressing a stage while All is pressed shows only that stage; more presses add or remove', () => {
    const one = toggleStage(DEFAULT_FILTER, 'interview');
    expect(one.stages).toEqual(['interview']);
    expect(isAll(one)).toBe(false);
    const two = toggleStage(one, 'applied');
    expect(two.stages).toEqual(['applied', 'interview']);
    expect(ids(filterMissions(APPS, two, NOW))).toEqual(['a2', 'a3', 'a7']);
    // Removing the last stage returns to All.
    expect(toggleStage(one, 'interview').stages).toEqual([...ACTIVE_STAGES]);
    expect(showAll(two).stages).toEqual([...ACTIVE_STAGES]);
  });

  it('Show archived adds the archived missions; a funnel row sets exactly its stage', () => {
    const arch = toggleArchived(DEFAULT_FILTER);
    expect(arch.stages).toEqual([...ALL_STAGES]);
    expect(filterMissions(APPS, arch, NOW)).toHaveLength(7);
    expect(toggleArchived(arch).stages).toEqual([...ACTIVE_STAGES]);
    expect(ids(filterMissions(APPS, onlyStage(DEFAULT_FILTER, 'archived'), NOW))).toEqual(['a6']);
    expect(ids(filterMissions(APPS, onlyStage(arch, 'offer'), NOW))).toEqual(['a4']);
    // All keeps the archived choice.
    expect(showAll(toggleStage(arch, 'offer')).stages).toEqual([...ALL_STAGES]);
  });

  it('counts are faceted: each stage counts what the search and date filter let through', () => {
    expect(stageCounts(APPS, DEFAULT_FILTER, NOW)).toEqual({ generated: 1, applied: 2, interview: 1, offer: 1, rejected: 1, archived: 1 });
    expect(stageCounts(APPS, f({ q: 'acme' }), NOW)).toEqual({ generated: 1, applied: 1, interview: 0, offer: 0, rejected: 0, archived: 0 });
  });
});

describe('search, dates and sort', () => {
  it('searches the job, the company and the role: every word, any case, any accent', () => {
    expect(ids(filterMissions(APPS, f({ q: 'ACME' }), NOW))).toEqual(['a1', 'a7']);
    expect(ids(filterMissions(APPS, f({ q: 'engineer ii' }), NOW))).toEqual(['a2']);
    expect(ids(filterMissions(APPS, f({ q: 'bekes' }), NOW))).toEqual(['a5']);
    expect(ids(filterMissions(APPS, f({ q: '  design   initech ' }), NOW))).toEqual(['a3']);
    expect(filterMissions(APPS, f({ q: 'nothing like this' }), NOW)).toEqual([]);
  });

  it('dates go by when the mission reached its stage (its last status event, else the build)', () => {
    expect(stageSince(APPS[1]!)).toBe(NOW - 3 * DAY);
    expect(stageSince(APPS[0]!)).toBe(NOW - 1 * DAY);
    // Applied this week: a2 (3 days ago), not a7 (40 days ago).
    expect(ids(filterMissions(APPS, f({ stages: ['applied'], days: 7 }), NOW))).toEqual(['a2']);
    // The interview moved 20 days ago: past month yes, past week no.
    expect(ids(filterMissions(APPS, f({ stages: ['interview'], days: 30 }), NOW))).toEqual(['a3']);
    expect(filterMissions(APPS, f({ stages: ['interview'], days: 7 }), NOW)).toEqual([]);
  });

  it('sorts newest (the server order), oldest, match and company A–Z', () => {
    const all = toggleArchived(DEFAULT_FILTER);
    expect(ids(filterMissions(APPS, { ...all, sort: 'oldest' }, NOW))).toEqual(['a6', 'a7', 'a5', 'a4', 'a3', 'a2', 'a1']);
    expect(ids(filterMissions(APPS, { ...all, sort: 'match' }, NOW))).toEqual(['a4', 'a2', 'a7', 'a1', 'a3', 'a5', 'a6']);
    // Company, case-insensitive; equal companies newest first.
    expect(ids(filterMissions(APPS, { ...all, sort: 'company' }, NOW))).toEqual(['a1', 'a7', 'a5', 'a2', 'a3', 'a6', 'a4']);
  });
});

describe('chips and clearing', () => {
  it('names each active filter; sort is not a filter', () => {
    expect(filterChips(DEFAULT_FILTER)).toEqual([]);
    expect(filterChips(f({ sort: 'match' }))).toEqual([]);
    const busy = f({ stages: ['applied', 'interview', 'archived'], q: 'acme', days: 7 });
    expect(filterChips(busy)).toEqual([
      { key: 'stages', label: 'Stage: Applied, Interview' },
      { key: 'archived', label: 'Archived shown' },
      { key: 'q', label: '“acme”' },
      { key: 'days', label: 'Past week' },
    ]);
    expect(filterChips(onlyStage(DEFAULT_FILTER, 'archived'))).toEqual([{ key: 'stages', label: 'Stage: Archived' }]);
    expect(removeChip(busy, 'stages').stages).toEqual([...ALL_STAGES]);
    expect(removeChip(busy, 'archived').stages).toEqual(['applied', 'interview']);
    expect(removeChip(busy, 'q').q).toBe('');
    expect(removeChip(busy, 'days').days).toBe(0);
    expect(removeChip(onlyStage(DEFAULT_FILTER, 'archived'), 'stages')).toEqual(DEFAULT_FILTER);
  });

  it('Clear filters keeps the sort', () => {
    expect(clearFilters(f({ stages: ['offer'], q: 'x', days: 30, sort: 'company' }))).toEqual({ ...DEFAULT_FILTER, sort: 'company' });
  });
});

describe('the hash and storage', () => {
  it('writes only what differs from the default, and reads it back', () => {
    expect(filterHash(DEFAULT_FILTER)).toBe('#resumes');
    const busy = f({ stages: ['applied', 'interview'], q: 'acme & co', sort: 'match', days: 7 });
    const hash = filterHash(busy);
    expect(hash).toBe('#resumes?stage=applied,interview&q=acme+%26+co&sort=match&days=7');
    expect(decodeFilter(hash)).toEqual(busy);
    expect(decodeFilter('#resumes')).toBeNull();
    expect(decodeFilter('#/resumes/documents')).toBeNull();
    // Garbage is dropped, never thrown.
    expect(decodeFilter('#resumes?stage=hired,offer&sort=fastest&days=-3')).toEqual(f({ stages: ['offer'] }));
  });

  it('normalizes anything: unknown stages, sorts and days fall back; stages keep the canonical order', () => {
    expect(normalizeFilter(null)).toEqual(DEFAULT_FILTER);
    expect(normalizeFilter({ stages: ['offer', 'applied', 'offer'], q: 7, sort: 'match', days: 30 })).toEqual(f({ stages: ['applied', 'offer'], sort: 'match', days: 30 }));
    expect(normalizeFilter({ stages: [] }).stages).toEqual([...ACTIVE_STAGES]);
    expect(normalizeFilter({ q: 'x'.repeat(300) }).q).toHaveLength(100);
    expect(normalizeFilter({ days: 400 }).days).toBe(0);
  });

  it('localStorage is optional: a throwing or missing storage is ignored', () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) } as unknown as Storage;
    storeFilter(f({ stages: ['offer'] }), storage);
    expect(loadStoredFilter(storage)).toEqual(f({ stages: ['offer'] }));
    storeFilter(DEFAULT_FILTER, storage);
    expect(loadStoredFilter(storage)).toBeNull();
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => { throw new Error('denied'); } } as unknown as Storage;
    expect(() => storeFilter(f({ q: 'a' }), broken)).not.toThrow();
    expect(loadStoredFilter(broken)).toBeNull();
    expect(loadStoredFilter(null)).toBeNull();
    mem.set('bullmastiff.missions.filter', '{not json');
    expect(loadStoredFilter(storage)).toBeNull();
  });
});

describe('labels', () => {
  it('Rebuild all stale notes the hidden ones; the status counts what shows', () => {
    expect(rebuildAllLabel(3, 0)).toBe('Rebuild all stale (3)');
    expect(rebuildAllLabel(3, 1)).toBe('Rebuild all stale (3 · 1 hidden)');
    expect(showingText(6, 6)).toBe('6 missions');
    expect(showingText(1, 1)).toBe('1 mission');
    expect(showingText(50, 120)).toBe('Showing 50 of 120');
  });
});
