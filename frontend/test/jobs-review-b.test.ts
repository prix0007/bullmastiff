// improve-job-search Track C, review round 2: focus after Did you mean and Load more Cancel, the
// saved run stopping a refilter, a filter changed during a search and the ranking step, the sandbox
// keeping the ranking bar, and a stale Load more without Retry.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/stages/jobs/hud-stage-jobs';
import type { HudJobsFilters } from '../src/stages/jobs/jobs-filters';
import { sandbox } from '../src/tutorials/sandbox';
import { fakeFetch, until } from './fake-fetch';
import { settle } from './helpers';

type Jobs = HTMLElement & { updateComplete: Promise<boolean>; [k: string]: unknown };

const job = (id: string) => ({ id, title: `Job ${id}`, company: 'Demo', url: `https://example.test/${id}`, fit: 50 });
const plan = (p: Record<string, unknown> = {}) => ({ will_run: false, skipped: 'off', top_n: 20, cached: 0, to_send: 0, timeout_ms: 20000, usage: { used: 0, cap: 20 }, applied: null, ...p });
const answer = (ids: string[], p: Record<string, unknown> = {}) => ({ search_id: 's1', results: ids.map(job), filtered: [], filtered_counts: {}, active_filters: [], dismissed: [], feedback: {}, searched: ['x'], errors: [], waiting: [], has_more: false, rank_step: plan(), rerank: { enabled: false, connected: true, top_n: 20 }, ...p });
const base = {
  'GET /api/preferences': () => ({ preferences: { work_regions: [] }, saved: true }),
  'GET /api/jobs/filter-options': () => ({ regions: [], posted_within: ['any'], work_modes: [], employment_types: [], sources: [], currencies: ['USD'], levels: [] }),
  'GET /api/jobs/shortlist': () => ({ items: [] }),
  'GET /api/portals': () => ({ portals: [] }),
};

const ids = (el: Jobs) => [...(el.shadowRoot?.querySelectorAll<HTMLElement>('#jobs-results .job-row') ?? [])].map((r) => r.dataset.jobId);
const active = (el: Jobs) => el.shadowRoot!.activeElement as HTMLElement | null;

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

beforeEach(() => {
  sandbox.delayMs = 0;
});

