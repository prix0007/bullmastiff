import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../src/palette/hud-palette';
import type { HudPalette } from '../src/palette/hud-palette';
import { resetRecent } from '../src/palette/palette-model';
import { deep, deepAll, fakeFetch, until } from './fake-fetch';
import { ensureSrStatus, srStatus } from './helpers';

const press = (target: EventTarget, init: KeyboardEventInit) => target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, composed: true, cancelable: true, ...init }));

describe('hud-palette (p4 T4b)', () => {
  let el: HudPalette;
  let field: HTMLInputElement;

  beforeEach(async () => {
    ensureSrStatus();
    fakeFetch({
      'GET /api/applications': () => [{ id: 'novalabs', job: 'Nova Labs Analytics Engineer', status: 'applied', report: { match_pct: 80 } }],
      'GET /api/jobs/shortlist': () => ({ items: [{ id: 'abcdabcdabcdabcd', title: 'Rust Engineer', company: 'Orbit' }] }),
      'GET /api/saved-searches': () => ({ items: [{ id: 's1', query: { q: 'senior rust' }, interval_hours: 24, min_score: 60, enabled: true }], limit: 20 }),
    });
    field = document.createElement('input');
    field.setAttribute('aria-label', 'Some field');
    document.body.append(field);
    el = document.createElement('hud-palette') as HudPalette;
    document.body.append(el);
    await el.updateComplete;
  });

  afterEach(() => {
    el.remove();
    field.remove();
    resetRecent();
  });

  const input = () => deep<HTMLInputElement>(el, '[data-testid="palette-input"]')!;
  const options = () => deepAll(el, '[role="option"]');

  it('has a labelled topbar trigger that names the shortcut', () => {
    const t = deep(el, '[data-testid="palette-open"]')!;
    expect(t.textContent).toMatch(/Search or jump/);
    expect(t.getAttribute('aria-keyshortcuts')).toBe('Meta+K Control+K');
    expect(t.getAttribute('aria-haspopup')).toBe('dialog');
  });

  it('Ctrl+K opens it even while typing in a field; the input is a labelled combobox driving a listbox', async () => {
    field.focus();
    press(field, { key: 'k', ctrlKey: true });
    await until(() => expect(el.open).toBe(true));
    await el.updateComplete;
    const i = input();
    expect(i.getAttribute('role')).toBe('combobox');
    expect(i.getAttribute('aria-expanded')).toBe('true');
    expect(i.getAttribute('aria-autocomplete')).toBe('list');
    const list = deep(el, '[role="listbox"]')!;
    expect(i.getAttribute('aria-controls')).toBe(list.id);
    expect(deep(el, `label[for="${i.id}"]`)?.textContent).toMatch(/Search or jump/);
    expect(options().length).toBeGreaterThan(5);
    // The first option is active and named by aria-activedescendant.
    expect(i.getAttribute('aria-activedescendant')).toBe(options()[0]!.id);
    expect(options()[0]!.getAttribute('aria-selected')).toBe('true');
  });

  it('typing filters with the fuzzy match, announces the count, and the arrows move the active option (wrapping)', async () => {
    el.show();
    await el.updateComplete;
    const i = input();
    i.value = 'inbo';
    i.dispatchEvent(new Event('input'));
    await el.updateComplete;
    const titles = options().map((o) => o.querySelector('.title')?.textContent?.trim());
    expect(titles[0]).toBe('Inbox');
    expect(titles.at(-1)).toBe("Search jobs for 'inbo'");
    await until(() => expect(srStatus()).toMatch(/^\d+ results?$/));
    const n = options().length;
    press(i, { key: 'ArrowUp' });
    await el.updateComplete;
    expect(i.getAttribute('aria-activedescendant')).toBe(options()[n - 1]!.id);
    press(i, { key: 'Home' });
    await el.updateComplete;
    expect(i.getAttribute('aria-activedescendant')).toBe(options()[0]!.id);
  });

  it('loads resumes, jobs and saved searches into their groups', async () => {
    el.show();
    await until(() => expect(options().some((o) => o.textContent?.includes('Nova Labs Analytics Engineer'))).toBe(true));
    const groups = deepAll(el, '[role="group"]').map((g) => g.getAttribute('aria-label'));
    expect(groups).toEqual(expect.arrayContaining(['Go to', 'Actions', 'Resumes', 'Jobs', 'Saved searches', 'Settings']));
    expect(options().some((o) => o.textContent?.includes('Rust Engineer'))).toBe(true);
    expect(options().some((o) => o.textContent?.includes('senior rust'))).toBe(true);
  });

  it('Escape closes it and returns focus to where it was', async () => {
    field.focus();
    press(field, { key: 'k', metaKey: true });
    await until(() => expect(el.open).toBe(true));
    press(input(), { key: 'Escape' });
    await until(() => expect(el.open).toBe(false));
    expect(document.activeElement).toBe(field);
  });

  it('Enter runs the active item: "Go to Inbox" changes the hash, closes, and is remembered as recent', async () => {
    location.hash = '#resumes';
    el.show();
    await el.updateComplete;
    const i = input();
    i.value = 'inbox';
    i.dispatchEvent(new Event('input'));
    await el.updateComplete;
    press(i, { key: 'Enter' });
    await until(() => expect(location.hash).toBe('#inbox'));
    expect(el.open).toBe(false);
    el.show();
    await el.updateComplete;
    expect(options()[0]!.querySelector('.title')?.textContent?.trim()).toBe('Inbox');
    expect(options()[0]!.textContent).toMatch(/Recent/);
  });

  it('the active option stays the same item when results arrive late (End then Enter still runs "Search jobs for")', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    fakeFetch({
      'GET /api/applications': async () => (await gate, [{ id: 'rb', job: 'Rust Backend Engineer', status: 'applied', report: { match_pct: 70 } }]),
      'GET /api/jobs/shortlist': async () => (await gate, { items: [{ id: 'abcdabcdabcdabce', title: 'Rust Platform Lead', company: 'Orbit' }] }),
      'GET /api/saved-searches': async () => (await gate, { items: [{ id: 's1', query: { q: 'senior rust' }, interval_hours: 24, min_score: 60, enabled: true }], limit: 20 }),
    });
    el.show();
    await el.updateComplete;
    const i = input();
    i.value = 'rust';
    i.dispatchEvent(new Event('input'));
    await el.updateComplete;
    press(i, { key: 'End' });
    await el.updateComplete;
    const activeTitle = () => deep(el, `#${i.getAttribute('aria-activedescendant')}`)?.querySelector('.title')?.textContent?.trim();
    expect(activeTitle()).toBe("Search jobs for 'rust'");
    release();
    await until(() => expect(options().some((o) => o.textContent?.includes('Rust Platform Lead'))).toBe(true));
    await el.updateComplete;
    expect(activeTitle()).toBe("Search jobs for 'rust'");
  });
});
