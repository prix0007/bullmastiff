// Integration of add-onboarding-sources onto tutorials (round 13): a step whose control goes away
// because the step is already done (its `state` condition holds, the poll has not seen it yet) must
// not flash "Waiting for this control to appear…" (round13-g2 b4-1, Watch the build: the in-flight
// row goes the moment the build is done).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/tutorials/hud-coachmark';
import type { HudCoachmark } from '../src/tutorials/hud-coachmark';
import { tutorialRunner } from '../src/tutorials/runner';
import { progressStore } from '../src/tutorials/progress';
import { sandbox } from '../src/tutorials/sandbox';
import type { TutorialDef } from '../src/tutorials/types';
import { resetAnnouncements } from '../src/lib/announce';
import { ensureSrStatus, settle, shadow } from './helpers';

let done = false;
const DEF: TutorialDef = {
  id: 'int-test',
  title: 'Integration test tutorial',
  area: 'jobs',
  summary: 'For the integration engine test.',
  minutes: 1,
  entry: { stage: 'jobs' },
  sandbox: false,
  steps: [
    { kind: 'point', id: 'a', target: 'int-a', instruction: 'Look at button A' },
    { kind: 'do', id: 'watch', target: 'int-row', instruction: 'Watch it finish', until: { kind: 'state', test: () => done }, showMe: () => undefined },
    { kind: 'point', id: 'c', target: 'int-a', instruction: 'Look at A again' },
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
  done = false;
  location.hash = '#jobs';
  document.body.insertAdjacentHTML('beforeend', '<button id="trigger">Start it</button><button data-tutorial="int-a">A</button><button data-tutorial="int-row">Row</button>');
});

afterEach(() => {
  tutorialRunner.exit();
  sandbox.stop();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('a control gone because its step is done', () => {
  it('is not "waiting": the card stays as it was until the step moves on', async () => {
    const el = document.createElement('hud-coachmark') as HudCoachmark;
    document.body.append(el);
    await (el as unknown as { updateComplete: Promise<boolean> }).updateComplete;
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') }, 1);
    el.refresh();
    await settle(el);
    expect(shadow(el).querySelector('[data-testid="coach-waiting"]')).toBeNull();
    // The build ends: the row goes in the same render as the state flips (before the next poll).
    done = true;
    document.querySelector('[data-tutorial="int-row"]')!.remove();
    el.refresh();
    await settle(el);
    expect(shadow(el).querySelector('[data-testid="coach-waiting"]')).toBeNull();
  });

  it('a control gone while the step is not done still shows the waiting state', async () => {
    const el = document.createElement('hud-coachmark') as HudCoachmark;
    document.body.append(el);
    await (el as unknown as { updateComplete: Promise<boolean> }).updateComplete;
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') }, 1);
    document.querySelector('[data-tutorial="int-row"]')!.remove();
    el.refresh();
    await settle(el);
    expect(shadow(el).querySelector('[data-testid="coach-waiting"]')?.textContent).toContain('Waiting for this control to appear');
  });
});
