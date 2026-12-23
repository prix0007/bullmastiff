import { afterEach, describe, expect, it } from 'vitest';
import { fakeFetch, until } from '../../../test/fake-fetch';
import { removedTip, toggleLabel } from './jd-view-model';
import type { HudJdView } from './hud-jd-view';
import './hud-jd-view';

const VIEW = {
  text: 'UI Developer\nRequirements\n- React',
  original: 'Trending\nUI Developer\nRequirements\n· React\nShare on:',
  removed: [
    { line: 'Trending', why: 'chrome' },
    { line: 'Share on:', why: 'chrome' },
  ],
  sections: [{ kind: 'requirements', heading: 'Requirements' }],
  meta: { company: 'Northwind Labs' },
};

describe('jd-view model', () => {
  it('lists what was removed, concisely', () => {
    expect(removedTip(VIEW)).toBe('Removed 2 lines: Trending (chrome); Share on: (chrome)');
    expect(removedTip({ removed: [] })).toBe('');
    const many = { removed: Array.from({ length: 15 }, (_, i) => ({ line: `L${i}`, why: 'duplicate' })) };
    expect(removedTip(many)).toMatch(/; \+3 more$/);
    expect(removedTip({ removed: [{ line: 'x'.repeat(80), why: 'chrome' }] })).toContain('…');
  });
  it('names the toggle by what it shows next', () => {
    expect(toggleLabel(false)).toBe('Show original');
    expect(toggleLabel(true)).toBe('Show cleaned');
  });
});

describe('hud-jd-view', () => {
  let el: HudJdView | undefined;
  afterEach(() => {
    el?.remove();
    fakeFetch({});
  });

  it('opens on demand, shows the cleaned JD and toggles to the original', async () => {
    let calls = 0;
    fakeFetch({ 'GET /api/applications/m1/jd': () => (calls++, VIEW) });
    el = document.createElement('hud-jd-view');
    el.appId = 'm1';
    document.body.append(el);
    await el.updateComplete;
    const q = (id: string) => el!.shadowRoot!.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    expect(calls).toBe(0);
    expect(q('jd-text')).toBeNull();
    q('jd-view-toggle')!.click();
    await until(() => expect(q('jd-text')?.textContent).toBe(VIEW.text));
    expect(q('jd-view-toggle')!.getAttribute('aria-expanded')).toBe('true');
    expect(q('jd-state')!.textContent).toBe('Cleaned');
    expect(q('jd-removed')!.getAttribute('text')).toContain('Share on:');
    q('jd-original')!.click();
    await el.updateComplete;
    expect(q('jd-text')!.textContent).toBe(VIEW.original);
    expect(q('jd-original')!.textContent).toBe('Show cleaned');
    expect(q('jd-original')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('has no toggle when nothing was cleaned', async () => {
    fakeFetch({ 'GET /api/applications/m2/jd': () => ({ ...VIEW, original: null, removed: [] }) });
    el = document.createElement('hud-jd-view');
    el.appId = 'm2';
    document.body.append(el);
    await el.updateComplete;
    const q = (id: string) => el!.shadowRoot!.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    q('jd-view-toggle')!.click();
    await until(() => expect(q('jd-text')?.textContent).toBe(VIEW.text));
    expect(q('jd-original')).toBeNull();
    expect(q('jd-removed')).toBeNull();
  });
});
