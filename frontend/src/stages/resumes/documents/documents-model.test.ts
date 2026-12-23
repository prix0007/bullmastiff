import { describe, expect, it } from 'vitest';
import type { LibraryItem } from '../../../api';
import { libraryContract } from '../../../../test/library-contract';
import { DEFAULT_TOOLBAR, badgeVariant, bannerText, filtersActive, groupByJob, metaLine, queryFor, relativeTime, resultLine, sourceName, txtFilename } from './documents-model';

const list = libraryContract<{ items: LibraryItem[] }>('list-response.json');
const status = libraryContract<{ statuses: Record<string, { label: string; badge: string }> }>('status-map.json');
const item = (over: Partial<LibraryItem>): LibraryItem => ({ ...list.items[0]!, ...over });

describe('documents-model (design D5, D7, D9)', () => {
  it('builds the list query from the toolbar state', () => {
    expect(queryFor(DEFAULT_TOOLBAR)).toEqual({ sort: 'updated_desc', limit: 50, offset: 0 });
    expect(queryFor({ ...DEFAULT_TOOLBAR, q: '  react ', kind: 'cover_letter', status: 'approved', sort: 'title' }, 50)).toEqual({ q: 'react', kind: ['cover_letter'], status: ['approved'], sort: 'title', limit: 50, offset: 50 });
  });

  it('grouping by job always asks for sort=job', () => {
    expect(queryFor({ ...DEFAULT_TOOLBAR, sort: 'title', group: true }).sort).toBe('job');
  });

  it('maps every status to its sl-badge variant (contract/status-map.json)', () => {
    for (const [s, v] of Object.entries(status.statuses)) expect(badgeVariant(s as LibraryItem['status'])).toBe(v.badge);
  });

  it('groups by job in arrival order, "No job" last, with counts', () => {
    const items = [item({ id: 'a', job: 'B job' }), item({ id: 'b', job: null }), item({ id: 'c', job: 'A job' }), item({ id: 'd', job: 'B job' })];
    const groups = groupByJob(items);
    expect(groups.map((g) => [g.label, g.items.map((i) => i.id)])).toEqual([
      ['B job', ['a', 'd']],
      ['A job', ['c']],
      ['No job', ['b']],
    ]);
  });

  it('says how many documents there are', () => {
    expect(resultLine(1, 1)).toBe('1 document');
    expect(resultLine(12, 12)).toBe('12 documents');
    expect(resultLine(3, 12)).toBe('3 of 12 shown');
    expect(resultLine(0, 0)).toBe('No documents');
  });

  it('a relative time with the absolute one as its title', () => {
    const now = Date.UTC(2026, 11, 7, 12, 0, 0);
    const r = relativeTime(now - 5 * 60_000, now);
    expect(r.text).toBe('5m ago');
    expect(r.title).toBe(new Date(now - 5 * 60_000).toLocaleString());
  });

  it('a safe .txt file name', () => {
    expect(txtFilename('Cover letter · Demo Frontend Engineer')).toBe('cover-letter-demo-frontend-engineer.txt');
    expect(txtFilename('  ../../etc/passwd ')).toBe('etc-passwd.txt');
    expect(txtFilename('···')).toBe('document.txt');
    expect(txtFilename('x'.repeat(200)).length).toBeLessThanOrEqual(84);
  });

  it('the pane banner: drafts and letters in review need approval; email drafts need sending', () => {
    expect(bannerText(item({ needs_approval: true, status: 'draft' }))).toBe('Draft: not approved yet. Approve it in its source before you use it.');
    expect(bannerText(item({ kind: 'recommendation_letter', needs_approval: true, status: 'in_review' }))).toBe('In review: not approved yet. Approve it in Letters before you use it.');
    expect(bannerText(item({ kind: 'outreach_email', needs_approval: false, status: 'draft' }))).toBe('Draft: not sent yet. Send it from Outreach.');
    expect(bannerText(item({ needs_approval: false, status: 'approved' }))).toBeNull();
    expect(bannerText(item({ kind: 'outreach_email', needs_approval: false, status: 'sent' }))).toBeNull();
  });

  it('the meta line: job · company, or "No job"', () => {
    expect(metaLine(item({}))).toBe('Demo Frontend Engineer · Example Corp');
    expect(metaLine(item({ job: null, company: null }))).toBe('No job');
    expect(metaLine(item({ job: null, company: 'Example Corp' }))).toBe('Example Corp');
  });

  it('names the source stage of each kind', () => {
    expect(sourceName('cover_letter')).toBe('Generator');
    expect(sourceName('answers')).toBe('Generator');
    expect(sourceName('recommendation_letter')).toBe('Letters');
    expect(sourceName('outreach_email')).toBe('Outreach');
  });

  it('knows when a filter narrows the list', () => {
    expect(filtersActive(DEFAULT_TOOLBAR)).toBe(false);
    expect(filtersActive({ ...DEFAULT_TOOLBAR, q: ' ' })).toBe(false);
    expect(filtersActive({ ...DEFAULT_TOOLBAR, status: 'draft' })).toBe(true);
    expect(filtersActive({ ...DEFAULT_TOOLBAR, sort: 'title', group: true })).toBe(false);
  });
});
