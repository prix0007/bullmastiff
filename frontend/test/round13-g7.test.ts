// Round 13 G7 (b2-3): a Jobs search always ends, in results, an empty state or an error with Retry.
import { describe, expect, it } from 'vitest';
import { SEARCH_TIMEOUT_MS, SEARCH_SLOW_MS, emptySearchText, searchOutage } from '../src/stages/jobs/jobs-model';

const names = new Map([
  ['remotive', 'Remotive'],
  ['remoteok', 'Remote OK'],
]);
const err = (source: string) => ({ source, error: 'timed out' });

describe('searchOutage: every source failed is an error, not "no matches"', () => {
  it('names the sources when none answered and nothing came back', () => {
    const m = searchOutage({ results: [], searched: ['remotive', 'remoteok'], errors: [err('remotive'), err('remoteok')] }, names);
    expect(m).toMatch(/Remotive, Remote OK/);
    expect(m).toMatch(/connection/i);
  });
  it('is null when at least one source answered', () => {
    expect(searchOutage({ results: [], searched: ['remotive', 'remoteok'], errors: [err('remotive')] }, names)).toBeNull();
  });
  it('is null when listings came back', () => {
    const l = { id: 'a' } as never;
    expect(searchOutage({ results: [l], searched: ['remotive'], errors: [err('remotive')] }, names)).toBeNull();
  });
  it('is null for a plain empty answer (no sources failed)', () => {
    expect(searchOutage({ results: [], searched: ['remotive'], errors: [] }, names)).toBeNull();
  });
});

describe('emptySearchText: zero matches says why', () => {
  it('suggests broader words when every source answered', () => {
    expect(emptySearchText([], names)).toBe('No listings matched. Try fewer or broader words.');
  });
  it('says which sources could not be searched, so Retry makes sense', () => {
    expect(emptySearchText([err('remoteok')], names)).toBe('No listings matched, but Remote OK could not be searched. Retry, or try fewer or broader words.');
  });
});

describe('the client gives up on a search that never answers', () => {
  it('stops after a bounded time, longer than the server-side source timeout', () => {
    expect(SEARCH_TIMEOUT_MS).toBeGreaterThan(20_000);
    // Round 14 (c2-3): 45 s, not 90 s; the "job sites are slow" line from 20 s.
    expect(SEARCH_TIMEOUT_MS).toBe(45_000);
    expect(SEARCH_SLOW_MS).toBe(20_000);
    expect(SEARCH_SLOW_MS).toBeLessThan(SEARCH_TIMEOUT_MS);
  });
});
