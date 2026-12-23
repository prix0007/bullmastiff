import { describe, expect, it } from 'vitest';
import {
  applyRerank,
  buildBody,
  countsText,
  emptyResults,
  featurePoints,
  fitTone,
  fmtPosted,
  jobName,
  putBack,
  searchStatusText,
  sortResults,
  sourceLabel,
  takeOut,
  whySummary,
  type JobListing,
} from '../src/stages/jobs/jobs-model';

const L = (id: string, fit: number, extra: Partial<JobListing> = {}): JobListing => ({ id, title: `T${id}`, company: `C${id}`, url: `https://x.example/${id}`, source: 'remotive', fit, ...extra });

describe('jobs model: dismiss and restore keep a listing in its place', () => {
  it('takeOut removes it from results and the stage-3 order and adds it to dismissed', () => {
    const a = L('a', 90), b = L('b', 80), c = L('c', 70);
    const s0 = { ...emptyResults(), results: [a, b, c], stage3: [a, b, c] };
    const s1 = takeOut(s0, b);
    expect(s1.results.map((x) => x.id)).toEqual(['a', 'c']);
    expect(s1.stage3.map((x) => x.id)).toEqual(['a', 'c']);
    expect(s1.dismissed.map((x) => x.id)).toEqual(['b']);
    // Immutable: the old state is untouched.
    expect(s0.results.map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });

  it('putBack returns it to the exact index it had', () => {
    const a = L('a', 90), b = L('b', 80), c = L('c', 70);
    const s = putBack(takeOut({ ...emptyResults(), results: [a, b, c], stage3: [a, b, c] }, b), b);
    expect(s.results.map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(s.stage3.map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(s.dismissed).toEqual([]);
  });

  it('a listing dismissed in an earlier session goes before the first lower score', () => {
    const a = L('a', 90), c = L('c', 70), old = L('old', 80);
    const s = putBack({ ...emptyResults(), results: [a, c], stage3: [a, c], dismissed: [old] }, old);
    expect(s.results.map((x) => x.id)).toEqual(['a', 'old', 'c']);
    expect(s.dismissed).toEqual([]);
  });

  it('putBack of a listing already in the results changes nothing but dismissed', () => {
    const a = L('a', 90);
    const s = putBack({ ...emptyResults(), results: [a], stage3: [a], dismissed: [a] }, a);
    expect(s.results).toHaveLength(1);
    expect(s.dismissed).toEqual([]);
  });
});

describe('jobs model: rerank', () => {
  const a = L('a', 90), b = L('b', 80), c = L('c', 70);
  it('puts the reranked top first with its reason and keeps the rest in stage-3 order', () => {
    const out = applyRerank([a, b, c], [], { order: ['b', 'a'], reranked: [{ id: 'b', reason: 'fits', from: 2, to: 1 }, { id: 'a', reason: 'ok', from: 1, to: 2 }] });
    expect(out?.map((x) => x.id)).toEqual(['b', 'a', 'c']);
    expect(out?.[0]?.rerank).toEqual({ reason: 'fits', from: 2, to: 1 });
    expect(out?.[2]?.rerank).toBeUndefined();
  });
  it('skips dismissed listings and refuses an order naming an unknown listing', () => {
    expect(applyRerank([a, c], [b], { order: ['b', 'a'], reranked: [{ id: 'b', reason: 'x', from: 2, to: 1 }, { id: 'a', reason: 'y', from: 1, to: 2 }] })?.map((x) => x.id)).toEqual(['a', 'c']);
    expect(applyRerank([a, b], [], { order: ['zz'], reranked: [{ id: 'zz', reason: 'x', from: 1, to: 1 }] })).toBeNull();
    expect(applyRerank([a, b], [], { order: [], reranked: [] })).toBeNull();
  });
});

describe('jobs model: text', () => {
  it('names the filters that hid listings', () => {
    expect(countsText({ location: 2, title_word: 1 })).toBe('location 2 · title word 1');
    expect(countsText({})).toBe('');
  });

  it('formats the posted date relative to now', () => {
    const now = Date.parse('2026-12-06T12:00:00Z');
    expect(fmtPosted('2026-12-06', now)).toBe('today');
    expect(fmtPosted('2026-12-05', now)).toBe('1 day ago');
    expect(fmtPosted('2026-11-26', now)).toBe('10 days ago');
    expect(fmtPosted('2025-01-01', now)).toBe('2025-01-01');
    expect(fmtPosted('', now)).toBe('');
    expect(fmtPosted('not a date', now)).toBe('');
  });

  it('builds from the description when it is a real JD, else from the link', () => {
    const long = 'x'.repeat(80);
    expect(buildBody(L('a', 1, { description: long, title: 'Dev', company: 'Acme' }))).toEqual({ jd: long, job: 'Acme Dev', source_url: 'https://x.example/a', source_title: 'Dev', source_company: 'Acme' });
    expect(buildBody(L('a', 1, { description: 'short' }))).toEqual({ url: 'https://x.example/a', job: '' });
    expect(jobName(L('a', 1, { company: ' Acme  Inc', title: 'Dev ' }))).toBe('Acme Inc Dev');
  });

  it('names the portal a listing came from', () => {
    const names = new Map([['remotive', 'Remotive']]);
    expect(sourceLabel('remotive', names)).toBe('via Remotive');
    expect(sourceLabel('greenhouse:acme', names)).toBe('greenhouse:acme');
  });

  it('the status line counts sources, failures, rate-limit waits, hidden and dismissed', () => {
    const names = new Map([['remotive', 'Remotive'], ['himalayas', 'Himalayas']]);
    const text = searchStatusText(
      {
        results: [L('a', 1), L('b', 2)],
        searched: ['remotive', 'himalayas', 'hn'],
        errors: [{ source: 'himalayas', error: 'down' }],
        waiting: [{ source: 'remotive', error: 'remotive: rate limit of 2 requests a minute reached; try again in 40 s' }],
        watchlist_invalid: ['bad'],
        filtered: [{ listing: L('c', 1), reasons: [] }],
        dismissed: [L('d', 1)],
      },
      names,
    );
    expect(text).toBe('2 listings from 2 sources · unavailable: Himalayas · Remotive: rate limit reached, try again in 40 s · watchlist lines ignored: 1 · 1 hidden by your preferences · 1 dismissed');
    expect(searchStatusText({ results: [L('a', 1)], searched: ['x'], waiting: [{ source: 'x', error: 'busy' }] }, new Map())).toBe('1 listing from 1 source · x: rate limit reached, try again in a minute');
  });

  it('sorts by score (as given) or by date, newest first, without mutating', () => {
    const list = [L('a', 90, { posted: '2026-01-01' }), L('b', 80, { posted: '2026-03-01' }), L('c', 70)];
    expect(sortResults(list, 'fit').map((x) => x.id)).toEqual(['a', 'b', 'c']);
    expect(sortResults(list, 'date').map((x) => x.id)).toEqual(['b', 'a', 'c']);
    expect(list.map((x) => x.id)).toEqual(['a', 'b', 'c']);
  });

  it('tones the score and explains it from the server explanation only', () => {
    expect(fitTone(75)).toBe('ok');
    expect(fitTone(50)).toBe('neutral');
    expect(fitTone(10)).toBe('bad');
    const e = { score: 72.4, semantic: 0.41, ranking: 'hand', features: [{ label: 'Skill coverage', value: 0.8, points: 20 }, { label: 'Title', value: 0.5, points: 10 }, { label: 'Recency', value: 1, points: 5 }] };
    expect(whySummary(e)).toBe('Score 72 of 100. Most of it comes from Skill coverage, Title, Recency. Text similarity to your profile: 41%.');
    expect(whySummary({ ...e, ranking: 'learned' })).toContain("learned model's estimate");
    expect(featurePoints({ label: 'x', value: 1, points: 2.25 }, false)).toBe('+2.3 pts');
    expect(featurePoints({ label: 'x', value: 1, points: -0.5 }, true)).toBe('−0.50');
    expect(featurePoints({ label: 'x', value: 1, points: 0.4 }, true)).toBe('+0.40');
  });
});
