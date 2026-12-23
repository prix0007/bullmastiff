import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type LibraryDoc, type LibraryPage } from '../src/api';
import { classify, sandbox } from '../src/tutorials/sandbox';
import { DEMO_LIBRARY, demoLibraryGet, demoLibraryList } from '../src/tutorials/demo-data/library';
import * as comms from '../src/tutorials/demo-data/comms';
import { libraryContract } from './library-contract';

let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchSpy = vi.fn(async () => new Response(JSON.stringify(libraryContract('list-response.json')), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fetchSpy);
  sandbox.delayMs = 0;
});
afterEach(() => {
  sandbox.stop();
  vi.unstubAllGlobals();
});

describe('api.library (the API contract)', () => {
  it('list sends the D7 parameters, comma lists for kind and status', async () => {
    const page = await api.library.list({ kind: ['cover_letter', 'answers'], status: ['approved'], mission_id: 'app-1', q: 'react', sort: 'job', limit: 50, offset: 50 });
    expect(fetchSpy.mock.calls[0]![0]).toBe('/api/library?kind=cover_letter%2Canswers&status=approved&mission_id=app-1&q=react&sort=job&limit=50&offset=50');
    expect(page.total).toBe(5);
  });

  it('list leaves out empty parameters', async () => {
    await api.library.list({ kind: [], status: [], q: '' });
    expect(fetchSpy.mock.calls[0]![0]).toBe('/api/library');
  });

  it('get reads one item by kind and id', async () => {
    await api.library.get('answers', 'doc-1796616000000-2');
    expect(fetchSpy.mock.calls[0]![0]).toBe('/api/library/answers/doc-1796616000000-2');
  });

  it('the Library types mirror the contract JSON', () => {
    const page: LibraryPage = libraryContract('list-response.json');
    const doc: LibraryDoc = libraryContract('item-answers.json');
    expect(Object.keys(page).sort()).toEqual(['items', 'limit', 'next_offset', 'offset', 'total']);
    expect(doc.items[0]?.question).toBe('Why Example Corp?');
  });
});

describe('the sandbox for the library routes (design D15)', () => {
  it('classifies both routes as mocks, with any :name segment', () => {
    expect(classify('GET', '/api/library')?.mode).toBe('mock');
    expect(classify('GET', '/api/library?kind=answers')?.mode).toBe('mock');
    expect(classify('GET', '/api/library/cover_letter/tutorial-lib-1')?.mode).toBe('mock');
    expect(classify('GET', '/api/library/a/b/c')).toBeNull();
  });

  it('in a tutorial the list is demo data and nothing is sent', async () => {
    sandbox.start();
    const page = await api.library.list({});
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(page.items.map((i) => i.title)).toEqual(expect.arrayContaining(['Cover letter · Demo Frontend Engineer', 'Application answers · Demo Frontend Engineer']));
    expect(page.total).toBe(DEMO_LIBRARY.length);
  });

  it('the five fixed demo items', () => {
    const kinds = DEMO_LIBRARY.map((d) => `${d.kind}:${d.status}`);
    expect(kinds).toEqual(['cover_letter:approved', 'answers:draft', 'recommendation_letter:in_review', 'outreach_email:sent', 'outreach_email:draft']);
    expect(DEMO_LIBRARY.find((d) => d.kind === 'recommendation_letter')?.counterpart).toBe('Avery Demo');
    expect(DEMO_LIBRARY.find((d) => d.status === 'sent')?.title).toBe('Following up on the Example Corp role');
    expect(DEMO_LIBRARY.find((d) => d.variant === 'follow_up')?.kind_label).toBe('Follow-up email');
  });

  it('honours each filter, search, sort and paging (D7)', () => {
    expect(demoLibraryList('/api/library?kind=cover_letter').items.map((i) => i.kind)).toEqual(['cover_letter']);
    expect(demoLibraryList('/api/library?status=draft').items.every((i) => i.status === 'draft')).toBe(true);
    expect(demoLibraryList('/api/library?status=draft').total).toBe(2);
    expect(demoLibraryList('/api/library?kind=outreach_email&status=sent').total).toBe(1);
    // q over the title, job, company, counterpart, subject and text
    expect(demoLibraryList('/api/library?q=AVERY').items.map((i) => i.kind)).toEqual(['recommendation_letter']);
    expect(demoLibraryList('/api/library?q=example').total).toBe(5);
    expect(demoLibraryList('/api/library?q=dashboard').items.map((i) => i.kind)).toEqual(['cover_letter']);
    expect(demoLibraryList('/api/library?q=%25').total).toBe(0);
    const asc = demoLibraryList('/api/library?sort=updated_asc').items.map((i) => i.updated_ms);
    expect(asc).toEqual([...asc].sort((a, b) => a - b));
    const desc = demoLibraryList('/api/library').items.map((i) => i.updated_ms);
    expect(desc).toEqual([...desc].sort((a, b) => b - a));
    const titles = demoLibraryList('/api/library?sort=title').items.map((i) => i.title.toLowerCase());
    expect(titles).toEqual([...titles].sort());
    const page = demoLibraryList('/api/library?limit=2&offset=2');
    expect(page.items).toHaveLength(2);
    expect(page.next_offset).toBe(4);
    expect(demoLibraryList('/api/library?limit=2&offset=4').next_offset).toBeNull();
  });

  it('refuses a bad filter as the server does (400 with field)', () => {
    expect(() => demoLibraryList('/api/library?kind=resume')).toThrow(expect.objectContaining({ status: 400, field: 'kind' }));
  });

  it('get answers the detail with the plain text, and 404 for a wrong kind', () => {
    const answers = DEMO_LIBRARY.find((d) => d.kind === 'answers')!;
    const doc = demoLibraryGet(`/api/library/answers/${answers.id}`);
    expect(doc.text).toContain('Why Example Corp?');
    expect(doc.items.length).toBeGreaterThan(0);
    expect(() => demoLibraryGet(`/api/library/cover_letter/${answers.id}`)).toThrow(expect.objectContaining({ status: 404 }));
  });

  it('lists a demo letter created earlier in the same sandbox session', async () => {
    sandbox.start();
    const r = comms.demoAddRecommender({ name: 'Riley Example', email: 'riley@example.com', title: 'Lead', org: 'Example Org', relationship: 'manager', known_since: '2024', notes: '', evidence: ['tutorial-bullet-1'] });
    comms.demoGenerateLetter({ recommender_id: r.id, app_id: null });
    const page = await api.library.list({ kind: ['recommendation_letter'] });
    expect(page.items.map((i) => i.counterpart)).toEqual(expect.arrayContaining(['Avery Demo', 'Riley Example']));
  });
});
