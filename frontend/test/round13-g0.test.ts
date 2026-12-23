// Round 13, group 0 (the tutorial engine): focus that really lands on exit, "Done, moving on…" as
// soon as the learner's action is seen, "Finishing…" on the last step, the busy line in the inline
// note, and open drawers and dialogs closed when a tutorial starts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/tutorials/hud-coachmark';
import '../src/tutorials/hud-coach-inline';
import type { HudCoachmark } from '../src/tutorials/hud-coachmark';
import { tutorialRunner } from '../src/tutorials/runner';
import { TutorialEngine, type EngineHost, type EngineView } from '../src/tutorials/engine';
import { progressStore } from '../src/tutorials/progress';
import { sandbox } from '../src/tutorials/sandbox';
import type { ShownStep, TutorialDef } from '../src/tutorials/types';
import { resetAnnouncements } from '../src/lib/announce';
import { $, ensureSrStatus, settle, shadow } from './helpers';

type El = HTMLElement & { updateComplete: Promise<boolean> };
type StepView = Extract<EngineView, { kind: 'step' }>;

const DEF: TutorialDef = {
  id: 'g13-test',
  title: 'G13 test tutorial',
  area: 'jobs',
  summary: 'For the round-13 engine tests.',
  minutes: 1,
  entry: { stage: 'jobs' },
  sandbox: false,
  steps: [
    { kind: 'point', id: 'a', target: 'g13-a', instruction: 'Look at button A' },
    { kind: 'do', id: 'b', target: 'g13-save', instruction: 'Click Save', until: { kind: 'signal', name: 'settings:mail-saved' }, showMe: () => undefined },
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
  sandbox.delayMs = 0;
  location.hash = '#jobs';
  document.body.insertAdjacentHTML('beforeend', '<button id="trigger">Start it</button><button data-tutorial="g13-a">A</button>');
});

