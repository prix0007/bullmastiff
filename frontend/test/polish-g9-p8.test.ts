// Polish G9, p8 tutorials UI audit (p8-2 ... p8-16): the hub, Learn this, the coach card and note,
// placement and the demo chip. Behaviour in Brave: e2e/polish-g9.spec.js.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'lit';
import '../src/tutorials/hud-coachmark';
import '../src/tutorials/hud-coach-inline';
import '../src/tutorials/hud-tutorials-hub';
import '../src/tutorials/hud-learn-this';
import type { HudCoachmark } from '../src/tutorials/hud-coachmark';
import type { HudTutorialsHub } from '../src/tutorials/hud-tutorials-hub';
import type { HudLearnThis } from '../src/tutorials/hud-learn-this';
import { tutorialRunner } from '../src/tutorials/runner';
import { primaryFor, tutorialsFor, TUTORIALS } from '../src/tutorials/catalogue';
import { progressStore } from '../src/tutorials/progress';
import { sandbox } from '../src/tutorials/sandbox';
import { EDGE, placeCoach, placeFinished, softAvoidRects, viewport } from '../src/tutorials/placement';
import { tutorialChip } from '../src/lib/tutorial-chip';
import type { TutorialDef } from '../src/tutorials/types';
import { $, ensureSrStatus, settle } from './helpers';
import { resetAnnouncements } from '../src/lib/announce';

const DEF: TutorialDef = {
  id: 'p8-test',
  title: 'P8 test tutorial',
  area: 'jobs',
  summary: 'For the p8 tests.',
  minutes: 1,
  entry: { stage: 'jobs' },
  sandbox: false,
  steps: [
    { kind: 'point', id: 'a', target: 'p8-a', instruction: 'Look at button A', detail: 'This is A.' },
    { kind: 'do', id: 'b', target: 'p8-b', instruction: 'Click button B', until: { kind: 'click' }, showMe: () => document.querySelector<HTMLButtonElement>('[data-tutorial="p8-b"]')?.click() },
  ],
};

beforeEach(() => {
  ensureSrStatus();
  resetAnnouncements();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      if (url === '/api/tutorials/progress' && init.method !== 'PUT') return new Response(JSON.stringify({ v: 1, progress: {}, nudges: [] }), { status: 200 });
      return new Response('{"ok":true}', { status: 200 });
    }),
  );
  progressStore.reset();
  location.hash = '#jobs';
  document.body.insertAdjacentHTML('beforeend', '<button id="trigger">Start</button><button data-tutorial="p8-a">A</button><button data-tutorial="p8-b">B</button>');
});

