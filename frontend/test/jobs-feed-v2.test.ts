// improve-job-search Track C (tasks 3.2-3.4, D25): the feed additions as pure helpers. "Also on"
// links only http(s); the eligibility chip quotes the listing's own words; Load more appends only
// new rows; query hints, "Did you mean" labels and the unknown-regions hint.
import { describe, expect, it } from 'vitest';
import { alsoOnLinks, appendPage, didYouMeanLabel, eligibilityText, queryHints, regionsUnknown } from '../src/stages/jobs/feed-extras';
import { emptyResults, type JobListing } from '../src/stages/jobs/jobs-model';

const job = (id: string, extra: Partial<JobListing> = {}): JobListing => ({ id, title: `T ${id}`, company: 'Demo', ...extra });

describe('Also on', () => {
  it('names each portal and links only http(s) URLs', () => {
    const names = new Map([['remoteok', 'Remote OK']]);
    const links = alsoOnLinks(
      [
        { source: 'remoteok', url: 'https://example.test/a', id: '1' },
        { source: 'weworkremotely', url: 'javascript:alert(1)', id: '2' },
      ],
      names,
    );
    expect(links).toEqual([
      { label: 'Remote OK', url: 'https://example.test/a' },
      { label: 'weworkremotely', url: null },
    ]);
    expect(alsoOnLinks(undefined, names)).toEqual([]);
  });
});

describe('Check eligibility', () => {
  it('quotes the evidence and says why the listing was kept', () => {
    const t = eligibilityText({ regions: ['CA'], timezones: [], confidence: 'medium', evidence: ['Remote - CA'], verdict: 'check' });
    expect(t.quote).toBe('The listing says: “Remote - CA”');
    expect(t.note).toBe('Kept because the wording is unclear. Check that you can apply from where you work.');
  });

  it('joins several snippets', () => {
    expect(eligibilityText({ regions: [], timezones: [], confidence: 'medium', evidence: ['a', 'b'], verdict: 'check' }).quote).toBe('The listing says: “a” · “b”');
  });
});

describe('Load more', () => {
  it('appends only new rows to both orders and the new hidden listings', () => {
    const rs = { ...emptyResults(), results: [job('a'), job('b')], stage3: [job('a'), job('b')] };
    const out = appendPage(rs, [{ listing: job('h1'), reasons: [] }], { results: [job('b'), job('c'), job('d', { rerank: { reason: 'r', from: 2, to: 1 } })], filtered: [{ listing: job('h1'), reasons: [] }, { listing: job('h2'), reasons: [] }] });
    expect(out.rs.results.map((l) => l.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(out.rs.stage3.map((l) => l.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(out.filtered.map((f) => f.listing.id)).toEqual(['h1', 'h2']);
    expect(out.added.map((l) => l.id)).toEqual(['c', 'd']);
  });
});

describe('query hints', () => {
  it('shows phrases, either-or groups, exclusions and the notes the server wrote', () => {
    const hints = queryHints({
      raw: '"design system" react OR vue sr -angular',
      groups: [
        { any: [{ text: 'design system', phrase: true, expanded: [] }] },
        { any: [{ text: 'react', phrase: false, expanded: [] }, { text: 'vue', phrase: false, expanded: [] }] },
        { any: [{ text: 'senior', phrase: false, expanded: [] }] },
      ],
      excluded: ['angular'],
      source_queries: [],
      notes: ['sr read as senior'],
    });
    expect(hints).toEqual(['Exact phrase: “design system”', 'Either: react or vue', 'Excluding: angular', 'sr read as senior']);
  });

  it('a plain query has no hints', () => {
    expect(queryHints({ raw: 'react', groups: [{ any: [{ text: 'react', phrase: false, expanded: [] }] }], excluded: [], source_queries: [], notes: [] })).toEqual([]);
    expect(queryHints(undefined)).toEqual([]);
  });
});

describe('Did you mean', () => {
  it('a filter suggestion says how many it shows; a spelling one runs a new search', () => {
    expect(didYouMeanLabel({ kind: 'drop_filter', label: 'Clear “Posted: past 24 hours”', filters_patch: { posted_within: 'any' }, shows: 12 })).toBe('Clear “Posted: past 24 hours” · shows 12');
    expect(didYouMeanLabel({ kind: 'spelling', label: 'Search for “frontend react”', q: 'frontend react', shows: null })).toBe('Search for “frontend react”');
    expect(didYouMeanLabel({ kind: 'broaden', label: 'Drop “-angular”', q: 'react', shows: 0 })).toBe('Drop “-angular” · shows 0');
  });
});

describe('the unknown-regions hint', () => {
  it('shows when a listing needs an eligibility check and no region is known', () => {
    const results = [job('a', { eligibility: { regions: ['CA'], timezones: [], confidence: 'medium', evidence: ['Remote - CA'], verdict: 'check' } } as Partial<JobListing>)];
    expect(regionsUnknown(results, { work_regions: [] }, [])).toBe(true);
    expect(regionsUnknown(results, { work_regions: ['IN'] }, [])).toBe(false);
    expect(regionsUnknown(results, { work_regions: [] }, ['IN'])).toBe(false);
    expect(regionsUnknown([job('b')], { work_regions: [] }, [])).toBe(false);
    expect(regionsUnknown(results, null, [])).toBe(false);
  });
});
