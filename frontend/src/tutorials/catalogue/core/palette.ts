import { press, typeInto, waitFor } from '../../../lib/bridge';
import type { TutorialDef } from '../../types';
import { key } from '../jobs/steps';

/** Open the palette unless it is open, and return its field. */
async function paletteField(): Promise<HTMLInputElement | null> {
  if (!(await waitFor('[data-tutorial="palette-input"]', 0))) await press('[data-tutorial="palette-open"]');
  return waitFor<HTMLInputElement>('[data-tutorial="palette-input"]', 3000);
}

/**
 * Command palette (⌘K) (T2a, moved from T1 by D17): open it, jump to a stage by typing, open it
 * again with the shortcut, close it with Esc. Nothing is written, so it runs without the sandbox.
 */
export const palette: TutorialDef = {
  id: 'palette',
  title: 'Command palette (⌘K)',
  area: 'getting-started',
  summary: 'Jump to any stage, action, resume or job by typing a few letters.',
  minutes: 2,
  entry: { stage: 'jobs' },
  sandbox: false,
  steps: [
    {
      kind: 'do',
      id: 'open',
      target: 'palette-open',
      instruction: 'Open the palette',
      detail: 'Click Search or jump…, or press ⌘K (Ctrl K on Windows and Linux) from anywhere, even while typing in a field.',
      until: { kind: 'signal', name: 'palette:opened' },
      showMe: async () => {
        await press('[data-tutorial="palette-open"]');
      },
    },
    {
      kind: 'do',
      id: 'jump',
      target: 'palette-input',
      instruction: 'Type pipeline, then press Enter',
      detail: 'The palette matches stages, actions, your resumes, saved jobs and saved searches as you type. ↑ and ↓ choose, Enter runs.',
      until: { kind: 'route', stage: 'pipeline' },
      showMe: async () => {
        const field = await paletteField();
        if (!field) throw new Error('the palette did not open');
        await typeInto('[data-tutorial="palette-input"]', 'pipeline');
        key(field, 'Enter');
      },
    },
    {
      kind: 'do',
      id: 'again',
      target: 'palette-open',
      instruction: 'Open it again with ⌘K',
      detail: 'Press ⌘K (Ctrl K on Windows and Linux). Your recent picks come first.',
      until: { kind: 'signal', name: 'palette:opened' },
      showMe: async () => {
        await press('[data-tutorial="palette-open"]');
      },
    },
    {
      kind: 'do',
      id: 'close',
      target: 'palette-input',
      instruction: 'Close it with Esc',
      detail: 'Esc closes the palette and puts focus back where it was.',
      until: { kind: 'signal', name: 'palette:closed' },
      showMe: async () => {
        const field = await paletteField();
        if (field) key(field, 'Escape');
      },
    },
  ],
  finish: { message: 'Press ⌘K anywhere: type a stage, an action such as “Save this search”, a resume or a job, then Enter.' },
};
