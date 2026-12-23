import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/tutorials/hud-coachmark';
import '../src/tutorials/hud-tutorials-hub';
import '../src/tutorials/hud-learn-this';
import type { HudCoachmark } from '../src/tutorials/hud-coachmark';
import { modalCheck } from '../src/tutorials/modal-host';
import { coverCheck } from '../src/tutorials/hud-coachmark';
import type { HudTutorialsHub } from '../src/tutorials/hud-tutorials-hub';
import type { HudLearnThis, HudTutorialNudge } from '../src/tutorials/hud-learn-this';
import { tutorialRunner } from '../src/tutorials/runner';
import { AREAS, primaryFor } from '../src/tutorials/catalogue';
import { progressStore } from '../src/tutorials/progress';
import { sandbox } from '../src/tutorials/sandbox';
import { account } from '../src/lib/account';
import { tutorialItems } from '../src/palette/palette-actions';
import { GROUPS } from '../src/palette/palette-model';
import type { TutorialDef } from '../src/tutorials/types';
import { $, ensureSrStatus, settle, shadow, srStatus } from './helpers';
import { resetAnnouncements } from '../src/lib/announce';

const DEF: TutorialDef = {
  id: 'ui-test',
  title: 'UI test tutorial',
  area: 'jobs',
  summary: 'For the coach-mark tests.',
  minutes: 1,
  entry: { stage: 'jobs' },
  sandbox: false,
  steps: [
    { kind: 'point', id: 'a', target: 'ui-a', instruction: 'Look at button A', detail: 'This is A.' },
    { kind: 'do', id: 'b', target: 'ui-b', instruction: 'Click button B', until: { kind: 'click' }, showMe: () => document.querySelector<HTMLButtonElement>('[data-tutorial="ui-b"]')?.click() },
    { kind: 'do', id: 'c', target: 'ui-missing', stage: 'pipeline', instruction: 'Click the missing one', until: { kind: 'click' }, showMe: () => undefined },
  ],
};

let calls: Array<{ method: string; url: string }> = [];

beforeEach(() => {
  ensureSrStatus();
  // A tutorial line from the test before holds the live region for 1.5 s (round 11, Y3).
  resetAnnouncements();
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ method: init.method ?? 'GET', url });
      if (url === '/api/tutorials/progress' && init.method !== 'PUT') return new Response(JSON.stringify({ v: 1, progress: { welcome: { status: 'done', step: 0 } }, nudges: [] }), { status: 200 });
      return new Response('{"ok":true}', { status: 200 });
    }),
  );
  progressStore.reset();
  location.hash = '#jobs';
  document.body.insertAdjacentHTML('beforeend', '<button id="trigger">Start it</button><button data-tutorial="ui-a">A</button><button data-tutorial="ui-b">B</button>');
});

afterEach(async () => {
  tutorialRunner.exit();
  sandbox.stop();
  document.body.innerHTML = '';
  account.set(undefined);
  vi.unstubAllGlobals();
});

async function coach(): Promise<HudCoachmark> {
  const el = document.createElement('hud-coachmark');
  document.body.append(el);
  await el.updateComplete;
  return el;
}

