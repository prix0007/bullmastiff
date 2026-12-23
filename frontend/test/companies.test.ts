// job-index phase A (tasks 1.9, 1.10): Settings → Job sources → Companies. The model (grouping,
// filters, status lines, progress) and the component: grouped list, search, category and status
// filters, a switch with busy state and an inline error with Retry, Remove (a danger button) with
// Undo on the toast, Add company with a confirm card (nothing saved before Add), a name not found,
// Refresh companies with progress and Cancel, loading, error and empty states, labels and focus.
import { afterEach, describe, expect, it } from 'vitest';
import '../src/stages/settings/hud-settings-companies';
import {
  categoryLabel,
  companyMatches,
  confirmText,
  groupCompanies,
  lastRunText,
  progressText,
  statusLine,
  type CompanyItem,
} from '../src/stages/settings/companies-model';
import { toasts } from '../src/lib/toast';
import { fakeFetch, until, type Call } from './fake-fetch';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const H = 3_600_000;

function item(over: Partial<CompanyItem>): CompanyItem {
  return {
    id: 1,
    name: 'Nimbus Demo',
    ats: 'greenhouse',
    ats_label: 'Greenhouse',
    slug: 'nimbusdemo',
    category: 'india-product',
    region: 'Bengaluru HQ',
    origin: 'seed',
    enabled: true,
    watched: false,
    status: 'enabled',
    board_url: 'https://job-boards.greenhouse.io/nimbusdemo',
    open_count: 0,
    last_fetch: null,
    failures: 0,
    retry_at_ms: null,
    ...over,
  };
}

const NIMBUS = item({});
const ORBIT = item({ id: 2, name: 'Orbit Demo', ats: 'lever', ats_label: 'Lever', slug: 'orbitdemo', category: 'devtools', region: 'remote', open_count: 3, last_fetch: { at_ms: NOW - 2 * H, status: '200', error: null, ok_ms: NOW - 2 * H } });
const GONE = item({ id: 3, name: 'Gone Demo', ats: 'lever', ats_label: 'Lever', slug: 'gonedemo', category: 'devtools', status: 'failing', failures: 1, retry_at_ms: NOW + 6 * H, last_fetch: { at_ms: NOW - H, status: 'error', error: 'HTTP 404', ok_ms: null } });

function listOf(items: CompanyItem[]) {
  return {
    companies: items,
    counts: { total: items.length, enabled: items.filter((c) => c.enabled).length, paused: items.filter((c) => !c.enabled).length, failing: items.filter((c) => c.status === 'failing').length, gone: 0 },
    categories: ['india-product', 'devtools'],
    last_run: null,
    refresh: null,
  };
}

