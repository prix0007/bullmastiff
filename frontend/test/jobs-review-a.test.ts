// improve-job-search Track C, review round 1 (code and UX): the races and a11y findings, as tests.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'lit';
import '../src/stages/jobs/hud-stage-jobs';
import '../src/stages/jobs/jobs-filters';
import '../src/stages/jobs/jobs-offer';
import type { HudJobsFilters } from '../src/stages/jobs/jobs-filters';
import type { HudRerankOffer } from '../src/stages/jobs/jobs-offer';
import { sandbox } from '../src/tutorials/sandbox';
import { fakeFetch, until } from './fake-fetch';
import { mount, settle } from './helpers';

type Jobs = HTMLElement & { updateComplete: Promise<boolean>; [k: string]: unknown };

const job = (id: string, extra: Record<string, unknown> = {}) => ({ id, title: `Job ${id}`, company: 'Demo', url: `https://example.test/${id}`, fit: 50, ...extra });
const plan = (p: Record<string, unknown> = {}) => ({ will_run: false, skipped: 'off', top_n: 20, cached: 0, to_send: 0, timeout_ms: 20000, usage: { used: 0, cap: 20 }, applied: null, ...p });
const answer = (ids: string[], p: Record<string, unknown> = {}) => ({ search_id: 's1', results: ids.map((i) => job(i)), filtered: [], filtered_counts: {}, active_filters: [], dismissed: [], feedback: {}, searched: ['x'], errors: [], waiting: [], has_more: false, rank_step: plan(), rerank: { enabled: false, connected: true, top_n: 20 }, ...p });
const PREFS = { preferences: { work_regions: [], posted_within: 'any' }, saved: true };

const ids = (el: Jobs) => [...(el.shadowRoot?.querySelectorAll<HTMLElement>('#jobs-results .job-row') ?? [])].map((r) => r.dataset.jobId);

function deferred<T>() {
  let resolve!: (v: T) => void;
  const p = new Promise<T>((r) => (resolve = r));
  return { p, resolve };
}

