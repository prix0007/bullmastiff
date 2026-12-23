// polish-ui-components, merge step after G9: the sl-tooltip hazard, the one demo chip, no Shoelace
// relay in Preferences, the tour card like the coach card, one popup edge padding, the mission Delete hint.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mount } from './helpers';
import '../src/components/hud-confirm-delete';
import type { HudConfirmDelete } from '../src/components/hud-confirm-delete';
import { POPUP_EDGE, popupEdge } from '../src/components/shoelace';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

afterEach(() => {
  document.body.innerHTML = '';
});

/** Every `<sl-tooltip …>` opening tag in a source file. */
const tooltips = (src: string) => [...src.matchAll(/<sl-tooltip\b[^>]*>/g)].map((m) => m[0]);

describe('sl-tooltip hazard (G9): none inside a native modal, hover-only on moving elements', () => {
  // In a modal <dialog> (every hud-drawer, the dialogs, the viewer) a shown sl-tooltip eats the next
  // Esc: these controls use a plain title plus their aria-label.
  it.each([
    ['src/components/hud-drawer.ts', 'data-testid="drawer-close" data-tutorial'],
    ['src/stages/jobs/hud-stage-jobs.ts', 'data-testid="ss-close"'],
    ['src/stages/settings/profile-sources.ts', 'data-testid="import-close"'],
    ['src/shell/hud-onboarding.ts', 'data-testid="onboard-close"'],
    ['src/stages/resumes/hud-stage-resumes.ts', 'aria-label="Previous mission"'],
    ['src/stages/resumes/hud-stage-resumes.ts', 'aria-label="Next mission"'],
    ['src/shell/hud-bell.ts', 'data-testid="notif-item-read"'],
    ['src/stages/settings/tab-preferences.ts', 'aria-label="Remove ${f.what} ${v}"'],
  ])('%s: the control with %s has a title and no sl-tooltip', (file, marker) => {
    const src = read(file);
    const at = src.indexOf(marker);
    expect(at, marker).toBeGreaterThan(-1);
    const tag = src.slice(src.lastIndexOf('<', at), src.indexOf('>', at) + 1);
    expect(tag).toMatch(/\btitle=/);
    // No tooltip opened in the 200 characters before the control.
    const before = src.slice(Math.max(0, at - 200), at);
    expect(before.lastIndexOf('<sl-tooltip')).toBeLessThanOrEqual(before.lastIndexOf('</sl-tooltip>'));
  });

  it('the wizard file name has a title, not an sl-tooltip', () => {
    expect(read('src/sources/hud-resume-drop.ts')).not.toContain('<sl-tooltip');
  });

  // On an element that moves between two clicks (rows, cards, toasts, the armed confirm, the chat's
  // width toggle), the default "hover focus" trigger opens on mousedown and its hover bridge can
  // swallow the click: those tooltips are hover-only.
  it.each([
    ['src/components/hud-confirm-delete.ts', null],
    ['src/stages/inbox/hud-stage-inbox.ts', null],
    ['src/stages/settings/tab-profile.ts', null],
    ['src/stages/jobs/hud-stage-jobs.ts', null],
    // The header's Rebuild stays put too; busy it is aria-disabled and its tooltip also opens on focus (finish-small-leftovers).
    // ats-align: the clamped Headline readout stays put and is not a button: its tooltip opens on focus so keyboard users read it in full.
    ['src/stages/resumes/hud-stage-resumes.ts', ['Full screen (F)', 'Open the PDF in a new tab', 'This resume is building', 'content=${r.headline}']],
  ] as const)('%s: every sl-tooltip on a moving element is trigger="hover"', (file, staticOnes) => {
    const tags = tooltips(read(file)).filter((t) => !(staticOnes ?? []).some((s) => t.includes(s)));
    expect(tags.length).toBeGreaterThan(0);
    for (const t of tags) expect(t, t).toContain('trigger="hover"');
  });

  it('the rule is written down: the ui-components guide', () => {
    expect(read('../docs/design/ui-components.md')).toMatch(/modal[^\n]*title[^\n]*trigger="hover"|trigger="hover"[^\n]*modal/);
  });
});

describe('one demo chip (G9 p8-16)', () => {
  it.each([
    ['src/stages/jobs/hud-stage-jobs.ts', 'job-tutorial-chip'],
    ['src/stages/pipeline/hud-stage-pipeline.ts', 'card-tutorial-chip'],
    ['src/stages/resumes/hud-stage-resumes.ts', 'mission-tutorial-chip'],
    ['src/shell/hud-bell.ts', 'notif-tutorial-chip'],
    ['src/components/hud-toast-stack.ts', 'toast-tutorial-chip'],
  ])('%s renders demoChip(…, "%s")', (file, testid) => {
    const src = read(file);
    expect(src).toMatch(new RegExp(`demoChip\\([^)]*'${testid}'\\)`));
    expect(src).not.toMatch(new RegExp(`<hud-chip[^>]*data-testid="${testid}"`));
  });
});

describe('tab-preferences (G6, G9): no sl-change relay', () => {
  it('conditions.ts hears Shoelace events, so the relay is gone', () => {
    expect(read('src/stages/settings/tab-preferences.ts')).not.toContain('relayInput');
    expect(read('src/tutorials/conditions.ts')).toMatch(/sl-change/);
  });
});

describe('the tour card matches the coach card (G9 → G1)', () => {
  it('the bar fills by the steps done, with "Step n of m" as its value text; the key hints are kbd', () => {
    const src = read('src/shell/hud-tour.ts');
    expect(src).toMatch(/data-testid="tour-bar"[^>]*aria-valuenow=\$\{this\.i\}/);
    expect(src).toMatch(/data-testid="tour-bar"[^>]*aria-valuetext="Step \$\{this\.i \+ 1\} of \$\{n\}"/);
    expect(src).toMatch(/width: `\$\{\(this\.i \/ n\) \* 100\}%`/);
    expect(src).toMatch(/class="keys"><kbd>←<\/kbd>/);
  });
});