describe('companies model', () => {
  it('labels categories, filters by text, category and status, and groups in category order', () => {
    expect(categoryLabel('india-product')).toBe('India product');
    expect(categoryLabel('global-india-office')).toBe('Global, India office');
    expect(categoryLabel('other')).toBe('Added by you');
    expect(companyMatches(ORBIT, 'orbit', '', '')).toBe(true);
    expect(companyMatches(ORBIT, 'lever remote', '', '')).toBe(true);
    expect(companyMatches(ORBIT, 'nimbus', '', '')).toBe(false);
    expect(companyMatches(ORBIT, '', 'india-product', '')).toBe(false);
    expect(companyMatches(GONE, '', '', 'failing')).toBe(true);
    expect(companyMatches(NIMBUS, '', '', 'failing')).toBe(false);
    expect(companyMatches(item({ enabled: false, status: 'paused' }), '', '', 'paused')).toBe(true);
    const groups = groupCompanies([ORBIT, NIMBUS, GONE], ['india-product', 'devtools']);
    expect(groups.map(([c, xs]) => [c, xs.map((x) => x.slug)])).toEqual([
      ['india-product', ['nimbusdemo']],
      ['devtools', ['gonedemo', 'orbitdemo']],
    ]);
  });

  it('says each board’s state in a short line', () => {
    expect(statusLine(NIMBUS, NOW)).toEqual({ text: 'Not fetched yet', tone: 'none' });
    expect(statusLine(ORBIT, NOW)).toEqual({ text: '3 open roles · fetched 2 h ago', tone: 'ok' });
    expect(statusLine(item({ open_count: 1, last_fetch: { at_ms: NOW - 60_000, status: '304', error: null, ok_ms: NOW - 60_000 } }), NOW).text).toBe('1 open role · unchanged 1 min ago');
    const failing = statusLine(GONE, NOW);
    expect(failing.tone).toBe('fail');
    expect(failing.text).toBe('Failing: HTTP 404 · next try in 6 h');
    expect(statusLine(item({ status: 'gone', last_fetch: { at_ms: NOW, status: 'gone', error: 'HTTP 404', ok_ms: null } }), NOW).text).toBe('Gone: the board no longer answers');
    expect(statusLine(item({ status: 'suspect', open_count: 40, last_fetch: { at_ms: NOW, status: 'suspect', error: null, ok_ms: NOW } }), NOW).text).toBe('40 open roles · held back: most roles vanished at once');
    expect(statusLine(item({ enabled: false, status: 'paused' }), NOW)).toEqual({ text: 'Paused', tone: 'none' });
    const long = statusLine(item({ status: 'failing', last_fetch: { at_ms: NOW, status: 'error', error: 'x'.repeat(200), ok_ms: null } }), NOW);
    expect(long.text.length).toBeLessThanOrEqual(90);
    expect(long.full).toContain('x'.repeat(200));
  });

  it('progress, last refresh and the confirm line', () => {
    expect(progressText({ total: 237, done: 12, started_ms: NOW - 42_000, new: 3, closed: 0, errors: 0 }, NOW)).toBe('12 of 237 boards · 0:42');
    expect(lastRunText(null, NOW)).toBe('Never refreshed');
    expect(lastRunText({ status: 'partial', finished_ms: NOW - 2 * 60_000, new_count: 120, closed_count: 3, errors: { a: 'x', b: 'y' }, boards: 230, started_ms: NOW - 5 * 60_000 }, NOW)).toBe('Refreshed 2 min ago: 120 new, 3 closed, 2 failed');
    expect(lastRunText({ status: 'cancelled', finished_ms: NOW - 1_000, new_count: 4, closed_count: 0, errors: {}, boards: 2, started_ms: NOW - 5_000 }, NOW)).toBe('Cancelled just now: 4 new');
    expect(confirmText({ name: 'Lumen Demo', ats_label: 'Ashby', open_roles: 2 })).toBe('Lumen Demo on Ashby · 2 open roles');
    expect(confirmText({ name: 'Lumen Demo', ats_label: 'Ashby', open_roles: null })).toBe('Lumen Demo on Ashby');
  });
});

type El = HTMLElement & { active: boolean; updateComplete: Promise<boolean> };

function mount(): El {
  const el = document.createElement('hud-settings-companies') as El;
  el.active = true;
  document.body.append(el);
  return el;
}

const q = <T extends Element = HTMLElement>(el: Element, sel: string) => el.querySelector<T>(sel);
const rows = (el: Element) => [...el.querySelectorAll<HTMLElement>('[data-testid="company-row"]')];
const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');

