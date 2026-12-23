import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import './hud-browser-permission';

async function mount(mac = true) {
  const el = document.createElement('hud-browser-permission');
  el.mac = mac;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it('names the settings page and opens it', async () => {
  const open = vi.spyOn(api.apply, 'openBrowserPermission').mockResolvedValue({ ok: true });
  const el = await mount();
  expect(el.shadowRoot!.textContent).toContain('Privacy & Security → App Management');
  el.shadowRoot!.querySelector('button')!.click();
  expect(open).toHaveBeenCalledOnce();
});

it('says what to do when System Settings does not open', async () => {
  vi.spyOn(api.apply, 'openBrowserPermission').mockRejectedValue(new Error('no'));
  const el = await mount();
  el.shadowRoot!.querySelector('button')!.click();
  await vi.waitFor(() => expect(el.shadowRoot!.querySelector('[role=alert]')!.textContent).toContain('Follow step 1 yourself'));
});

it('shows its steps after a failed test, and nothing off a Mac', async () => {
  const el = await mount();
  const details = el.shadowRoot!.querySelector('details')!;
  expect(details.open).toBe(false);
  el.open = true;
  await el.updateComplete;
  expect(details.open).toBe(true);
  expect((await mount(false)).shadowRoot!.querySelector('details')).toBeNull();
});
