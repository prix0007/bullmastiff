// improve-job-search Track C (task 3.7, D22): the rewritten "Rank with Claude before results"
// and the new "Filter your results" tutorials, their demo data, and the sandbox rows for the new
// Jobs routes (refilter and rerank mocked, the offer blocked, Load more mocked, filter options read).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../src/api';
import { TUTORIALS, tutorialById } from '../src/tutorials/catalogue';
import { interactiveCount } from '../src/tutorials/engine';
import { classify, sandbox } from '../src/tutorials/sandbox';
import { jobsDemo } from '../src/tutorials/demo-data';
import { isShown, type DoStep } from '../src/tutorials/types';

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchSpy = vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fetchSpy);
  sandbox.delayMs = 0;
});

afterEach(() => {
  sandbox.stop();
  vi.unstubAllGlobals();
});

const doSteps = (id: string) => tutorialById(id)!.steps.filter((s): s is DoStep => isShown(s) && s.kind === 'do');

describe('the catalogue (D22)', () => {
  it('has 40 tutorials (with add-documents-library, ask-claude-improve, add-auto-apply and add-assistant): Filter your results joins, Claude rerank becomes Rank with Claude before results', () => {
    expect(TUTORIALS).toHaveLength(43); // add-resume-build-options: Settings → Resume defaults; assistant-full-coverage: Let the assistant act for you; missions-filter: Filter your missions
    const f = tutorialById('jobs-filters')!;
    expect(f).toMatchObject({ title: 'Filter your results', area: 'jobs', sandbox: true, minutes: 2 });
    expect(interactiveCount(f)).toBe(6);
    const r = tutorialById('jobs-rerank')!;
    expect(r).toMatchObject({ title: 'Rank with Claude before results', area: 'jobs', sandbox: true, minutes: 3 });
    expect(interactiveCount(r)).toBe(6);
  });

  it('Filter your results advances on the filter bar and eligibility signals', () => {
    const until = doSteps('jobs-filters').map((s) => (s.until.kind === 'signal' ? s.until.name : s.until.kind));
    expect(until).toEqual(['jobs:results', 'jobs:filters-changed', 'jobs:hidden-shown', 'jobs:eligibility-opened', 'jobs:filter-chip-removed', 'jobs:filters-cleared']);
  });

  it('Rank with Claude before results walks the step: on, search, progress, reason, match-score order, Show without Claude', () => {
    const steps = tutorialById('jobs-rerank')!.steps.filter(isShown).map((s) => s.id);
    expect(steps).toEqual(['turn-on', 'search', 'ranking', 'reason', 'undo', 'skip']);
    const by = Object.fromEntries(doSteps('jobs-rerank').map((s) => [s.id, s]));
    expect(by['turn-on']!.until).toEqual({ kind: 'signal', name: 'jobs:prefs-saved' });
    expect(by.search!.until).toEqual({ kind: 'signal', name: 'jobs:rank-step-started' });
    expect(by.ranking!.until).toEqual({ kind: 'signal', name: 'jobs:rank-step-done' });
    expect(by.ranking!.target).toBe('jobs-rank-step');
    // The reason is read on the reranked listing, which its setup waits for (no waiting card).
    const reason = tutorialById('jobs-rerank')!.steps.find((s) => s.id === 'reason')!;
    expect(reason.kind).toBe('point');
    expect(String((reason as { setup?: unknown }).setup)).toContain('[data-tutorial="job-reranked"]');
    expect(by.undo!.until).toEqual({ kind: 'signal', name: 'jobs:rerank-undone' });
    expect(by.skip!.until).toEqual({ kind: 'signal', name: 'jobs:rank-step-cancelled' });
    expect(by.skip!.target).toBe('jobs-rank-step-skip');
  });
});