describe('hud-coachmark', () => {
  it('moves into an open modal dialog (the page behind it is inert) and back when it closes (T3)', async () => {
    const el = await coach();
    const prev = modalCheck.isModal;
    modalCheck.isModal = (d) => d.open;
    try {
      const dlg = document.createElement('dialog');
      dlg.innerHTML = '<button data-tutorial="ui-a">A in the dialog</button>';
      document.body.append(dlg);
      dlg.showModal();
      await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
      el.refresh();
      await settle(el);
      expect(el.parentElement).toBe(dlg);
      expect($(el, '[data-testid="coach-title"]').textContent?.trim()).toBe('Look at button A');
      dlg.close();
      el.refresh();
      await settle(el);
      expect(el.parentElement).toBe(document.body);
    } finally {
      modalCheck.isModal = prev;
    }
  });

  it('moves into an open Shoelace dialog too (its overlay takes every click outside it, C29)', async () => {
    const el = await coach();
    const dlg = document.createElement('sl-dialog');
    dlg.setAttribute('open', '');
    dlg.innerHTML = '<button data-tutorial="ui-a">A in the dialog</button>';
    document.body.append(dlg);
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
    el.refresh();
    await settle(el);
    expect(el.parentElement).toBe(dlg);
    dlg.removeAttribute('open');
    el.refresh();
    await settle(el);
    expect(el.parentElement).toBe(document.body);
  });

  it('waits for a Shoelace dialog to finish opening before it moves in (final-lows 5)', async () => {
    // While the dialog's panel plays its open animation (scale), the panel is the containing block
    // of the card's position: fixed, so a card placed in viewport coordinates showed off by the
    // panel's offset (off screen at 1440 under load). It moves in on sl-after-show.
    const el = await coach();
    const dlg = document.createElement('sl-dialog');
    dlg.setAttribute('open', '');
    dlg.innerHTML = '<button data-tutorial="ui-a">A in the dialog</button>';
    const root = dlg.attachShadow({ mode: 'open' });
    root.innerHTML = '<div part="panel"><slot></slot></div>';
    const panel = root.querySelector('[part="panel"]') as HTMLElement;
    let running = true;
    panel.getAnimations = () => (running ? [{ playState: 'running' } as unknown as Animation] : []);
    document.body.append(dlg);
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
    el.refresh();
    await settle(el);
    expect(el.parentElement).toBe(document.body);
    running = false;
    dlg.dispatchEvent(new CustomEvent('sl-after-show', { bubbles: true, composed: true }));
    await settle(el);
    expect(el.parentElement).toBe(dlg);
  });

  it('Tab from the heading goes to the primary action inside the card, whatever traps focus around it (T3)', async () => {
    const el = await coach();
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
    await settle(el);
    const title = $(el, '[data-testid="coach-title"]');
    title.focus();
    const e = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, composed: true, cancelable: true });
    title.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(shadow(el).activeElement?.getAttribute('data-testid')).toBe('coach-next');
  });

  it('when the Activity dock covers the step\'s control, the card says so and offers Close Activity (T3)', async () => {
    const el = await coach();
    const dock = document.createElement('div');
    dock.setAttribute('data-testid', 'activity');
    document.body.append(dock);
    const closed = vi.fn();
    dock.addEventListener('hud-close', closed);
    const prev = coverCheck.coveredBy;
    coverCheck.coveredBy = () => dock;
    try {
      await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
      el.refresh();
      await settle(el);
      expect($(el, '[data-testid="coach-covered"]').textContent).toContain('Activity covers this control');
      $(el, '[data-testid="coach-uncover"]').click();
      expect(closed).toHaveBeenCalledTimes(1);
    } finally {
      coverCheck.coveredBy = prev;
    }
  });

  it('stays out of a modal whose step note is slotted into it (the bell, the Jobs drawers, T3)', async () => {
    const el = await coach();
    const prev = modalCheck.isModal;
    modalCheck.isModal = (d) => d.open;
    try {
      // Like hud-drawer: the dialog lives in the host's shadow root and slots the host's children.
      const host = document.createElement('div');
      const root = host.attachShadow({ mode: 'open' });
      root.innerHTML = '<dialog><slot></slot></dialog>';
      host.append(document.createElement('hud-coach-inline'));
      document.body.append(host);
      root.querySelector('dialog')!.showModal();
      await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
      el.refresh();
      await settle(el);
      expect(el.parentElement).toBe(document.body);
    } finally {
      modalCheck.isModal = prev;
    }
  });

  it('when the dialog it sat in closes, focus comes back to the card (a dialog returns focus to its opener, T3)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const el = await coach();
      const opener = document.createElement('button');
      document.body.append(opener);
      const dlg = document.createElement('sl-dialog');
      dlg.setAttribute('open', '');
      document.body.append(dlg);
      await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
      el.refresh();
      await settle(el);
      expect(el.parentElement).toBe(dlg);
      $(el, '[data-testid="coach-title"]').focus();
      dlg.removeAttribute('open');
      el.refresh();
      // The dialog hands focus back to its opener as it closes...
      opener.focus();
      vi.advanceTimersByTime(400);
      await settle(el);
      // ...and the card takes it back: the learner was working in it.
      expect(shadow(el).activeElement?.getAttribute('data-testid')).toBe('coach-title');
    } finally {
      vi.useRealTimers();
    }
  });

  it('when its dialog closes by the learner\'s own button, the card takes focus back from the dialog\'s opener (T3)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const el = await coach();
      const opener = document.createElement('button');
      document.body.append(opener);
      const dlg = document.createElement('sl-dialog');
      dlg.setAttribute('open', '');
      const keep = document.createElement('button');
      dlg.append(keep);
      document.body.append(dlg);
      await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
      el.refresh();
      await settle(el);
      keep.focus();
      dlg.removeAttribute('open');
      el.refresh();
      opener.focus();
      vi.advanceTimersByTime(400);
      await settle(el);
      expect(shadow(el).activeElement?.getAttribute('data-testid')).toBe('coach-title');
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays out of a modal that shows the step itself (hud-coach-inline, T2a-5)', async () => {
    const el = await coach();
    const prev = modalCheck.isModal;
    modalCheck.isModal = (d) => d.open;
    try {
      const dlg = document.createElement('dialog');
      dlg.append(document.createElement('hud-coach-inline'));
      document.body.append(dlg);
      dlg.showModal();
      await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
      el.refresh();
      await settle(el);
      expect(el.parentElement).toBe(document.body);
    } finally {
      modalCheck.isModal = prev;
    }
  });

  it('the card column never grows past the card for a long title (T3)', () => {
    const css = (customElements.get('hud-coachmark') as unknown as { styles: Array<{ cssText: string }> }).styles.map((x) => x.cssText).join('\n');
    expect(css).toMatch(/\.card \{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
  });

  it('is a labelled non-modal dialog with the step, a progress bar, the instruction and named controls', async () => {
    const el = await coach();
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
    await settle(el);
    const card = $(el, '[data-testid="coach"]');
    expect(card.getAttribute('role')).toBe('dialog');
    expect(card.getAttribute('aria-modal')).toBe('false');
    expect(card.getAttribute('aria-label')).toBe('Tutorial: UI test tutorial');
    expect($(el, '[data-testid="coach-progress"]').textContent?.trim()).toBe('Step 1 of 3');
    const bar = $(el, '[data-testid="coach-bar"]');
    expect(bar.getAttribute('role')).toBe('progressbar');
    // Polish G9 (p8-13): the bar fills by the steps done, (n-1) of m; the text says the step.
    expect(bar.getAttribute('aria-valuenow')).toBe('0');
    expect(bar.getAttribute('aria-valuetext')).toBe('Step 1 of 3');
    expect(bar.getAttribute('aria-valuemax')).toBe('3');
    expect($(el, '[data-testid="coach-title"]').textContent?.trim()).toBe('Look at button A');
    for (const [id, name] of [
      ['coach-next', 'Next'],
      ['coach-back', 'Back'],
      ['coach-skip', 'Skip step'],
      ['coach-exit', 'Exit tutorial'],
      ['coach-restart', 'Restart'],
      ['coach-goto', 'Go to control'],
    ] as const) {
      const b = $(el, `[data-testid="${id}"]`);
      expect((b.getAttribute('aria-label') ?? b.textContent)?.replace(/\s+/g, ' ').trim(), id).toContain(name);
    }
    expect(($(el, '[data-testid="coach-back"]') as HTMLButtonElement).disabled).toBe(true);
    // The backdrop never blocks the page.
    expect(getComputedStyle($(el, '[data-testid="coach-backdrop"]')).pointerEvents).toBe('none');
    expect(shadow(el).activeElement?.getAttribute('data-testid')).toBe('coach-title');
  });

  it('a do step shows Show me as the primary action; Show me does it and the step advances', async () => {
    const el = await coach();
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
    await settle(el);
    $(el, '[data-testid="coach-next"]').click();
    await settle(el);
    expect($(el, '[data-testid="coach-title"]').textContent?.trim()).toBe('Click button B');
    const show = $(el, '[data-testid="coach-show"]');
    // button-intents: Show me is the card's one solid action, in the info blue.
    expect(show.classList.contains('info')).toBe(true);
    expect(show.classList.contains('solid')).toBe(true);
    expect(srStatus()).toBe('Done. Step 2 of 3: Click button B.');
    show.click();
    await settle(el);
    await settle(el);
    expect($(el, '[data-testid="coach-progress"]').textContent?.trim()).toBe('Step 3 of 3');
  });

  it('when the target is on another stage it says where to go and offers Take me there', async () => {
    const el = await coach();
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') }, 2);
    await settle(el);
    el.refresh();
    await settle(el);
    expect($(el, '[data-testid="coach-away"]').textContent).toContain('Go back to Pipeline to continue');
    $(el, '[data-testid="coach-take-me"]').click();
    expect(location.hash).toBe('#pipeline');
  });

  it('Esc on the coach mark exits, keeps the progress and returns focus to what started it', async () => {
    const el = await coach();
    const trigger = document.getElementById('trigger')!;
    trigger.focus();
    await tutorialRunner.startDef(DEF, { trigger });
    await settle(el);
    $(el, '[data-testid="coach"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    await settle(el);
    expect(tutorialRunner.view.get().kind).toBe('idle');
    expect(shadow(el).querySelector('[data-testid="coach"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(progressStore.entry('ui-test')).toMatchObject({ status: 'in_progress', step: 0 });
  });

  it('Alt+T moves focus to the control and back to the coach mark', async () => {
    const el = await coach();
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
    await settle(el);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '†', code: 'KeyT', altKey: true, bubbles: true }));
    expect(document.activeElement?.getAttribute('data-tutorial')).toBe('ui-a');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: '†', code: 'KeyT', altKey: true, bubbles: true }));
    expect(shadow(el).activeElement?.getAttribute('data-testid')).toBe('coach-title');
  });

  it('a failed progress save shows "Progress not saved" with Retry', async () => {
    const el = await coach();
    await tutorialRunner.startDef(DEF, { trigger: null });
    progressStore.state.update((s) => ({ ...s, saveError: 'Progress not saved' }));
    await settle(el);
    expect($(el, '[data-testid="coach-save-error"]').textContent).toContain('Progress not saved');
    expect($(el, '[data-testid="coach-save-retry"]').textContent).toContain('Retry');
  });
});

