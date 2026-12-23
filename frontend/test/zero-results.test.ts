// fix-job-search-visa: when every listing is hidden, Jobs is never a dead end. The panel says how
// many were hidden, lists each filter with its count and what turning it off alone would show, and
// offers "Turn off for this search" (a refilter, no portal), "Show hidden listings" and Edit
// preferences; the long explanation sits behind an info tip. The visa labels say what it does.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/stages/jobs/hud-stage-jobs';
import '../src/stages/settings/tab-preferences';
import '../src/stages/jobs/jobs-filters';
import { allHiddenText, zeroResultRows } from '../src/stages/jobs/filter-model';
import { sandbox } from '../src/tutorials/sandbox';
import { deep, fakeFetch, until } from './fake-fetch';
import { mount, settle } from './helpers';
import type { HudJobsFilters } from '../src/stages/jobs/jobs-filters';
import type { JobPreferences } from '../src/api';

type Jobs = HTMLElement & { updateComplete: Promise<boolean>; [k: string]: unknown };

const job = (id: string) => ({ id, title: `Job ${id}`, company: 'Demo', url: `https://example.test/${id}`, fit: 50 });
const hidden = (id: string, kinds: string[]) => ({ listing: job(id), reasons: kinds.map((k) => ({ filter: k, message: k === 'visa' ? 'says no visa sponsorship' : 'posted 40 days ago; you chose the past month', origin: 'preferences' })) });
const plan = { will_run: false, skipped: 'off', top_n: 20, cached: 0, to_send: 0, timeout_ms: 20000, usage: { used: 0, cap: 20 }, applied: null };
const FILTERED = [hidden('a', ['visa']), hidden('b', ['visa']), hidden('c', ['visa', 'posted'])];
const COUNTS = { visa: 3, posted: 1 };
const answer = (p: Record<string, unknown> = {}) => ({
  search_id: 's1',
  results: [],
  filtered: FILTERED,
  filtered_counts: COUNTS,
  active_filters: [
    { kind: 'posted', origin: 'preferences', hidden: 1 },
    { kind: 'visa', origin: 'preferences', hidden: 3 },
  ],
  dismissed: [],
  feedback: {},
  searched: ['remotive'],
  errors: [],
  waiting: [],
  has_more: false,
  rank_step: plan,
  rerank: { enabled: false, connected: true, top_n: 20 },
  did_you_mean: [
    { kind: 'spelling', label: 'Search for “frontend”', q: 'frontend', shows: null },
    { kind: 'drop_filter', label: 'Clear “Visa sponsorship”', filters_patch: { visa_sponsorship: false }, shows: 2 },
  ],
  ...p,
});
const base = {
  'GET /api/preferences': () => ({ preferences: { work_regions: [], visa_sponsorship: true, posted_within: '30d' }, saved: true }),
  'GET /api/jobs/filter-options': () => ({ regions: [], posted_within: ['any', '30d'], work_modes: [], employment_types: [], sources: [], currencies: ['USD'], levels: [] }),
  'GET /api/jobs/shortlist': () => ({ items: [] }),
  'GET /api/portals': () => ({ portals: [] }),
};

