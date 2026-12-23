// UI audit round 9 (docs/ux-audits/2026-12-06-round-9.md): W1 and W3, fixed in the final v2 gate.
// W1: a failed export describes a moment, so it is dropped when Settings → Privacy & data is left
// (the round-6 U1 rule), and the primary "Export my data" is back on the next visit.
// W3: a first-load error does not repeat its heading in its message, and a server message reads as
// a sentence.
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../src/components/hud-error';
import '../src/components/hud-busy-button';
import '../src/stages/settings/tab-privacy';
import '../src/stages/settings/tab-saved';
import { deep, fakeFetch, until } from './fake-fetch';

type El = HTMLElement & { updateComplete: Promise<boolean>; active?: boolean };

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

async function mountEl(tag: string, attrs: Record<string, string> = {}): Promise<El> {
  const el = document.createElement(tag) as El;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  document.body.append(el);
  await el.updateComplete;
  return el;
}

const exportBtnShown = (el: HTMLElement) => {
  const btn = el.querySelector('[data-testid="export-btn"]');
  return !!btn && !btn.closest('[hidden]');
};

describe('W1: a failed export is dropped when the Privacy tab is left', () => {
  it('after leaving and coming back, the banner is gone and Export my data shows again', async () => {
    fakeFetch({
      'GET /api/audit-log': () => ({ entries: [], next_cursor: null }),
      'GET /api/applications': () => [],
      'POST /api/export': () => ({ status: 500, body: { error: 'tracker locked (injected)' } }),
    });
    const el = await mountEl('hud-settings-privacy');
    el.active = true;
    await el.updateComplete;
    await until(() => expect(el.querySelector('[data-testid="export-btn"]')).not.toBeNull());
    const btn = el.querySelector<HTMLElement>('[data-testid="export-btn"]')!;
    await (btn as HTMLElement & { updateComplete: Promise<boolean> }).updateComplete;
    deep<HTMLButtonElement>(btn.shadowRoot!, 'button.main')!.click();
    await until(() => expect(el.querySelector('[data-testid="export-error"]')).not.toBeNull());
    expect(exportBtnShown(el)).toBe(false);

    el.active = false;
    await el.updateComplete;
    el.active = true;
    await el.updateComplete;

    expect(el.querySelector('[data-testid="export-error"]')).toBeNull();
    expect(el.querySelector('[data-testid="export-done"]')).toBeNull();
    expect(exportBtnShown(el)).toBe(true);
  });
});

describe('W3: a first-load error says its heading once, and its cause as a sentence', () => {
  it('Saved searches: the message is the cause alone, not the heading again', async () => {
    fakeFetch({
      'GET /api/saved-searches': () => ({ status: 500, body: { error: 'tracker locked (injected)' } }),
    });
    const el = await mountEl('hud-settings-saved', { active: '' });
    await until(() => expect(el.querySelector('[data-testid="saved-error"]')).not.toBeNull());
    const err = el.querySelector('[data-testid="saved-error"]')!;
    expect(err.getAttribute('heading')).toBe("Couldn't load your saved searches");
    expect(err.getAttribute('message') ?? '').not.toContain("Couldn't load");
  });

  it('hud-error block: a lower-case server message starts with a capital letter', async () => {
    const el = await mountEl('hud-error', { variant: 'block', heading: "Couldn't generate", message: 'the generator is busy. Press Generate draft to try again.' });
    expect(el.shadowRoot!.querySelector('.cause')?.textContent?.trim()).toBe('The generator is busy. Press Generate draft to try again.');
  });
});