afterEach(() => {
  tutorialRunner.exit();
  sandbox.stop();
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function coach(): Promise<HudCoachmark> {
  const el = document.createElement('hud-coachmark');
  document.body.append(el);
  await el.updateComplete;
  return el;
}

const tick = async (n = 5) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

/** A main region with a stage whose heading takes focus. */
function stageWithHeading(): { main: HTMLElement; h1: HTMLElement } {
  const main = document.createElement('main');
  main.id = 'main';
  const stage = document.createElement('hud-stage-jobs');
  const h1 = document.createElement('h1');
  h1.tabIndex = -1;
  (stage as HTMLElement & { focusHeading(): void }).focusHeading = () => h1.focus();
  stage.append(h1);
  main.append(stage);
  document.body.append(main);
  return { main, h1 };
}

describe('focus on exit lands somewhere real (a1-4 / b1-7)', () => {
  it('a trigger that cannot take focus (in a closed drawer) falls through to the stage heading', async () => {
    const { h1 } = stageWithHeading();
    const trigger = document.getElementById('trigger') as HTMLElement;
    trigger.focus = () => undefined; // connected, but focus does not land (hidden or inert)
    await tutorialRunner.startDef(DEF, { trigger });
    tutorialRunner.exit();
    expect(document.activeElement).toBe(h1);
  });

  it('a stage heading that cannot take focus falls through to #main, made focusable', async () => {
    const main = document.createElement('main');
    main.id = 'main';
    const stage = document.createElement('hud-stage-jobs');
    (stage as HTMLElement & { focusHeading(): void }).focusHeading = () => undefined;
    main.append(stage);
    document.body.append(main);
    await tutorialRunner.startDef(DEF);
    tutorialRunner.exit();
    expect(main.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(main);
  });

  it('focus lost a moment later (the stage re-rendered after the sandbox stopped) is put back', async () => {
    const { h1 } = stageWithHeading();
    const trigger = document.getElementById('trigger') as HTMLElement;
    await tutorialRunner.startDef(DEF, { trigger });
    tutorialRunner.exit();
    expect(document.activeElement).toBe(trigger);
    trigger.remove(); // the focused control is replaced: focus drops to the body
    expect(document.activeElement === document.body || document.activeElement === null).toBe(true);
    await new Promise((r) => setTimeout(r, 450));
    expect(document.activeElement).toBe(h1);
  });

  it('on the finished card too', async () => {
    const { h1 } = stageWithHeading();
    const one: TutorialDef = { ...DEF, steps: [DEF.steps[0]!] };
    await tutorialRunner.startDef(one, { trigger: null });
    await tutorialRunner.ack();
    expect(tutorialRunner.view.get().kind).toBe('finished');
    tutorialRunner.exit();
    expect(document.activeElement).toBe(h1);
  });
});

/** A fake host whose `acted` hook the test fires by hand. */
function host(log: string[]) {
  const h: EngineHost & { met: (() => void) | null; act: (() => void) | null } = {
    met: null,
    act: null,
    announce: (m) => void log.push(m),
    save: () => undefined,
    sandbox: () => undefined,
    watch: (_u, _t, done) => {
      h.met = done;
      return () => undefined;
    },
    acted: (_s: ShownStep, done: () => void) => {
      h.act = done;
      return () => {
        h.act = null;
      };
    },
  };
  return h;
}

describe('"Done, moving on…" the moment the action is seen (a8-4 / b8-1)', () => {
  it('the engine marks the step advancing when the host sees the action, before the condition, and says it once', async () => {
    const log: string[] = [];
    const h = host(log);
    const engine = new TutorialEngine(h);
    const def: TutorialDef = { ...DEF, steps: [DEF.steps[1]!, { kind: 'point', id: 'c', target: 'g13-a', instruction: 'Read the result' }] };
    await engine.start(def);
    expect(h.act).toBeTypeOf('function');
    h.act!();
    const v = engine.view.get() as StepView;
    expect(v.index).toBe(0);
    expect(v.advancing).toBe(true);
    expect(log.at(-1)).toBe('Done, moving on…');
    h.met!();
    await tick();
    const next = engine.view.get() as StepView;
    expect(next.index).toBe(1);
    expect(next.advancing).toBeFalsy();
    // "Done." was already said: the next line is the step alone.
    expect(log.at(-1)).toBe('Step 2 of 2: Read the result.');
  });

  it('when the condition never comes, the card goes back to the step after a while', async () => {
    vi.useFakeTimers();
    const h = host([]);
    const engine = new TutorialEngine(h);
    await engine.start({ ...DEF, steps: [DEF.steps[1]!] });
    h.act!();
    expect((engine.view.get() as StepView).advancing).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect((engine.view.get() as StepView).advancing).toBeFalsy();
  });

  it('Show me that ran marks the step advancing while its result is on its way', async () => {
    const h = host([]);
    const engine = new TutorialEngine(h);
    await engine.start({ ...DEF, steps: [DEF.steps[1]!] });
    await engine.showMe();
    expect((engine.view.get() as StepView).advancing).toBe(true);
  });

  it('the runner sees a press that starts work (the button goes busy), not a first confirm press', async () => {
    const el = await coach();
    document.body.insertAdjacentHTML('beforeend', '<button data-tutorial="g13-save">Save</button>');
    await tutorialRunner.startDef(DEF, {}, 1);
    await settle(el);
    const btn = document.querySelector<HTMLButtonElement>('[data-tutorial="g13-save"]')!;
    btn.click(); // arms a confirm: nothing busy
    await new Promise((r) => setTimeout(r, 350));
    expect((tutorialRunner.view.get() as StepView).advancing).toBeFalsy();
    btn.click();
    btn.disabled = true; // the real press: the stage is saving
    await new Promise((r) => setTimeout(r, 120));
    expect((tutorialRunner.view.get() as StepView).advancing).toBe(true);
  });

  it('the runner sees a field edited and left (the change that saves it)', async () => {
    const field: TutorialDef = { ...DEF, steps: [{ ...(DEF.steps[1] as ShownStep), target: 'g13-cap' } as ShownStep] };
    document.body.insertAdjacentHTML('beforeend', '<input type="number" data-tutorial="g13-cap" value="10">');
    await tutorialRunner.startDef(field);
    const input = document.querySelector<HTMLInputElement>('[data-tutorial="g13-cap"]')!;
    input.value = '9';
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    expect((tutorialRunner.view.get() as StepView).advancing).toBeFalsy();
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }));
    expect((tutorialRunner.view.get() as StepView).advancing).toBe(true);
  });
});