async function stage(): Promise<Jobs> {
  const el = document.createElement('hud-stage-jobs') as unknown as Jobs;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

async function search(el: Jobs, q = 'frontend') {
  const root = el.shadowRoot!;
  const input = root.querySelector<HTMLInputElement>('[data-testid="jobs-query"]')!;
  input.value = q;
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  root.querySelector<HTMLFormElement>('form.bar')!.requestSubmit();
}

const panel = (el: Jobs) => el.shadowRoot!.querySelector<HTMLElement>('[data-testid="jobs-all-hidden"]');
const text = (n: Element | null | undefined) => (n?.textContent ?? '').replace(/\s+/g, ' ').trim();

beforeEach(() => {
  sandbox.delayMs = 0;
});

afterEach(() => {
  sandbox.stop();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('zeroResultRows', () => {
  it('lists each filter by hidden count, with what turning it off alone shows', () => {
    const rows = zeroResultRows(FILTERED, COUNTS);
    expect(rows.map((r) => [r.kind, r.label, r.hidden, r.alone])).toEqual([
      ['visa', 'Visa sponsorship', 3, 2],
      ['posted', 'Posted', 1, 0],
    ]);
    expect(rows[0]!.off).toEqual({ visa_sponsorship: false });
    // A filter only Preferences can change has no quick override.
    expect(zeroResultRows([hidden('x', ['location'])], { location: 1 })[0]!.off).toBeNull();
  });

  it('says how many were hidden', () => {
    expect(allHiddenText(3)).toBe('All 3 listings were hidden by your filters.');
    expect(allHiddenText(1)).toBe('The 1 listing was hidden by your filters.');
  });
});

describe('every listing hidden', () => {
  it('shows the panel: counts per filter, Turn off for this search, Show hidden listings, and an info tip', async () => {
    fakeFetch({ ...base, 'POST /api/jobs/search': () => answer() });
    const el = await stage();
    await search(el);
    await until(() => expect(panel(el)).not.toBeNull());
    const p = panel(el)!;
    expect(text(p)).toContain('All 3 listings were hidden by your filters.');
    expect(p.querySelector('hud-info-tip')).not.toBeNull();
    const visa = p.querySelector<HTMLElement>('[data-testid="jobs-all-hidden-visa"]')!;
    expect(text(visa)).toContain('Visa sponsorship · 3 hidden');
    expect(text(visa)).toContain('2 shown if turned off');
    expect(visa.querySelector('button')?.textContent).toContain('Turn off for this search');
    const posted = p.querySelector<HTMLElement>('[data-testid="jobs-all-hidden-posted"]')!;
    expect(text(posted)).toContain('Posted · 1 hidden');
    expect(text(posted)).not.toContain('shown if turned off');
    // The rows come largest first.
    const order = [...p.querySelectorAll<HTMLElement>('[data-testid^="jobs-all-hidden-"][data-kind]')].map((r) => r.dataset.kind);
    expect(order).toEqual(['visa', 'posted']);
    expect(p.querySelector('[data-testid="jobs-all-hidden-show"]')).not.toBeNull();
    expect(p.querySelector('[data-testid="jobs-all-hidden-edit"]')).not.toBeNull();
    // Did you mean keeps its spelling suggestion; its drop-filter one is the panel's row already.
    const dym = text(p.querySelector('[data-testid="jobs-did-you-mean"]'));
    expect(dym).toContain('frontend');
    expect(dym).not.toContain('Clear “Visa sponsorship”');
  });

  it('Turn off for this search refilters with that filter off and shows the listings', async () => {
    const f = fakeFetch({
      ...base,
      'POST /api/jobs/search': () => answer(),
      'POST /api/jobs/refilter': () => ({ ...answer(), results: [job('a'), job('b')], filtered: [FILTERED[2]], filtered_counts: { posted: 1 }, did_you_mean: [], unjudged_top: 0 }),
    });
    const el = await stage();
    await search(el);
    await until(() => expect(panel(el)).not.toBeNull());
    panel(el)!.querySelector<HTMLButtonElement>('[data-testid="jobs-all-hidden-visa"] button')!.click();
    await until(() => expect(f.calls.some((c) => c.path === '/api/jobs/refilter')).toBe(true));
    const call = f.calls.find((c) => c.path === '/api/jobs/refilter')!;
    expect((call.body as { filters: Record<string, unknown> }).filters.visa_sponsorship).toBe(false);
    expect(f.calls.filter((c) => c.path === '/api/jobs/search').length).toBe(1);
    await until(() => expect(el.shadowRoot!.querySelectorAll('#jobs-results .job-row').length).toBe(2));
    expect(panel(el)).toBeNull();
  });

  it('Show hidden listings opens the hidden list and moves focus to it', async () => {
    fakeFetch({ ...base, 'POST /api/jobs/search': () => answer() });
    const el = await stage();
    await search(el);
    await until(() => expect(panel(el)).not.toBeNull());
    panel(el)!.querySelector<HTMLButtonElement>('[data-testid="jobs-all-hidden-show"]')!.click();
    await until(() => expect(el.shadowRoot!.querySelector<HTMLElement>('[data-testid="jobs-hidden"]')!.hidden).toBe(false));
    await until(() => expect(el.shadowRoot!.activeElement?.closest('[data-testid="jobs-hidden"]')).not.toBeNull());
    expect(text(el.shadowRoot!.querySelector('[data-testid="jobs-hidden"]'))).toContain('says no visa sponsorship');
  });
});

describe('the visa labels', () => {
  it('Preferences: "I need visa sponsorship", a short hint, the rule in an info tip', async () => {
    const prefs = { remote_ok: true, remote_only: false, locations: [], seniority_min: null, seniority_max: null, exclude_title_words: [], exclude_companies: [], salary_floor: null, weights: { skill_coverage: 0.5 }, rerank: { enabled: false, top_n: 20, daily_cap: 20 }, visa_sponsorship: true };
    fakeFetch({ 'GET /api/preferences': () => ({ preferences: prefs, saved: true, defaults: prefs, levels: [], currencies: ['USD'] }) });
    const el = document.createElement('hud-settings-preferences') as HTMLElement & { active: boolean };
    el.active = true;
    document.body.append(el);
    await until(() => expect(deep(el, '[data-testid="prefs-visa"]')).not.toBeNull());
    const sw = deep(el, '[data-testid="prefs-visa"]')!;
    expect(text(sw)).toContain('I need visa sponsorship');
    expect(text(sw.querySelector('[slot="help-text"]'))).toContain('Only for jobs that need you to move.');
    const tip = sw.parentElement!.querySelector('hud-info-tip') ?? sw.querySelector('hud-info-tip');
    expect(tip?.getAttribute('text') ?? '').toMatch(/never hidden/);
  });

  it('the Jobs quick filter uses the same label', async () => {
    const el = await mount<HudJobsFilters>('<hud-jobs-filters></hud-jobs-filters>');
    el.prefs = { visa_sponsorship: true } as unknown as JobPreferences;
    await settle(el);
    expect(text(el.shadowRoot!.querySelector('[data-testid="jobs-filter-visa"]'))).toContain('I need visa sponsorship');
  });
});
