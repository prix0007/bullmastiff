// Round 12, group 0 (the tutorial engine): one step UI at a time, a docked waiting card with a
// spinner, Settings tabs as "away", focus after a tutorial without a trigger, Back in the inline
// note, and a "Done, moving on…" state between an action and the next step.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/tutorials/hud-coachmark';
import '../src/tutorials/hud-coach-inline';
import type { HudCoachmark } from '../src/tutorials/hud-coachmark';
import { tutorialRunner } from '../src/tutorials/runner';
import { TutorialEngine, type EngineView } from '../src/tutorials/engine';
import { progressStore } from '../src/tutorials/progress';
import { sandbox } from '../src/tutorials/sandbox';
import type { TutorialDef } from '../src/tutorials/types';
import { resetAnnouncements } from '../src/lib/announce';
import { $, ensureSrStatus, settle, shadow } from './helpers';

type El = HTMLElement & { updateComplete: Promise<boolean> };

const DEF: TutorialDef = {
  id: 'g0-test',
  title: 'G0 test tutorial',
  area: 'jobs',
  summary: 'For the round-12 engine tests.',
  minutes: 1,
  entry: { stage: 'jobs' },
  sandbox: false,
  steps: [
    { kind: 'point', id: 'a', target: 'g0-a', instruction: 'Look at button A' },
    { kind: 'do', id: 'b', target: 'g0-missing', instruction: 'Wait for the missing one', until: { kind: 'click' }, showMe: () => undefined },
  ],
};

const SETTINGS: TutorialDef = {
  id: 'g0-settings',
  title: 'G0 settings tutorial',
  area: 'settings',
  summary: 'A Settings tab tutorial.',
  minutes: 1,
  entry: { stage: 'settings', sub: 'account' },
  sandbox: false,
  steps: [{ kind: 'do', id: 'a', target: 'g0-account-only', instruction: 'Type your name', until: { kind: 'click' }, showMe: () => undefined }],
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
  sandbox.delayMs = 0;
  location.hash = '#jobs';
  document.body.insertAdjacentHTML('beforeend', '<button id="trigger">Start it</button><button data-tutorial="g0-a">A</button>');
});