describe('the sandbox rows for the new Jobs routes', () => {
  it('mocks refilter, rerank and Load more, blocks the offer, reads the filter options', () => {
    expect(classify('POST', '/api/jobs/refilter')?.mode).toBe('mock');
    expect(classify('POST', '/api/jobs/rerank')?.mode).toBe('mock');
    expect(classify('POST', '/api/jobs/search/more')?.mode).toBe('mock');
    expect(classify('POST', '/api/jobs/rerank/offer')?.mode).toBe('block');
    expect(classify('GET', '/api/jobs/filter-options')?.mode).toBe('server');
  });

  it('nothing reaches the server for search, rerank, refilter or the offer', async () => {
    sandbox.start();
    const s = await api.jobs.search({ q: 'Demo designer' });
    await api.jobs.refilter({ search_id: String(s.search_id), filters: { posted_within: '7d' } });
    await api.jobs.rerank({ search_id: String(s.search_id), mode: 'before_show' });
    const offer = await api.jobs.rerankOffer({ answer: 'on' }).catch((e: unknown) => e);
    expect(offer instanceof ApiError && offer.kind).toBe('tutorial');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('the demo data (D22)', () => {
  beforeEach(() => jobsDemo.reset());

  it('demo preferences say where the learner can work: India', () => {
    const p = jobsDemo.preferences() as { preferences: { work_regions: string[] } };
    expect(p.preferences.work_regions).toEqual(['IN']);
  });

  it('the demo search hides the US-only listing as "Only US", carries facets, a Check eligibility listing, Also on and a plan', () => {
    // Filter your results seeds its US-only listing (the other Jobs tutorials keep their three).
    jobsDemo.seedFilters();
    const r = jobsDemo.search() as unknown as {
      results: Array<{ id: string; facets: unknown; eligibility?: { verdict: string; evidence: string[] }; also_on?: unknown[] }>;
      filtered: Array<{ listing: { location: string }; reasons: Array<{ filter: string; message: string }> }>;
      active_filters: Array<{ kind: string; hidden: number }>;
      rank_step: { will_run: boolean; skipped: string | null };
      has_more: boolean;
    };
    const only = r.filtered.find((f) => f.reasons.some((x) => x.filter === 'eligibility'))!;
    expect(only.reasons[0]!.message).toBe('Only US');
    expect(only.listing.location).toBe('Remote (US only)');
    expect(r.active_filters).toContainEqual({ kind: 'eligibility', origin: 'preferences', hidden: 1 });
    expect(r.results.every((l) => l.facets)).toBe(true);
    const check = r.results.find((l) => l.eligibility?.verdict === 'check')!;
    expect(check.eligibility!.evidence[0]).toMatch(/demo/i);
    expect(r.results.some((l) => (l.also_on ?? []).length > 0)).toBe(true);
    // Ranking off in the demo preferences: the plan says so, no step.
    expect(r.rank_step).toMatchObject({ will_run: false, skipped: 'off' });
    expect(r.has_more).toBe(false);
  });

  it('with the demo ranking on, the plan runs the step and the rerank is a fixed demo order', async () => {
    jobsDemo.savePreferences({ ...(jobsDemo.preferences() as { preferences: object }).preferences, rerank: { enabled: true, top_n: 20, daily_cap: 20 } });
    const r = jobsDemo.search() as unknown as { rank_step: { will_run: boolean; to_send: number; timeout_ms: number } };
    expect(r.rank_step.will_run).toBe(true);
    expect(r.rank_step.to_send).toBeGreaterThan(1);
    const rr = (await jobsDemo.rerank(0)) as { status: string; fallback: boolean; reranked: Array<{ reason: string; fit: string }> };
    expect(rr.status).toBe('applied');
    expect(rr.fallback).toBe(false);
    for (const x of rr.reranked) expect(x.reason).toMatch(/^Demo reason/);
  });

  it('the demo refilter is computed from the demo facets: Posted past week hides the old listing', () => {
    jobsDemo.seedFilters();
    const r = jobsDemo.refilter({ search_id: 'x', filters: { posted_within: '7d' } }) as {
      results: Array<{ id: string }>;
      filtered: Array<{ reasons: Array<{ filter: string }> }>;
      active_filters: Array<{ kind: string; origin: string; hidden: number }>;
    };
    expect(r.active_filters).toContainEqual({ kind: 'posted', origin: 'quick', hidden: 1 });
    expect(r.filtered.filter((f) => f.reasons.some((x) => x.filter === 'posted'))).toHaveLength(1);
    // Eligibility stays on (a saved preference) until it is cleared for the search.
    const off = jobsDemo.refilter({ search_id: 'x', filters: { posted_within: 'any', hide_ineligible: false } }) as typeof r;
    expect(off.filtered).toHaveLength(0);
    expect(off.active_filters.find((a) => a.kind === 'posted')).toBeUndefined();
  });
});
