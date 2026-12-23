// job-index phase B (tasks 2.9-2.12): the Jobs stage's index status line (short copy, the long
// version in an info tip), Refresh now with progress, elapsed time and Cancel, the empty-index
// call to action, the stale warning, errors with Retry; New since your last visit (the chip that
// filters to new listings, the New tag, Mark all seen); and Settings' refresh interval.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/stages/jobs/hud-stage-jobs';
import '../src/stages/jobs/index-status';
import {
  agoShort,
  doneLine,
  indexLine,
  indexTip,
  isEmptyIndex,
  newChipLabel,
  progressLine,
  progressPct,
  staleLine,
  type IndexStatus,
} from '../src/stages/jobs/index-model';
import { sandbox } from '../src/tutorials/sandbox';
import { fakeFetch, until } from './fake-fetch';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const H = 3_600_000;

const summary = (over: Partial<NonNullable<IndexStatus['index']>> = {}) => ({ open: 19_519, companies: 236, sources: 241, last_refresh_ms: NOW - 2 * H, interval_hours: 6, stale: false, ...over });
const idle = (over: Partial<IndexStatus> = {}): IndexStatus => ({ running: false, cancelling: false, progress: null, last_run: { status: 'ok', started_ms: NOW - 2 * H - 60_000, finished_ms: NOW - 2 * H, new_count: 120, closed_count: 3, errors: {} }, index: summary(), next_due_ms: NOW + 4 * H, background: true, new_since_visit: 0, ...over });
const progress = (over: Record<string, unknown> = {}) => ({ trigger: 'manual', started_ms: Date.now() - 65_000, total: 300, done: 120, requests: 130, not_modified: 80, new: 14, closed: 0, errors: 0, skipped: 0, details: 0, current: {}, ...over });

describe('index model', () => {
  it('says the index in one short line', () => {
    expect(indexLine(summary(), NOW)).toBe('19,519 jobs indexed · refreshed 2h ago');
    expect(indexLine(summary({ open: 1, last_refresh_ms: NOW - 30_000 }), NOW)).toBe('1 job indexed · refreshed just now');
    expect(indexLine(summary({ open: 0, last_refresh_ms: null }), NOW)).toBe('0 jobs indexed · not refreshed yet');
    expect(agoShort(NOW - 5 * 60_000, NOW)).toBe('5m ago');
    expect(agoShort(NOW - 3 * 24 * H, NOW)).toBe('3d ago');
  });

  it('keeps the details for the info tip', () => {
    const tip = indexTip(idle(), NOW);
    expect(tip).toContain('19,519 open listings');
    expect(tip).toContain('every 6 h');
    expect(tip).toContain('next in 4h');
    expect(indexTip(idle({ background: false }), NOW)).toContain('use Refresh now');
  });

  it('shows progress, the stale warning, an empty index and what a refresh did', () => {
    const p = progress({ started_ms: NOW - 65_000 });
    expect(progressLine(p as never, NOW)).toBe('Refreshing · 120 of 300 · 14 new · 1:05');
    expect(progressLine({ ...p, total: 0, new: 0 } as never, NOW)).toBe('Refreshing · starting · 1:05');
    expect(progressPct(p as never)).toBe(40);
    expect(staleLine(summary(), NOW)).toBeNull();
    expect(staleLine(summary({ stale: true, last_refresh_ms: NOW - 2 * 24 * H }), NOW)).toBe('Out of date: last refreshed 2d ago.');
    expect(isEmptyIndex({ running: false, index: summary({ open: 0, last_refresh_ms: null }) })).toBe(true);
    expect(isEmptyIndex({ running: true, index: summary({ open: 0, last_refresh_ms: null }) })).toBe(false);
    expect(isEmptyIndex({ running: false, index: summary() })).toBe(false);
    expect(doneLine(idle().last_run)).toBe('Index refreshed: 120 new, 3 closed.');
    expect(doneLine({ ...idle().last_run!, status: 'cancelled' })).toContain('kept');
    expect(newChipLabel(14)).toBe('New since your last visit (14)');
  });
});

