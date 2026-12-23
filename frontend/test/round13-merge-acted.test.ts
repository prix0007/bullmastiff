// Round 13 merge (round12-g4:91 under load): "Change a word and save" points at Edit. Edit goes away
// when pressed, and the runner took that for the action ("Done, moving on…") while the learner still
// had to edit and save. A control that goes away and leaves focus in a text field opened an editor in
// its place: that is the start of the action, not the action.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/tutorials/hud-coachmark';
import '../src/tutorials/hud-coach-inline';
import type { HudCoachmark } from '../src/tutorials/hud-coachmark';
import { tutorialRunner } from '../src/tutorials/runner';
import type { EngineView } from '../src/tutorials/engine';
import { progressStore } from '../src/tutorials/progress';
import { sandbox } from '../src/tutorials/sandbox';
import type { TutorialDef } from '../src/tutorials/types';
import { resetAnnouncements } from '../src/lib/announce';
import { ensureSrStatus, settle, shadow } from './helpers';

type StepView = Extract<EngineView, { kind: 'step' }>;

const DEF: TutorialDef = {
  id: 'merge13-acted',
  title: 'Merge 13 acted',
  area: 'jobs',
  summary: 'For the round-13 merge test.',
  minutes: 1,
  entry: { stage: 'jobs' },
  sandbox: false,
  steps: [{ kind: 'do', id: 'edit', target: 'm13-edit', instruction: 'Change a word and save', until: { kind: 'signal', name: 'settings:mail-saved' }, showMe: () => undefined }],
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
});

afterEach(() => {
  tutorialRunner.exit();
  sandbox.stop();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('round 13 merge: opening an editor is not the action', () => {
  it('Edit replaced by a focused text field does not say "Done, moving on…"', async () => {
    const el = document.createElement('hud-coachmark') as HudCoachmark;
    document.body.append(el);
    document.body.insertAdjacentHTML('beforeend', '<div id="panel"><button data-tutorial="m13-edit">Edit</button></div>');
    await tutorialRunner.startDef(DEF, {}, 0);
    await settle(el);
    const edit = document.querySelector<HTMLButtonElement>('[data-tutorial="m13-edit"]')!;
    edit.addEventListener('click', () => {
      // As the generator's startEdit does: the editor replaces the actions and takes focus.
      const panel = document.getElementById('panel')!;
      panel.innerHTML = '<textarea id="text">Draft</textarea><button id="save">Save</button>';
      panel.querySelector<HTMLTextAreaElement>('textarea')!.focus();
    });
    edit.click();
    await new Promise((r) => setTimeout(r, 350));
    expect((tutorialRunner.view.get() as StepView).advancing).toBeFalsy();
  });

  it('a control that goes away with focus elsewhere still counts (the app started work)', async () => {
    const el = document.createElement('hud-coachmark') as HudCoachmark;
    document.body.append(el);
    document.body.insertAdjacentHTML('beforeend', '<div id="panel"><button data-tutorial="m13-edit">Send</button></div>');
    await tutorialRunner.startDef(DEF, {}, 0);
    await settle(el);
    const btn = document.querySelector<HTMLButtonElement>('[data-tutorial="m13-edit"]')!;
    btn.addEventListener('click', () => {
      document.getElementById('panel')!.innerHTML = '<p>Sending…</p>';
    });
    btn.click();
    await new Promise((r) => setTimeout(r, 120));
    expect((tutorialRunner.view.get() as StepView).advancing).toBe(true);
  });
});

describe('round 13 merge: the inline note keeps its status line reserved', () => {
  it('the status line is there before anything happens, so a status never pushes the panel down', async () => {
    const panel = document.createElement('div');
    const root = panel.attachShadow({ mode: 'open' });
    const inline = document.createElement('hud-coach-inline') as HTMLElement & { updateComplete: Promise<boolean> };
    root.append(inline);
    document.body.append(panel);
    document.body.insertAdjacentHTML('beforeend', '<button data-tutorial="m13-edit">Edit</button>');
    await tutorialRunner.startDef(DEF, {}, 0);
    await inline.updateComplete;
    const status = shadow(inline).querySelector('[data-testid="coach-inline-status"]');
    expect(status, 'reserved while idle').not.toBeNull();
    expect(status!.textContent!.trim()).toBe('');
    expect(shadow(inline).querySelector('[data-testid="coach-inline-advancing"]')).toBeNull();
  });
});
