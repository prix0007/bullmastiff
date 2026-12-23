// UI audit round 11 (docs/ux-audits/2026-12-06-round-11.md): the tutorial findings Y1-Y9, fixed
// test-first (add-feature-tutorials, decisions R11-*). The Brave checks are e2e/round11.spec.js.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import '../src/tutorials/hud-coachmark';
import '../src/tutorials/hud-learn-this';
import '../src/tutorials/hud-tutorials-hub';
import '../src/components/hud-toast-stack';
import '../src/stages/settings/tab-saved';
import type { HudCoachmark } from '../src/tutorials/hud-coachmark';
import type { HudTutorialNudge } from '../src/tutorials/hud-learn-this';
import { tutorialRunner } from '../src/tutorials/runner';
import { tutorialById } from '../src/tutorials/catalogue';
import { progressStore } from '../src/tutorials/progress';
import { sandbox } from '../src/tutorials/sandbox';
import { intersects, placeFinished, type Rect } from '../src/tutorials/placement';
import { announce, resetAnnouncements } from '../src/lib/announce';
import { holdAcrossSandbox } from '../src/lib/sandbox-events';
import { tourOpen } from '../src/lib/tour-state';
import { account } from '../src/lib/account';
import { runs } from '../src/lib/runs';
import { toasts } from '../src/lib/toast';
import { HUD_EVENTS } from '../src/lib/events';
import { nextRunText, type SavedItem } from '../src/stages/settings/saved-model';
import { deepActiveElement } from '../src/lib/keys';
import type { Run } from '../src/api';
import type { TutorialDef } from '../src/tutorials/types';
import { $, ensureSrStatus, settle, shadow, srStatus } from './helpers';

const src = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');

const DEF: TutorialDef = {
  id: 'r11-test',
  title: 'Round 11 test tutorial',
  area: 'jobs',
  summary: 'For the round-11 tests.',
  minutes: 1,
  entry: { stage: 'jobs' },
  sandbox: false,
  steps: [
    { kind: 'do', id: 'b', target: 'r11-b', instruction: 'Click button B', until: { kind: 'click' } },
    { kind: 'do', id: 'c', target: 'r11-c', instruction: 'Click button C', until: { kind: 'click' } },
  ],
  finish: { message: 'For real, open Jobs and search.' },
};

beforeEach(() => {
  ensureSrStatus();
  resetAnnouncements();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url === '/api/tutorials/progress' && init.method !== 'PUT') return new Response(JSON.stringify({ v: 1, progress: {}, nudges: [] }), { status: 200 });
      return new Response('{"ok":true}', { status: 200 });
    }),
  );
  progressStore.reset();
  location.hash = '#jobs';
  document.body.insertAdjacentHTML('beforeend', '<button id="trigger">Start it</button><button data-tutorial="r11-b">B</button><button data-tutorial="r11-c">C</button>');
});

afterEach(() => {
  tutorialRunner.exit();
  sandbox.stop();
  toasts.clear();
  tourOpen.set(false);
  vi.useRealTimers();
  document.body.innerHTML = '';
  ensureSrStatus();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function coach(): Promise<HudCoachmark> {
  const el = document.createElement('hud-coachmark');
  document.body.append(el);
  await el.updateComplete;
  return el;
}

/** Give elements a layout in happy-dom: a box per element, chosen by `boxOf`. */
function layout(boxOf: (el: Element) => Rect | null): void {
  const rect = (r: Rect) => ({ ...r, width: r.right - r.left, height: r.bottom - r.top, x: r.left, y: r.top, toJSON: () => ({}) }) as DOMRect;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return rect(boxOf(this) ?? { left: 0, top: 0, right: 0, bottom: 0 });
  });
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    const b = boxOf(this);
    return (b ? [rect(b)] : []) as unknown as DOMRectList;
  });
}

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Y1: a tutorial leaves the Activity dock as it found it', () => {
  it('holdAcrossSandbox remembers a value when the sandbox turns on and puts it back when it turns off', () => {
    let dock = false;
    const off = holdAcrossSandbox(
      () => dock,
      (v) => (dock = v),
    );
    try {
      sandbox.start();
      dock = true; // the tutorial opened Activity
      sandbox.stop();
      expect(dock).toBe(false);
      // Open before the tutorial: open after it, even if the tutorial closed it.
      dock = true;
      sandbox.start();
      dock = false;
      sandbox.stop();
      expect(dock).toBe(true);
    } finally {
      off();
    }
  });

  it('the shell holds its dock state across the sandbox', () => {
    expect(src('../src/shell/hud-app.ts')).toMatch(/holdAcrossSandbox\(\s*\(\) => this\.dockOpen/);
  });
});