afterEach(() => {
  sandbox.stop();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('review round 2', () => {
  it('a Did you mean filter that comes back stale keeps focus on Search, not the results heading', async () => {
    fakeFetch({
      ...base,
      'POST /api/jobs/search': () => answer([], { did_you_mean: [{ kind: 'drop_filter', label: 'Clear “Posted”', filters_patch: { posted_within: 'any' }, shows: 2 }] }),
      'POST /api/jobs/refilter': () => ({ status: 409, body: { error: 'these results are no longer the latest search; search again' } }),
    });
    const el = await stage();
    await search(el);
    await until(() => expect(el.shadowRoot!.querySelector('[data-testid="jobs-did-you-mean"] button')).not.toBeNull());
    el.shadowRoot!.querySelector<HTMLButtonElement>('[data-testid="jobs-did-you-mean"] button')!.click();
    await until(() => expect(el.shadowRoot!.querySelector('[data-testid="jobs-refilter-error"]')).not.toBeNull());
    for (let i = 0; i < 10; i++) await settle(el as never);
    expect(active(el)?.getAttribute('data-testid')).toBe('jobs-search');
  });

  it('Load more Cancel keeps focus on Load more', async () => {
    const more = deferred<unknown>();
    fakeFetch({ ...base, 'POST /api/jobs/search': () => answer(['a', 'b'], { has_more: true }), 'POST /api/jobs/search/more': () => more.p });
    const el = await stage();
    await search(el);
    await until(() => expect(ids(el)).toEqual(['a', 'b']));
    el.shadowRoot!.querySelector<HTMLButtonElement>('[data-testid="jobs-load-more"]')!.click();
    await until(() => expect(el.shadowRoot!.querySelector('[data-testid="jobs-load-more-cancel"]')).not.toBeNull());
    const cancel = el.shadowRoot!.querySelector<HTMLButtonElement>('[data-testid="jobs-load-more-cancel"]')!;
    cancel.focus();
    cancel.click();
    await until(() => expect(active(el)?.getAttribute('data-testid')).toBe('jobs-load-more'));
    more.resolve(answer([]));
  });

  it('a stale Load more says search again, without a Retry that cannot work', async () => {
    fakeFetch({ ...base, 'POST /api/jobs/search': () => answer(['a', 'b'], { has_more: true }), 'POST /api/jobs/search/more': () => ({ status: 409, body: { error: 'these results are no longer the latest search; search again' } }) });
    const el = await stage();
    await search(el);
    await until(() => expect(ids(el)).toEqual(['a', 'b']));
    el.shadowRoot!.querySelector<HTMLButtonElement>('[data-testid="jobs-load-more"]')!.click();
    await until(() => expect(el.shadowRoot!.querySelector('[data-testid="jobs-load-more-wrap"]')?.textContent).toContain('search again'));
    expect(el.shadowRoot!.querySelector('[data-testid="jobs-load-more-retry"]')).toBeNull();
  });

  it('a filter changed during a search does not start a ranking step the refilter would drop', async () => {
    const first = deferred<unknown>();
    const { calls } = fakeFetch({
      ...base,
      'POST /api/jobs/search': () => first.p,
      'POST /api/jobs/refilter': () => ({ ...answer(['a', 'b']), unjudged_top: 2, did_you_mean: [] }),
      'POST /api/jobs/rerank': () => ({ status: 'applied', order: [], reranked: [], fallback: false, notice: null }),
    });
    const el = await stage();
    await search(el);
    await settle(el as never);
    el.shadowRoot!.querySelector<HudJobsFilters>('hud-jobs-filters')!.dispatchEvent(new CustomEvent('filters-change', { detail: { filters: { posted_within: '7d' }, cause: 'set', kind: 'posted' } }));
    first.resolve(answer(['a', 'b'], { rank_step: plan({ will_run: true, skipped: null, to_send: 2 }), rerank: { enabled: true, connected: true, top_n: 20 } }));
    await until(() => expect(calls.some((c) => c.path === '/api/jobs/refilter')).toBe(true), 2000);
    await until(() => expect(el.shadowRoot!.querySelector('[data-testid="jobs-rank-more"]')).not.toBeNull(), 2000);
    expect(calls.some((c) => c.path === '/api/jobs/rerank')).toBe(false);
  });

  it('leaving a tutorial puts the ranking bar back as it was', async () => {
    fakeFetch({
      ...base,
      'POST /api/jobs/search': () => answer(['a', 'b'], { rank_step: plan({ will_run: true, skipped: null, to_send: 2 }), rerank: { enabled: true, connected: true, top_n: 20 } }),
      'POST /api/jobs/rerank': () => ({ status: 'applied', order: ['b', 'a'], reranked: [{ id: 'b', reason: 'r', from: 2, to: 1 }, { id: 'a', reason: 'r', from: 1, to: 2 }], fallback: false, notice: null, usage: { used: 1, cap: 20 } }),
    });
    const el = await stage();
    await search(el);
    await until(() => expect((el.rerank as { kind: string }).kind).toBe('done'));
    sandbox.start();
    await settle(el as never);
    sandbox.stop();
    await settle(el as never);
    expect((el.rerank as { kind: string }).kind).toBe('done');
    expect(ids(el)).toEqual(['b', 'a']);
  });

  it('a saved run stops a refilter in flight', async () => {
    const rf = deferred<unknown>();
    fakeFetch({
      ...base,
      'POST /api/jobs/search': () => answer(['a', 'b']),
      'POST /api/jobs/refilter': () => rf.p,
      'GET /api/search-runs/run1': () => ({ run: { query: { q: 'go' }, started_ms: Date.now() }, results: [job('r1')], dismissed: [], feedback: {}, new: [] }),
    });
    const el = await stage();
    await search(el);
    await until(() => expect(ids(el)).toEqual(['a', 'b']));
    el.shadowRoot!.querySelector<HudJobsFilters>('hud-jobs-filters')!.dispatchEvent(new CustomEvent('filters-change', { detail: { filters: { posted_within: '7d' }, cause: 'set', kind: 'posted' } }));
    await new Promise((r) => setTimeout(r, 450));
    (el as unknown as { route: string[] }).route = ['run', 'run1'];
    await until(() => expect(ids(el)).toEqual(['r1']));
    rf.resolve({ ...answer(['a']), unjudged_top: 0, did_you_mean: [] });
    for (let i = 0; i < 5; i++) await settle(el as never);
    expect(ids(el)).toEqual(['r1']);
  });
});
