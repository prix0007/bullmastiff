// no-hidden-text D1: `hud-clamp` clips text to N lines and, only when the text really is clipped,
// offers the full value: one line -> a `title` and a focus `sl-tooltip`; N lines -> a "Show more" /
// "Show less" toggle with aria-expanded. happy-dom has no layout, so the tests stub the text box's
// scroll/client sizes and call `measure()`; the real layout is in e2e/no-hidden-text.spec.js.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HudClamp } from '../src/components/hud-clamp';

const LONG = 'Senior Staff Frontend Platform Engineer, Design Systems and Web Performance (React, TypeScript, Next.js) for the Payments and Growth Experience Group, Remote EMEA';

async function mount(attrs: Record<string, string> = {}, slotted?: string): Promise<HudClamp> {
  const el = document.createElement('hud-clamp');
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (slotted !== undefined) el.textContent = slotted;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

const textBox = (el: HudClamp) => el.shadowRoot!.querySelector<HTMLElement>('[part~="text"]')!;

/** Give the text box a layout: `scroll` is what the text needs, `client` what the box shows. */
function size(el: HudClamp, { sw = 100, cw = 100, sh = 20, ch = 20 }: { sw?: number; cw?: number; sh?: number; ch?: number }) {
  const t = textBox(el);
  for (const [k, v] of Object.entries({ scrollWidth: sw, clientWidth: cw, scrollHeight: sh, clientHeight: ch })) {
    Object.defineProperty(t, k, { configurable: true, get: () => v });
  }
}

async function measured(el: HudClamp, box: Parameters<typeof size>[1]) {
  size(el, box);
  el.measure();
  await el.updateComplete;
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('hud-clamp, one line', () => {
  it('keeps the full text in the DOM, from `text` or from slotted text', async () => {
    const a = await mount({ text: LONG });
    expect(textBox(a).textContent?.trim()).toBe(LONG);
    const b = await mount({}, LONG);
    expect(b.textContent).toBe(LONG);
    expect(textBox(b).querySelector('slot')).not.toBeNull();
  });

  it('adds nothing when the text fits', async () => {
    const el = await mount({ text: 'Globex' });
    await measured(el, { sw: 60, cw: 200 });
    expect(el.clipped).toBe(false);
    expect(el.hasAttribute('title')).toBe(false);
    expect(el.shadowRoot!.querySelector('sl-tooltip')).toBeNull();
    expect(textBox(el).hasAttribute('tabindex')).toBe(false);
    expect(el.shadowRoot!.querySelector('button')).toBeNull();
  });

  it('when clipped: a title with the full text, a focus tooltip, and a keyboard stop', async () => {
    const el = await mount({ text: LONG });
    await measured(el, { sw: 900, cw: 200 });
    expect(el.clipped).toBe(true);
    expect(el.hasAttribute('clipped')).toBe(true);
    expect(el.getAttribute('title')).toBe(LONG);
    const tip = el.shadowRoot!.querySelector('sl-tooltip')!;
    expect(tip).not.toBeNull();
    expect(tip.getAttribute('content')).toBe(LONG);
    expect(tip.getAttribute('trigger')).toContain('focus');
    expect(tip.hasAttribute('hoist')).toBe(true);
    // The tooltip's anchor is the text itself, which takes keyboard focus.
    expect(tip.contains(textBox(el))).toBe(true);
    expect(textBox(el).getAttribute('tabindex')).toBe('0');
    // Still the whole text in the DOM (a screen reader reads it all).
    expect(textBox(el).textContent?.trim()).toBe(LONG);
    expect(el.shadowRoot!.querySelector('button')).toBeNull();
  });

  it('takes the title from slotted text', async () => {
    const el = await mount({}, `  ${LONG}  `);
    await measured(el, { sw: 900, cw: 200 });
    expect(el.getAttribute('title')).toBe(LONG);
  });

  it('drops the title, tooltip and tab stop once the text fits again', async () => {
    const el = await mount({ text: LONG });
    await measured(el, { sw: 900, cw: 200 });
    await measured(el, { sw: 200, cw: 1200 });
    expect(el.clipped).toBe(false);
    expect(el.hasAttribute('title')).toBe(false);
    expect(el.shadowRoot!.querySelector('sl-tooltip')).toBeNull();
    expect(textBox(el).hasAttribute('tabindex')).toBe(false);
  });

  it('keeps a title the caller set when the text fits', async () => {
    const el = await mount({ text: 'Globex', title: 'Globex Corporation' });
    await measured(el, { sw: 60, cw: 200 });
    expect(el.getAttribute('title')).toBe('Globex Corporation');
  });

  it('in a modal: title only, no sl-tooltip (a shown tooltip eats the dialog Esc)', async () => {
    const el = await mount({ text: LONG, 'in-modal': '' });
    await measured(el, { sw: 900, cw: 200 });
    expect(el.getAttribute('title')).toBe(LONG);
    expect(el.shadowRoot!.querySelector('sl-tooltip')).toBeNull();
    expect(textBox(el).getAttribute('tabindex')).toBe('0');
  });

  it('does not change while it has no box (hidden)', async () => {
    const el = await mount({ text: LONG });
    await measured(el, { sw: 900, cw: 200 });
    await measured(el, { sw: 0, cw: 0, sh: 0, ch: 0 });
    expect(el.clipped).toBe(true);
  });
});

describe('hud-clamp, several lines', () => {
  it('sets the line count through the CSSOM (strict CSP), never a style attribute string', async () => {
    const el = await mount({ text: LONG, lines: '3' });
    expect(el.style.getPropertyValue('--hud-clamp-lines')).toBe('3');
    el.lines = 2;
    await el.updateComplete;
    expect(el.style.getPropertyValue('--hud-clamp-lines')).toBe('2');
  });

  it('adds no toggle when the text fits', async () => {
    const el = await mount({ text: 'Short summary.', lines: '3' });
    await measured(el, { sh: 40, ch: 60 });
    expect(el.shadowRoot!.querySelector('button')).toBeNull();
    expect(el.hasAttribute('title')).toBe(false);
  });

  it('when clamped: Show more / Show less with aria-expanded, and the whole text either way', async () => {
    const el = await mount({ text: LONG, lines: '2' });
    await measured(el, { sh: 120, ch: 40 });
    const btn = () => el.shadowRoot!.querySelector<HTMLButtonElement>('button.more')!;
    expect(btn()).not.toBeNull();
    expect(btn().type).toBe('button');
    expect(btn().textContent?.trim()).toBe('Show more');
    expect(btn().getAttribute('aria-expanded')).toBe('false');
    expect(btn().getAttribute('aria-controls')).toBe(textBox(el).id);
    expect(el.hasAttribute('title')).toBe(false);
    expect(el.shadowRoot!.querySelector('sl-tooltip')).toBeNull();
    expect(textBox(el).textContent?.trim()).toBe(LONG);

    btn().click();
    await el.updateComplete;
    expect(el.expanded).toBe(true);
    expect(el.hasAttribute('expanded')).toBe(true);
    expect(btn().textContent?.trim()).toBe('Show less');
    expect(btn().getAttribute('aria-expanded')).toBe('true');
    // Expanded, the box shows everything: a measure must not drop the Show less button.
    await measured(el, { sh: 120, ch: 120 });
    expect(btn().textContent?.trim()).toBe('Show less');

    btn().click();
    await el.updateComplete;
    expect(el.expanded).toBe(false);
    expect(btn().textContent?.trim()).toBe('Show more');
    expect(btn().getAttribute('aria-expanded')).toBe('false');
  });
});

describe('hud-clamp, watching its size', () => {
  let callbacks: Array<() => void>;
  let observed: Element[];
  beforeEach(() => {
    callbacks = [];
    observed = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          callbacks.push(cb);
        }
        observe(t: Element) {
          observed.push(t);
        }
        unobserve() {}
        disconnect() {}
      },
    );
  });

  it('observes itself and re-measures, debounced, when its size changes', async () => {
    vi.useFakeTimers();
    const el = await mount({ text: LONG });
    expect(observed).toContain(el);
    const spy = vi.spyOn(el, 'measure');
    for (let i = 0; i < 5; i++) callbacks.forEach((cb) => cb());
    expect(spy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('host can shrink inside flex and grid (min-width: 0)', () => {
    const css = ([HudClamp.styles].flat(Infinity) as Array<{ cssText: string }>).map((s) => s.cssText).join('\n');
    expect(css).toMatch(/:host\s*{[^}]*min-width:\s*0/);
  });
});