function type(el: Element, value: string): void {
  const input = q<HTMLInputElement>(el, '#company-add')!;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

afterEach(() => {
  document.body.innerHTML = '';
  for (const t of toasts.list()) toasts.dismiss(t.id);
});

describe('hud-settings-companies', () => {
  it('shows loading, then the grouped list with counts, the short hint and its info tip', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    fakeFetch({ 'GET /api/companies': async () => (await gate, listOf([NIMBUS, ORBIT, GONE])) });
    const el = mount();
    await until(() => expect(q(el, 'hud-state[kind="loading"]')).not.toBeNull());
    release();
    await until(() => expect(rows(el)).toHaveLength(3));
    expect(q(el, '[data-testid="companies-count"]')!.textContent!.trim()).toBe('3 of 3 on');
    const heads = [...el.querySelectorAll('[data-testid="company-group"] h3')].map((h) => h.textContent!.replace(/\s+/g, ' ').trim());
    expect(heads[0]).toMatch(/^India product/);
    expect(heads[1]).toMatch(/^Developer tools/);
    expect(q(el, '[data-testid="companies-panel"] hud-info-tip')).not.toBeNull();
    const hint = q(el, '[data-testid="companies-hint"]')!.childNodes[0]!.textContent!.trim();
    expect(hint.length).toBeLessThanOrEqual(90);
    // Each row: the name on its switch, ATS chip, region, status line, board link, Remove (danger).
    const orbit = rows(el).find((r) => r.dataset.slug === 'orbitdemo')!;
    expect(q(orbit, 'sl-switch[data-testid="company-switch"]')!.textContent).toContain('Orbit Demo');
    expect(orbit.textContent).toContain('Lever');
    expect(orbit.textContent).toContain('3 open roles');
    const remove = q<HTMLButtonElement>(orbit, '[data-testid="company-remove"]')!;
    expect(remove.classList.contains('danger')).toBe(true);
    expect(remove.getAttribute('aria-label')).toBe('Remove Orbit Demo');
    const failing = rows(el).find((r) => r.dataset.slug === 'gonedemo')!;
    expect(q(failing, '[data-testid="company-retry"]')).not.toBeNull();
  });

  it('a load error offers Retry; an empty list offers the starter list back', async () => {
    let fail = true;
    const f = fakeFetch({
      'GET /api/companies': () => (fail ? { status: 500, body: { error: 'database is locked' } } : listOf([])),
      'POST /api/companies/restore-seed': () => ({ ok: true, restored: 2 }),
    });
    const el = mount();
    await until(() => expect(q(el, '[data-testid="companies-load-error"]')).not.toBeNull());
    fail = false;
    q(el, '[data-testid="companies-load-error"]')!.dispatchEvent(new CustomEvent('hud-retry'));
    await until(() => expect(q(el, '[data-testid="companies-empty"]')).not.toBeNull());
    expect(q(el, '[data-testid="companies-empty"]')!.textContent).toContain('No companies yet');
    q<HTMLButtonElement>(el, '[data-testid="companies-restore-seed"]')!.click();
    await until(() => expect(writes(f.calls).map((c) => c.path)).toContain('/api/companies/restore-seed'));
  });

  it('search, category and status filters narrow the list', async () => {
    fakeFetch({ 'GET /api/companies': () => listOf([NIMBUS, ORBIT, GONE]) });
    const el = mount();
    await until(() => expect(rows(el)).toHaveLength(3));
    const search = q<HTMLInputElement>(el, '#companies-search')!;
    expect(q(el, 'label[for="companies-search"]')!.textContent).toBe('Find a company');
    search.value = 'orbit';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await until(() => expect(rows(el)).toHaveLength(1));
    search.value = '';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await until(() => expect(rows(el)).toHaveLength(3));
    const status = q<HTMLElement & { value: string }>(el, '[data-testid="companies-status"]')!;
    status.value = 'failing';
    status.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
    await until(() => expect(rows(el).map((r) => r.dataset.slug)).toEqual(['gonedemo']));
  });

  it('the switch pauses with a busy state; a failed save shows an inline error with Retry', async () => {
    let fail = true;
    const f = fakeFetch({
      'GET /api/companies': () => listOf([NIMBUS, ORBIT]),
      'PATCH /api/companies/2': () => (fail ? { status: 500, body: { error: 'disk full' } } : { ok: true, company: { ...ORBIT, enabled: false, status: 'paused' } }),
    });
    const el = mount();
    await until(() => expect(rows(el)).toHaveLength(2));
    const sw = q<HTMLElement & { checked: boolean }>(rows(el)[1]!, '[data-testid="company-switch"]')!;
    sw.checked = false;
    sw.dispatchEvent(new CustomEvent('sl-change', { bubbles: true }));
    await until(() => expect(q(el, '[data-testid="company-error"]')).not.toBeNull());
    expect(q(el, '[data-testid="company-error"]')!.getAttribute('message')).toContain('disk full');
    fail = false;
    q(el, '[data-testid="company-error"]')!.dispatchEvent(new CustomEvent('hud-retry'));
    await until(() => expect(rows(el)[1]!.textContent).toContain('Paused'));
    expect(f.calls.filter((c) => c.method === 'PATCH')).toHaveLength(2);
    expect(f.calls.at(-1)!.body).toEqual({ enabled: false });
  });

  it('Remove takes the row out and the toast’s Undo brings it back', async () => {
    let gone = false;
    const f = fakeFetch({
      'GET /api/companies': () => listOf(gone ? [NIMBUS] : [NIMBUS, ORBIT]),
      'DELETE /api/companies/2': () => ((gone = true), { ok: true, undo: { id: 2, watched: true } }),
      'POST /api/companies/2/restore': () => ((gone = false), { ok: true, company: ORBIT }),
    });
    const el = mount();
    await until(() => expect(rows(el)).toHaveLength(2));
    q<HTMLButtonElement>(rows(el)[1]!, '[data-testid="company-remove"]')!.click();
    await until(() => expect(rows(el)).toHaveLength(1));
    const toast = toasts.list().find((t) => t.action?.label === 'Undo');
    expect(toast?.message).toBe('Removed Orbit Demo');
    toast!.action!.run();
    await until(() => expect(rows(el)).toHaveLength(2));
    expect(f.calls.find((c) => c.path === '/api/companies/2/restore')!.body).toEqual({ id: 2, watched: true });
  });

  it('Add company: Find shows a confirm card, nothing is saved before Add, then the row is there', async () => {
    let added = false;
    const LUMEN = item({ id: 9, name: 'Lumen Demo', ats: 'ashby', ats_label: 'Ashby', slug: 'lumendemo', category: 'other', origin: 'user' });
    const f = fakeFetch({
      'GET /api/companies': () => listOf(added ? [NIMBUS, LUMEN] : [NIMBUS]),
      'POST /api/companies/resolve': () => ({ candidate: { ats: 'ashby', ats_label: 'Ashby', slug: 'lumendemo', name: 'Lumen Demo', open_roles: 2, board_url: 'https://jobs.ashbyhq.com/lumendemo', found_by: 'link' }, already: null }),
      'POST /api/companies': () => ((added = true), { ok: true, company: LUMEN }),
    });
    const el = mount();
    await until(() => expect(rows(el)).toHaveLength(1));
    expect(q(el, 'label[for="company-add"]')!.textContent).toBe('Add a company');
    type(el, 'https://jobs.ashbyhq.com/lumendemo');
    q<HTMLFormElement>(el, '[data-testid="company-add-form"]')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await until(() => expect(q(el, '[data-testid="company-confirm"]')).not.toBeNull());
    expect(q(el, '[data-testid="company-confirm"]')!.textContent).toContain('Lumen Demo on Ashby · 2 open roles');
    expect(f.calls.find((c) => c.path === '/api/companies/resolve')!.body).toEqual({ input: 'https://jobs.ashbyhq.com/lumendemo' });
    expect(f.calls.some((c) => c.method === 'POST' && c.path === '/api/companies')).toBe(false);
    const add = q<HTMLButtonElement>(el, '[data-testid="company-confirm-add"]')!;
    expect(add.classList.contains('primary')).toBe(true);
    add.click();
    await until(() => expect(rows(el)).toHaveLength(2));
    expect(f.calls.find((c) => c.method === 'POST' && c.path === '/api/companies')!.body).toEqual({ ats: 'ashby', slug: 'lumendemo', name: 'Lumen Demo' });
    expect(q(el, '[data-testid="company-confirm"]')).toBeNull();
    expect(q<HTMLInputElement>(el, '#company-add')!.value).toBe('');
  });

  it('a name not found says what to do, marks the field invalid and keeps focus there', async () => {
    fakeFetch({
      'GET /api/companies': () => listOf([NIMBUS]),
      'POST /api/companies/resolve': () => ({ status: 404, body: { error: 'No public job board found for “Nobody Co”. Paste its careers link instead.', field: 'input' } }),
    });
    const el = mount();
    await until(() => expect(rows(el)).toHaveLength(1));
    type(el, 'Nobody Co');
    q<HTMLButtonElement>(el, '[data-testid="company-find"]')!.click();
    await until(() => expect(q(el, '[data-testid="company-add-error"]')).not.toBeNull());
    expect(q(el, '[data-testid="company-add-error"]')!.textContent).toContain('careers link');
    const input = q<HTMLInputElement>(el, '#company-add')!;
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toContain('company-add-error');
  });

  it('Find is busy while it looks; an empty field is not sent', async () => {
    let release: (v: unknown) => void = () => {};
    const f = fakeFetch({ 'GET /api/companies': () => listOf([NIMBUS]), 'POST /api/companies/resolve': () => new Promise((r) => (release = r)) });
    const el = mount();
    await until(() => expect(rows(el)).toHaveLength(1));
    q<HTMLButtonElement>(el, '[data-testid="company-find"]')!.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(f.calls.some((c) => c.path === '/api/companies/resolve')).toBe(false);
    expect(q(el, '[data-testid="company-add-error"]')!.textContent).toContain('Type a company');
    type(el, 'Lumen Demo');
    q<HTMLButtonElement>(el, '[data-testid="company-find"]')!.click();
    await until(() => expect(q(el, '[data-testid="company-find"]')!.getAttribute('aria-busy')).toBe('true'));
    expect(q(el, '[data-testid="company-find"]')!.textContent).toContain('Looking');
    release({ candidate: { ats: 'ashby', ats_label: 'Ashby', slug: 'lumendemo', name: 'Lumen Demo', open_roles: 2, board_url: '', found_by: 'search' }, already: null });
    await until(() => expect(q(el, '[data-testid="company-confirm"]')).not.toBeNull());
  });

  it('a board already in the list says so instead of offering Add', async () => {
    fakeFetch({
      'GET /api/companies': () => listOf([NIMBUS]),
      'POST /api/companies/resolve': () => ({ candidate: { ats: 'greenhouse', ats_label: 'Greenhouse', slug: 'nimbusdemo', name: 'Nimbus Demo', open_roles: 4, board_url: '', found_by: 'starter list' }, already: { id: 1, removed: false, name: 'Nimbus Demo' } }),
    });
    const el = mount();
    await until(() => expect(rows(el)).toHaveLength(1));
    type(el, 'Nimbus Demo');
    q<HTMLButtonElement>(el, '[data-testid="company-find"]')!.click();
    await until(() => expect(q(el, '[data-testid="company-confirm"]')).not.toBeNull());
    expect(q(el, '[data-testid="company-confirm"]')!.textContent).toContain('already in your list');
    expect(q(el, '[data-testid="company-confirm-add"]')).toBeNull();
  });

  it('Refresh companies shows progress with Cancel, then the last refresh and reloads the list', async () => {
    let running = true;
    const f = fakeFetch({
      'GET /api/companies': () => listOf([NIMBUS, ORBIT]),
      'POST /api/jobs/index/refresh': () => ({ status: 202, body: { running: true, joined: false, progress: { total: 2, done: 0, started_ms: Date.now(), new: 0, closed: 0, errors: 0 } } }),
      'GET /api/jobs/index/status': () =>
        running
          ? { running: true, cancelling: false, progress: { total: 2, done: 1, started_ms: Date.now() - 3_000, new: 4, closed: 0, errors: 0 }, last_run: null }
          : { running: false, cancelling: false, progress: null, last_run: { status: 'ok', finished_ms: Date.now(), started_ms: Date.now() - 4_000, new_count: 7, closed_count: 0, errors: {}, boards: 2 } },
      'POST /api/jobs/index/cancel': () => ({ ok: true, cancelling: true }),
    });
    const el = mount();
    await until(() => expect(rows(el)).toHaveLength(2));
    q<HTMLButtonElement>(el, '[data-testid="companies-refresh"]')!.click();
    await until(() => expect(q(el, '[data-testid="companies-progress"]')?.textContent).toContain('1 of 2 boards'), 3_000);
    expect(q(el, '[data-testid="companies-progress"]')!.getAttribute('role')).toBe('status');
    expect(q<HTMLButtonElement>(el, '[data-testid="companies-refresh"]')!.disabled).toBe(true);
    q<HTMLButtonElement>(el, '[data-testid="companies-cancel"]')!.click();
    await until(() => expect(f.calls.some((c) => c.path === '/api/jobs/index/cancel')).toBe(true));
    running = false;
    await until(() => expect(q(el, '[data-testid="companies-last-run"]')?.textContent).toContain('7 new'), 4_000);
    expect(q(el, '[data-testid="companies-progress"]')).toBeNull();
    expect(f.calls.filter((c) => c.method === 'GET' && c.path === '/api/companies').length).toBeGreaterThanOrEqual(2);
  });

  it('Retry says it is checking the board, and a failure names the board, not a save', async () => {
    let release: (v: unknown) => void = () => {};
    fakeFetch({ 'GET /api/companies': () => listOf([GONE]), 'POST /api/companies/3/retry': () => new Promise((r) => (release = r)) });
    const el = mount();
    await until(() => expect(rows(el)).toHaveLength(1));
    q<HTMLButtonElement>(el, '[data-testid="company-retry"]')!.click();
    await until(() => expect(rows(el)[0]!.textContent).toContain('Checking the board…'));
    release({ status: 502, body: { error: 'HTTP 404' } });
    await until(() => expect(q(el, '[data-testid="company-error"]')?.getAttribute('heading')).toBe("The board didn't answer"));
  });
});