describe('the last step says "Finishing…", not "Step n of n" (b4-4)', () => {
  it('while the last step is advancing, the progress reads Finishing…', async () => {
    const el = await coach();
    await tutorialRunner.startDef(DEF, {}, 1);
    const v = tutorialRunner.view.get() as StepView;
    (tutorialRunner.view as unknown as { set(v: EngineView): void }).set({ ...v, advancing: true });
    await settle(el);
    expect($(el, '[data-testid="coach-finishing"]').textContent?.trim()).toBe('Finishing…');
    // The step count is hidden, not shown next to it (walkers still read it until "Finished").
    expect($(el, '[data-testid="coach-progress"]').hidden).toBe(true);
    expect($(el, '[data-testid="coach-advancing"]').textContent).toContain('Done, finishing…');
  });
});

describe('the inline note shows what the app is doing (b5-4)', () => {
  it('a busy part beside the note (data-tutorial-busy) shows as a busy line with the elapsed time', async () => {
    const panel = document.createElement('div');
    const root = panel.attachShadow({ mode: 'open' });
    const inline = document.createElement('hud-coach-inline') as El;
    root.append(inline);
    root.append(Object.assign(document.createElement('div'), { innerHTML: '<span>Writing…</span><span aria-label="Elapsed">3s</span>' }));
    (root.lastElementChild as HTMLElement).setAttribute('data-tutorial-busy', 'Writing the draft…');
    document.body.append(panel);
    await tutorialRunner.startDef(DEF, {}, 1);
    await inline.updateComplete;
    await new Promise((r) => setTimeout(r, 300));
    await inline.updateComplete;
    const note = shadow(inline).querySelector('[data-testid="coach-inline"]')!;
    expect(note.getAttribute('aria-busy')).toBe('true');
    expect(shadow(inline).querySelector('[data-testid="coach-inline-busy"]')?.textContent).toContain('Writing the draft… 3s');
  });
});

describe('open drawers and dialogs close when a tutorial starts (b7-1)', () => {
  it('a modal dialog is asked to close (cancel), like Esc, before the first step', async () => {
    const dialog = document.createElement('dialog');
    dialog.setAttribute('open', '');
    let cancelled = 0;
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      cancelled++;
      dialog.removeAttribute('open');
    });
    const wrap = document.createElement('div');
    wrap.attachShadow({ mode: 'open' }).append(dialog);
    document.body.append(wrap);
    await tutorialRunner.startDef(DEF);
    expect(cancelled).toBe(1);
    expect(dialog.open).toBe(false);
  });

  it('a dialog that does not handle cancel is closed', async () => {
    const dialog = document.createElement('dialog');
    dialog.setAttribute('open', '');
    document.body.append(dialog);
    await tutorialRunner.startDef(DEF);
    expect(dialog.open).toBe(false);
  });
});

