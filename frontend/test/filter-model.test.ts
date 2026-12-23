// improve-job-search Track C (task 3.1): the pure filter-bar model. Chips come from the server's
// `active_filters` (kind, origin, hidden) plus the saved preferences and the quick filters (their
// values); removing a chip is a quick override that turns that filter off for this search.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  chipsFrom,
  clearAll,
  controlFor,
  countsLine,
  Debouncer,
  filterField,
  filterOff,
  hiddenText,
  isActive,
  REFILTER_DEBOUNCE_MS,
  removeChip,
  removedNote,
} from '../src/stages/jobs/filter-model';
import type { ActiveFilter, JobPreferences, SearchFilters } from '../src/api';

const prefs: Partial<JobPreferences> = {
  posted_within: '30d',
  work_regions: ['IN'],
  exclude_keywords: ['php', 'wordpress'],
  must_have_keywords: [],
  work_modes: [],
  employment_types: [],
  sources: [],
  salary_floor: null,
  salary_required: false,
  visa_sponsorship: false,
  seniority_min: 'mid',
  seniority_max: 'staff',
  hide_ineligible: true,
};

describe('chips from active_filters', () => {
  it('labels each active filter with its value, its hidden count and its origin', () => {
    const active: ActiveFilter[] = [
      { kind: 'posted', origin: 'quick', hidden: 3 },
      { kind: 'eligibility', origin: 'preferences', hidden: 1 },
      { kind: 'excluded_keyword', origin: 'preferences', hidden: 0 },
      { kind: 'work_mode', origin: 'quick', hidden: 0 },
    ];
    const quick: SearchFilters = { posted_within: '7d', work_modes: ['remote', 'hybrid'] };
    const chips = chipsFrom(active, prefs, quick, (c) => (c === 'IN' ? 'India' : c));
    expect(chips.map((c) => c.text)).toEqual([
      'Posted: past week · 3 hidden',
      'Where you can work: India · 1 hidden',
      'Excludes: php, wordpress',
      'Work mode: remote or hybrid',
    ]);
    expect(chips.map((c) => c.origin)).toEqual(['quick', 'preferences', 'preferences', 'quick']);
    expect(chips.every((c) => c.removable)).toBe(true);
  });

  it('a quick value wins over the saved one (the chip says what this search uses)', () => {
    const chips = chipsFrom([{ kind: 'posted', origin: 'quick', hidden: 0 }], prefs, { posted_within: '24h' });
    expect(chips[0]?.text).toBe('Posted: past 24 hours');
  });

  it('salary, seniority, visa, keywords and sources read naturally', () => {
    const active: ActiveFilter[] = ['salary', 'salary_missing', 'seniority', 'visa', 'must_have', 'source'].map((kind) => ({ kind, origin: 'quick', hidden: 2 }));
    const quick: SearchFilters = { salary_floor: { amount: 2500000, currency: 'INR' }, salary_required: true, visa_sponsorship: true, must_have_keywords: ['typescript'], sources: ['remotive', 'arbeitnow'] };
    const t = chipsFrom(active, prefs, quick).map((c) => c.text);
    expect(t).toEqual([
      'Salary: at least 2,500,000 INR · 2 hidden',
      'Only with salary · 2 hidden',
      'Seniority: mid to staff · 2 hidden',
      'Visa sponsorship · 2 hidden',
      'Must mention: typescript · 2 hidden',
      'Sources: 2 chosen · 2 hidden',
    ]);
  });

  it('filters a search cannot override (remote, location, title words, companies) are chips without remove', () => {
    const chips = chipsFrom([{ kind: 'title_word', origin: 'preferences', hidden: 4 }], prefs, {});
    expect(chips[0]?.removable).toBe(false);
    expect(chips[0]?.text).toBe('Title words · 4 hidden');
  });
});

