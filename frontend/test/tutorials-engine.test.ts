import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FINISH_DEFAULT, TutorialEngine, interactiveCount, stepNumber, type EngineHost } from '../src/tutorials/engine';
import { watchUntil } from '../src/tutorials/conditions';
import { findTarget, selectorFor } from '../src/tutorials/targets';
import { tutorialSignal } from '../src/tutorials/signals';
import type { ProgressEntry, TutorialDef, Until } from '../src/tutorials/types';

/** A host that records what the engine does and lets the test satisfy each awaited condition. */
function fakeHost() {
  const said: string[] = [];
  const saved: Array<[string, ProgressEntry | null]> = [];
  const sandbox: boolean[] = [];
  const armed: Array<{ until: Until; done: () => void; off: boolean }> = [];
  const host: EngineHost = {
    announce: (m) => said.push(m),
    save: (id, e) => saved.push([id, e]),
    sandbox: (on) => void sandbox.push(on),
    watch: (until, _target, done) => {
      const a = { until, done, off: false };
      armed.push(a);
      return () => {
        a.off = true;
      };
    },
  };
  /** Satisfy the latest live condition, as the learner's real action would. */
  const act = async () => {
    const live = armed.filter((a) => !a.off).pop();
    if (!live) throw new Error('nothing is awaited');
    live.done();
    await flush();
  };
  return { host, said, saved, sandbox, armed, act };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const setups: string[] = [];
const DEF: TutorialDef = {
  id: 'demo-tour',
  title: 'Demo tutorial',
  area: 'jobs',
  summary: 'A test tutorial.',
  minutes: 2,
  entry: { stage: 'jobs' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sb', on: true },
    { kind: 'point', id: 'look', target: 'jobs-query', instruction: 'Look at the search field' },
    { kind: 'do', id: 'type', target: 'jobs-query', instruction: 'Type a job title', until: { kind: 'input' }, setup: () => void setups.push('type') },
    { kind: 'checkpoint', id: 'cp', test: () => true, whenTrue: 'search' },
    { kind: 'do', id: 'skipped-by-checkpoint', target: 'x', instruction: 'Never shown', until: { kind: 'click' } },
    { kind: 'do', id: 'search', target: 'jobs-search', instruction: 'Click Search', until: { kind: 'signal', name: 'jobs:results' }, setup: () => void setups.push('search') },
    { kind: 'do', id: 'why', target: 'job-why', instruction: 'Open Why this ranks', until: { kind: 'signal', name: 'jobs:why-opened' } },
  ],
};

beforeEach(() => {
  setups.length = 0;
});

describe('step numbering', () => {
  it('counts only the steps the learner sees', () => {
    expect(interactiveCount(DEF)).toBe(5);
    expect(stepNumber(DEF, 1)).toBe(1);
    expect(stepNumber(DEF, 5)).toBe(4);
    expect(stepNumber(DEF, 6)).toBe(5);
  });
});

describe('TutorialEngine', () => {
  it('starts: runs sandbox steps silently, shows step 1, announces it and saves the progress', async () => {
    const f = fakeHost();
    const e = new TutorialEngine(f.host);
    await e.start(DEF);
    const v = e.view.get();
    expect(v.kind).toBe('step');
    if (v.kind !== 'step') return;
    expect(v.step.id).toBe('look');
    expect([v.number, v.total]).toEqual([1, 5]);
    expect(f.sandbox).toEqual([true]);
    expect(f.said.at(-1)).toBe('Tutorial Demo tutorial started. Step 1 of 5: Look at the search field.');
    expect(f.saved.at(-1)).toEqual(['demo-tour', expect.objectContaining({ status: 'in_progress', step: 1 })]);
  });

  it('a point step advances on its acknowledgement; a do step only on its condition', async () => {
    const f = fakeHost();
    const e = new TutorialEngine(f.host);
    await e.start(DEF);
    await e.ack();
    let v = e.view.get();
    expect(v.kind === 'step' && v.step.id).toBe('type');
    // Ack does nothing on a do step: it never advances on Next alone.
    await e.ack();
    v = e.view.get();
    expect(v.kind === 'step' && v.step.id).toBe('type');
    expect(f.armed.at(-1)?.until).toEqual({ kind: 'input' });
    await f.act();
    v = e.view.get();
    // The checkpoint jumped over the next step.
    expect(v.kind === 'step' && v.step.id).toBe('search');
    expect(f.said.at(-1)).toBe('Done. Step 4 of 5: Click Search.');
    expect(setups).toEqual(['type', 'search']);
  });

  it('a step left behind stops listening for its condition', async () => {
    const f = fakeHost();
    const e = new TutorialEngine(f.host);
    await e.start(DEF);
    await e.ack();
    const typing = f.armed.at(-1);
    await e.skip();
    expect(typing?.off).toBe(true);
  });

  it('finishing marks it done and announces it; the demo stays on screen until Done (T3)', async () => {
    const f = fakeHost();
    const e = new TutorialEngine(f.host);
    await e.start(DEF);
    await e.ack();
    await f.act();
    await f.act();
    await f.act();
    expect(e.view.get().kind).toBe('finished');
    expect(f.saved.at(-1)).toEqual(['demo-tour', expect.objectContaining({ status: 'done' })]);
    // The learner still sees the demo result behind the finished card (T2b and T2c asked for this).
    expect(f.sandbox.at(-1)).toBe(true);
    // Round 10 (X5): the finished message is said with it (the default one here).
    expect(f.said.at(-1)).toBe(`Tutorial finished. ${FINISH_DEFAULT}`);
    e.dismiss();
    await flush();
    expect(f.sandbox.at(-1)).toBe(false);
    expect(e.view.get().kind).toBe('idle');
  });

  it('starting another tutorial from the finished card turns the demo off first (T3)', async () => {
    const f = fakeHost();
    const e = new TutorialEngine(f.host);
    await e.start(DEF);
    await e.ack();
    await f.act();
    await f.act();
    await f.act();
    expect(f.sandbox.at(-1)).toBe(true);
    e.exit();
    await flush();
    expect(f.sandbox.at(-1)).toBe(false);
  });

  it('Back shows the previous step with its setup run again; Skip moves on without the action', async () => {
    const f = fakeHost();
    const e = new TutorialEngine(f.host);
    await e.start(DEF);
    await e.ack();
    await f.act();
    expect(stepId(e)).toBe('search');
    await e.back();
    expect(stepId(e)).toBe('type');
    expect(setups).toEqual(['type', 'search', 'type']);
    await e.skip();
    expect(stepId(e)).toBe('search');
    await e.skip();
    expect(stepId(e)).toBe('why');
    const v = e.view.get();
    expect(v.kind === 'step' && v.number).toBe(5);
    await e.back();
    await e.back();
    await e.back();
    await e.back();
    expect(stepId(e)).toBe('look');
  });

  it('Exit keeps the progress, turns the sandbox off and says so', async () => {
    const f = fakeHost();
    const e = new TutorialEngine(f.host);
    await e.start(DEF);
    await e.ack();
    e.exit();
    expect(e.view.get().kind).toBe('idle');
    expect(f.saved.at(-1)).toEqual(['demo-tour', expect.objectContaining({ status: 'in_progress', step: 2 })]);
    expect(f.sandbox.at(-1)).toBe(false);
    expect(f.said.at(-1)).toMatch(/^Tutorial closed\. Your progress is saved: step 2 of 5\.$/);
  });

  it('Restart resets the sandbox and goes back to step 1 with step 1 saved', async () => {
    const f = fakeHost();
    const e = new TutorialEngine(f.host);
    await e.start(DEF);
    await e.ack();
    await f.act();
    await e.restart();
    expect(stepId(e)).toBe('look');
    expect(f.sandbox.slice(-2)).toEqual([false, true]);
    expect(f.saved.at(-1)).toEqual(['demo-tour', expect.objectContaining({ status: 'in_progress', step: 1 })]);
  });

  it('Resume restores the earlier steps (setups and sandbox) and continues at the saved step', async () => {
    const f = fakeHost();
    const e = new TutorialEngine(f.host);
    await e.start(DEF, 5);
    expect(stepId(e)).toBe('search');
    expect(f.sandbox).toEqual([true]);
    expect(setups).toEqual(['type', 'search']);
    expect(f.said.at(-1)).toBe('Tutorial Demo tutorial resumed. Step 4 of 5: Click Search.');
  });

  it('Show me runs the step through its action and then waits for the same condition', async () => {
    const f = fakeHost();
    const e = new TutorialEngine(f.host);
    const shown = vi.fn();
    const def: TutorialDef = { ...DEF, steps: [{ kind: 'do', id: 'a', target: 't', instruction: 'Click it', until: { kind: 'click' }, showMe: shown }, { kind: 'point', id: 'b', target: 't', instruction: 'Read it' }, { kind: 'do', id: 'c', target: 't', instruction: 'Click again', until: { kind: 'click' } }] };
    await e.start(def);
    await e.showMe();
    expect(shown).toHaveBeenCalledOnce();
    expect(stepId(e)).toBe('a');
    await f.act();
    expect(stepId(e)).toBe('b');
    // Show me on a point step reads it for the learner (acknowledges it).
    await e.showMe();
    expect(stepId(e)).toBe('c');
  });

  it('a show-me step performs itself and advances when done', async () => {
    const f = fakeHost();
    const e = new TutorialEngine(f.host);
    const run = vi.fn(async () => undefined);
    const def: TutorialDef = { ...DEF, steps: [{ kind: 'show-me', id: 'demo', target: 't', instruction: 'Watch the sort change', run }, { kind: 'do', id: 'b', target: 't', instruction: 'Click it', until: { kind: 'click' } }] };
    await e.start(def);
    await flush();
    expect(run).toHaveBeenCalledOnce();
    expect(stepId(e)).toBe('b');
  });

  it('a failing setup or show-me action is announced and the step stays, never a dead end', async () => {
    const f = fakeHost();
    const e = new TutorialEngine(f.host);
    const def: TutorialDef = {
      ...DEF,
      steps: [
        { kind: 'do', id: 'a', target: 't', instruction: 'Click it', until: { kind: 'click' }, showMe: () => Promise.reject(new Error('boom')) },
        { kind: 'do', id: 'b', target: 't', instruction: 'Click again', until: { kind: 'click' } },
      ],
    };
    await e.start(def);
    await e.showMe();
    const v = e.view.get();
    expect(v.kind === 'step' && v.error).toMatch(/Show me didn't work: boom/);
    await e.skip();
    expect(stepId(e)).toBe('b');
  });
});

function stepId(e: TutorialEngine): string | null {
  const v = e.view.get();
  return v.kind === 'step' ? v.step.id : null;
}

describe('targets', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('a plain id is a data-tutorial anchor; a selector is used as it is', () => {
    expect(selectorFor('jobs-search')).toBe('[data-tutorial="jobs-search"]');
    expect(selectorFor('[data-testid="nav-jobs"]')).toBe('[data-testid="nav-jobs"]');
    // T3 (T2c's request): an id or class selector is CSS too, not an anchor name.
    expect(selectorFor('#jobs-results .job-row')).toBe('#jobs-results .job-row');
    expect(selectorFor('.job-row')).toBe('.job-row');
  });

  it('finds an anchor inside an open shadow root', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<button data-tutorial="deep-btn">Deep</button>';
    const found = findTarget('deep-btn', { visibleOnly: false });
    expect(found?.textContent).toBe('Deep');
  });
});

