import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { definedTokens, lintBreakpoints, lintSource, lintTokenRefs } from '../scripts/token-lint';
import { BREAKPOINTS } from '../src/design/breakpoints';
import { controlStyles, dialogStyles, panelStyles } from '../src/components/styles';
import { formStyles } from '../src/components/form-styles';
import { slPartStyles } from '../src/components/sl-parts';

// polish-ui-components G0: the foundation every later group (G1-G9) builds on.
const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('polish G0 tokens', () => {
  const tokens = read('src/design/tokens.css');
  it.each([
    '--sp-5', '--icon-sm', '--icon-md', '--icon-lg', '--focus-outline', '--focus-outline-offset', '--focus-ring-inset',
    '--radius-panel', '--menu-item-h', '--menu-item-px', '--scrim', '--z-popover', '--bp-sm', '--bp-md', '--bp-lg',
    '--textarea-sm', '--textarea-md', '--textarea-lg', '--dialog-w',
  ])('defines %s', (name) => {
    expect(tokens).toContain(`${name}:`);
  });

  it('the --sp-5 step is 20px and breakpoints are 600/960/1280 in CSS and TS', () => {
    expect(tokens).toMatch(/--sp-5:\s*20px/);
    expect(tokens).toMatch(/--bp-sm:\s*600px/);
    expect(tokens).toMatch(/--bp-md:\s*960px/);
    expect(tokens).toMatch(/--bp-lg:\s*1280px/);
    expect(BREAKPOINTS).toEqual({ sm: 600, md: 960, lg: 1280 });
  });
});

describe('polish G0 lint extensions', () => {
  it('flags an ad-hoc breakpoint, allows the --bp edges and the grandfathered ones', () => {
    expect(lintBreakpoints('a.ts', '@media (max-width: 700px) {}').map((p) => p.value)).toEqual(['700px']);
    expect(lintBreakpoints('a.ts', '@media (max-width: 599px) {} @media (min-width: 961px) {} @media (max-width: 1279px) {} @media (max-width: 600px) {}')).toEqual([]);
    expect(lintBreakpoints('a.ts', '@media (max-width: 1100px) {}')).toEqual([]);
  });

  it('flags references to undefined --sp-* / --fs-* tokens', () => {
    const defined = definedTokens(':root { --sp-1: 4px; --fs-sm: 12px; }');
    expect(lintTokenRefs('a.ts', 'gap: var(--sp-1); padding: var(--sp-9); font-size: var(--fs-sm) var(--fs-huge);', defined).map((p) => p.value)).toEqual([
      '--sp-9',
      '--fs-huge',
    ]);
  });

  it('lintSource runs the new rules when given the defined tokens', () => {
    const defined = definedTokens(':root { --sp-1: 4px; }');
    const rules = lintSource('a.css', '.a { gap: var(--sp-7); } @media (max-width: 777px) {}', defined).map((p) => p.rule);
    expect(rules).toEqual(expect.arrayContaining(['token-ref', 'breakpoint']));
  });
});

describe('polish G0 shared styles', () => {
  const control = controlStyles.cssText;
  it('controlStyles: pressed, expanded, chevron, spin, scoped icons, check, disclosure', () => {
    expect(control).toContain(".btn[aria-pressed='true']");
    expect(control).toContain(".btn[aria-expanded='true']");
    expect(control).toContain('.btn .chev');
    expect(control).toContain('.spin');
    expect(control).toContain('.btn sl-icon');
    expect(control).not.toMatch(/(^|\n)\s*sl-icon\s*\{[^}]*--fs-lg/);
    expect(control).toContain('input.check');
    expect(control).toContain('appearance: none');
    expect(control).toContain('.disclosure');
    expect(control).toContain('var(--focus-outline)');
  });

  it('formStyles: field, label, help, error, control heights and textarea tokens', () => {
    const f = formStyles.cssText;
    for (const s of ['.field', '.field-label', '.field-help', '.field-error', 'var(--ctl-md)', 'var(--textarea-md)']) expect(f).toContain(s);
  });

  it('panelStyles uses --radius-panel; dialogStyles has header, title, close, footer', () => {
    expect(panelStyles.cssText).toContain('var(--radius-panel)');
    const d = dialogStyles.cssText;
    for (const s of ['.dlg-head', '.dlg-title', '.dlg-close', '.dlg-foot', '::backdrop', 'var(--scrim)']) expect(d).toContain(s);
  });
});

describe('polish G0 Shoelace and base', () => {
  it('registers radio-group, radio-button, radio, checkbox and badge', () => {
    const sl = read('src/components/shoelace.ts');
    for (const c of ['radio-group', 'radio-button', 'radio', 'checkbox', 'badge']) expect(sl).toContain(`components/${c}/${c}.js`);
  });

  it('themes the controls and sets the focus ring, scrim and dialog footer globally', () => {
    const t = read('src/design/shoelace-theme.css');
    const parts = slPartStyles.cssText;
    expect(controlStyles.cssText).toContain(parts.trim().slice(0, 60));
    for (const s of ['sl-menu-item::part(base)', 'sl-select::part(combobox)', 'sl-option::part(base)', 'sl-radio-button::part(button)', 'sl-switch::part(label)', 'sl-badge::part(base)', 'sl-checkbox::part(control)', 'sl-radio::part(control)', 'sl-tooltip::part(body)']) {
      expect(parts, s).toContain(s);
    }
    expect(t).toContain('--sl-focus-ring-style');
    expect(t).toContain('--sl-overlay-background-color: var(--scrim)');
    expect(t).toMatch(/sl-dialog::part\(footer\)\s*\{[^}]*gap: var\(--sp-2\)/);
    expect(t).toMatch(/sl-dialog\s*\{[^}]*--width: var\(--dialog-w\)/);
  });

  it('base.css has one kbd style', () => {
    expect(read('src/design/base.css')).toMatch(/kbd\s*\{[^}]*border-bottom-width: 2px/);
  });

  it('icons.mjs copies the icons the groups need', () => {
    const icons = read('scripts/icons.mjs');
    for (const n of ['chevron-down', 'chevron-right', 'chevron-up', 'check2-circle', 'info-circle', 'exclamation-octagon', 'keyboard', 'paperclip', 'arrow-counterclockwise', 'pin', 'pin-fill', 'three-dots-vertical', 'x-lg']) {
      expect(icons, n).toContain(`'${n}'`);
    }
  });
});