describe('Y2: the finished card stays off the result it points to', () => {
  const vp = { w: 1440, h: 900 };
  const card = { w: 360, h: 260 };
  const last: Rect = { left: 100, top: 100, right: 200, bottom: 140 };

  it('goes beside the last control when that is clear of every result', () => {
    const p = placeFinished(last, card, vp, []);
    expect(p.side).not.toMatch(/sheet/);
    expect(p.scroll).toBe(0);
    expect(intersects({ left: p.x, top: p.y, right: p.x + card.w, bottom: p.y + card.h }, last)).toBe(false);
  });

  it('never meets a result box: another side, or a corner clear of the results', () => {
    const results: Rect[] = [{ left: 200, top: 60, right: 1100, bottom: 520 }];
    const p = placeFinished(last, card, vp, results);
    const box = { left: p.x, top: p.y, right: p.x + card.w, bottom: p.y + card.h };
    expect(results.some((r) => intersects(box, r))).toBe(false);
    expect(intersects(box, last)).toBe(false);
  });

  it('with no last control, or no room anywhere, it goes to the bottom-left corner', () => {
    // Polish G9 (p8-6): the inset is EDGE = 16, as the tour.
    expect(placeFinished(null, card, vp, [])).toEqual({ x: 16, y: vp.h - card.h - 16, side: 'corner', scroll: 0 });
    const all: Rect[] = [{ left: 0, top: 0, right: vp.w, bottom: vp.h }];
    expect(placeFinished(last, card, vp, all)).toEqual({ x: 16, y: vp.h - card.h - 16, side: 'corner', scroll: 0 });
  });

  it('the coach mark avoids every [data-tutorial-result] on screen when it finishes', async () => {
    document.body.insertAdjacentHTML('beforeend', '<section data-tutorial-result id="res">The result</section>');
    const C: Rect = { left: 100, top: 100, right: 200, bottom: 140 };
    const RES: Rect = { left: 210, top: 40, right: 700, bottom: 400 };
    layout((el) => {
      if (el instanceof HTMLElement && el.dataset.tutorial === 'r11-c') return C;
      if (el instanceof HTMLElement && el.dataset.tutorial === 'r11-b') return { left: 100, top: 200, right: 200, bottom: 240 };
      if (el.id === 'res') return RES;
      return null;
    });
    const el = await coach();
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
    el.refresh();
    await settle(el);
    document.querySelector<HTMLButtonElement>('[data-tutorial="r11-b"]')!.click();
    await settle(el);
    el.refresh();
    await settle(el);
    document.querySelector<HTMLButtonElement>('[data-tutorial="r11-c"]')!.click();
    await settle(el);
    el.refresh();
    await settle(el);
    expect($(el, '[data-testid="coach-progress"]').textContent).toBe('Finished');
    const style = $(el, '[data-testid="coach"]').getAttribute('style') ?? '';
    const x = Number(/left:\s*([\d.]+)px/.exec(style)?.[1]);
    const y = Number(/top:\s*([\d.]+)px/.exec(style)?.[1]);
    const box = { left: x, top: y, right: x + 360, bottom: y + 260 };
    expect(intersects(box, RES)).toBe(false);
  });

  it('the result panels are marked: Why this ranks, the opened reply, the ATS score', () => {
    expect(src('../src/stages/jobs/why-ranks.ts')).toMatch(/data-testid="job-why"[^>]*data-tutorial-result/);
    expect(src('../src/stages/inbox/hud-stage-inbox.ts')).toMatch(/\?data-tutorial-result=\$\{open\}/);
    expect(src('../src/stages/resumes/hud-stage-resumes.ts')).toMatch(/aria-labelledby="h-score"[^>]*data-tutorial-result/);
  });
});