afterEach(() => {
  tutorialRunner.exit();
  sandbox.stop();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function coach(): Promise<HudCoachmark> {
  const el = document.createElement('hud-coachmark');
  document.body.append(el);
  await el.updateComplete;
  await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
  el.refresh();
  await settle(el);
  return el;
}

async function hub(): Promise<HudTutorialsHub> {
  await progressStore.load();
  const el = document.createElement('hud-tutorials-hub') as HudTutorialsHub;
  document.body.append(el);
  el.open = true;
  await settle(el);
  return el;
}

describe('p8-2: hub status chips have three tones', () => {
  it('New is neutral, In progress accent, Done ok', async () => {
    const [a, b, c] = TUTORIALS;
    const el = await hub();
    progressStore.set(b!.id, { status: 'in_progress', step: 0 });
    progressStore.set(c!.id, { status: 'done', step: 0 });
    await settle(el);
    const tone = (id: string) => el.shadowRoot!.querySelector(`[data-testid="tut-row"][data-id="${id}"] [data-testid="tut-status"]`)?.getAttribute('tone');
    expect(tone(a!.id)).toBe('neutral');
    expect(tone(b!.id)).toBe('accent');
    expect(tone(c!.id)).toBe('ok');
  });
});

describe('p8-3, p8-15, filter: the hub layout and controls', () => {
  it('the row title column is minmax(0, 1fr); actions move to their own row on a phone; the sticky filter has a divider', () => {
    const css = (customElements.get('hud-tutorials-hub') as unknown as { styles: Array<{ cssText: string }> }).styles.map((s) => s.cssText).join('\n');
    expect(css).toMatch(/li\.row\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\) auto/);
    expect(css).toMatch(/@media \(max-width: 599px\)[^@]*\.acts/);
    expect(css).toMatch(/\.filter-row\s*\{[^}]*border-bottom/);
  });

  it('the filter is a clearable sl-input type=search with a search icon, id and testid kept', async () => {
    const el = await hub();
    const f = el.shadowRoot!.querySelector('#tut-filter')!;
    expect(f.localName).toBe('sl-input');
    expect(f.getAttribute('type')).toBe('search');
    expect(f.hasAttribute('clearable')).toBe(true);
    expect(f.getAttribute('data-testid')).toBe('tut-filter');
    expect(f.querySelector('sl-icon[slot="prefix"][name="search"]')).toBeTruthy();
  });

  it('no match: a hud-state empty state with Clear filter, which clears the filter', async () => {
    const el = await hub();
    const f = el.shadowRoot!.querySelector('#tut-filter') as HTMLElement & { value: string };
    f.value = 'zzzz-nothing';
    f.dispatchEvent(new Event('sl-input'));
    await settle(el);
    const empty = el.shadowRoot!.querySelector('[data-testid="tut-empty"]')!;
    expect(empty.localName).toBe('hud-state');
    const clear = empty.querySelector<HTMLButtonElement>('[data-testid="tut-clear-filter"]')!;
    expect(clear.textContent).toContain('Clear filter');
    clear.click();
    await settle(el);
    expect(el.shadowRoot!.querySelector('[data-testid="tut-empty"]')).toBeNull();
  });
});

describe('p8-4: Learn this is a split button with badge statuses and a "Starts here" mark', () => {
  it('groups both buttons in an sl-button-group; the main button tooltip is an sl-tooltip (no title=)', async () => {
    await progressStore.load();
    const area = ['resumes', 'jobs', 'outreach'].find((a) => tutorialsFor(a).length > 1)!;
    const el = document.createElement('hud-learn-this') as HudLearnThis;
    el.area = area;
    document.body.append(el);
    await settle(el);
    const group = el.shadowRoot!.querySelector('sl-button-group')!;
    expect(group).toBeTruthy();
    expect(group.querySelector('[data-testid="learn-this"]')).toBeTruthy();
    expect(group.querySelector('[data-testid="learn-this-more"]')).toBeTruthy();
    const main = $(el, '[data-testid="learn-this"]');
    expect(main.hasAttribute('title')).toBe(false);
    expect(main.closest('sl-tooltip')).toBeTruthy();
    const items = [...el.shadowRoot!.querySelectorAll('sl-menu-item')];
    expect(items[0]!.querySelector('[slot="suffix"] sl-badge')?.textContent?.trim()).toBe('New');
    const primary = primaryFor(area)!;
    const here = items.find((i) => i.getAttribute('value') === primary.id)!;
    expect(here.querySelector('[data-testid="learn-this-here"]')?.textContent).toContain('Starts here');
    expect(here.getAttribute('aria-label')).toContain('starts here');
  });
});

describe('p8-5, p8-10, p8-13: the coach card', () => {
  it('fills the bar by (n-1)/total, says "Step n of m", and puts the primary last with Skip quiet on the left', async () => {
    const el = await coach();
    const bar = $(el, '[data-testid="coach-bar"] > span');
    expect(bar.style.width).toBe('0%');
    expect($(el, '[data-testid="coach-progress"]').textContent?.trim()).toBe('Step 1 of 2');
    const acts = [...el.shadowRoot!.querySelectorAll('.actions button')].map((b) => b.getAttribute('data-testid'));
    expect(acts.at(-1)).toBe('coach-next');
    expect(acts.indexOf('coach-skip')).toBeLessThan(acts.indexOf('coach-back'));
    expect(acts).toContain('coach-restart');
  });

  it('has no title= tooltips on its buttons (sl-tooltip instead)', async () => {
    const el = await coach();
    for (const b of el.shadowRoot!.querySelectorAll('button')) expect(b.hasAttribute('title'), b.getAttribute('data-testid') ?? '').toBe(false);
    expect($(el, '[data-testid="coach-exit"]').closest('sl-tooltip')).toBeTruthy();
  });
});

describe('p8-12: the finished card', () => {
  it('keeps the header x, a full --ok bar and an ok check icon', async () => {
    const el = await coach();
    await tutorialRunner.ack();
    document.querySelector<HTMLButtonElement>('[data-tutorial="p8-b"]')!.click();
    await vi.waitFor(async () => {
      await settle(el);
      expect($(el, '[data-testid="coach-progress"]').textContent).toContain('Finished');
    });
    expect(el.shadowRoot!.querySelector('[data-testid="coach-exit"]')).toBeTruthy();
    const bar = el.shadowRoot!.querySelector('[data-testid="coach-bar"]')!;
    expect(bar.classList.contains('ok')).toBe(true);
    expect((bar.querySelector('span') as HTMLElement).style.width).toBe('100%');
    expect(el.shadowRoot!.querySelector('[data-testid="coach-title"] sl-icon.ok')).toBeTruthy();
  });
});

describe('p8-9, p8-10: the inline coach note', () => {
  it('has a thin bar, an x Exit, Restart, the same order as the card, and reserves the status line only for a hands-on step', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const note = document.createElement('hud-coach-inline');
    host.append(note);
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
    await settle(note as unknown as HudCoachmark);
    const r = note.shadowRoot!;
    expect(r.querySelector('[data-testid="coach-inline-bar"]')).toBeTruthy();
    const exit = r.querySelector('[data-testid="coach-inline-exit"]')!;
    expect(exit.classList.contains('icon-only')).toBe(true);
    expect(exit.getAttribute('aria-label')).toMatch(/Exit tutorial/);
    const acts = [...r.querySelectorAll('.row button')].map((b) => b.getAttribute('data-testid'));
    expect(acts).toEqual(['coach-inline-skip', 'coach-inline-restart', 'coach-inline-back', 'coach-inline-next']);
    // A read step: no empty status line.
    expect(r.querySelector('[data-testid="coach-inline-status"]')).toBeNull();
    await tutorialRunner.ack();
    await vi.waitFor(async () => {
      await settle(note as unknown as HudCoachmark);
      expect(r.querySelector('[data-testid="coach-inline-show"]')).toBeTruthy();
    });
    expect(r.querySelector('[data-testid="coach-inline-status"]')).toBeTruthy();
  });

  it('the instruction is --fs-md', () => {
    const css = (customElements.get('hud-coach-inline') as unknown as { styles: Array<{ cssText: string }> }).styles.map((s) => s.cssText).join('\n');
    expect(css).toMatch(/\.instr\s*\{[^}]*font-size: var\(--fs-md\)/);
  });
});

