import type { TutorialDef } from '../../types';
import { another, chooseSl, onTab, press, pressInner, pressThen, sel, shown, waitFor } from './helpers';

const onSaved = onTab('saved', 'saved-run');

/** A demo run in progress (Resume and Back: a run is not kept across a reload). */
async function running(): Promise<void> {
  await onSaved();
  if (!shown('saved-run-cancel')) await press(sel('saved-run'));
  await waitFor(sel('saved-run-cancel'), 3000);
}

/** The first demo search's edit form open. */
async function editing(): Promise<void> {
  await onSaved();
  if (!shown('saved-interval')) await pressThen('saved-edit', 'saved-interval');
}

/**
 * Settings → Saved searches (T2c), on demo saved searches: Run now and Cancel, edit how often it
 * runs, pause it, and delete it with the two-step confirm. Nothing reaches a job source and nothing
 * is stored; your saved searches come back when it ends.
 */
export const settingsSaved: TutorialDef = {
  id: 'settings-saved',
  title: 'Settings → Saved searches',
  area: 'settings-saved',
  summary: 'On demo searches: Run now and Cancel, change how often it runs, pause it and delete it.',
  minutes: 3,
  entry: { stage: 'settings', sub: 'saved' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'run',
      target: 'saved-run',
      instruction: 'Click Run now',
      detail: 'A run searches your job sources with the saved words, and the bell tells you about new matches. This demo run takes long on purpose.',
      setup: onSaved,
      until: { kind: 'appears', selector: '[data-tutorial="saved-run-cancel"]' },
      showMe: async () => {
        await press(sel('saved-run'));
      },
    },
    {
      kind: 'do',
      id: 'cancel',
      target: 'saved-run-cancel',
      instruction: 'Click Cancel',
      detail: 'Cancel stops the run; nothing from it is stored.',
      setup: running,
      until: { kind: 'signal', name: 'settings:saved-run-cancelled' },
      showMe: async () => {
        await press(sel('saved-run-cancel'));
      },
    },
    {
      kind: 'do',
      id: 'edit',
      target: 'saved-edit',
      instruction: 'Click Edit',
      detail: 'Edit sets how often it runs and the score at which a new match notifies you.',
      setup: onSaved,
      until: { kind: 'appears', selector: '[data-tutorial="saved-interval"]' },
      showMe: async () => {
        if (!shown('saved-interval')) await pressThen('saved-edit', 'saved-interval');
      },
    },
    {
      kind: 'do',
      id: 'interval',
      target: 'saved-interval',
      instruction: 'Change how often it runs',
      detail: 'Pick another interval. The “Notify at score” field beside it works the same way.',
      setup: editing,
      until: { kind: 'input', test: () => true },
      showMe: async () => {
        await chooseSl('saved-interval', another);
      },
    },
    {
      kind: 'do',
      id: 'save',
      target: 'saved-edit-save',
      instruction: 'Click Save changes',
      detail: 'A demo save: the row shows the new schedule, and nothing is stored.',
      // Round 11 (Y7): the interval just changed stays in view.
      clear: ['saved-interval'],
      setup: editing,
      until: { kind: 'signal', name: 'settings:saved-edited' },
      showMe: async () => {
        await press(sel('saved-edit-save'));
      },
    },
    {
      kind: 'do',
      id: 'pause',
      target: 'saved-switch',
      instruction: 'Turn off Runs on its own',
      detail: 'A paused search stays here and still runs with Run now.',
      setup: onSaved,
      until: { kind: 'signal', name: 'settings:saved-paused' },
      showMe: async () => {
        const sw = await waitFor<HTMLElement>(sel('saved-switch'));
        sw?.click();
      },
    },
    {
      kind: 'do',
      id: 'delete',
      target: 'saved-delete',
      instruction: 'Click Delete twice',
      detail: 'Two presses, like every destructive action: the first asks “Delete?”, the second deletes. The demo search goes away; its past notifications would stay. Your own saved searches are untouched.',
      until: { kind: 'signal', name: 'settings:saved-deleted' },
      showMe: async () => {
        await pressInner('saved-delete');
        await pressInner('saved-delete');
      },
    },
  ],
  finish: { message: 'You ran and cancelled, edited, paused and deleted a demo saved search. Yours are back, unchanged. Save a new one from Jobs with “Save this search”.' },
};
