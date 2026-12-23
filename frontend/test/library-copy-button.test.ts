import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HudCopyButton } from '../src/components/hud-copy-button';
import '../src/components/hud-copy-button';
import { toasts } from '../src/lib/toast';
import { HUD_EVENTS } from '../src/lib/events';
import { ensureSrStatus, srStatus } from './helpers';
import { libraryContract } from './library-contract';

const msgs = libraryContract<{ failure: string; empty_tooltip: string; busy_label: string; done_label: string; done_ms: number; toast_key: string }>('copy-messages.json');

const realClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
let writeText: ReturnType<typeof vi.fn>;

async function make(attrs: string, props: Partial<HudCopyButton> = {}): Promise<HudCopyButton> {
  const host = document.createElement('div');
  host.innerHTML = `<hud-copy-button ${attrs}></hud-copy-button>`;
  document.body.append(host);
  const el = host.firstElementChild as HudCopyButton;
  Object.assign(el, props);
  await el.updateComplete;
  return el;
}
const btn = (el: HudCopyButton) => el.shadowRoot!.querySelector('button')!;
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  document.body.innerHTML = '';
  ensureSrStatus();
  toasts.clear();
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true, writable: true });
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
});
afterEach(() => {
  vi.useRealTimers();
  if (realClipboard) Object.defineProperty(navigator, 'clipboard', realClipboard);
  delete (document as unknown as Record<string, unknown>).execCommand;
});