describe('removing chips', () => {
  it('each removable kind has the override that turns it off for this search', () => {
    expect(filterOff('posted')).toEqual({ posted_within: 'any' });
    expect(filterOff('salary')).toEqual({ salary_floor: null });
    expect(filterOff('salary_missing')).toEqual({ salary_required: false });
    expect(filterOff('work_mode')).toEqual({ work_modes: [] });
    expect(filterOff('employment_type')).toEqual({ employment_types: [] });
    expect(filterOff('seniority')).toEqual({ seniority_min: null, seniority_max: null });
    expect(filterOff('visa')).toEqual({ visa_sponsorship: false });
    expect(filterOff('must_have')).toEqual({ must_have_keywords: [] });
    expect(filterOff('excluded_keyword')).toEqual({ exclude_keywords: [] });
    expect(filterOff('source')).toEqual({ sources: [] });
    expect(filterOff('eligibility')).toEqual({ hide_ineligible: false });
    expect(filterOff('title_word')).toBeNull();
  });

  it('removeChip keeps the other quick filters', () => {
    expect(removeChip({ posted_within: '7d', work_modes: ['remote'] }, 'posted')).toEqual({ posted_within: 'any', work_modes: ['remote'] });
  });

  it('Clear all turns off every removable active filter, quick or saved', () => {
    const active: ActiveFilter[] = [
      { kind: 'posted', origin: 'quick', hidden: 1 },
      { kind: 'excluded_keyword', origin: 'preferences', hidden: 0 },
      { kind: 'company', origin: 'preferences', hidden: 2 },
    ];
    expect(clearAll({ posted_within: '7d', must_have_keywords: ['go'] }, active)).toEqual({ posted_within: 'any', must_have_keywords: [], exclude_keywords: [] });
  });

  it('a saved-preference chip says it is removed for this search only', () => {
    expect(removedNote('excluded_keyword', 'preferences')).toBe('Excludes · Removed for this search · Edit preferences to remove it for good');
    expect(removedNote('posted', 'quick')).toBe('Posted filter removed');
  });
});

describe('quick filter state', () => {
  it('isActive tells an override that filters from one that turns a filter off', () => {
    expect(isActive({ posted_within: '7d' }, 'posted')).toBe(true);
    expect(isActive({ posted_within: 'any' }, 'posted')).toBe(false);
    expect(isActive({ work_modes: [] }, 'work_mode')).toBe(false);
    expect(isActive({ salary_floor: { amount: 1, currency: 'USD' } }, 'salary')).toBe(true);
  });
});

describe('words for the bar', () => {
  it('announces the hidden count by filter', () => {
    expect(hiddenText('posted', 3)).toBe('3 hidden by Posted');
    expect(hiddenText('eligibility', 1)).toBe('1 hidden by Where you can work');
  });

  it('counts across every page', () => {
    expect(countsLine({ shown: 40, hidden: 12 })).toBe('40 shown · 12 hidden by your filters');
    expect(countsLine({ shown: 1, hidden: 0 })).toBe('1 shown');
  });

  it('a 400 naming a filter maps to its control', () => {
    expect(filterField('filters.seniority_min')).toBe('seniority_min');
    expect(filterField('work_regions')).toBeNull();
    expect(controlFor('seniority_min')).toBe('jobs-filter-seniority-min');
    expect(controlFor('posted_within')).toBe('jobs-filter-posted');
    expect(controlFor('salary_floor.amount')).toBe('jobs-filter-salary');
    expect(controlFor('exclude_keywords')).toBe('jobs-filter-exclude');
    expect(controlFor('nonsense')).toBe('jobs-filters');
  });
});

describe('the refilter debounce', () => {
  afterEach(() => vi.useRealTimers());

  it('coalesces edits within 400 ms into one call with the last value', () => {
    vi.useFakeTimers();
    expect(REFILTER_DEBOUNCE_MS).toBe(400);
    const d = new Debouncer(REFILTER_DEBOUNCE_MS);
    const calls: number[] = [];
    d.schedule(() => calls.push(1));
    vi.advanceTimersByTime(200);
    d.schedule(() => calls.push(2));
    vi.advanceTimersByTime(399);
    expect(calls).toEqual([]);
    expect(d.pending).toBe(true);
    vi.advanceTimersByTime(1);
    expect(calls).toEqual([2]);
    expect(d.pending).toBe(false);
  });

  it('flush runs the pending call now; cancel drops it', () => {
    vi.useFakeTimers();
    const d = new Debouncer(400);
    const calls: string[] = [];
    d.schedule(() => calls.push('a'));
    d.flush();
    expect(calls).toEqual(['a']);
    d.schedule(() => calls.push('b'));
    d.cancel();
    vi.advanceTimersByTime(1000);
    expect(calls).toEqual(['a']);
  });
});