describe('hud-tutorials-hub', () => {
  async function hub(): Promise<HudTutorialsHub> {
    const el = document.createElement('hud-tutorials-hub');
    document.body.append(el);
    el.open = true;
    await el.updateComplete;
    await progressStore.load();
    await settle(el);
    return el;
  }

  it('lists the tutorials by area with duration, status and one primary action, and how many are done', async () => {
    const el = await hub();
    const rows = [...shadow(el).querySelectorAll<HTMLElement>('[data-testid="tut-row"]')];
    const ids = rows.map((r) => r.dataset.id);
    expect(ids).toContain('welcome');
    expect(ids).toContain('jobs-search');
    const welcome = rows.find((r) => r.dataset.id === 'welcome')!;
    expect(welcome.querySelector('[data-testid="tut-status"]')?.textContent).toContain('Done');
    expect(welcome.querySelector('[data-testid="tut-start"]')?.textContent).toContain('Start again');
    const jobs = rows.find((r) => r.dataset.id === 'jobs-search')!;
    expect(jobs.querySelector('[data-testid="tut-status"]')?.textContent).toContain('New');
    expect(jobs.querySelector('[data-testid="tut-duration"]')?.textContent).toMatch(/~\d+ min/);
    expect($(el, '[data-testid="tut-count"]').textContent).toMatch(/1 of \d+ done/);
    // Areas are headings.
    expect([...shadow(el).querySelectorAll('h3')].map((h) => h.textContent?.trim())).toEqual(expect.arrayContaining(['Getting started', 'Jobs & discovery']));
  });

  it('the filter narrows the list and says when nothing matches', async () => {
    const el = await hub();
    // Polish G9: the filter is an sl-input (its value and sl-input event).
    const f = $(el, '[data-testid="tut-filter"]') as HTMLInputElement;
    // Several tutorials say "search" (T2a's Save this search, T2c's Saved searches): filter on one title.
    f.value = 'search and rank';
    f.dispatchEvent(new Event('sl-input'));
    await settle(el);
    expect([...shadow(el).querySelectorAll<HTMLElement>('[data-testid="tut-row"]')].map((r) => r.dataset.id)).toEqual(['jobs-search']);
    f.value = 'zzzz';
    f.dispatchEvent(new Event('sl-input'));
    await settle(el);
    // A hud-state since polish G9 (p8): the heading is its attribute, Clear filter its action.
    expect($(el, '[data-testid="tut-empty"]').getAttribute('heading')).toContain('No tutorial matches');
  });

  it('Start closes the hub and starts that tutorial', async () => {
    const el = await hub();
    const start = vi.spyOn(tutorialRunner, 'start').mockResolvedValue();
    let closed = false;
    el.addEventListener('hud-close', () => (closed = true));
    shadow(el).querySelector<HTMLElement>('[data-testid="tut-row"][data-id="jobs-search"] [data-testid="tut-start"]')!.click();
    await settle(el);
    expect(closed).toBe(true);
    expect(start).toHaveBeenCalledWith('jobs-search', expect.anything());
  });

  it('an in-progress tutorial offers Resume and Restart', async () => {
    const el = await hub();
    progressStore.set('jobs-search', { status: 'in_progress', step: 3 });
    await settle(el);
    const row = shadow(el).querySelector<HTMLElement>('[data-testid="tut-row"][data-id="jobs-search"]')!;
    expect(row.querySelector('[data-testid="tut-status"]')?.textContent).toMatch(/In progress · step \d+ of \d+/);
    expect(row.querySelector('[data-testid="tut-start"]')?.textContent).toContain('Resume');
    expect(row.querySelector('[data-testid="tut-restart"]')).not.toBeNull();
  });

  it('a failed load still lists every tutorial (status hidden, round 12 a0-7) with an inline error and Retry', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('{"error":"down"}', { status: 500 }));
    const el = document.createElement('hud-tutorials-hub');
    document.body.append(el);
    el.open = true;
    await progressStore.load();
    await settle(el);
    expect(shadow(el).querySelectorAll('[data-testid="tut-row"]').length).toBeGreaterThanOrEqual(2);
    expect(shadow(el).querySelector('hud-error')).not.toBeNull();
    // Round 12 (a0-7): no bare "Unknown" chip on every row; the banner says the status is hidden.
    expect(shadow(el).querySelector('[data-testid="tut-status"]')).toBeNull();
  });
});

