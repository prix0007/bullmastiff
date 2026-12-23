// UI audit round 12, group 8 (the palette, the Welcome tour and announcements): a9-2, a9-3, a9-4,
// a1-2, a1-3, a1-5, fixed test-first. The Brave checks are e2e/round12-g8.spec.js.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/palette/hud-palette';
import '../src/shell/hud-tour';
import type { HudPalette } from '../src/palette/hud-palette';
import type { HudTour } from '../src/shell/hud-tour';
import { arrange, resetRecent, type PaletteItem } from '../src/palette/palette-model';
import { staticItems } from '../src/palette/palette-actions';
import { TOUR_STEPS } from '../src/shell/tour-steps';
import { announce, resetAnnouncements } from '../src/lib/announce';
import { deep, fakeFetch, until } from './fake-fetch';
import { ensureSrStatus, srStatus } from './helpers';

const ids = (xs: readonly PaletteItem[]) => xs.map((x) => x.id);

describe('a9-2: a Settings tab outranks a tutorial that matches as well', () => {
  afterEach(() => resetRecent());

  for (const q of ['profile', 'connections', 'privacy', 'set']) {
    it(`"${q}": a Settings destination comes first and the tutorials after the Settings tabs`, () => {
      const list = arrange(staticItems(), q).filter((it) => it.id !== 'search-jobs');
      const msg = ids(list).join(', ');
      expect(list[0]?.group === 'Settings' || list[0]?.id === 'go:settings', msg).toBe(true);
      // Ties (the same match tier) put the tutorials after the Settings tabs.
      // Only the Settings tabs in the same tier (a word match); a fuzzy-only match ("Resume defaults"
      // for "set", add-resume-build-options) ranks lower by design.
      const lastSetting = list.map((it) => (it.id === 'go:settings' || (it.group === 'Settings' && it.title.toLowerCase().includes(q)))).lastIndexOf(true);
      const firstTutorial = list.findIndex((it) => it.group === 'Tutorials');
      if (firstTutorial >= 0) expect(firstTutorial, msg).toBeGreaterThan(lastSetting);
    });
  }

  it('with no query the Tutorials group still comes right after Actions (design D13)', () => {
    const groups = [...new Set(arrange(staticItems(), '').map((it) => it.group))];
    expect(groups.indexOf('Tutorials')).toBe(groups.indexOf('Actions') + 1);
  });
});

describe('the palette element (a9-3, a9-4, a1-5)', () => {
  let el: HudPalette;

  beforeEach(async () => {
    ensureSrStatus();
    resetAnnouncements();
    fakeFetch({
      'GET /api/applications': () => [],
      'GET /api/jobs/shortlist': () => ({ items: [] }),
      'GET /api/saved-searches': () => ({ items: [], limit: 20 }),
    });
    el = document.createElement('hud-palette') as HudPalette;
    document.body.append(el);
    await el.updateComplete;
  });

  afterEach(() => {
    vi.useRealTimers();
    el.remove();
    document.getElementById('main')?.remove();
    resetRecent();
    resetAnnouncements();
  });

  it('a9-3: the dialog is aria-modal and the field is named "Search or jump"', async () => {
    el.show();
    await el.updateComplete;
    expect(deep(el, 'dialog')?.getAttribute('aria-modal')).toBe('true');
    expect(deep(el, '[data-testid="palette-input"]')?.getAttribute('aria-label')).toBe('Search or jump');
  });

  it('a9-4: opened from the page body, Esc puts focus on the stage heading (or #main), not on body', async () => {
    const main = document.createElement('main');
    main.id = 'main';
    main.tabIndex = -1;
    const stage = document.createElement('section');
    const h1 = document.createElement('h1');
    h1.tabIndex = -1;
    h1.textContent = 'Jobs';
    stage.append(h1);
    main.append(stage);
    document.body.append(main);
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    el.show();
    await el.updateComplete;
    await until(() => expect(document.activeElement?.getAttribute('data-testid')).toBe('palette-input'));
    el.close();
    expect(document.activeElement).not.toBe(document.body);
    expect([h1, main]).toContain(document.activeElement);
  });

  it('a1-5: a results count waiting behind the coach line is dropped when the palette closes', async () => {
    vi.useFakeTimers();
    el.show();
    await el.updateComplete;
    announce('Done. Step 2 of 4: Type pipeline, then press Enter.', { from: 'tutorial' });
    const i = deep<HTMLInputElement>(el, '[data-testid="palette-input"]')!;
    i.value = 'pipeline';
    i.dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(300);
    // Waiting behind the hold: the coach line is still what the region says.
    expect(srStatus()).toMatch(/^Done\. Step 2 of 4/);
    el.close();
    announce('Done. Step 3 of 4: Open it again with ⌘K.', { from: 'tutorial' });
    vi.advanceTimersByTime(5000);
    expect(srStatus()).toBe('Done. Step 3 of 4: Open it again with ⌘K.');
  });

  it('a1-5: while the palette stays open, the count is said after the coach line (queued, not lost)', async () => {
    vi.useFakeTimers();
    el.show();
    await el.updateComplete;
    announce('Done. Step 2 of 4: Type pipeline, then press Enter.', { from: 'tutorial' });
    const i = deep<HTMLInputElement>(el, '[data-testid="palette-input"]')!;
    i.value = 'inbox';
    i.dispatchEvent(new Event('input'));
    vi.advanceTimersByTime(300);
    expect(srStatus()).toMatch(/^Done\. Step 2 of 4/);
    vi.advanceTimersByTime(1500);
    expect(srStatus()).toMatch(/^\d+ results?$/);
  });
});

