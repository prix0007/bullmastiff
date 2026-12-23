// desktop-security-hardening 6 / 9.1 (design D5): Settings → Job sources → "Read hard pages", the
// switch that lets the fetch fallback use the separate auto-apply browser. Off by default; a short
// label with an info tip; busy while saving; a failed save reverts and offers Retry.
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../src/stages/settings/hud-settings-hard-pages';
import type { HudSettingsHardPages } from '../src/stages/settings/hud-settings-hard-pages';
import { fakeFetch, until } from './fake-fetch';

async function mount(): Promise<HudSettingsHardPages> {
  const el = document.createElement('hud-settings-hard-pages') as HudSettingsHardPages;
  el.active = true;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

const sw = (el: Element) => el.querySelector<HTMLElement & { checked: boolean; disabled: boolean; click(): void }>('sl-switch[data-testid="hard-pages-switch"]');
const apiCalls = (calls: { method: string; path: string; body: unknown }[]) => calls.filter((c) => c.path.startsWith('/api/'));

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('Read hard pages (D5)', () => {
  it('loads off, with a short label and an info tip about the separate browser', async () => {
    fakeFetch({ 'GET /api/fetch-fallback': () => ({ on: false }) });
    const el = await mount();
    await until(() => expect(sw(el)).toBeTruthy());
    expect(sw(el)!.checked).toBe(false);
    expect(sw(el)!.textContent?.trim()).toBe('Read hard pages');
    const tip = el.querySelector('hud-info-tip')!;
    expect(tip.getAttribute('label')).toBe('About Read hard pages');
    expect(tip.getAttribute('text')).toMatch(/separate auto-apply browser/);
    expect(tip.getAttribute('text')).toMatch(/never your everyday browser/i);
  });

  it('shows a loader before the setting arrives', async () => {
    let release: (v: unknown) => void = () => {};
    fakeFetch({ 'GET /api/fetch-fallback': () => new Promise((r) => (release = r)) });
    const el = await mount();
    expect(el.querySelector('[data-testid="hard-pages-loading"]')).toBeTruthy();
    expect(sw(el)).toBeNull();
    release({ on: true });
    await until(() => expect(sw(el)?.checked).toBe(true));
  });

  it('switching on saves, is busy meanwhile, and announces the result', async () => {
    let release: (v: unknown) => void = () => {};
    const f = fakeFetch({ 'GET /api/fetch-fallback': () => ({ on: false }), 'PUT /api/fetch-fallback': () => new Promise((r) => (release = r)) });
    const el = await mount();
    await until(() => expect(sw(el)).toBeTruthy());
    sw(el)!.click();
    await until(() => expect(sw(el)!.disabled).toBe(true));
    expect(el.querySelector('[data-testid="hard-pages-row"]')!.getAttribute('aria-busy')).toBe('true');
    expect(apiCalls(f.calls).find((c) => c.method === 'PUT')!.body).toEqual({ on: true });
    release({ on: true });
    await until(() => expect(sw(el)!.disabled).toBe(false));
    expect(sw(el)!.checked).toBe(true);
    await until(() => expect(el.querySelector('[data-testid="hard-pages-live"]')!.textContent).toMatch(/Read hard pages is on/));
  });

  it('a failed save reverts the switch and offers Retry', async () => {
    let fail = true;
    fakeFetch({
      'GET /api/fetch-fallback': () => ({ on: false }),
      'PUT /api/fetch-fallback': () => (fail ? { status: 500, body: { error: 'disk full' } } : { on: true }),
    });
    const el = await mount();
    await until(() => expect(sw(el)).toBeTruthy());
    sw(el)!.click();
    await until(() => expect(el.querySelector('[data-testid="hard-pages-error"]')).toBeTruthy());
    expect(sw(el)!.checked).toBe(false);
    fail = false;
    el.querySelector('[data-testid="hard-pages-error"]')!.dispatchEvent(new CustomEvent('hud-retry'));
    await until(() => expect(sw(el)!.checked).toBe(true));
    expect(el.querySelector('[data-testid="hard-pages-error"]')).toBeNull();
  });

  it('a failed load says so with Retry', async () => {
    let fail = true;
    fakeFetch({ 'GET /api/fetch-fallback': () => (fail ? { status: 500, body: { error: 'boom' } } : { on: false }) });
    const el = await mount();
    await until(() => expect(el.querySelector('[data-testid="hard-pages-load-error"]')).toBeTruthy());
    fail = false;
    el.querySelector('[data-testid="hard-pages-load-error"]')!.dispatchEvent(new CustomEvent('hud-retry'));
    await until(() => expect(sw(el)).toBeTruthy());
  });
});
