// improve-job-search Track C (task 3.6): the Preferences model for the new filter fields (D5).
// Old stored payloads (before this change) read with the defaults and are not dirty; every new
// field round-trips; a server error on a new field lands at its control.
import { describe, expect, it } from 'vitest';
import { addChip, CHIP_FIELDS, clonePrefs, errorSlot, inferredHint, isDirty, toggleIn, withPrefDefaults, type Prefs } from '../src/stages/settings/prefs-model';

const OLD: Prefs = {
  remote_ok: true,
  remote_only: false,
  locations: ['Bengaluru'],
  seniority_min: null,
  seniority_max: null,
  exclude_title_words: [],
  exclude_companies: [],
  salary_floor: null,
  weights: { skill_coverage: 0.25 },
  rerank: { enabled: false, top_n: 20, daily_cap: 20 },
};

describe('new preference fields', () => {
  it('an old payload gets every D5 default, and is not dirty against the same old payload', () => {
    const p = withPrefDefaults(OLD);
    expect(p.work_regions).toEqual([]);
    expect(p.hide_ineligible).toBe(true);
    expect(p.posted_within).toBe('any');
    expect(p.salary_required).toBe(false);
    expect(p.work_modes).toEqual([]);
    expect(p.employment_types).toEqual([]);
    expect(p.visa_sponsorship).toBe(false);
    expect(p.must_have_keywords).toEqual([]);
    expect(p.exclude_keywords).toEqual([]);
    expect(p.sources).toEqual([]);
    expect(isDirty(withPrefDefaults(clonePrefs(OLD)), withPrefDefaults(OLD))).toBe(false);
  });

  it('saved values are kept and serialise back unchanged', () => {
    const full = { ...OLD, work_regions: ['IN', 'APAC'], hide_ineligible: false, posted_within: '7d', salary_required: true, work_modes: ['remote'], employment_types: ['contract'], visa_sponsorship: true, must_have_keywords: ['typescript'], exclude_keywords: ['php'], sources: ['remotive'] };
    const p = withPrefDefaults(full);
    expect(JSON.parse(JSON.stringify(p))).toEqual(full);
  });

  it('a changed new field makes the draft dirty', () => {
    const saved = withPrefDefaults(OLD);
    expect(isDirty({ ...saved, posted_within: '3d' }, saved)).toBe(true);
    expect(isDirty({ ...saved, work_regions: ['IN'] }, saved)).toBe(true);
  });

  it('keywords are chip fields with the D5 bounds', () => {
    expect(CHIP_FIELDS.must).toEqual({ key: 'must_have_keywords', what: 'keyword', max: 20, maxLen: 40 });
    expect(CHIP_FIELDS.exclude).toEqual({ key: 'exclude_keywords', what: 'keyword', max: 30, maxLen: 40 });
    expect(addChip([], 'graphql', 'must')).toEqual({ list: ['graphql'], added: 'graphql' });
    expect(addChip(['php'], 'PHP', 'exclude').duplicate).toBe('PHP');
  });

  it('a checkbox toggles one value in a list, without duplicates, in the given order', () => {
    expect(toggleIn(['remote'], 'hybrid', true, ['remote', 'hybrid', 'onsite'])).toEqual(['remote', 'hybrid']);
    expect(toggleIn(['hybrid'], 'remote', true, ['remote', 'hybrid', 'onsite'])).toEqual(['remote', 'hybrid']);
    expect(toggleIn(['remote', 'hybrid'], 'remote', false, ['remote', 'hybrid', 'onsite'])).toEqual(['hybrid']);
    expect(toggleIn(['remote'], 'remote', true, ['remote'])).toEqual(['remote']);
  });

  it('a server error on a new field names its slot', () => {
    expect(errorSlot('work_regions')).toBe('regions');
    expect(errorSlot('work_regions.0')).toBe('regions');
    expect(errorSlot('hide_ineligible')).toBe('regions');
    expect(errorSlot('posted_within')).toBe('posted');
    expect(errorSlot('work_modes')).toBe('workmodes');
    expect(errorSlot('employment_types')).toBe('employment');
    expect(errorSlot('salary_required')).toBe('salary');
    expect(errorSlot('visa_sponsorship')).toBe('visa');
    expect(errorSlot('must_have_keywords')).toBe('must');
    expect(errorSlot('exclude_keywords')).toBe('exclude');
    expect(errorSlot('sources')).toBe('sources');
  });

  it('the inferred regions hint names the regions by label', () => {
    const label = (c: string) => ({ IN: 'India', US: 'US' })[c] ?? c;
    expect(inferredHint(['IN'], label)).toBe('Inferred from your locations: India');
    expect(inferredHint(['IN', 'US'], label)).toBe('Inferred from your locations: India, US');
    expect(inferredHint([], label)).toBe('');
  });
});
