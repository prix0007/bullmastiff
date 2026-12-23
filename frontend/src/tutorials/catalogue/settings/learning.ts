import type { TutorialDef } from '../../types';
import { onTab, press, sel, shown, waitFor } from './helpers';

const onLearning = onTab('learning', 'learning-retrain');

/** Round 13 (b3-1): the line that says what the retrain decided (the demo result) stays in view. */
const RESULT = '[data-testid="learning-decision"]';

/** A demo retrain running, so Cancel shows (Resume and Back). */
async function retraining(): Promise<void> {
  await onLearning();
  if (!shown('learning-cancel')) await press(sel('learning-retrain'));
  await waitFor(sel('learning-cancel'), 4000);
}

/**
 * Settings → Learning (T2c), on a demo status: read the progress and the gate, Retrain (a demo
 * that finishes), "Use learned ranking", then a second Retrain with its progress and Cancel. No
 * model is trained and no gate decision is stored.
 */
export const settingsLearning: TutorialDef = {
  id: 'settings-learning',
  title: 'Settings → Learning',
  area: 'settings-learning',
  summary: 'Read what the ranking learned, retrain (demo), use the learned ranking, and cancel a retrain.',
  minutes: 2,
  entry: { stage: 'settings', sub: 'learning' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'point',
      id: 'progress',
      target: 'learning-progress',
      instruction: 'Read the learning progress',
      detail: 'Save, Dismiss and status changes are the events it learns from. A learned model is tried once there are enough, and used only if it beats your weights.',
      setup: onLearning,
    },
    {
      kind: 'do',
      id: 'retrain',
      target: 'learning-retrain',
      instruction: 'Click Retrain now',
      detail: 'It trains on your feedback and checks the model against your weights. In the tutorial it is a demo that finishes within a few seconds and shows no progress steps: no model is trained.',
      clear: [RESULT],
      setup: onLearning,
      until: { kind: 'signal', name: 'settings:retrained' },
      showMe: async () => {
        // Round 13 (b3-1): a second Show me while the demo retrain runs waits for it, and never
        // starts another one (the long one the Cancel step uses, which then showed "Retraining…"
        // under the next step).
        if (shown('learning-cancel')) return;
        await press(sel('learning-retrain'));
      },
    },
    {
      kind: 'do',
      id: 'use',
      target: 'learning-use',
      instruction: 'Turn on Use learned ranking',
      // Round 12 (a3-4): the note that says what the switch did stays in view. Round 13 (b3-1):
      // first the retrain's result, just above the switch.
      clear: [RESULT, '[data-testid="learning-note"]'],
      detail: 'The learned model then ranks your searches whenever it passes the check. Off: your weights always rank.',
      until: { kind: 'signal', name: 'settings:learning-switched' },
      showMe: async () => {
        // An sl-switch: its click() toggles the switch inside, as a real click does.
        (await waitFor<HTMLInputElement>(sel('learning-use')))?.click();
      },
    },
    {
      kind: 'do',
      id: 'retrain-again',
      target: 'learning-retrain',
      instruction: 'Click Retrain now again',
      detail: 'This demo retrain runs long on purpose, with its elapsed time, so you can cancel it.',
      until: { kind: 'appears', selector: '[data-tutorial="learning-cancel"]' },
      showMe: async () => {
        await press(sel('learning-retrain'));
      },
    },
    {
      kind: 'do',
      id: 'cancel',
      target: 'learning-cancel',
      instruction: 'Click Cancel',
      detail: 'Cancel stops waiting. The ranking in use does not change.',
      setup: retraining,
      until: { kind: 'signal', name: 'settings:retrain-cancelled' },
      showMe: async () => {
        await press(sel('learning-cancel'));
      },
    },
  ],
  finish: { message: 'You read the learning progress, retrained (demo), switched on the learned ranking and cancelled a retrain. Your real learning status is back.' },
};
