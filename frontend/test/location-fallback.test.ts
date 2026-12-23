// fix-d: where the user can work, when nothing is saved, comes from the profile. The Preferences
// hint and the Jobs results notice say so honestly (which place, which field), and say nothing
// when saved preferences are in use.
import { describe, expect, it } from 'vitest';
import { inferredHint, type RegionsInUse } from '../src/stages/settings/prefs-model';
import { regionsNotice } from '../src/stages/jobs/feed-extras';

const label = (c: string) => ({ IN: 'India', US: 'US', DE: 'Germany' })[c] ?? c;
const fromProfile: RegionsInUse = { codes: ['IN'], basis: 'profile_location', place: 'Bengaluru' };
const fromRole: RegionsInUse = { codes: ['IN'], basis: 'recent_role', place: 'Bengaluru, India' };

describe('the "Where you can work" hint', () => {
  it('names the profile place the regions come from', () => {
    expect(inferredHint(['IN'], label, fromProfile)).toBe('From your profile location (Bengaluru): India. Pick countries or regions here to change it.');
    expect(inferredHint(['IN'], label, fromRole)).toBe('From your most recent role’s location (Bengaluru, India): India. Pick countries or regions here to change it.');
  });

  it('keeps the locations wording, and says nothing when nothing is inferred', () => {
    expect(inferredHint(['DE'], label, { codes: ['DE'], basis: 'locations', place: null })).toBe('Inferred from your locations: Germany');
    expect(inferredHint(['DE'], label)).toBe('Inferred from your locations: Germany');
    expect(inferredHint([], label, { codes: [], basis: 'unknown', place: null })).toBe('');
  });
});

describe('the Jobs regions notice', () => {
  it('says which regions are used and where they came from', () => {
    expect(regionsNotice(fromProfile, true, label)).toBe('Showing jobs you can apply to from India (from your profile location, Bengaluru).');
    expect(regionsNotice(fromRole, true, label)).toBe('Showing jobs you can apply to from India (from your most recent role’s location, Bengaluru, India).');
  });

  it('is quiet for saved preferences, unknown regions, or hiding off', () => {
    expect(regionsNotice({ codes: ['DE'], basis: 'work_regions', place: null }, true, label)).toBe('');
    expect(regionsNotice({ codes: ['DE'], basis: 'locations', place: null }, true, label)).toBe('');
    expect(regionsNotice({ codes: [], basis: 'unknown', place: null }, true, label)).toBe('');
    expect(regionsNotice(fromProfile, false, label)).toBe('');
    expect(regionsNotice(null, true, label)).toBe('');
  });
});
