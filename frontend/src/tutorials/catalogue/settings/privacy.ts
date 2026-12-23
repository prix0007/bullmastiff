import { deepFind } from '../../../lib/bridge';
import type { TutorialDef } from '../../types';
import { chooseSl, onTab, press, sel, shown, typeInto, waitFor } from './helpers';

const onPrivacy = onTab('privacy', 'privacy-export');

/** The Delete everything dialog open (Resume and Back). */
async function dialogOpen(): Promise<void> {
  await onPrivacy();
  if (!shown('privacy-delete-phrase')) await press(sel('privacy-delete-open'));
  await waitFor(sel('privacy-delete-phrase'), 3000);
}

/**
 * Settings → Privacy & data (T2c): Export my data (a demo bundle, nothing saved to Downloads), the
 * audit-log filter on demo rows, and the Delete everything dialog up to the typed phrase. Delete
 * everything is never run: in a tutorial its button stays disabled, and the learner keeps the data.
 */
export const settingsPrivacy: TutorialDef = {
  id: 'settings-privacy',
  title: 'Settings → Privacy & data',
  area: 'settings-privacy',
  summary: 'Export a demo bundle, filter the audit log, and see Delete everything up to its typed phrase (never run).',
  minutes: 2,
  entry: { stage: 'settings', sub: 'privacy' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'export',
      target: 'privacy-export',
      instruction: 'Click Export my data',
      detail: 'For real, one backup file with all your data (never passwords or keys) goes to Downloads. In the tutorial you get a demo bundle and nothing is saved.',
      setup: onPrivacy,
      until: { kind: 'signal', name: 'settings:exported' },
      showMe: async () => {
        const host = await waitFor('[data-testid="export-btn"]');
        host?.shadowRoot?.querySelector<HTMLButtonElement>('button')?.click();
      },
    },
    {
      kind: 'do',
      id: 'audit',
      target: 'privacy-audit-kind',
      instruction: 'Filter the audit log',
      detail: 'The audit log records what the app sent or changed for you, never message bodies or keys. Here the rows are demo rows.',
      setup: onPrivacy,
      until: { kind: 'input', test: (v) => v !== '' },
      showMe: async () => {
        await chooseSl('privacy-audit-kind', () => 'export');
      },
    },
    {
      kind: 'do',
      id: 'open-delete',
      target: 'privacy-delete-open',
      instruction: 'Click Delete everything…',
      // Round 12 (a8-3): Your data, with the demo export just made, stays in view.
      clear: ['privacy-export'],
      detail: 'It only opens a dialog: nothing is deleted without the typed phrase. In a tutorial nothing can be deleted at all.',
      setup: onPrivacy,
      until: { kind: 'appears', selector: '[data-tutorial="privacy-delete-phrase"]' },
      showMe: async () => {
        if (!deepFind(`${sel('privacy-delete-phrase')}`)?.getClientRects().length) await press(sel('privacy-delete-open'));
      },
    },
    {
      kind: 'do',
      id: 'phrase',
      target: 'privacy-delete-phrase',
      instruction: 'Type the phrase delete everything',
      detail: 'For real the Delete button turns on only when the phrase matches, and a backup is made first. Here it stays “(tutorial: disabled)”.',
      setup: dialogOpen,
      until: { kind: 'input', test: (v) => v.trim() === 'delete everything' },
      showMe: async () => {
        await typeInto(sel('privacy-delete-phrase'), 'delete everything');
      },
    },
    {
      kind: 'do',
      id: 'keep',
      target: 'privacy-keep',
      instruction: 'Click Keep my data',
      detail: 'Keep my data closes the dialog. Nothing was deleted.',
      setup: dialogOpen,
      until: { kind: 'click' },
      showMe: async () => {
        await press(sel('privacy-keep'));
      },
    },
  ],
  finish: { message: 'You exported a demo bundle, filtered the audit log and walked through Delete everything without running it. All your data is still here.' },
};
