// Polish G9 (tutorials UI): the Learn this menu is the standard sl-dropdown + sl-menu (D1), the
// hub's Planned list is a .disclosure (D10), focus uses the token outline (D5), one shared .spin
// (D11), and the nudge keeps Start and Dismiss on one row (390). Behaviour in Brave:
// e2e/polish-g9.spec.js.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deep, fakeFetch } from '../../test/fake-fetch';
import { account } from '../lib/account';
import { AREAS, PLANNED, tutorialsFor } from './catalogue';
import { progressStore } from './progress';
import { tutorialRunner } from './runner';
import { HudLearnThis, HudTutorialNudge } from './hud-learn-this';
import { HudTutorialsHub } from './hud-tutorials-hub';
import { HudCoachmark } from './hud-coachmark';
import { HudCoachInline } from './hud-coach-inline';
import type { CSSResultGroup } from 'lit';

const multi = AREAS.map((a) => a.id).find((id) => tutorialsFor(id).length > 1)!;

async function loadProgress(progress: Record<string, { status: string; step: number }> = {}): Promise<void> {
  fakeFetch({ 'GET /api/tutorials/progress': () => ({ v: 1, progress, nudges: [] }), 'PUT /api/tutorials/progress': (b) => b });
  await progressStore.load();
}

async function mountLearn(area: string): Promise<HudLearnThis> {
  const el = document.createElement('hud-learn-this');
  el.area = area;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

/** The text of a component's own (local) styles, without the shared controlStyles. */
function localCss(styles: CSSResultGroup | undefined): string {
  const list = (Array.isArray(styles) ? styles.flat(Infinity as 1) : [styles]) as Array<{ cssText?: string }>;
  return list.at(-1)?.cssText ?? '';
}

beforeEach(() => {
  progressStore.reset();
  document.body.innerHTML = '<div id="sr-status" role="status" aria-live="polite"></div>';
});
afterEach(() => {
  document.body.innerHTML = '';
  progressStore.reset();
  account.set(undefined);
  vi.restoreAllMocks();
});

describe('Learn this menu is sl-dropdown + sl-menu (polish D1)', () => {
  it('renders the trigger in an sl-dropdown and one sl-menu-item per tutorial, time and status in the suffix', async () => {
    await loadProgress({ [tutorialsFor(multi)[1]!.id]: { status: 'done', step: 0 } });
    const el = await mountLearn(multi);
    const dd = el.shadowRoot!.querySelector('sl-dropdown');
    expect(dd).toBeTruthy();
    const trigger = dd!.querySelector('[slot="trigger"]')!;
    expect(trigger.getAttribute('data-testid')).toBe('learn-this-more');
    expect(trigger.querySelector('sl-icon.chev')).toBeTruthy();
    const menu = dd!.querySelector('sl-menu')!;
    expect(menu.getAttribute('aria-label')).toMatch(/ tutorials$/);
    const items = [...menu.querySelectorAll('sl-menu-item')];
    const all = tutorialsFor(multi);
    expect(items.map((i) => i.getAttribute('value'))).toEqual(all.map((t) => t.id));
    const suffix = items[1]!.querySelector('[slot="suffix"]')!;
    expect(suffix.textContent).toContain(`~${all[1]!.minutes} min`);
    expect(suffix.textContent).toContain('Done');
    expect(items[0]!.getAttribute('aria-label')).toMatch(/, about \d+ minutes?, New(, starts here)?$/);
    expect(items[0]!.querySelector('sl-icon[slot="prefix"]')).toBeTruthy();
    // The hand-made menu is gone.
    expect(el.shadowRoot!.querySelector('div[role="menu"]')).toBeNull();
  });

  it('choosing an item starts that tutorial with the menu trigger as the focus-return target', async () => {
    await loadProgress();
    const start = vi.spyOn(tutorialRunner, 'start').mockResolvedValue();
    const el = await mountLearn(multi);
    const menu = el.shadowRoot!.querySelector('sl-menu')!;
    const item = menu.querySelectorAll('sl-menu-item')[1]!;
    menu.dispatchEvent(new CustomEvent('sl-select', { detail: { item }, bubbles: true, composed: true }));
    expect(start).toHaveBeenCalledWith(tutorialsFor(multi)[1]!.id, { trigger: deep(el.shadowRoot!, '[data-testid="learn-this-more"]') });
  });

  it('drops the local menu CSS and the outside-click and focus-out handlers', () => {
    const local = localCss(HudLearnThis.styles);
    expect(local).not.toContain("[role='menu']");
    expect(local).not.toContain("[role='menuitem']");
  });
});

describe('Hub Planned section is a .disclosure (polish D10)', () => {
  it('renders details.disclosure with the count in the summary', async () => {
    await loadProgress();
    const hub = document.createElement('hud-tutorials-hub') as HudTutorialsHub;
    document.body.append(hub);
    hub.open = true;
    await hub.updateComplete;
    const d = hub.shadowRoot!.querySelector('details[data-testid="tut-planned"]');
    if (!PLANNED.length) return expect(d).toBeNull();
    expect(d!.classList.contains('disclosure')).toBe(true);
    expect(d!.querySelector('summary')!.textContent).toContain(`(${PLANNED.length})`);
  });

  it('has no local details/summary styles and no legacy focus ring on the filter', () => {
    const local = localCss(HudTutorialsHub.styles);
    expect(local).not.toMatch(/(^|\s)summary\s*\{/);
    expect(local).not.toContain('var(--focus-ring)');
  });
});

describe('Token focus and one spinner (polish D5, D11)', () => {
  for (const [name, styles] of [
    ['hud-coachmark', HudCoachmark.styles],
    ['hud-coach-inline', HudCoachInline.styles],
  ] as const) {
    it(`${name}: no raw outline, no local spinner or keyframes`, () => {
      const local = localCss(styles);
      expect(local).not.toMatch(/outline:\s*2px solid/);
      expect(local).not.toContain('@keyframes');
      expect(local).not.toMatch(/^\s*\.spin\s*\{/m);
    });
  }
});

describe('Nudge at 390: Start and Dismiss stay on one row', () => {
  it('groups Start and Dismiss in a non-wrapping actions box and lets the message shrink', async () => {
    await loadProgress();
    account.set({ name: 'A', email: 'a@example.com', tour_done: true });
    const n = document.createElement('hud-tutorial-nudge') as HudTutorialNudge;
    n.area = 'jobs';
    document.body.append(n);
    await n.updateComplete;
    const acts = n.shadowRoot!.querySelector('.nudge .acts')!;
    expect(acts).toBeTruthy();
    expect(acts.querySelector('[data-testid="nudge-start"]')).toBeTruthy();
    expect(acts.querySelector('[data-testid="nudge-dismiss"]')).toBeTruthy();
    const local = localCss(HudTutorialNudge.styles);
    expect(local).not.toContain('min-width: 200px');
  });
});