describe('popup edge padding (G9 → everywhere)', () => {
  it('a dropdown or select popup keeps a 16px gutter from the window edge', () => {
    expect(POPUP_EDGE).toBe(16);
    const popup = { shiftPadding: 0 };
    const dd = document.createElement('sl-dropdown');
    Object.defineProperty(dd, 'popup', { value: popup });
    const e = new CustomEvent('sl-show', { bubbles: true, composed: true });
    Object.defineProperty(e, 'composedPath', { value: () => [dd, document.body, document] });
    popupEdge(e);
    expect(popup.shiftPadding).toBe(16);
    // A tooltip is left alone.
    const tip = document.createElement('sl-tooltip');
    Object.defineProperty(tip, 'popup', { value: { shiftPadding: 0 } });
    const e2 = new CustomEvent('sl-show');
    Object.defineProperty(e2, 'composedPath', { value: () => [tip] });
    popupEdge(e2);
    expect((tip as unknown as { popup: { shiftPadding: number } }).popup.shiftPadding).toBe(0);
  });

  it('setupShoelace listens for it once, in the capture phase; Learn this has no local copy', () => {
    expect(read('src/components/shoelace.ts')).toMatch(/addEventListener\('sl-show', popupEdge, true\)/);
    expect(read('src/tutorials/hud-learn-this.ts')).not.toContain('shiftPadding');
  });
});

describe('mission Delete hint (G3 → merge)', () => {
  it('hud-confirm-delete takes a hint for its tooltip; the mission Delete says it keeps the PDF on disk', async () => {
    const el = await mount<HudConfirmDelete>('<hud-confirm-delete icon-only item="x" hint="Delete x (keeps the PDF on disk)"></hud-confirm-delete>');
    expect(el.shadowRoot!.querySelector('sl-tooltip')!.getAttribute('content')).toBe('Delete x (keeps the PDF on disk)');
    const resumes = read('src/stages/resumes/hud-stage-resumes.ts');
    expect(resumes).toMatch(/<hud-confirm-delete[^>]*hint="[^"]*keeps the PDF on disk[^"]*"/);
  });
});

describe('Show me on a two-step delete (G5 confirm x G7 tutorial)', () => {
  it('pressInner presses the action twice, not the armed Cancel', async () => {
    const { vi } = await import('vitest');
    const rects = vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    try {
      const { pressInner } = await import('../src/tutorials/catalogue/settings/helpers');
      const el = await mount<HudConfirmDelete>('<hud-confirm-delete data-tutorial="x-delete" item="x"></hud-confirm-delete>');
      let confirmed = 0;
      el.addEventListener('hud-confirm', () => confirmed++);
      await pressInner('x-delete');
      await el.updateComplete;
      await pressInner('x-delete');
      expect(confirmed).toBe(1);
    } finally {
      rects.mockRestore();
    }
  });
});

describe('Show me on an sl-select fires what a real pick fires (no stage relay since the merge)', () => {
  // Importing the tutorial catalogue loads modules that fetch app data; happy-dom would send those
  // requests to localhost:3000 (no server in unit tests) and report unhandled ECONNREFUSED rejections.
  beforeAll(async () => {
    const { vi } = await import('vitest');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })));
  });
  afterAll(async () => {
    const { vi } = await import('vitest');
    vi.unstubAllGlobals();
  });
  /** A stand-in select: a host with options whose `value` is set, as sl-option's is. */
  function fakeSelect(tutorial: string): HTMLElement & { value: string } {
    const host = document.createElement('x-select') as HTMLElement & { value: string };
    host.setAttribute('data-tutorial', tutorial);
    host.value = 'any';
    for (const v of ['any', 'junior', 'senior']) {
      const o = document.createElement('sl-option') as HTMLElement & { value: string };
      // Set the value the way the element expects: through its reflected attribute, and through its
      // own accessor once sl-option is defined. Object.defineProperty would shadow Lit's accessor
      // (an unhandled class-field-shadowing error after the test).
      o.setAttribute('value', v);
      if (customElements.get('sl-option')) o.value = v;
      else Object.defineProperty(o, 'value', { value: v, configurable: true });
      host.append(o);
    }
    document.body.append(host);
    return host;
  }

  it.each([
    ['Preferences seniority (pickOption)', 'prefs-seniority', async () => {
      const { settingsPreferences } = await import('../src/tutorials/catalogue/settings/preferences');
      const step = settingsPreferences.steps.find((s) => s.id === 'seniority') as { showMe: () => Promise<void> };
      await step.showMe();
    }],
    ['a Settings tab select (chooseSl)', 'x-pick', async () => {
      const { chooseSl } = await import('../src/tutorials/catalogue/settings/helpers');
      await chooseSl('x-pick', (opts, cur) => opts.find((o) => o !== cur));
    }],
  ])('%s: sl-input, then sl-change', async (_name, tutorial, run) => {
    const { vi } = await import('vitest');
    const rects = vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    try {
      const el = fakeSelect(tutorial);
      const seen: string[] = [];
      for (const t of ['sl-input', 'sl-change']) el.addEventListener(t, () => seen.push(t));
      await (run as () => Promise<void>)();
      expect(el.value).not.toBe('any');
      expect(seen).toEqual(['sl-input', 'sl-change']);
    } finally {
      rects.mockRestore();
    }
  });
});