type El = HTMLElement & { updateComplete: Promise<boolean>; shadowRoot: ShadowRoot };

function mountStatus(): El {
  const el = document.createElement('hud-index-status') as El;
  document.body.append(el);
  return el;
}

const q = (el: El, sel: string) => el.shadowRoot.querySelector<HTMLElement>(sel);

afterEach(() => {
  sandbox.stop();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('hud-index-status', () => {
  it('shows the short status line with the details in an info tip, and Refresh now', async () => {
    fakeFetch({ 'GET /api/jobs/index/status': () => idle({ index: summary({ last_refresh_ms: Date.now() - 2 * H }) }) });
    const el = mountStatus();
    await until(() => expect(q(el, '[data-testid="index-line"]')?.textContent).toContain('19,519 jobs indexed · refreshed 2h ago'));
    const tip = q(el, 'hud-info-tip');
    expect(tip?.getAttribute('text')).toContain('236 companies');
    const btn = q(el, '[data-testid="index-refresh"]') as HTMLButtonElement;
    expect(btn.textContent).toContain('Refresh now');
    expect(btn.className).toContain('info');
    expect(q(el, '[data-testid="index-stale"]')).toBeNull();
  });

  it('an empty index offers to build it; the refresh shows progress, elapsed time and Cancel', async () => {
    let running = false;
    let cancelled = false;
    const f = fakeFetch({
      'GET /api/jobs/index/status': () => (running ? { ...idle(), running: true, cancelling: cancelled, progress: progress() } : idle({ index: summary({ open: 0, last_refresh_ms: null }), last_run: null })),
      'POST /api/jobs/index/refresh': () => {
        running = true;
        return { status: 202, body: { running: true, joined: false, progress: progress({ done: 0 }) } };
      },
      'POST /api/jobs/index/cancel': () => {
        cancelled = true;
        return { ok: true, cancelling: true };
      },
    });
    // desktop-first-run D9: the empty index's offer is merged into the Jobs empty state (the stage
    // renders it); the status element says the index is empty and starts the build when asked.
    const el = mountStatus() as El & { build: (s?: AbortSignal) => Promise<void> };
    const states: Array<{ empty: boolean }> = [];
    el.addEventListener('index-state', (e) => states.push((e as CustomEvent<{ empty: boolean }>).detail));
    await until(() => expect(states.at(-1)?.empty).toBe(true));
    expect(q(el, '.cta')).toBeNull();
    expect(q(el, '[data-testid="index-build"]')).toBeNull();
    await el.build();
    await until(() => expect(q(el, '[data-testid="index-progress"]')?.textContent).toContain('120 of 300'));
    expect(q(el, '[data-testid="index-progress"]')!.textContent).toMatch(/\d:\d\d/);
    const bar = q(el, '[data-testid="index-progress-bar"]')!;
    expect(bar.getAttribute('value')).toBe('40');
    const cancel = q(el, '[data-testid="index-cancel"]') as HTMLButtonElement;
    expect(cancel).not.toBeNull();
    cancel.click();
    await until(() => expect(f.calls.some((c) => c.method === 'POST' && c.path === '/api/jobs/index/cancel')).toBe(true));
    await until(() => expect(q(el, '[data-testid="index-cancel"]')?.textContent).toContain('Stopping'));
    expect(states.at(-1)?.empty).toBe(false);
  });

  it('Refresh now joins a running refresh and says so when done', async () => {
    let calls = 0;
    fakeFetch({
      'GET /api/jobs/index/status': () => {
        calls += 1;
        return calls < 3 ? { ...idle(), running: true, progress: progress() } : idle();
      },
    });
    const el = mountStatus();
    const done = new Promise<CustomEvent>((r) => el.addEventListener('index-refreshed', (e) => r(e as CustomEvent), { once: true }));
    await until(() => expect(q(el, '[data-testid="index-progress"]')).not.toBeNull());
    expect((q(el, '[data-testid="index-refresh"]') as HTMLButtonElement | null)?.disabled ?? true).toBe(true);
    const e = await done;
    expect(e.detail.status).toBe('ok');
    await until(() => expect(q(el, '[data-testid="index-live"]')?.textContent).toContain('Index refreshed'));
  });

  it('warns when the index is out of date', async () => {
    fakeFetch({ 'GET /api/jobs/index/status': () => idle({ index: summary({ stale: true, last_refresh_ms: Date.now() - 2 * 24 * H }) }) });
    const el = mountStatus();
    await until(() => expect(q(el, '[data-testid="index-stale"]')?.textContent).toContain('Out of date'));
  });

  it('a status error says so with Retry; no index API shows nothing', async () => {
    let fail = true;
    fakeFetch({ 'GET /api/jobs/index/status': () => (fail ? { status: 500, body: { error: 'boom' } } : idle()) });
    const el = mountStatus();
    await until(() => expect(q(el, '[data-testid="index-error"]')).not.toBeNull());
    fail = false;
    (q(el, '[data-testid="index-retry"]') as HTMLButtonElement).click();
    await until(() => expect(q(el, '[data-testid="index-line"]')).not.toBeNull());
    document.body.innerHTML = '';
    fakeFetch({});
    const none = mountStatus();
    await new Promise((r) => setTimeout(r, 30));
    expect(q(none, '[data-testid="index-line"]')).toBeNull();
    expect(q(none, '[data-testid="index-error"]')).toBeNull();
  });
});

// ---------------------------------------------------------------- Jobs: New since your last visit

type Jobs = HTMLElement & { updateComplete: Promise<boolean> };
const job = (id: string) => ({ id, title: `Job ${id}`, company: 'Demo', url: `https://example.test/${id}`, fit: 50 });
const plan = { will_run: false, skipped: 'off', top_n: 20, cached: 0, to_send: 0, timeout_ms: 20000, usage: { used: 0, cap: 20 }, applied: null };
const answer = (ids: string[], p: Record<string, unknown> = {}) => ({ search_id: 's1', results: ids.map(job), filtered: [], filtered_counts: {}, active_filters: [], dismissed: [], feedback: {}, searched: [], errors: [], waiting: [], has_more: false, rank_step: plan, rerank: { enabled: false, connected: true, top_n: 20 }, mode: 'index', index: summary(), new_ids: [], ...p });
const base = {
  'GET /api/preferences': () => ({ preferences: { work_regions: [] }, saved: true }),
  'GET /api/jobs/filter-options': () => ({ regions: [], posted_within: ['any'], work_modes: [], employment_types: [], sources: [], currencies: ['USD'], levels: [] }),
  'GET /api/jobs/shortlist': () => ({ items: [] }),
  'GET /api/portals': () => ({ portals: [] }),
  'GET /api/jobs/index/status': () => idle(),
};

beforeEach(() => {
  sandbox.delayMs = 0;
});

async function stage(): Promise<Jobs> {
  const el = document.createElement('hud-stage-jobs') as unknown as Jobs;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

async function search(el: Jobs, text = 'react') {
  const root = el.shadowRoot!;
  const input = root.querySelector<HTMLInputElement>('[data-testid="jobs-query"]')!;
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  root.querySelector<HTMLFormElement>('form.bar')!.requestSubmit();
}

const rowIds = (el: Jobs) => [...(el.shadowRoot?.querySelectorAll<HTMLElement>('#jobs-results .job-row') ?? [])].map((r) => r.dataset.jobId);

describe('Jobs: New since your last visit', () => {
  it('opening Jobs starts a visit; the chip filters to new listings, cards carry a New tag, Mark all seen clears them', async () => {
    const f = fakeFetch({
      ...base,
      'POST /api/jobs/visit': () => ({ visit: { previous_ms: NOW - 24 * H, current_ms: NOW }, new_since_visit: 2 }),
      'POST /api/jobs/visit/seen': () => ({ visit: { previous_ms: NOW, current_ms: NOW }, new_since_visit: 0 }),
      'POST /api/jobs/search': () => answer(['a', 'b', 'c'], { new_ids: ['b', 'c'] }),
    });
    const el = await stage();
    await until(() => expect(f.calls.some((c) => c.method === 'POST' && c.path === '/api/jobs/visit')).toBe(true));
    expect(el.shadowRoot!.querySelector('hud-index-status')).not.toBeNull();
    await search(el);
    await until(() => expect(rowIds(el)).toEqual(['a', 'b', 'c']));
    const tags = [...el.shadowRoot!.querySelectorAll<HTMLElement>('[data-testid="job-new"]')];
    expect(tags).toHaveLength(2);
    expect(tags[0]!.getAttribute('title')).toBe('New since your last visit');
    const chip = el.shadowRoot!.querySelector<HTMLButtonElement>('[data-testid="jobs-new-only"]')!;
    expect(chip.textContent).toContain('New since your last visit (2)');
    expect(chip.getAttribute('aria-pressed')).toBe('false');
    chip.click();
    await until(() => expect(rowIds(el)).toEqual(['b', 'c']));
    expect(el.shadowRoot!.querySelector('[data-testid="jobs-new-only"]')!.getAttribute('aria-pressed')).toBe('true');
    el.shadowRoot!.querySelector<HTMLButtonElement>('[data-testid="jobs-mark-seen"]')!.click();
    await until(() => expect(f.calls.some((c) => c.path === '/api/jobs/visit/seen')).toBe(true));
    await until(() => expect(rowIds(el)).toEqual(['a', 'b', 'c']));
    expect(el.shadowRoot!.querySelector('[data-testid="jobs-new-only"]')).toBeNull();
    expect(el.shadowRoot!.querySelectorAll('[data-testid="job-new"]')).toHaveLength(0);
  });

  it('an index search says where its listings came from', async () => {
    fakeFetch({ ...base, 'POST /api/jobs/visit': () => ({ visit: { previous_ms: 0, current_ms: NOW }, new_since_visit: 0 }), 'POST /api/jobs/search': () => answer(['a']) });
    const el = await stage();
    await search(el);
    await until(() => expect(el.shadowRoot!.querySelector('[data-testid="jobs-status"]')!.textContent).toContain('1 listing from your job index'));
    expect(el.shadowRoot!.querySelector('[data-testid="jobs-new-only"]')).toBeNull();
  });
});

// ---------------------------------------------------------------- Settings: refresh interval

describe('Settings: the refresh interval', () => {
  it('shows the interval and saves a new one at once, with a busy state and an inline error', async () => {
    let fail = false;
    const f = fakeFetch({
      'GET /api/companies': () => ({ companies: [], counts: { total: 0, enabled: 0, paused: 0, failing: 0, gone: 0 }, categories: [], last_run: null, refresh: null }),
      'GET /api/jobs/index/settings': () => ({ interval_hours: 6, min: 1, max: 48, default: 6 }),
      'PUT /api/jobs/index/settings': (b) => (fail ? { status: 500, body: { error: 'disk full' } } : { ok: true, interval_hours: (b as { interval_hours: number }).interval_hours }),
    });
    await import('../src/stages/settings/hud-settings-companies');
    const el = document.createElement('hud-settings-companies') as HTMLElement & { active: boolean };
    el.active = true;
    document.body.append(el);
    const lq = (sel: string) => el.querySelector<HTMLElement>(sel);
    await until(() => expect(lq('[data-testid="index-interval"]')).not.toBeNull());
    const sel = lq('[data-testid="index-interval"]') as HTMLElement & { value: string };
    await until(() => expect(sel.value).toBe('6'));
    sel.value = '12';
    sel.dispatchEvent(new Event('sl-change', { bubbles: true, composed: true }));
    await until(() => expect(f.calls.some((c) => c.method === 'PUT' && (c.body as { interval_hours: number }).interval_hours === 12)).toBe(true));
    fail = true;
    sel.value = '24';
    sel.dispatchEvent(new Event('sl-change', { bubbles: true, composed: true }));
    await until(() => expect(lq('[data-testid="index-interval-error"]')?.textContent).toContain('disk full'));
  });
});