describe('a1-5: a waiting announcement can be withdrawn', () => {
  afterEach(() => {
    vi.useRealTimers();
    resetAnnouncements();
  });

  it('announce returns a cancel that drops the message if it has not been said yet', () => {
    ensureSrStatus();
    vi.useFakeTimers();
    announce('Step 1 of 2: Open it.', { from: 'tutorial' });
    const cancel = announce('6 results');
    cancel();
    vi.advanceTimersByTime(3000);
    expect(srStatus()).toBe('Step 1 of 2: Open it.');
  });
});

describe('a1-2 (since remove-ask-claude-entry-points): the tour\'s assistant step', () => {
  const step = TOUR_STEPS.find((s) => s.title === 'Your assistant')!;

  it('points at the title bar\'s Assistant button, which is on every page, so it needs no fallback', () => {
    expect(step.target).toEqual(['[data-tour="assistant"]']);
    expect(step.missing).toBeUndefined();
  });
});

describe('the tour element (a1-2, a1-3)', () => {
  let tour: HudTour;

  beforeEach(async () => {
    ensureSrStatus();
    resetAnnouncements();
    fakeFetch({ 'POST /api/account/tour': () => ({ ok: true }), 'GET /api/tutorials/progress': () => ({ items: {} }), 'PUT /api/tutorials/progress/welcome': () => ({ ok: true }) });
    tour = document.createElement('hud-tour') as HudTour;
    document.body.append(tour);
    await tour.updateComplete;
  });

  afterEach(() => {
    tour.end('none');
    tour.remove();
    location.hash = '';
    resetAnnouncements();
  });

  const card = () => tour.querySelector<HTMLElement>('[data-testid="tour-card"]')!;

  it('a1-3: the card is named with its step ("Guided tour, step 1 of N: …") and each step is announced', async () => {
    const n = TOUR_STEPS.length;
    tour.start();
    await tour.updateComplete;
    expect(card().getAttribute('aria-label')).toBe(`Guided tour, step 1 of ${n}: ${TOUR_STEPS[0]!.title}`);
    expect(srStatus()).toBe(`Guided tour started. Step 1 of ${n}: ${TOUR_STEPS[0]!.title}`);
    tour.querySelector<HTMLButtonElement>('[data-testid="tour-next"]')!.click();
    await tour.updateComplete;
    expect(card().getAttribute('aria-label')).toBe(`Guided tour, step 2 of ${n}: ${TOUR_STEPS[1]!.title}`);
    expect(srStatus()).toBe(`Step 2 of ${n}: ${TOUR_STEPS[1]!.title}`);
  });

  it('a1-2: a step whose target is missing says so (the Ask Claude step had one); the assistant step has none', async () => {
    tour.start();
    await tour.updateComplete;
    const k = TOUR_STEPS.findIndex((s) => s.title === 'Your assistant');
    for (let i = 0; i < k; i++) {
      tour.querySelector<HTMLButtonElement>('[data-testid="tour-next"]')!.click();
      await tour.updateComplete;
    }
    expect(card().getAttribute('aria-label')).toContain('Your assistant');
    expect(tour.querySelector('[data-testid="tour-missing"]')).toBeNull();
  });
});
