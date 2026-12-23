// missions-filter: the filter bar, the empty state, the hidden note, the funnel's quick filters,
// Rebuild all's label, the window of 50 and keyboard moves, on the Resumes stage. Fictional data.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../src/stages/resumes/hud-stage-resumes';
import type { AppStatus, Application } from '../src/api';
import { fakeFetch, until } from './fake-fetch';

type Stage = HTMLElement & { updateComplete: Promise<boolean> };
const DAY = 86_400_000;
const NOW = Date.now();

function app(id: string, status: AppStatus, i: number, company = `Company ${id}`): Application {
  return {
    id,
    job: `Role ${id}`,
    slug: id,
    status,
    notes: '',
    created_ms: NOW - i * DAY,
    updated_ms: NOW - i * DAY,
    builds: 1,
    downloads: 0,
    last_download_ms: null,
    jd_file: '',
    pdf: `output/${id}.pdf`,
    tex: '',
    report: { match_pct: 60, matched: [], cut: [], gaps: [], document: [], source: { url: '', strategy: 'test', title: `Role ${id}`, company, quality: 1, checks: [] } } as unknown as Application['report'],
    events: [],
  };
}

const SEVEN: Application[] = [
  app('m1', 'generated', 1, 'Acme Widgets'),
  app('m2', 'applied', 2, 'Globex'),
  app('m3', 'interview', 3, 'Initech'),
  app('m4', 'offer', 4, 'Zenith Labs'),
  app('m5', 'rejected', 5, 'Hooli'),
  app('m6', 'archived', 6, 'Umbrella'),
  app('m7', 'applied', 7, 'Acme Widgets'),
];

const byStatus = (apps: Application[]) => apps.reduce<Record<string, number>>((m, a) => ((m[a.status] = (m[a.status] ?? 0) + 1), m), {});

function mount(apps: Application[], stale: string[] = []): Stage {
  fakeFetch({
    'GET /api/applications': () => apps,
    'GET /api/stats': () => ({ total: apps.length, by_status: byStatus(apps), avg_match: 60, downloads: 0, top_gaps: [] }),
    'GET /api/applications/build-state': () => ({ items: Object.fromEntries(apps.map((a) => [a.id, { stale: stale.includes(a.id), reason: 'profile', custom: false, label: '' }])), stale: stale.length }),
    'GET /api/runs': () => [],
    'GET /api/account': () => ({ name: 'Sam Example', email: '', tour_done: true }),
    'GET /api/apply/missions': () => ({ missions: [] }),
    'GET /api/apply/current': () => ({ session: null }),
  });
  const el = document.createElement('hud-stage-resumes') as Stage;
  document.body.append(el);
  return el;
}

const $ = <T extends Element = HTMLElement>(el: Stage, sel: string) => el.shadowRoot!.querySelector<T>(sel);
const $$ = (el: Stage, sel: string) => [...el.shadowRoot!.querySelectorAll<HTMLElement>(sel)];
const cards = (el: Stage) => $$(el, '[data-testid="mission-log"] [data-app-id]').map((c) => c.dataset.appId);
const ready = (el: Stage, n: number) => until(() => expect(cards(el)).toHaveLength(n), 10_000);

