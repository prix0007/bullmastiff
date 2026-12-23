import { DEMO_ACCOUNT } from '../../demo-data';
import type { TutorialDef } from '../../types';
import { onTab, press, sel, typeInto } from './helpers';

const onAccount = onTab('account', 'account-save');

/**
 * Settings → Account (T2c): where tutorials and the tour are replayed, the validation on an empty
 * name, and a save. The save is a demo: nothing is stored, and the real name and email come back
 * when the tutorial ends (lib/account keeps them aside).
 */
export const settingsAccount: TutorialDef = {
  id: 'settings-account',
  title: 'Settings → Account',
  area: 'settings-account',
  summary: 'Edit your name, see the check on an empty field, save (demo only), and replay the tour.',
  minutes: 2,
  entry: { stage: 'settings', sub: 'account' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'point',
      id: 'replay',
      target: 'account-tour-replay',
      instruction: 'Read about Replay the tour',
      detail: 'Replay the tour shows the Welcome tour again. Every hands-on tutorial is under Help → Tutorials, with Start again on the ones you finished.',
      setup: onAccount,
    },
    {
      kind: 'do',
      id: 'clear-name',
      target: 'account-name',
      instruction: 'Select the name and delete it',
      detail: 'Your name and email are the defaults for the Gmail sender and letters. Empty the name to see the check Save runs.',
      setup: onAccount,
      until: { kind: 'input', test: (v) => v.trim() === '' },
      showMe: async () => {
        await typeInto(sel('account-name'), '');
      },
    },
    {
      kind: 'do',
      id: 'save-empty',
      target: 'account-save',
      instruction: 'Click Save',
      detail: 'Nothing is saved while a field is wrong: the reason shows next to the field and focus goes there.',
      until: { kind: 'appears', selector: '[id="account-name-error"]' },
      showMe: async () => {
        await press(sel('account-save'));
      },
    },
    {
      kind: 'do',
      id: 'type-name',
      target: 'account-name',
      instruction: 'Type a name',
      detail: `Try “${DEMO_ACCOUNT.name}”. In the tutorial it is never stored: your own name comes back when it ends.`,
      until: { kind: 'input', test: (v) => v.trim().length >= 2 },
      showMe: async () => {
        await typeInto(sel('account-name'), DEMO_ACCOUNT.name);
      },
    },
    {
      kind: 'do',
      id: 'save',
      target: 'account-save',
      instruction: 'Click Save again',
      detail: 'A demo save: the page shows Saved, and nothing is written.',
      until: { kind: 'signal', name: 'settings:account-saved' },
      showMe: async () => {
        await press(sel('account-save'));
      },
    },
  ],
  finish: { message: 'You saw the check on an empty name and a demo save. Your real name and email are back, unchanged. Replay any tutorial from Help → Tutorials.' },
};
