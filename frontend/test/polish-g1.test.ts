// polish-ui-components G1 (shell): the chrome on the standard controls (D1-D15). Pure models plus
// source checks for the light-DOM shell, whose look is in shell.css / palette.css.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Run } from '../src/api';
import { logRun, runBadgeVariant } from '../src/shell/activity-model';
import { notifSub, notifWhen } from '../src/shell/bell-model';
import { GROUPS, GROUP_ICONS } from '../src/palette/palette-model';
import { TOAST_ICONS } from '../src/components/hud-toast-stack';

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);

const run = (over: Partial<Run>): Run => ({
  id: 'r1',
  job: 'Acme Frontend',
  status: 'running',
  log: ['fetching'],
  app_id: null,
  error: null,
  started_ms: NOW - 10_000,
  running_ms: NOW - 8_000,
  finished_ms: null,
  position: null,
  ...over,
});

describe('p0-3/p0-4/p0-5 Activity model', () => {
  it('queue status is an sl-badge variant per state', () => {
    expect(runBadgeVariant(run({ status: 'running' }))).toBe('primary');
    expect(runBadgeVariant(run({ status: 'queued', position: 1 }))).toBe('neutral');
    expect(runBadgeVariant(run({ status: 'done' }))).toBe('success');
    expect(runBadgeVariant(run({ status: 'failed' }))).toBe('danger');
  });

  it('the log follows the chosen build, else the running one, else nothing', () => {
    const r = run({ id: 'r' });
    const q = run({ id: 'q', status: 'queued', position: 1 });
    const d = run({ id: 'd', status: 'done' });
    expect(logRun([q, r, d], 'd')?.id).toBe('d');
    expect(logRun([q, r, d], null)?.id).toBe('r');
    expect(logRun([q, r, d], 'gone')?.id).toBe('r');
    expect(logRun([q], null)?.id).toBe('q');
    expect(logRun([d], null)).toBeNull();
    expect(logRun([], null)).toBeNull();
  });
});

describe('p0-12 bell: one date format', () => {
  it('every notification time is relative, old ones in days (no locale date)', () => {
    expect(notifWhen(NOW - 30_000, NOW)).toBe('just now');
    expect(notifWhen(NOW - 5 * 60_000, NOW)).toBe('5m ago');
    expect(notifWhen(NOW - 2 * 3_600_000, NOW)).toBe('2h ago');
    expect(notifWhen(NOW - 3 * 86_400_000, NOW)).toBe('3d ago');
    const sub = notifSub({ id: 1, read: true, count: 12, query: 'react', created_ms: NOW - 3 * 86_400_000, run_id: 3 }, NOW);
    expect(sub).toBe('3d ago · read');
  });
});

describe('p0-11 palette', () => {
  it('every group has a leading icon', () => {
    for (const g of GROUPS) expect(GROUP_ICONS[g], g).toMatch(/^[a-z0-9-]+$/);
  });

  const src = read('src/palette/hud-palette.ts');
  const css = read('src/palette/palette.css');
  it('the trigger says "Search or jump", options carry an icon, a title and an sl-tag', () => {
    expect(src).toContain('<span class="label">Search or jump</span>');
    expect(src).toContain('sl-tag');
    expect(src).toMatch(/class="kind"[^>]*name=\$\{GROUP_ICONS/);
    expect(src).toMatch(/title=\$\{/);
  });
  it('the hint wraps under the title (every width since no-hidden-text); no legacy focus ring', () => {
    expect(css).toMatch(/hud-palette \.text \{[^}]*flex-direction: column/);
    expect(css).toMatch(/hud-palette \.hint \{[^}]*overflow-wrap: anywhere/);
    expect(css).not.toMatch(/hud-palette \.hint \{[^}]*white-space: nowrap/);
    expect(css).not.toContain('var(--focus-ring)');
  });
});

describe('p0-14 toasts', () => {
  it('each variant has an icon', () => {
    expect(TOAST_ICONS).toEqual({ info: 'info-circle', ok: 'check-circle', error: 'exclamation-octagon' });
    expect(read('src/components/hud-toast-stack.ts')).toMatch(/class="variant"[^>]*name=\$\{TOAST_ICONS/);
  });
});

describe('p0-1/p0-2/p0-10/p0-15 topbar (hud-app.ts)', () => {
  const src = read('src/shell/hud-app.ts');
  it('Help is an sl-dropdown + sl-menu with the kept testids; the hand-made menu is gone', () => {
    expect(src).toMatch(/<sl-dropdown[^>]*data-testid="help-dropdown"/);
    expect(src).toMatch(/<sl-menu[^>]*id="help-menu-list"[^>]*aria-label="Help"/);
    for (const id of ['help-tutorials', 'help-tour', 'help-shortcuts']) expect(src).toMatch(new RegExp(`<sl-menu-item[^>]*data-testid="${id}"`));
    expect(src).toMatch(/slot="trigger"[\s\S]*data-testid="help-menu"/);
    expect(src).not.toContain('helpKey');
    expect(src).not.toContain('role="menuitem"');
  });
  it('the duplicate keyboard button is gone; Tour stays', () => {
    expect(src).not.toMatch(/aria-label="Keyboard shortcuts"/);
    expect(src).toContain('data-testid="tour-start"');
  });
  it('top-bar controls use sl-tooltip, not title=', () => {
    const bar = src.slice(src.indexOf('<div class="bar-end">'), src.indexOf('</header>'));
    expect(bar).not.toMatch(/\stitle=/);
    expect((bar.match(/<sl-tooltip/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });
});

describe('shell.css on the standard (p0-1, p0-7, p0-9, p0-13, p0-16, p0-17)', () => {
  const css = read('src/shell/shell.css');
  it('the old menu CSS, the local spinner and the local kbd are gone', () => {
    expect(css).not.toContain('.help .menu');
    expect(css).not.toContain("[role='menuitem']");
    // One light-DOM spinner for the chrome (hud-app .spin, the controlStyles twin), no bell copy.
    expect(css.match(/@keyframes/g)?.length ?? 0).toBe(1);
    expect(css).toContain('@keyframes hud-spin');
    expect(css).not.toContain('hud-bell .spin');
    expect(css).not.toMatch(/hud-app kbd\s*\{/);
  });
  it('focus uses the tokens; no raw accent outline or legacy ring', () => {
    expect(css).not.toMatch(/outline:\s*2px solid var\(--accent\)/);
    expect(css).not.toContain('var(--focus-ring)');
    expect(css).toContain('var(--focus-outline)');
  });
  it('icons use --icon-md; dl.keys dt is not accent; stats at --fs-lg', () => {
    expect(css).toMatch(/hud-app \.btn sl-icon[\s\S]{0,40}var\(--icon-md\)/);
    expect(css).toMatch(/\.nav-item sl-icon[\s\S]{0,60}var\(--icon-md\)/);
    expect(css).not.toMatch(/dl\.keys dt\s*\{[^}]*--accent/);
    expect(css).toMatch(/hud-stats dd\s*\{[^}]*--fs-lg/);
  });
  it('sidebar: hover differs from current; the current marker is a straight bar', () => {
    expect(css).toMatch(/\.nav-item\[aria-current='page'\]::before/);
  });
});