beforeEach(() => {
  try {
    localStorage.clear();
  } catch {
    // ignored
  }
  history.replaceState(null, '', '#resumes');
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('the filter bar', () => {
  it('hides archived by default and shows each stage with its count', async () => {
    const el = mount(SEVEN);
    await ready(el, 6);
    expect(cards(el)).not.toContain('m6');
    const bar = $(el, '[data-testid="missions-filter"]')!;
    expect(bar).not.toBeNull();
    const toggles = $$(el, '[data-testid="missions-stage"]');
    expect(toggles.map((t) => t.dataset.stage)).toEqual(['all', 'generated', 'applied', 'interview', 'offer', 'rejected']);
    expect(toggles.map((t) => t.textContent!.replace(/\s+/g, ' ').trim())).toEqual(['All 6', 'Generated 1', 'Applied 2', 'Interview 1', 'Offer 1', 'Rejected 1']);
    expect(toggles[0]!.getAttribute('aria-pressed')).toBe('true');
    expect($(el, '[data-testid="missions-archived"]')!.textContent).toMatch(/Show archived \(1\)/);
  });

  it('a stage toggle filters, shows a chip, and writes the hash and storage', async () => {
    const el = mount(SEVEN);
    await ready(el, 6);
    $<HTMLButtonElement>(el, '[data-testid="missions-stage"][data-stage="interview"]')!.click();
    await ready(el, 1);
    expect(cards(el)).toEqual(['m3']);
    const chips = $$(el, '[data-testid="missions-chip"]');
    expect(chips.map((c) => c.textContent!.trim())).toEqual(['Stage: Interview']);
    expect(location.hash).toBe('#resumes?stage=interview');
    expect(localStorage.getItem('bullmastiff.missions.filter')).toContain('interview');
    chips[0]!.click();
    await ready(el, 6);
    expect(location.hash).toBe('#resumes');
  });

  it('reads the filter from the hash first', async () => {
    history.replaceState(null, '', '#resumes?stage=applied&sort=oldest');
    const el = mount(SEVEN);
    await ready(el, 2);
    expect(cards(el)).toEqual(['m7', 'm2']);
  });

  it('search is debounced; nothing matching shows the empty state with Clear filters', async () => {
    const el = mount(SEVEN);
    await ready(el, 6);
    const input = $<HTMLInputElement>(el, '[data-testid="missions-search"]')!;
    input.value = 'acme';
    input.dispatchEvent(new Event('input'));
    await ready(el, 2);
    input.value = 'no such company';
    input.dispatchEvent(new Event('input'));
    await until(() => expect($(el, '[data-testid="missions-empty"]')).not.toBeNull(), 2000);
    expect($(el, '[data-testid="missions-empty"]')!.textContent).toMatch(/No missions match these filters/);
    $<HTMLButtonElement>(el, '[data-testid="missions-empty"] button')!.click();
    await ready(el, 6);
  });

  it('the open mission stays open when filtered out, with a note', async () => {
    const el = mount(SEVEN);
    await ready(el, 6);
    $<HTMLButtonElement>(el, '[data-app-id="m1"] [data-testid="open-btn"]')!.click();
    await until(() => expect($(el, '[data-testid="detail-title"]')?.textContent).toMatch(/Role m1/));
    $<HTMLButtonElement>(el, '[data-testid="missions-stage"][data-stage="offer"]')!.click();
    await ready(el, 1);
    expect($(el, '[data-testid="detail-title"]')?.textContent).toMatch(/Role m1/);
    expect($(el, '[data-testid="missions-hidden-note"]')?.textContent).toMatch(/hidden by filters/i);
  });

  it('a funnel row is a quick filter', async () => {
    const el = mount(SEVEN);
    await ready(el, 6);
    await until(() => expect($(el, '[data-testid="funnel-row"][data-stage="offer"]')).not.toBeNull());
    $<HTMLButtonElement>(el, '[data-testid="funnel-row"][data-stage="offer"]')!.click();
    await ready(el, 1);
    expect(cards(el)).toEqual(['m4']);
  });

  it('Rebuild all stale stays global and says how many are hidden', async () => {
    const el = mount(SEVEN, ['m1', 'm3', 'm4']);
    await ready(el, 6);
    await until(() => expect($(el, '[data-testid="rebuild-all-stale"]')?.textContent).toMatch(/Rebuild all stale \(3\)/));
    $<HTMLButtonElement>(el, '[data-testid="missions-stage"][data-stage="offer"]')!.click();
    await ready(el, 1);
    expect($(el, '[data-testid="rebuild-all-stale"]')!.textContent!.replace(/\s+/g, ' ')).toMatch(/Rebuild all stale \(3 · 2 hidden\)/);
  });
});

// 120 cards with their Shoelace parts are slow in happy-dom when the whole suite runs at once.
describe('a long list', { timeout: 30_000 }, () => {
  const MANY = Array.from({ length: 120 }, (_, i) => app(`m${String(i + 1).padStart(3, '0')}`, 'applied', i + 1));

  it('renders 50 at first, with Show 50 more, and a list role with the filtered size', async () => {
    const el = mount(MANY);
    await ready(el, 50);
    const list = $(el, '[data-testid="mission-log"]')!;
    expect(list.getAttribute('role')).toBe('list');
    const first = $(el, '[data-app-id="m001"]')!;
    expect(first.getAttribute('aria-setsize')).toBe('120');
    expect(first.getAttribute('aria-posinset')).toBe('1');
    expect($(el, '[data-testid="missions-status"]')!.textContent).toMatch(/120 missions/);
    $<HTMLButtonElement>(el, '[data-testid="missions-more"]')!.click();
    await ready(el, 100);
  });

  it('arrow keys move focus through the cards, growing the window at its end', async () => {
    const el = mount(MANY);
    await ready(el, 50);
    const open = (id: string) => $<HTMLButtonElement>(el, `[data-app-id="${id}"] [data-testid="open-btn"]`)!;
    open('m001').focus();
    open('m001').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, composed: true }));
    await until(() => expect(el.shadowRoot!.activeElement).toBe(open('m002')), 5000);
    open('m002').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, composed: true }));
    await until(() => expect(el.shadowRoot!.activeElement?.closest('[data-app-id]')?.getAttribute('data-app-id')).toBe('m120'), 8000);
    expect(cards(el)).toHaveLength(120);
    open('m120').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, composed: true }));
    await until(() => expect(el.shadowRoot!.activeElement).toBe(open('m119')), 5000);
  });

  it('a filter change goes back to the first 50', async () => {
    const el = mount(MANY);
    await ready(el, 50);
    $<HTMLButtonElement>(el, '[data-testid="missions-more"]')!.click();
    await ready(el, 100);
    $<HTMLButtonElement>(el, '[data-testid="missions-stage"][data-stage="applied"]')!.click();
    await ready(el, 50);
  });
});