afterEach(() => {
  tutorialRunner.exit();
  sandbox.stop();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

async function coach(): Promise<HudCoachmark> {
  const el = document.createElement('hud-coachmark');
  document.body.append(el);
  await el.updateComplete;
  return el;
}

describe('one step UI at a time (a2-2, a3-2, a5-1, a7-1)', () => {
  it('while a panel shows the step itself (hud-coach-inline), the floating card is hidden and inert, and comes back after', async () => {
    const el = await coach();
    const panel = document.createElement('div');
    const inline = document.createElement('hud-coach-inline') as El;
    panel.append(inline);
    document.body.append(panel);
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
    await inline.updateComplete;
    el.refresh();
    await settle(el);
    expect(shadow(inline).querySelector('[data-testid="coach-inline"]')).not.toBeNull();
    expect(el.hidden).toBe(true);
    expect(el.inert).toBe(true);
    // No second dialog with its own Show me in the accessibility tree: the host is display:none.
    expect(getComputedStyle(el).display).toBe('none');
    panel.remove();
    el.refresh();
    await settle(el);
    expect(el.hidden).toBe(false);
    expect(el.inert).toBe(false);
    expect(getComputedStyle(el).display).not.toBe('none');
  });

  it('the inline note tells the coach mark at once when it shows (no 250 ms flash of two cards)', async () => {
    const el = await coach();
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
    await settle(el);
    expect(el.hidden).toBe(false);
    const inline = document.createElement('hud-coach-inline') as El;
    document.body.append(inline);
    await inline.updateComplete;
    await settle(el);
    expect(el.hidden).toBe(true);
  });
});

describe('the waiting state (a4-3, a3-3, a5-1)', () => {
  it('is docked (never centred), busy with a spinner, and has no 0px Go to control', async () => {
    const el = await coach();
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') }, 1);
    el.refresh();
    await settle(el);
    const card = $(el, '[data-testid="coach"]');
    expect($(el, '[data-testid="coach-waiting"]').textContent).toContain('Waiting for this control to appear');
    expect(card.getAttribute('aria-busy')).toBe('true');
    expect(shadow(el).querySelector('[data-testid="coach-waiting"] .spin')).not.toBeNull();
    expect(card.dataset.side).not.toBe('centre');
    expect(card.style.transform).toBe('none');
    expect(shadow(el).querySelector('[data-testid="coach-goto"]')).toBeNull();
  });

  it('says what the app is doing when a busy part names it (data-tutorial-busy: "Writing the draft…")', async () => {
    const el = await coach();
    document.body.insertAdjacentHTML('beforeend', '<div role="status" data-tutorial-busy="Writing the draft…">Writing…</div>');
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') }, 1);
    el.refresh();
    await settle(el);
    expect($(el, '[data-testid="coach-waiting"]').textContent).toContain('Writing the draft…');
  });

  it('a found target clears the busy state and shows Go to control', async () => {
    const el = await coach();
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
    el.refresh();
    await settle(el);
    expect($(el, '[data-testid="coach"]').getAttribute('aria-busy')).toBe('false');
    expect(shadow(el).querySelector('[data-testid="coach-goto"]')).not.toBeNull();
  });
});

describe('a different Settings tab is "away" (a8-2)', () => {
  it('says which tab the step is on and Take me there opens it', async () => {
    const el = await coach();
    await tutorialRunner.startDef(SETTINGS, { trigger: document.getElementById('trigger') });
    location.hash = '#settings-profile';
    el.refresh();
    await settle(el);
    expect(shadow(el).querySelector('[data-testid="coach-waiting"]')).toBeNull();
    expect($(el, '[data-testid="coach-away"]').textContent).toContain('This step is on Account');
    $(el, '[data-testid="coach-take-me"]').click();
    expect(location.hash).toBe('#settings-account');
  });

  it('on the right tab, a missing control is waited for, not "away"', async () => {
    const el = await coach();
    await tutorialRunner.startDef(SETTINGS, { trigger: document.getElementById('trigger') });
    location.hash = '#settings-account';
    el.refresh();
    await settle(el);
    expect(shadow(el).querySelector('[data-testid="coach-away"]')).toBeNull();
    expect(shadow(el).querySelector('[data-testid="coach-waiting"]')).not.toBeNull();
  });
});

describe('focus after a tutorial started without a trigger (a1-4)', () => {
  it('goes to the main region, not the page body', async () => {
    const main = document.createElement('main');
    main.id = 'main';
    main.tabIndex = -1;
    document.body.append(main);
    const el = await coach();
    await tutorialRunner.startDef(DEF);
    await settle(el);
    tutorialRunner.exit();
    await settle(el);
    expect(document.activeElement).toBe(main);
  });

  it("goes to the current stage's heading when there is one", async () => {
    const main = document.createElement('main');
    main.id = 'main';
    main.tabIndex = -1;
    const stage = document.createElement('hud-stage-jobs');
    const h1 = document.createElement('h1');
    h1.tabIndex = -1;
    (stage as HTMLElement & { focusHeading(): void }).focusHeading = () => h1.focus();
    stage.append(h1);
    main.append(stage);
    document.body.append(main);
    await tutorialRunner.startDef(DEF);
    tutorialRunner.exit();
    expect(document.activeElement).toBe(h1);
  });
});

describe('Back in the inline note (a7-5)', () => {
  it('is there, disabled on step 1, and goes back a step', async () => {
    const inline = document.createElement('hud-coach-inline') as El;
    document.body.append(inline);
    await tutorialRunner.startDef(DEF, { trigger: null });
    await inline.updateComplete;
    const back = () => shadow(inline).querySelector<HTMLButtonElement>('[data-testid="coach-inline-back"]');
    expect(back()?.disabled).toBe(true);
    await tutorialRunner.ack();
    await inline.updateComplete;
    expect(shadow(inline).querySelector('[data-testid="coach-inline-title"]')?.textContent).toBe('Wait for the missing one');
    expect(back()?.disabled).toBe(false);
    back()!.click();
    await settle();
    await inline.updateComplete;
    expect(shadow(inline).querySelector('[data-testid="coach-inline-title"]')?.textContent).toBe('Look at button A');
  });
});

describe('"Done, moving on…" between the action and the next step (a8-4)', () => {
  it('the engine marks the step as advancing at once, while the next step gets ready', async () => {
    let met: (() => void) | null = null;
    let ready: () => void = () => undefined;
    const engine = new TutorialEngine({
      announce: () => undefined,
      save: () => undefined,
      sandbox: () => undefined,
      watch: (_u, _t, done) => {
        met = done;
        return () => undefined;
      },
    });
    const def: TutorialDef = {
      ...DEF,
      steps: [
        { kind: 'do', id: 'one', target: 'x', instruction: 'Do it', until: { kind: 'click' }, showMe: () => undefined },
        { kind: 'point', id: 'two', target: 'y', instruction: 'Next one', setup: () => new Promise<void>((r) => (ready = r)) },
      ],
    };
    await engine.start(def);
    met!();
    await Promise.resolve();
    const v = engine.view.get() as Extract<EngineView, { kind: 'step' }>;
    expect(v.kind).toBe('step');
    expect(v.index).toBe(0);
    expect(v.advancing).toBe(true);
    ready();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    const next = engine.view.get() as Extract<EngineView, { kind: 'step' }>;
    expect(next.index).toBe(1);
    expect(next.advancing).toBeFalsy();
  });

  it('the card and the inline note show it, busy', async () => {
    const el = await coach();
    const inline = document.createElement('hud-coach-inline') as El;
    const v = { kind: 'step', def: DEF, index: 0, step: DEF.steps[0], number: 1, total: 2, error: null, advancing: true } as EngineView;
    await tutorialRunner.startDef(DEF, { trigger: null });
    (tutorialRunner.view as unknown as { set(v: EngineView): void }).set(v);
    await settle(el);
    expect($(el, '[data-testid="coach-advancing"]').textContent).toContain('Done, moving on');
    expect($(el, '[data-testid="coach"]').getAttribute('aria-busy')).toBe('true');
    document.body.append(inline);
    await inline.updateComplete;
    expect(shadow(inline).querySelector('[data-testid="coach-inline-advancing"]')?.textContent).toContain('Done, moving on');
  });
});