describe('p8-6, p8-7: placement', () => {
  it('keeps a 16px edge', () => {
    expect(EDGE).toBe(16);
    const p = placeCoach({ left: 600, top: 300, right: 700, bottom: 340 }, { w: 360, h: 260 }, { w: 1440, h: 900 }, [], []);
    expect(p.x).toBeGreaterThanOrEqual(16);
    const f = placeFinished(null, { w: 360, h: 200 }, { w: 1440, h: 900 }, [], { left: 0, top: 0, right: 1440, bottom: 900 });
    expect(f.x).toBe(16);
    expect(900 - (f.y + 200)).toBe(16);
  });

  it('centres the card on a phone', () => {
    const p = placeCoach({ left: 20, top: 500, right: 200, bottom: 540 }, { w: 358, h: 260 }, { w: 390, h: 844 }, [], []);
    expect(p.x).toBe(16);
    const q = placeCoach({ left: 20, top: 500, right: 200, bottom: 540 }, { w: 300, h: 260 }, { w: 390, h: 844 }, [], []);
    expect(q.x).toBe(45);
  });

  it('starts the top band below --tut-sticky-top', () => {
    const t = { left: 100, top: 700, right: 1300, bottom: 860 };
    const plain = placeCoach(t, { w: 360, h: 260 }, { w: 1440, h: 900 }, [], [], { top: 0 });
    const banner = placeCoach(t, { w: 360, h: 260 }, { w: 1440, h: 900 }, [], [], { top: 40 });
    expect(banner.y).toBeGreaterThanOrEqual(plain.y);
    expect(banner.y).toBeGreaterThanOrEqual(48 + 40 + 16);
  });

  it('measures the viewport without the scrollbar and lists the sandbox banner and tab strips as soft rects', () => {
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1425 });
    expect(viewport().w).toBe(1425);
    document.body.insertAdjacentHTML('beforeend', '<div data-testid="tutorial-banner">Demo</div><div role="tablist">tabs</div>');
    for (const el of document.querySelectorAll<HTMLElement>('[data-testid="tutorial-banner"], [role="tablist"]'))
      el.getBoundingClientRect = () => ({ left: 0, top: 50, right: 800, bottom: 90, width: 800, height: 40, x: 0, y: 50, toJSON: () => ({}) });
    expect(softAvoidRects({ w: 1440, h: 900 })).toHaveLength(2);
  });
});

describe('the strict CSP (style-src self): no style="…" attribute in tutorial templates', () => {
  it('sets inline values through styleProps (the CSSOM) only', async () => {
    const { readFileSync } = await import('node:fs');
    for (const f of ['src/tutorials/hud-coach-inline.ts', 'src/tutorials/hud-coachmark.ts', 'src/tutorials/hud-learn-this.ts', 'src/tutorials/hud-tutorials-hub.ts', 'src/lib/tutorial-chip.ts'])
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/style="/);
  });
});

describe('p8-16: one demo chip', () => {
  it('is a small sl-tag with a mortarboard icon, testid kept', () => {
    const div = document.createElement('div');
    render(tutorialChip({ tutorial: true }, 'contact'), div);
    const tag = div.querySelector('sl-tag')!;
    expect(tag).toBeTruthy();
    expect(tag.getAttribute('size')).toBe('small');
    expect(tag.getAttribute('data-testid')).toBe('tutorial-chip');
    expect(tag.querySelector('sl-icon[name="mortarboard"]')).toBeTruthy();
    expect(tag.textContent).toContain('Tutorial');
  });
});
