// desktop-first-run D6: Settings → Preferences → "Auto-apply browser". The detected browsers in a
// fieldset with a legend, a loader first, the choice saved on change (busy, error shown), Check
// again, Test: open a window as the one primary, another browser by path, and the profile reset
// asked twice. The chosen name feeds browserName().
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApplyBrowserDoc } from '../src/api';
import { applyBrowser, browserName } from '../src/lib/browser-name';
import '../src/stages/settings/hud-settings-apply-browser';
import type { HudSettingsApplyBrowser } from '../src/stages/settings/hud-settings-apply-browser';
import { fakeFetch, until } from './fake-fetch';

const BRAVE = { id: 'brave', name: 'Brave', path: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', version: '1.62.153' };
const EDGE = { id: 'edge', name: 'Edge', path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', version: '120.0' };
const doc = (sel: typeof BRAVE | null, found = [BRAVE, EDGE]): ApplyBrowserDoc => ({
  state: sel ? 'selected' : 'none_found',
  found,
  selected: sel ? { ...sel, source: 'detected' } : null,
  overridden: false,
  message: sel ? null : 'No supported browser found.',
});

async function mount(): Promise<HudSettingsApplyBrowser> {
  const el = document.createElement('hud-settings-apply-browser') as HudSettingsApplyBrowser;
  el.active = true;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

const radio = (el: Element, i: number) => el.querySelector<HTMLInputElement>(`[data-testid="apply-browser-option-${i}"]`);
const apiCalls = (calls: { method: string; path: string; body: unknown }[]) => calls.filter((c) => c.path.startsWith('/api/'));

afterEach(() => {
  document.body.innerHTML = '';
  applyBrowser.set(null);
  vi.unstubAllGlobals();
});

describe('the auto-apply browser setting (D6)', () => {
  it('shows a loader, then the found browsers as labelled radios with the one in use checked', async () => {
    let release: (v: unknown) => void = () => {};
    fakeFetch({ 'GET /api/apply/browser': () => new Promise((r) => (release = r)) });
    const el = await mount();
    expect(el.querySelector('[data-testid="apply-browser-loading"]')).toBeTruthy();
    release(doc(BRAVE));
    await until(() => expect(radio(el, 0)).toBeTruthy());
    expect(el.querySelector('fieldset legend')?.textContent).toBe('Browser');
    expect(radio(el, 0)!.checked).toBe(true);
    expect(radio(el, 1)!.checked).toBe(false);
    expect(radio(el, 1)!.closest('label')!.textContent).toMatch(/Edge\s*120\.0/);
    expect(browserName()).toBe('Brave');
    // One primary: the test launch.
    expect(el.querySelectorAll('hud-busy-button[variant="primary"]')).toHaveLength(1);
    expect(el.querySelector('[data-testid="apply-browser-test"]')!.getAttribute('variant')).toBe('primary');
    const live = el.querySelector('[data-testid="apply-browser-live"]')!;
    expect(live.getAttribute('aria-live')).toBe('polite');
    expect(live.textContent).toBe('');
  });

  it('choosing another saves it, is busy meanwhile, and the copy follows', async () => {
    let release: (v: unknown) => void = () => {};
    const f = fakeFetch({ 'GET /api/apply/browser': () => doc(BRAVE), 'PUT /api/apply/browser': () => new Promise((r) => (release = r)) });
    const el = await mount();
    await until(() => expect(radio(el, 1)).toBeTruthy());
    radio(el, 1)!.click();
    await until(() => expect(el.querySelector('[data-testid="apply-browser-list"]')!.getAttribute('aria-busy')).toBe('true'));
    expect(apiCalls(f.calls).find((c) => c.method === 'PUT')!.body).toEqual({ path: EDGE.path });
    release({ ...doc(EDGE), selected: { ...EDGE, source: 'chosen' } });
    await until(() => expect(radio(el, 1)!.checked).toBe(true));
    expect(browserName()).toBe('Edge');
    await until(() => expect(el.querySelector('[data-testid="apply-browser-live"]')!.textContent).toBe('Auto-apply uses Edge.'));
  });

  it('a browser chosen by path, not in the found list, is shown as the checked row', async () => {
    const DEMO = { id: 'custom', name: 'Demo', path: '/Users/jordan/Apps/Demo.app/Contents/MacOS/Demo', version: '2.0' };
    fakeFetch({ 'GET /api/apply/browser': () => doc(BRAVE), 'PUT /api/apply/browser': () => ({ ...doc(BRAVE), selected: { ...DEMO, source: 'chosen' } }) });
    const el = await mount();
    await until(() => expect(el.querySelector('[data-testid="apply-browser-other"]')).toBeTruthy());
    const input = el.querySelector<HTMLInputElement>('[data-testid="apply-browser-path"]')!;
    input.value = DEMO.path;
    input.dispatchEvent(new Event('input'));
    el.querySelector<HTMLButtonElement>('[data-testid="apply-browser-use"]')!.click();
    await until(() => expect(el.querySelector('[data-testid="apply-browser-option-chosen"]')).toBeTruthy());
    const row = el.querySelector<HTMLInputElement>('[data-testid="apply-browser-option-chosen"]')!;
    expect(row.checked).toBe(true);
    expect(row.closest('label')!.textContent).toMatch(/Demo\s*2\.0/);
    expect([...el.querySelectorAll<HTMLInputElement>('input[name="apply-browser"]')].filter((r) => r.checked)).toHaveLength(1);
    expect(el.querySelector(`hud-info-tip[text="${DEMO.path}"]`)).toBeTruthy();
    expect(browserName()).toBe('Demo');
  });

  it('a saved browser outside the searched folders is shown even when none were found', async () => {
    const DEMO = { id: 'custom', name: 'Demo', path: '/Users/jordan/Apps/Demo.app/Contents/MacOS/Demo', version: '' };
    fakeFetch({ 'GET /api/apply/browser': () => ({ ...doc(null, []), state: 'selected', message: null, selected: { ...DEMO, source: 'chosen' } }) });
    const el = await mount();
    await until(() => expect(el.querySelector('[data-testid="apply-browser-option-chosen"]')).toBeTruthy());
    expect(el.querySelector<HTMLInputElement>('[data-testid="apply-browser-option-chosen"]')!.checked).toBe(true);
    expect(el.querySelector('[data-testid="apply-browser-none"]')).toBeNull();
    expect(el.querySelector('[data-testid="apply-browser-test"]')!.getAttribute('variant')).toBe('primary');
  });

  it('a refused path shows its cause on the field', async () => {
    fakeFetch({
      'GET /api/apply/browser': () => doc(BRAVE),
      'PUT /api/apply/browser': () => ({ status: 400, body: { error: "That browser can't be used: the program is writable by other users.", code: 'browser_refused' } }),
    });
    const el = await mount();
    await until(() => expect(el.querySelector('[data-testid="apply-browser-other"]')).toBeTruthy());
    const input = el.querySelector<HTMLInputElement>('[data-testid="apply-browser-path"]')!;
    expect(el.querySelector('label[for="apply-browser-path"]')).toBeTruthy();
    input.value = '/tmp/x/Demo.app/Contents/MacOS/Demo';
    input.dispatchEvent(new Event('input'));
    el.querySelector<HTMLButtonElement>('[data-testid="apply-browser-use"]')!.click();
    await until(() => expect(el.querySelector('[data-testid="apply-browser-path-error"]')?.textContent).toMatch(/writable by other users/));
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.getAttribute('aria-describedby')).toBe('apply-browser-path-err');
  });

  it('none found: the install copy names no single brand, and Check again is the primary', async () => {
    fakeFetch({ 'GET /api/apply/browser': () => doc(null, []) });
    const el = await mount();
    await until(() => expect(el.querySelector('[data-testid="apply-browser-none"]')).toBeTruthy());
    expect(el.querySelector('[data-testid="apply-browser-none"]')!.getAttribute('text')).toBe('Install Brave, Chrome, Chromium or Edge, then Check again.');
    expect(el.querySelector('[data-testid="apply-browser-test"]')).toBeNull();
    expect(el.querySelector('[data-testid="apply-browser-recheck"]')!.getAttribute('variant')).toBe('primary');
  });

  it('removing the sign-ins asks twice, and Keep sends nothing', async () => {
    const f = fakeFetch({ 'GET /api/apply/browser': () => doc(BRAVE), 'DELETE /api/apply/browser/profile': () => ({ ok: true }) });
    const el = await mount();
    await until(() => expect(el.querySelector('[data-testid="apply-browser-reset"]')).toBeTruthy());
    el.querySelector<HTMLButtonElement>('[data-testid="apply-browser-reset"]')!.click();
    await until(() => expect(el.querySelector('[data-testid="apply-browser-reset-next"]')).toBeTruthy());
    el.querySelector<HTMLButtonElement>('[data-testid="apply-browser-reset-keep"]')!.click();
    await until(() => expect(el.querySelector('[data-testid="apply-browser-reset"]')).toBeTruthy());
    expect(apiCalls(f.calls).some((c) => c.method === 'DELETE')).toBe(false);
    el.querySelector<HTMLButtonElement>('[data-testid="apply-browser-reset"]')!.click();
    await until(() => expect(el.querySelector('[data-testid="apply-browser-reset-next"]')).toBeTruthy());
    el.querySelector<HTMLButtonElement>('[data-testid="apply-browser-reset-next"]')!.click();
    await until(() => expect(el.querySelector('[data-testid="apply-browser-reset-confirm"]')).toBeTruthy());
    expect(apiCalls(f.calls).some((c) => c.method === 'DELETE')).toBe(false);
  });
});