describe('review: Alt+T with the inline note (hud-coach-inline)', () => {
  it('moves between the note and the control, never to the hidden card', async () => {
    const el = await coach();
    const panel = document.createElement('div');
    const inline = document.createElement('hud-coach-inline') as El & { focusTitle(): void };
    panel.append(inline);
    document.body.append(panel);
    await tutorialRunner.startDef(DEF, { trigger: null });
    await inline.updateComplete;
    el.refresh();
    await settle(el);
    expect(el.hidden).toBe(true);
    const title = shadow(inline).querySelector<HTMLElement>('[data-testid="coach-inline-title"]')!;
    title.focus();
    const alt = () => {
      const e = new KeyboardEvent('keydown', { altKey: true, code: 'KeyT', key: 't', bubbles: true, cancelable: true });
      document.dispatchEvent(e);
      return e;
    };
    expect(alt().defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(document.querySelector('[data-tutorial="g13-a"]'));
    alt();
    expect(shadow(inline).activeElement).toBe(title);
    expect(typeof inline.focusTitle).toBe('function');
  });
});

describe('review: the finished card keeps clear of `clear` anchors given as bare names', () => {
  it('maps a bare anchor name through selectorFor', async () => {
    const { finishedContextRects } = await import('../src/tutorials/hud-coachmark');
    document.body.insertAdjacentHTML('beforeend', '<div data-tutorial="privacy-export">Export</div>');
    const box = document.querySelector<HTMLElement>('[data-tutorial="privacy-export"]')!;
    box.getClientRects = () => [{}] as unknown as DOMRectList;
    box.getBoundingClientRect = () => ({ left: 100, top: 100, right: 300, bottom: 160, width: 200, height: 60, x: 100, y: 100, toJSON: () => ({}) }) as DOMRect;
    const rects = finishedContextRects({ w: 1024, h: 768 }, ['privacy-export']);
    expect(rects.length).toBe(1);
  });
});

describe('handed from G1: maxH and the scroller', () => {
  it('a placement with maxH cuts the card to it, scrolling inside', async () => {
    const el = await coach();
    await tutorialRunner.startDef(DEF, { trigger: null });
    await settle(el);
    (el as unknown as { place: unknown }).place = { x: 10, y: 500, side: 'sheet-bottom', scroll: 120, maxH: 200 };
    await settle(el);
    const card = $(el, '[data-testid="coach"]');
    expect(card.style.maxHeight).toBe('200px');
    expect(card.style.overflowY).toBe('auto');
  });

  it("p.scroll moves the target's own scroller (#main), not the window", async () => {
    const { scrollTargetBy } = await import('../src/tutorials/hud-coachmark');
    const main = document.createElement('main');
    main.style.overflowY = 'auto';
    Object.defineProperty(main, 'scrollHeight', { value: 2000 });
    Object.defineProperty(main, 'clientHeight', { value: 700 });
    const calls: unknown[] = [];
    main.scrollBy = ((o: ScrollToOptions) => void calls.push(o)) as typeof main.scrollBy;
    const btn = document.createElement('button');
    main.append(btn);
    document.body.append(main);
    const win = vi.spyOn(window, 'scrollBy').mockImplementation(() => undefined);
    scrollTargetBy(btn, 120, 'auto');
    expect(calls).toEqual([{ top: 120, behavior: 'auto' }]);
    expect(win).not.toHaveBeenCalled();
  });
});

describe('handed from G2: the advancing state', () => {
  const setAdvancing = (on: boolean) => {
    const v = tutorialRunner.view.get() as StepView;
    (tutorialRunner.view as unknown as { set(v: EngineView): void }).set({ ...v, advancing: on });
  };

  it('blocks the step control while advancing (no second Retrain by hand), and frees it after', async () => {
    const el = await coach();
    document.body.insertAdjacentHTML('beforeend', '<button data-tutorial="g13-save">Retrain now</button>');
    const btn = document.querySelector<HTMLButtonElement>('[data-tutorial="g13-save"]')!;
    let clicks = 0;
    btn.addEventListener('click', () => clicks++);
    await tutorialRunner.startDef(DEF, {}, 1);
    el.refresh();
    await settle(el);
    setAdvancing(true);
    el.refresh();
    await settle(el);
    btn.click();
    expect(clicks).toBe(0);
    expect(btn.getAttribute('aria-disabled')).toBe('true');
    setAdvancing(false);
    el.refresh();
    await settle(el);
    btn.click();
    expect(clicks).toBe(1);
    expect(btn.hasAttribute('aria-disabled')).toBe(false);
  });

  it('while the next step gets ready the card stays docked (not centred, not "away"), Show me is disabled and focus stays on the card', async () => {
    const el = await coach();
    await tutorialRunner.startDef(DEF, {});
    el.refresh();
    await settle(el);
    const docked = $(el, '[data-testid="coach"]').dataset.side;
    expect(docked).not.toBe('centre');
    $(el, '[data-testid="coach-next"]').focus();
    setAdvancing(true);
    // The setup moves on: the old control is gone and the page is on another stage.
    document.querySelector('[data-tutorial="g13-a"]')!.remove();
    location.hash = '#pipeline';
    el.refresh();
    await settle(el);
    const card = $(el, '[data-testid="coach"]');
    expect(card.dataset.side).not.toBe('centre');
    expect(shadow(el).querySelector('[data-testid="coach-away"]')).toBeNull();
    expect(($(el, '[data-testid="coach-next"]') as HTMLButtonElement).disabled).toBe(true);
    expect(shadow(el).activeElement).toBe($(el, '[data-testid="coach-title"]'));
  });
});