describe('Learn this and the nudge', () => {
  it('Learn this names its area and starts the area’s primary tutorial', async () => {
    const el = document.createElement('hud-learn-this') as HudLearnThis;
    el.area = 'jobs';
    document.body.append(el);
    await el.updateComplete;
    const btn = $(el, '[data-testid="learn-this"]');
    expect(btn.getAttribute('aria-label')).toBe('Learn this: Jobs tutorial');
    const start = vi.spyOn(tutorialRunner, 'start').mockResolvedValue();
    btn.click();
    expect(start).toHaveBeenCalledWith('jobs-search', { trigger: btn });
  });

  it('every stage and Settings tab has its Learn this enabled (T3: all tutorials built)', async () => {
    for (const a of AREAS.filter((x) => x.id !== 'getting-started')) {
      const el = document.createElement('hud-learn-this') as HudLearnThis;
      el.area = a.id;
      document.body.append(el);
      await el.updateComplete;
      const btn = $(el, '[data-testid="learn-this"]');
      expect(btn.getAttribute('aria-disabled'), a.id).not.toBe('true');
      const start = vi.spyOn(tutorialRunner, 'start').mockResolvedValue();
      btn.click();
      expect(start, a.id).toHaveBeenCalledWith(primaryFor(a.id)?.id, { trigger: btn });
      start.mockRestore();
      el.remove();
    }
  });

  it('an area whose tutorial is not written yet says so instead of doing nothing', async () => {
    const el = document.createElement('hud-learn-this') as HudLearnThis;
    // Every real area is built (T3): an unknown one stands for a future stage without a tutorial.
    el.area = 'future-stage';
    document.body.append(el);
    await el.updateComplete;
    const btn = $(el, '[data-testid="learn-this"]');
    expect(btn.getAttribute('aria-disabled')).toBe('true');
    const start = vi.spyOn(tutorialRunner, 'start');
    btn.click();
    expect(start).not.toHaveBeenCalled();
    expect(srStatus()).toContain('coming in this release');
  });

  async function nudge(area = 'jobs'): Promise<HudTutorialNudge> {
    account.set({ name: 'Test User', email: 'test.user@example.com', tour_done: true });
    await progressStore.load();
    const el = document.createElement('hud-tutorial-nudge') as HudTutorialNudge;
    el.area = area;
    document.body.append(el);
    await el.updateComplete;
    return el;
  }

  it('shows once for a new area tutorial, without taking focus; Dismiss is remembered', async () => {
    const trigger = document.getElementById('trigger')!;
    trigger.focus();
    const el = await nudge();
    const box = $(el, '[data-testid="tutorial-nudge"]');
    // The real duration, not a promise of one minute.
    expect(box.textContent).toMatch(/New here\? Take the \d+-minute tutorial/);
    expect(document.activeElement).toBe(trigger);
    $(el, '[data-testid="nudge-dismiss"]').click();
    await settle(el);
    expect(shadow(el).querySelector('[data-testid="tutorial-nudge"]')).toBeNull();
    expect(progressStore.nudgeDismissed('jobs')).toBe(true);
  });

  it('Start starts the tutorial and records the nudge as dismissed', async () => {
    const el = await nudge();
    const start = vi.spyOn(tutorialRunner, 'start').mockResolvedValue();
    $(el, '[data-testid="nudge-start"]').click();
    expect(start).toHaveBeenCalledWith('jobs-search', expect.anything());
    expect(progressStore.nudgeDismissed('jobs')).toBe(true);
  });

  it('is not shown before onboarding and the Welcome tour, or when the tutorial was started', async () => {
    account.set(null);
    await progressStore.load();
    const el = document.createElement('hud-tutorial-nudge') as HudTutorialNudge;
    el.area = 'jobs';
    document.body.append(el);
    await settle(el);
    expect(shadow(el).querySelector('[data-testid="tutorial-nudge"]')).toBeNull();
    account.set({ name: 'T', email: 't@example.com', tour_done: true });
    progressStore.set('jobs-search', { status: 'in_progress', step: 1 });
    await settle(el);
    expect(shadow(el).querySelector('[data-testid="tutorial-nudge"]')).toBeNull();
  });
});

describe('the palette Tutorials group', () => {
  it('comes after Actions and lists every tutorial as "Tutorial: <title>" with its status', async () => {
    expect(GROUPS.indexOf('Tutorials')).toBe(GROUPS.indexOf('Actions') + 1);
    await progressStore.load();
    const items = tutorialItems();
    expect(items.map((i) => i.title)).toEqual(expect.arrayContaining(['Tutorial: Welcome tour', 'Tutorial: Search and rank jobs']));
    expect(items.every((i) => i.group === 'Tutorials')).toBe(true);
    expect(items.find((i) => i.title === 'Tutorial: Welcome tour')?.hint).toBe('Done');
    const start = vi.spyOn(tutorialRunner, 'start').mockResolvedValue();
    await items.find((i) => i.id === 'tut:jobs-search')!.run();
    expect(start).toHaveBeenCalledWith('jobs-search', expect.anything());
  });
});
