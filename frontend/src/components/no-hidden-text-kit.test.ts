// no-hidden-text, round 2 (app-wide kit handoffs): the kit rules that keep long text readable in
// every stage. Layout itself is checked in Brave by e2e/no-hidden-text-kit.spec.js; these pin the
// rules that layout depends on.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { slPartStyles } from './sl-parts';
import './hud-error';
import './hud-drawer';

const flat = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');

function stylesOf(tag: string): string {
  const ctor = customElements.get(tag) as unknown as { styles: Array<{ cssText: string }> | { cssText: string } };
  const list = Array.isArray(ctor.styles) ? ctor.styles : [ctor.styles];
  return flat(list.map((s) => s.cssText).join('\n'));
}

/** The declarations of the first rule whose selector list is exactly `sel`. */
function rule(css: string, sel: string): string {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|[{}])\\s*${esc}\\s*\\{([^}]*)\\}`).exec(css);
  return m?.[1] ?? '';
}

describe('hud-error banner (kit-1)', () => {
  const css = stylesOf('hud-error');
  it('stretches the line to the banner and lets the cause wrap a long unbroken token', () => {
    expect(rule(css, '.banner .line')).toMatch(/align-self: stretch/);
    expect(rule(css, '.banner .msg')).toMatch(/min-width: 0/);
    expect(rule(css, '.banner .msg')).toMatch(/overflow-wrap: anywhere/);
  });
});

describe('sl-parts (kit-2)', () => {
  const css = flat(slPartStyles.cssText);
  it('wraps a tooltip body and keeps it inside a phone screen', () => {
    const body = rule(css, 'sl-tooltip::part(body)');
    expect(body).toMatch(/overflow-wrap: anywhere/);
    expect(body).toMatch(/max-width: min\(280px, calc\(100vw - 2 \* var\(--sp-3\)\)\)/);
  });
  it("wraps every select's option label", () => {
    const label = rule(css, 'sl-option::part(label)');
    expect(label).toMatch(/min-width: 0/);
    expect(label).toMatch(/overflow-wrap: anywhere/);
  });
});

describe('hud-drawer header (kit-3)', () => {
  const css = stylesOf('hud-drawer');
  it('lets the heading shrink and wrap, and keeps Close its size', () => {
    const h2 = rule(css, 'h2');
    expect(h2).toMatch(/flex: 1 1 auto/);
    expect(h2).toMatch(/min-width: 0/);
    expect(h2).toMatch(/overflow-wrap: anywhere/);
    expect(rule(css, '.close')).toMatch(/flex: none/);
  });
});

describe('shell top bar (kit-4)', () => {
  const css = flat(readFileSync(`${process.cwd()}/src/shell/shell.css`, 'utf8'));
  it('drops the Tour button and the Help label on a narrow bar, before it can scroll the page', () => {
    const m = /@container topbar \(max-width: 799px\) \{(.*?)\}\s*\}/.exec(css);
    expect(m, 'a container rule for a bar under 800px').not.toBeNull();
    const body = m![1]!;
    expect(body).toMatch(/hud-app \[data-testid='tour-start'\]/);
    expect(body).toMatch(/hud-app \.help-trigger \.help-label/);
    expect(body).toMatch(/display: none/);
  });
});

describe('shell top bar stats (kit-4, review)', () => {
  const css = flat(readFileSync(`${process.cwd()}/src/shell/shell.css`, 'utf8'));
  it('takes the last stats (Missions, Avg ATS) off screen, not cut, when they get under 140px', () => {
    const m = /@container stats \(max-width: 139px\) \{(.*?)\}\s*\}/.exec(css);
    expect(m, 'a container rule for stats under 140px').not.toBeNull();
    const body = m![1]!;
    // Visually hidden (a screen reader still reads them), never clipped mid-word.
    expect(body).toMatch(/hud-stats dl \{/);
    expect(body).toMatch(/clip-path: inset\(50%\)/);
    expect(body).toMatch(/width: 1px/);
  });
});
