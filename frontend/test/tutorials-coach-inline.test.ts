// add-feature-tutorials T2a (design T2a-5): a modal dialog hides the coach mark (top layer, the page
// inert), so the Jobs-area modals repeat the running step inside themselves, with Show me, Skip
// step and Exit that drive the same runner.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/tutorials/hud-coach-inline';
import '../src/shell/hud-bell';
import '../src/palette/hud-palette';
import { tutorialRunner } from '../src/tutorials/runner';
import { sandbox } from '../src/tutorials/sandbox';
import type { TutorialDef } from '../src/tutorials/types';
import { fakeFetch, until } from './fake-fetch';
import { ensureSrStatus } from './helpers';

type El = HTMLElement & { updateComplete: Promise<boolean> };

const shown = vi.fn();
const def: TutorialDef = {
  id: 'inline-test',
  title: 'Inline test',
  area: 'jobs',
  summary: 'A test tutorial.',
  minutes: 1,
  entry: { stage: 'jobs' },
  sandbox: false,
  steps: [
    { kind: 'do', id: 'one', target: 'nothing-here', instruction: 'Press the demo button', detail: 'Why it matters.', until: { kind: 'signal', name: 'jobs:results' }, showMe: shown },
    { kind: 'do', id: 'two', target: 'nothing-here', instruction: 'Press it again', until: { kind: 'signal', name: 'jobs:results' }, showMe: shown },
  ],
};

beforeEach(() => {
  ensureSrStatus();
  shown.mockClear();
  sandbox.delayMs = 0;
});

afterEach(() => {
  tutorialRunner.exit();
  document.body.innerHTML = '';
});

describe('hud-coach-inline', () => {
  it('renders nothing without a tutorial; with one, the step, Show me, Skip step and Exit', async () => {
    fakeFetch({ 'PUT /api/tutorials/progress': () => ({ ok: true }) });
    const el = document.createElement('hud-coach-inline') as El;
    document.body.append(el);
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector('[data-testid="coach-inline"]')).toBeNull();
    await tutorialRunner.startDef(def);
    await el.updateComplete;
    const note = el.shadowRoot!.querySelector<HTMLElement>('[data-testid="coach-inline"]')!;
    expect(note.getAttribute('aria-label')).toBe('Tutorial: Inline test, step 1 of 2');
    expect(note.textContent).toContain('Step 1 of 2');
    expect(el.shadowRoot!.querySelector('[data-testid="coach-inline-title"]')!.textContent).toBe('Press the demo button');
    expect(note.textContent).toContain('Why it matters.');
    el.shadowRoot!.querySelector<HTMLElement>('[data-testid="coach-inline-show"]')!.click();
    await until(() => expect(shown).toHaveBeenCalledOnce());
    el.shadowRoot!.querySelector<HTMLElement>('[data-testid="coach-inline-skip"]')!.click();
    await until(() => expect(el.shadowRoot!.querySelector('[data-testid="coach-inline-title"]')?.textContent).toBe('Press it again'));
    el.shadowRoot!.querySelector<HTMLElement>('[data-testid="coach-inline-exit"]')!.click();
    await el.updateComplete;
    expect(tutorialRunner.running).toBe(false);
    expect(el.shadowRoot!.querySelector('[data-testid="coach-inline"]')).toBeNull();
  });

  it('the bell drawer and the palette dialog carry it', async () => {
    fakeFetch({ 'GET /api/notifications': () => ({ items: [], unread: 0 }), 'GET /api/saved-searches': () => ({ items: [], limit: 10 }), 'GET /api/applications': () => [], 'GET /api/jobs/shortlist': () => ({ items: [] }) });
    const bell = document.createElement('hud-bell') as El;
    document.body.append(bell);
    await bell.updateComplete;
    expect(bell.querySelector('[data-testid="notif-panel"] hud-coach-inline')).not.toBeNull();
    const pal = document.createElement('hud-palette') as El & { show(): void };
    document.body.append(pal);
    await pal.updateComplete;
    pal.show();
    await until(() => expect(pal.querySelector('dialog hud-coach-inline')).not.toBeNull());
  });

  it('Jobs puts it in the Preferences drawer and the Save this search dialog', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const src = readFileSync(join(process.cwd(), 'src/stages/jobs/hud-stage-jobs.ts'), 'utf8');
    const drawer = src.slice(src.indexOf('private renderPrefsDrawer'), src.indexOf('// ---------------------------------------------------------------- render'));
    const dialog = src.slice(src.indexOf('private renderDialog'), src.indexOf('override render()'));
    expect(drawer).toContain('<hud-coach-inline>');
    expect(dialog).toContain('<hud-coach-inline>');
  });
});