describe('hud-copy-button (contract/copy-button.md, design D10)', () => {
  it('renders a .btn with the clipboard icon, the label, and the accessible name "Copy {title}"', async () => {
    const el = await make('item-title="Cover letter · Demo Frontend Engineer" text="Hello"');
    const b = btn(el);
    expect(b.type).toBe('button');
    expect(b.classList.contains('btn')).toBe(true);
    expect(b.getAttribute('aria-label')).toBe('Copy Cover letter · Demo Frontend Engineer');
    expect(b.querySelector('sl-icon')?.getAttribute('name')).toBe('clipboard');
    expect(b.querySelector('sl-icon')?.getAttribute('aria-hidden')).toBe('true');
    expect(b.textContent?.trim()).toBe('Copy');
    expect(b.dataset.state).toBe('idle');
  });

  it('is wrapped in a hover-only sl-tooltip outside a modal', async () => {
    const el = await make('item-title="T" text="x"');
    const tip = el.shadowRoot!.querySelector('sl-tooltip');
    expect(tip?.getAttribute('content')).toBe('Copy the text');
    expect(tip?.getAttribute('trigger')).toBe('hover');
    expect(btn(el).hasAttribute('title')).toBe(false);
  });

  it('in-modal: a plain title, no sl-tooltip (D6)', async () => {
    const el = await make('in-modal item-title="T" text="x"');
    expect(el.shadowRoot!.querySelector('sl-tooltip')).toBeNull();
    expect(btn(el).getAttribute('title')).toBe('Copy the text');
    expect(btn(el).getAttribute('aria-label')).toBe('Copy T');
  });

  it('a custom label is part of the accessible name', async () => {
    const el = await make('label="Copy subject" item-title="Hello there" text="Hello there"');
    expect(btn(el).getAttribute('aria-label')).toBe('Copy subject Hello there');
    expect(btn(el).textContent?.trim()).toBe('Copy subject');
  });

  it('variant and size map to the .btn classes', async () => {
    const p = await make('variant="primary" item-title="T" text="x"');
    expect(btn(p).classList.contains('primary')).toBe(true);
    const s = await make('size="sm" variant="ghost" item-title="T" text="x"');
    expect(btn(s).classList.contains('sm')).toBe(true);
    expect(btn(s).classList.contains('ghost')).toBe(true);
  });

  it('is disabled with "Nothing to copy yet" when there is no text', async () => {
    const el = await make('in-modal item-title="T"');
    expect(btn(el).disabled).toBe(true);
    expect(btn(el).getAttribute('title')).toBe(msgs.empty_tooltip);
    const tipped = await make('item-title="T" text="   \n "');
    expect(btn(tipped).disabled).toBe(true);
    expect(tipped.shadowRoot!.querySelector('sl-tooltip')?.getAttribute('content')).toBe(msgs.empty_tooltip);
  });

  it('copies the cleaned text, toasts and announces "Copied: {title}", and fires hud-copied', async () => {
    const el = await make('item-title="Cover letter · Demo" text="Dear team,\r\n\r\nThanks  \n"');
    const seen: unknown[] = [];
    el.addEventListener('hud-copied', (e) => seen.push((e as CustomEvent).detail));
    btn(el).click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('Dear team,\n\nThanks'));
    await vi.waitFor(() => expect(seen).toEqual([{ title: 'Cover letter · Demo', ok: true }]));
    const t = toasts.list().at(-1)!;
    expect(t.message).toBe('Copied: Cover letter · Demo');
    expect(t.variant).toBe('ok');
    expect(t.key).toBe(msgs.toast_key);
    expect(srStatus()).toBe('Copied: Cover letter · Demo');
  });

  it('a draft that needs approval says so, and a suffix is appended', async () => {
    const el = await make('item-title="Application answers · Demo" draft="approval" suffix=" (unsaved changes included)" text="x"');
    await el.copy();
    expect(toasts.list().at(-1)!.message).toBe('Copied draft (not approved yet): Application answers · Demo (unsaved changes included)');
    const send = await make('item-title="Hello" draft="send" text="x"');
    await send.copy();
    expect(toasts.list().at(-1)!.message).toBe('Copied draft (not sent yet): Hello');
  });

  it('keeps the same <button> through busy and done, keeps focus on it, then goes back to idle', async () => {
    vi.useFakeTimers();
    let resolve!: (s: string) => void;
    const el = await make('item-title="T"', { getText: () => new Promise<string>((r) => (resolve = r)) });
    const b = btn(el);
    b.focus();
    expect(el.shadowRoot!.activeElement).toBe(b);
    const done = el.copy();
    await vi.advanceTimersByTimeAsync(160);
    await el.updateComplete;
    expect(btn(el)).toBe(b);
    expect(b.dataset.state).toBe('busy');
    expect(b.getAttribute('aria-busy')).toBe('true');
    expect(b.textContent).toContain(msgs.busy_label);
    expect(b.querySelector('.spin')).not.toBeNull();
    resolve('Text');
    await vi.advanceTimersByTimeAsync(0);
    expect(await done).toBe(true);
    await el.updateComplete;
    expect(btn(el)).toBe(b);
    expect(b.dataset.state).toBe('done');
    expect(b.textContent).toContain(msgs.done_label);
    expect(b.querySelector('sl-icon')?.getAttribute('name')).toBe('check2');
    expect(el.shadowRoot!.activeElement).toBe(b);
    await vi.advanceTimersByTimeAsync(msgs.done_ms + 10);
    await el.updateComplete;
    expect(b.dataset.state).toBe('idle');
    expect(b.textContent?.trim()).toBe('Copy');
    expect(el.shadowRoot!.activeElement).toBe(b);
  });

  it('shows no busy state when getText answers within 150 ms', async () => {
    const el = await make('item-title="T"', { getText: () => 'fast' });
    const states: string[] = [];
    const obs = new MutationObserver(() => states.push(btn(el).dataset.state ?? ''));
    obs.observe(btn(el), { attributes: true, attributeFilter: ['data-state'] });
    await el.copy();
    await el.updateComplete;
    obs.disconnect();
    expect(states).not.toContain('busy');
    expect(writeText).toHaveBeenCalledWith('fast');
  });

  it('a failure shows the error toast, fires hud-copied {ok:false}, and keeps focus on the button', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    (document as unknown as { execCommand: unknown }).execCommand = vi.fn(() => false);
    const el = await make('item-title="T" text="x"');
    const seen: unknown[] = [];
    el.addEventListener('hud-copied', (e) => seen.push((e as CustomEvent).detail));
    btn(el).focus();
    expect(await el.copy()).toBe(false);
    const t = toasts.list().at(-1)!;
    expect(t.message).toBe(msgs.failure);
    expect(t.variant).toBe('error');
    expect(seen).toEqual([{ title: 'T', ok: false }]);
    expect(el.shadowRoot!.activeElement).toBe(btn(el));
    expect(btn(el).dataset.state).toBe('idle');
  });

  it('on failure selects the host text named by select-target, without moving focus', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    (document as unknown as { execCommand: unknown }).execCommand = vi.fn(() => false);
    const host = document.createElement('div');
    host.innerHTML = '<pre id="body">Body text</pre><hud-copy-button item-title="T" text="Body text" select-target="#body"></hud-copy-button>';
    document.body.append(host);
    const el = host.querySelector('hud-copy-button') as HudCopyButton;
    await el.updateComplete;
    btn(el).focus();
    await el.copy();
    expect(window.getSelection()?.toString()).toBe('Body text');
    expect(el.shadowRoot!.activeElement).toBe(btn(el));
  });

  it('emits its tutorial signal on success only', async () => {
    const names: string[] = [];
    const on = (e: Event) => names.push((e as CustomEvent<{ name: string }>).detail.name);
    window.addEventListener(HUD_EVENTS.tutorialSignal, on);
    const el = await make('item-title="T" text="x" signal="documents:copied"');
    await el.copy();
    writeText.mockRejectedValue(new Error('denied'));
    (document as unknown as { execCommand: unknown }).execCommand = vi.fn(() => false);
    await el.copy();
    window.removeEventListener(HUD_EVENTS.tutorialSignal, on);
    expect(names).toEqual(['documents:copied']);
  });

  it('a getText that fails is an error toast, and nothing is written', async () => {
    const el = await make('item-title="T"', { getText: () => Promise.reject(new Error("Couldn't reach the app's local server")) });
    expect(await el.copy()).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
    expect(toasts.list().at(-1)!.variant).toBe('error');
    expect(toasts.list().at(-1)!.message).toContain("Couldn't reach the app's local server");
  });

  it('a second click while busy does nothing', async () => {
    let resolve!: (s: string) => void;
    const getText = vi.fn(() => new Promise<string>((r) => (resolve = r)));
    const el = await make('item-title="T"', { getText });
    const first = el.copy();
    const second = await el.copy();
    expect(second).toBe(false);
    resolve('x');
    await first;
    await tick();
    expect(getText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledTimes(1);
  });

  it('meets --target-min', () => {
    const css = (customElements.get('hud-copy-button') as unknown as { styles: unknown }).styles;
    expect(JSON.stringify(String((css as Array<{ cssText: string }>).map?.((s) => s.cssText).join('') ?? css))).toContain('--target-min');
  });
});
