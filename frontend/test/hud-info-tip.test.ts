// ui-concise-instructions D1, D2: a long instruction behind an info icon (a tooltip), or a "More info"
// disclosure inside a modal. Shoelace's popup needs a real browser; its open-on-focus and Esc are in
// the E2E (e2e/concise-instructions.spec.js).
import { afterEach, describe, expect, it } from 'vitest';
import { HudInfoTip } from '../src/components/hud-info-tip';

const TEXT = 'Use a Google app password (Google Account → Security → 2-Step Verification → App passwords). It is kept in your system keychain and never shown again.';

async function mount(attrs: Record<string, string | boolean> = {}): Promise<HudInfoTip> {
  const el = document.createElement('hud-info-tip');
  el.text = TEXT;
  for (const [k, v] of Object.entries(attrs)) {
    if (v === true) el.setAttribute(k, '');
    else if (v !== false) el.setAttribute(k, v);
  }
  document.body.append(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('hud-info-tip outside a modal', () => {
  it('is a focusable button named by its label and described by the full text', async () => {
    const el = await mount({ label: 'About app passwords' });
    const root = el.shadowRoot!;
    const btn = root.querySelector<HTMLButtonElement>('button')!;
    expect(btn.type).toBe('button');
    expect(btn.tabIndex).toBe(0);
    expect(btn.getAttribute('aria-label')).toBe('About app passwords');
    const ids = (btn.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.map((id) => root.getElementById(id)?.textContent?.trim()).join(' ')).toBe(TEXT);
    expect(btn.querySelector('sl-icon')?.getAttribute('name')).toBe('info-circle');
    expect(btn.querySelector('sl-icon')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('defaults its name to "More info"', async () => {
    const el = await mount();
    expect(el.shadowRoot!.querySelector('button')!.getAttribute('aria-label')).toBe('More info');
  });

  it('puts the full text in an sl-tooltip that opens on hover and focus', async () => {
    const el = await mount();
    const tip = el.shadowRoot!.querySelector('sl-tooltip')!;
    expect(tip).not.toBeNull();
    expect(tip.getAttribute('content')).toBe(TEXT);
    expect(tip.getAttribute('trigger')).toBe('hover focus');
    expect(tip.hasAttribute('hoist')).toBe(true);
    expect(tip.querySelector('button')).not.toBeNull();
    expect(el.shadowRoot!.querySelector('details')).toBeNull();
  });

  it('opens on hover only on an element that moves (D6)', async () => {
    const el = await mount({ trigger: 'hover' });
    expect(el.shadowRoot!.querySelector('sl-tooltip')!.getAttribute('trigger')).toBe('hover');
  });

  it('is a 24px ghost target with a token focus outline', () => {
    const css = HudInfoTip.styles.map((s) => String(s)).join('\n');
    expect(css).toMatch(/\.tip\s*\{[^}]*inline-size:\s*var\(--target-min\)/);
    expect(css).toMatch(/\.tip\s*\{[^}]*block-size:\s*var\(--target-min\)/);
    expect(css).toMatch(/\.tip\s*\{[^}]*background:\s*transparent/);
    expect(css).toMatch(/\.tip:focus-visible\s*\{[^}]*outline:\s*var\(--focus-outline\)/);
  });
});

describe('hud-info-tip inside a modal (D2)', () => {
  it('is a "More info" disclosure, never an sl-tooltip', async () => {
    const el = await mount({ 'in-modal': true, label: 'About app passwords' });
    const root = el.shadowRoot!;
    expect(root.querySelector('sl-tooltip')).toBeNull();
    const d = root.querySelector('details')!;
    expect(d.classList.contains('disclosure')).toBe(true);
    expect(d.open).toBe(false);
    expect(d.querySelector('summary')!.textContent!.trim()).toBe('More info');
    expect(d.querySelector('summary')!.getAttribute('aria-label')).toBe('More info: About app passwords');
    expect(d.textContent).toContain(TEXT);
  });

  it('takes its own summary', async () => {
    const el = await mount({ 'in-modal': true, summary: 'What is sent' });
    expect(el.shadowRoot!.querySelector('summary')!.textContent!.trim()).toBe('What is sent');
  });
});

describe('hud-info-tip on touch and keyboard (UX review)', () => {
  it('a click opens the tooltip, also with trigger="hover"; a later click closes it', async () => {
    const el = await mount({ trigger: 'hover' });
    const tip = el.shadowRoot!.querySelector('sl-tooltip') as HTMLElement & { open: boolean };
    const btn = el.shadowRoot!.querySelector('button')!;
    btn.click();
    expect(tip.open).toBe(true);
    // A tap focuses and clicks at once: the click right after the open keeps it open.
    btn.click();
    expect(tip.open).toBe(true);
    (el as unknown as { openedAt: number }).openedAt = Date.now() - 1000;
    btn.click();
    expect(tip.open).toBe(false);
  });
});