describe('watchUntil: a change wait inside a shadow root (T3, T2c request)', () => {
  it('a change wait also advances on the composed input event, which leaves the shadow root', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'open' });
    const sel = document.createElement('select');
    sel.setAttribute('data-tutorial', 'pick');
    sel.innerHTML = '<option value="a">a</option><option value="b">b</option>';
    root.append(sel);
    const done = vi.fn();
    const off = watchUntil({ kind: 'change', test: (v) => v === 'b' }, 'pick', done);
    sel.value = 'b';
    // A change event does not cross the shadow boundary; the composed input event does.
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    sel.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    expect(done).toHaveBeenCalledTimes(1);
    off();
    host.remove();
  });
});

describe('watchUntil (the real DOM conditions)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    location.hash = '';
  });

  function shadowButton(id: string): HTMLButtonElement {
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<button data-tutorial="${id}">Go</button><button data-tutorial="other">Other</button>`;
    return root.querySelector('button')!;
  }

  it('click: only a click on the target (through shadow roots) counts', () => {
    const btn = shadowButton('go');
    const done = vi.fn();
    const off = watchUntil({ kind: 'click' }, 'go', done);
    (btn.getRootNode() as ShadowRoot).querySelector<HTMLButtonElement>('[data-tutorial="other"]')!.click();
    expect(done).not.toHaveBeenCalled();
    btn.click();
    expect(done).toHaveBeenCalledOnce();
    off();
  });

  it('input: the value must pass the test', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<input data-tutorial="q" />';
    const input = root.querySelector('input')!;
    const done = vi.fn();
    const off = watchUntil({ kind: 'input', test: (v) => v.trim().length >= 3 }, 'q', done);
    input.value = 'ab';
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    expect(done).not.toHaveBeenCalled();
    input.value = 'abc';
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    expect(done).toHaveBeenCalledOnce();
    off();
  });

  it('signal: a typed stage signal advances; another signal does not', () => {
    const done = vi.fn();
    const off = watchUntil({ kind: 'signal', name: 'jobs:results' }, undefined, done);
    tutorialSignal('jobs:why-opened');
    expect(done).not.toHaveBeenCalled();
    tutorialSignal('jobs:results');
    expect(done).toHaveBeenCalledOnce();
    off();
    tutorialSignal('jobs:results');
    expect(done).toHaveBeenCalledOnce();
  });

  it('route: the hash reaching the stage counts', async () => {
    const done = vi.fn();
    const off = watchUntil({ kind: 'route', stage: 'pipeline' }, undefined, done);
    location.hash = '#pipeline';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(done).toHaveBeenCalledOnce();
    off();
  });

  it('appears and state: polled until true', async () => {
    vi.useFakeTimers();
    try {
      const done = vi.fn();
      let ready = false;
      const off = watchUntil({ kind: 'state', test: () => ready }, undefined, done);
      vi.advanceTimersByTime(500);
      expect(done).not.toHaveBeenCalled();
      ready = true;
      vi.advanceTimersByTime(500);
      expect(done).toHaveBeenCalledOnce();
      off();
      const seen = vi.fn();
      const off2 = watchUntil({ kind: 'appears', selector: '[data-tutorial="late"]' }, undefined, seen, { visibleOnly: false });
      vi.advanceTimersByTime(300);
      expect(seen).not.toHaveBeenCalled();
      const el = document.createElement('div');
      el.dataset.tutorial = 'late';
      document.body.append(el);
      vi.advanceTimersByTime(300);
      expect(seen).toHaveBeenCalledOnce();
      off2();
    } finally {
      vi.useRealTimers();
    }
  });
});