describe('Y3 and Y8: announcements during a tutorial', () => {
  it('a stage message while the sandbox is on is said as "Demo: …"; the shell and the tutorial speak as they are', () => {
    announce('Added Sam Example');
    expect(srStatus()).toBe('Added Sam Example');
    sandbox.start();
    announce('Added Sam Example');
    expect(srStatus()).toBe('Demo: Added Sam Example');
    announce('Jobs stage', { from: 'chrome' });
    expect(srStatus()).toBe('Jobs stage');
  });

  it('a tutorial line is not replaced for 1.5 s: a message in that time waits, then is said', () => {
    vi.useFakeTimers();
    announce('Tutorial finished. Go on for real.', { from: 'tutorial' });
    announce('Moved it to Applied');
    expect(srStatus()).toBe('Tutorial finished. Go on for real.');
    vi.advanceTimersByTime(1499);
    expect(srStatus()).toBe('Tutorial finished. Go on for real.');
    vi.advanceTimersByTime(2);
    expect(srStatus()).toBe('Moved it to Applied');
    // A tutorial line replaces at once.
    announce('Step 2 of 3: Click C.', { from: 'tutorial' });
    expect(srStatus()).toBe('Step 2 of 3: Click C.');
  });

  it('after "Tutorial finished", a demo outcome is not said (the card already says it); a real one waits', () => {
    vi.useFakeTimers();
    sandbox.start();
    announce('Tutorial finished. Try it for real.', { from: 'tutorial', final: true });
    announce('Demo Product Designer is back in the results');
    vi.advanceTimersByTime(5000);
    expect(srStatus()).toBe('Tutorial finished. Try it for real.');
    sandbox.stop();
    announce('Saved');
    vi.advanceTimersByTime(1600);
    expect(srStatus()).toBe('Saved');
  });

  it('a message that arrives while the finished line is held is dropped; one after the hold is said', () => {
    vi.useFakeTimers();
    announce('Tutorial finished. Press ⌘K anywhere.', { from: 'tutorial', final: true });
    announce('6 results');
    vi.advanceTimersByTime(3000);
    expect(srStatus()).toBe('Tutorial finished. Press ⌘K anywhere.');
    announce('Saved');
    expect(srStatus()).toBe('Saved');
  });

  it('the engine says the finished line as final', () => {
    expect(src('../src/tutorials/engine.ts')).toMatch(/this\.say\(`Tutorial finished\. \$\{[^`]*\}`, true\)/);
  });

  it('the runner speaks as the tutorial', async () => {
    vi.useFakeTimers();
    const el = await coach();
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
    await settle(el);
    expect(srStatus()).toMatch(/^Tutorial Round 11 test tutorial started\./);
    announce('Something from a stage');
    expect(srStatus()).toMatch(/^Tutorial Round 11 test tutorial started\./);
  });

  it('a demo build that finishes while the sandbox is on is not announced', () => {
    announce('before');
    sandbox.start();
    const run = { id: 'tutorial-run-1', job: 'Demo Visual Designer · Placeholder Inc', status: 'done' } as unknown as Run;
    (runs as unknown as { finished: (d: Run[], all: Run[]) => void }).finished([run], [run]);
    expect(srStatus()).not.toContain('Build complete');
    expect(src('../src/stages/resumes/hud-stage-resumes.ts')).toMatch(/if \(!inSandbox\(\)\) announce\(`Build complete: \$\{r\.job\}`\)/);
  });

  it('a toast shown during a tutorial carries the Tutorial chip', async () => {
    const stack = document.createElement('hud-toast-stack');
    document.body.append(stack);
    toasts.show({ message: 'A real message' });
    sandbox.start();
    toasts.show({ message: 'Saved to profile' });
    await (stack as unknown as { updateComplete: Promise<boolean> }).updateComplete;
    const all = [...shadow(stack).querySelectorAll<HTMLElement>('.toast')];
    expect(all).toHaveLength(2);
    expect(all[0]!.querySelector('[data-testid="toast-tutorial-chip"]')).toBeNull();
    const chip = all[1]!.querySelector<HTMLElement>('[data-testid="toast-tutorial-chip"]');
    expect(chip?.textContent?.trim()).toBe('Tutorial');
    expect(all[1]!.textContent).toContain('Saved to profile');
  });
});

describe('Y4: focus stays where the tutorial put it', () => {
  const ITEM: SavedItem = { id: 's1', query: { q: 'designer' }, interval_hours: 24, min_score: 60, enabled: true, next_run_ms: Date.now() + 3_600_000 };

  it('Saved searches: the switch gets focus back before the step moves on, never after', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ ...ITEM, enabled: false }), { status: 200, headers: { 'Content-Type': 'application/json' } })),
    );
    const outside = document.getElementById('trigger')!;
    const row = document.createElement('hud-saved-row') as HTMLElement & { item: SavedItem; updateComplete: Promise<boolean> };
    row.item = ITEM;
    document.body.append(row);
    await row.updateComplete;
    let focusAtSignal: Element | null = null;
    const onSignal = (e: Event) => {
      if ((e as CustomEvent<{ name: string }>).detail.name !== 'settings:saved-paused') return;
      focusAtSignal = document.activeElement;
      // The coach card takes focus for the next step.
      outside.focus();
    };
    window.addEventListener(HUD_EVENTS.tutorialSignal, onSignal);
    try {
      // Polish G7: the switch is an sl-switch (sl-change).
      const sw = row.querySelector<HTMLInputElement>('[data-testid="saved-enabled"]')!;
      sw.focus();
      sw.checked = false;
      sw.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
      await tick(30);
      await row.updateComplete;
      await tick(30);
      expect(focusAtSignal).toBe(sw);
      expect(document.activeElement).toBe(outside);
    } finally {
      window.removeEventListener(HUD_EVENTS.tutorialSignal, onSignal);
    }
  });

  it('the coach mark takes focus back when a stage moves it to the last step\'s control right after a step change', async () => {
    const el = await coach();
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
    await settle(el);
    const b = document.querySelector<HTMLButtonElement>('[data-tutorial="r11-b"]')!;
    b.focus();
    b.click();
    await settle(el);
    expect($(el, '[data-testid="coach-title"]').textContent).toBe('Click button C');
    // The stage restores focus to its own control a moment later (Saved searches did, Y4).
    setTimeout(() => b.focus(), 40);
    await tick(400);
    expect(deepActiveElement()).toBe($(el, '[data-testid="coach-title"]'));
  });
});

describe('Y5: Connections step 1 points at the status line, not the whole panel', () => {
  it('targets connections-claude-status, which the tab renders on its status line', () => {
    const step = tutorialById('settings-connections')!.steps.find((s) => s.id === 'claude') as { target?: string };
    expect(step.target).toBe('connections-claude-status');
    // desktop-ai-provider 8.2: the AI card (renamed from Claude) renders the status line, demo or real.
    const tab = src('../src/stages/settings/hud-settings-ai.ts');
    expect(tab.match(/class="state"[^>]*data-tutorial="connections-claude-status"/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });
});

describe('Y6: the generator panel shows the step next to its controls', () => {
  it('the panel carries hud-coach-inline, and the control it names is ringed inside the panel', () => {
    const gen = src('../src/stages/resumes/hud-generator.ts');
    expect(gen).toContain('<hud-coach-inline></hud-coach-inline>');
    expect(gen).toMatch(/\[data-tutorial-spot\]\s*\{[^}]*outline: 2px solid var\(--accent\)/);
  });

  it('the coach mark marks the step\'s control with data-tutorial-spot, and only the current one', async () => {
    layout((el) => (el instanceof HTMLElement && el.dataset.tutorial?.startsWith('r11-') ? { left: 100, top: 100, right: 200, bottom: 140 } : null));
    const el = await coach();
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
    el.refresh();
    await settle(el);
    const b = document.querySelector<HTMLElement>('[data-tutorial="r11-b"]')!;
    const c = document.querySelector<HTMLElement>('[data-tutorial="r11-c"]')!;
    expect(b.hasAttribute('data-tutorial-spot')).toBe(true);
    b.click();
    await settle(el);
    el.refresh();
    await settle(el);
    expect(b.hasAttribute('data-tutorial-spot')).toBe(false);
    expect(c.hasAttribute('data-tutorial-spot')).toBe(true);
    tutorialRunner.exit();
    await settle(el);
    el.refresh();
    expect(c.hasAttribute('data-tutorial-spot')).toBe(false);
  });
});

describe('Y7: steps keep the context their detail names in view', () => {
  const clearOf = (id: string, step: string) => (tutorialById(id)!.steps.find((s) => s.id === step) as { clear?: readonly string[] }).clear ?? [];
  it('the priority field, the Interview column, the interval just changed and the Polished message', () => {
    expect(clearOf('settings-profile', 'pin')).toContain('profile-priority');
    expect(src('../src/stages/settings/tab-profile.ts')).toContain('data-tutorial="profile-priority"');
    expect(clearOf('pipeline-board', 'drop')).toContain('[data-testid="col-interview"]');
    expect(clearOf('settings-saved', 'save')).toContain('saved-interval');
    expect(clearOf('outreach', 'send')).toContain('#toasts');
  });
});

describe('Y9: nits', () => {
  it('the hub filter row stays in view while the list scrolls', () => {
    const css = (customElements.get('hud-tutorials-hub') as unknown as { styles: Array<{ cssText: string }> }).styles.map((s) => s.cssText).join('\n');
    expect(css).toMatch(/\.filter-row\s*\{[^}]*position: sticky/);
    expect(src('../src/tutorials/hud-tutorials-hub.ts')).toMatch(/class="[^"]*\bfilter-row"/);
  });

  it('Saved searches never gives a next-run time while automatic runs are off', () => {
    const now = Date.now();
    expect(nextRunText({ enabled: true, next_run_ms: now + 72_000_000 }, false, now)).toBe('Runs only with Run now.');
    expect(nextRunText({ enabled: true, next_run_ms: now + 30_000 }, true, now)).toBe('Next run within a minute.');
  });

  it('the area nudge hides while the Welcome tour is open', async () => {
    account.set({ name: 'Test User', email: 'test.user@example.com', tour_done: true });
    await progressStore.load();
    const el = document.createElement('hud-tutorial-nudge') as HudTutorialNudge;
    el.area = 'jobs';
    document.body.append(el);
    await settle(el);
    expect(shadow(el).querySelector('[data-testid="tutorial-nudge"]')).not.toBeNull();
    tourOpen.set(true);
    await settle(el);
    expect(shadow(el).querySelector('[data-testid="tutorial-nudge"]')).toBeNull();
    tourOpen.set(false);
    await settle(el);
    expect(shadow(el).querySelector('[data-testid="tutorial-nudge"]')).not.toBeNull();
    expect(src('../src/shell/hud-tour.ts')).toMatch(/tourOpen\.set\(true\)/);
  });
});