async function stage(): Promise<Jobs> {
  const el = document.createElement('hud-stage-jobs') as unknown as Jobs;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

async function search(el: Jobs, q = 'react') {
  const root = el.shadowRoot!;
  const input = root.querySelector<HTMLInputElement>('[data-testid="jobs-query"]')!;
  input.value = q;
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  root.querySelector<HTMLFormElement>('form.bar')!.requestSubmit();
}

const base = {
  'GET /api/preferences': () => PREFS,
  'GET /api/jobs/filter-options': () => ({ regions: [], posted_within: ['any', '7d'], work_modes: [], employment_types: [], sources: [], currencies: ['USD'], levels: [] }),
  'GET /api/jobs/shortlist': () => ({ items: [] }),
  'GET /api/portals': () => ({ portals: [] }),
};

beforeEach(() => {
  sandbox.delayMs = 0;
});

afterEach(() => {
  sandbox.stop();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('review round 1: races', () => {
  it('a Load more cancelled by a new search never appends its page', async () => {
    const more = deferred<unknown>();
    let n = 0;
    fakeFetch({ ...base, 'POST /api/jobs/search': () => (++n === 1 ? answer(['a', 'b', 'c'], { has_more: true }) : answer(['x', 'y'], { search_id: 's2' })), 'POST /api/jobs/search/more': () => more.p });
    const el = await stage();
    await search(el);
    await until(() => expect(ids(el)).toEqual(['a', 'b', 'c']));
    el.shadowRoot!.querySelector<HTMLButtonElement>('[data-testid="jobs-load-more"]')!.click();
    await settle(el as never);
    await search(el, 'go');
    await until(() => expect(ids(el)).toEqual(['x', 'y']));
    more.resolve({ ...answer(['d']), has_more: false });
    for (let i = 0; i < 5; i++) await settle(el as never);
    expect(ids(el)).toEqual(['x', 'y']);
  });

  it('a filter changed while a search runs is applied when it answers', async () => {
    const first = deferred<unknown>();
    const { calls } = fakeFetch({ ...base, 'POST /api/jobs/search': () => first.p, 'POST /api/jobs/refilter': (b) => ({ ...answer(['a']), unjudged_top: 0, did_you_mean: [], filters: b }) });
    const el = await stage();
    await search(el);
    await settle(el as never);
    const bar = el.shadowRoot!.querySelector<HudJobsFilters>('hud-jobs-filters')!;
    bar.dispatchEvent(new CustomEvent('filters-change', { detail: { filters: { posted_within: '7d' }, cause: 'set', kind: 'posted' } }));
    first.resolve(answer(['a', 'b']));
    await until(() => expect(calls.some((c) => c.path === '/api/jobs/refilter')).toBe(true), 2000);
    expect(calls.find((c) => c.path === '/api/jobs/refilter')?.body).toEqual({ search_id: 's1', filters: { posted_within: '7d' } });
  });

  it('after Show without Claude, a refilter that brings saved judgments keeps the match-score order', async () => {
    const rr = deferred<unknown>();
    fakeFetch({
      ...base,
      'POST /api/jobs/search': () => answer(['a', 'b'], { rank_step: plan({ will_run: true, skipped: null, to_send: 2 }), rerank: { enabled: true, connected: true, top_n: 20 } }),
      'POST /api/jobs/rerank': () => rr.p,
      'POST /api/jobs/refilter': () => ({ ...answer([]), results: [job('b', { rerank: { reason: 'r', from: 2, to: 1 } }), job('a', { rerank: { reason: 'r', from: 1, to: 2 } })], unjudged_top: 0, did_you_mean: [] }),
    });
    const el = await stage();
    await search(el);
    await until(() => expect(el.shadowRoot!.querySelector('hud-rank-step')).not.toBeNull());
    el.shadowRoot!.querySelector('hud-rank-step')!.dispatchEvent(new CustomEvent('rank-skip', { bubbles: true, composed: true }));
    await until(() => expect(ids(el)).toEqual(['a', 'b']));
    const bar = el.shadowRoot!.querySelector<HudJobsFilters>('hud-jobs-filters')!;
    bar.dispatchEvent(new CustomEvent('filters-change', { detail: { filters: { posted_within: '7d' }, cause: 'set', kind: 'posted' } }));
    await until(() => expect((el as unknown as { refiltering: boolean }).refiltering).toBe(false), 2000);
    await settle(el as never);
    expect(ids(el)).toEqual(['a', 'b']);
    expect(el.shadowRoot!.querySelector('[data-testid="job-reranked"]')).toBeNull();
    rr.resolve({ status: 'applied', order: [], reranked: [], fallback: false, notice: null, usage: { used: 1, cap: 20 } });
  });

  it('a tutorial sandbox drops the saved preferences the filter bar holds until they reload', async () => {
    fakeFetch(base);
    const el = await stage();
    await until(() => expect(el.savedPrefs).not.toBeNull());
    sandbox.start();
    expect(el.savedPrefs).toBeNull();
  });
});

describe('review round 1: announcements and focus', () => {
  it('the on-demand ranking bar does not read its seconds aloud and is not a second live region', () => {
    const el = document.createElement('hud-stage-jobs') as unknown as { rerank: unknown; now: number; renderRerank: () => unknown };
    const host = document.createElement('div');
    el.now = Date.now();
    el.rerank = { kind: 'busy', n: 5, started: el.now - 3000 };
    render(el.renderRerank(), host);
    expect(host.querySelector('#jobs-rerank .elapsed')?.getAttribute('aria-hidden')).toBe('true');
    expect(host.querySelector('#jobs-rerank')?.hasAttribute('aria-live')).toBe(false);
  });

  it('a re-filter shows a visible busy line in the filter bar', async () => {
    const el = await mount<HudJobsFilters>('<hud-jobs-filters></hud-jobs-filters>');
    el.busy = true;
    await settle(el);
    expect(el.shadowRoot!.querySelector('[data-testid="jobs-filters-busy"]')?.textContent).toContain('Updating results…');
  });

  it('Turn on in the offer moves focus to its confirmation', async () => {
    fakeFetch({ 'POST /api/jobs/rerank/offer': () => ({ ok: true, preferences: {} }) });
    const el = await mount<HudRerankOffer>('<hud-rerank-offer></hud-rerank-offer>');
    const on = el.shadowRoot!.querySelector<HTMLButtonElement>('[data-testid="jobs-rerank-offer-on"]')!;
    on.focus();
    on.click();
    await until(() => expect(el.shadowRoot!.querySelector('[data-testid="jobs-rerank-offer-done"]')).not.toBeNull());
    await settle(el as never);
    expect(el.shadowRoot!.activeElement?.getAttribute('data-testid')).toBe('jobs-rerank-offer-done');
  });
});
