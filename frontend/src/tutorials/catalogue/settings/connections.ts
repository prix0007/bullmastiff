import { DEMO_GMAIL } from '../../demo-data';
import type { TutorialDef } from '../../types';
import { onTab, press, sel, setNumber, shown, typeInto, waitFor } from './helpers';

const onConnections = onTab('connections', 'connections-claude-status');

/** The demo Gmail disconnected, so the Connect form shows (Resume starts on a connected demo). */
async function disconnected(): Promise<void> {
  await onConnections();
  await waitFor(`${sel('connections-disconnect')}, ${sel('connections-gmail-email')}`, 3000);
  if (shown('connections-gmail-email')) return;
  await press(sel('connections-disconnect'));
  await press(sel('connections-disconnect'));
  await waitFor(sel('connections-gmail-email'), 3000);
}

/**
 * Settings → Connections (T2c): what Claude and Gmail are used for and when data leaves the
 * computer, the demo Gmail's send cap and follow-up delay, Disconnect (two steps) and the Connect
 * form. Connect stays disabled in a tutorial: nothing is ever connected or checked.
 */
export const settingsConnections: TutorialDef = {
  id: 'settings-connections',
  title: 'Settings → Connections',
  area: 'settings-connections',
  summary: 'What Claude and Gmail are used for, the send cap and follow-up delay, Disconnect and Connect (demo).',
  minutes: 2,
  entry: { stage: 'settings', sub: 'connections' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'point',
      id: 'claude',
      // Round 11 (Y5): the status line, not the whole panel (the card touched it at 1024).
      target: 'connections-claude-status',
      instruction: 'Read how Claude is connected',
      detail: 'Claude powers the resume chat, Polish and the optional rerank, and is only called with the text you ask about. Connecting is off in a tutorial.',
      setup: onConnections,
    },
    {
      kind: 'do',
      id: 'cap',
      target: 'connections-cap',
      instruction: 'Change the daily send cap',
      // Round 12 (a8-3): the demo Claude note stays in view.
      clear: ['connections-claude-status'],
      detail: 'Gmail sends at most this many emails a day, each only after its named confirm. This is a demo Gmail: change the number and leave the field.',
      setup: onConnections,
      until: { kind: 'signal', name: 'settings:mail-saved' },
      showMe: async () => {
        const el = await waitFor<HTMLInputElement>(sel('connections-cap'));
        await setNumber('connections-cap', Number(el?.value) === 10 ? 12 : 10);
      },
    },
    {
      kind: 'do',
      id: 'follow-up',
      target: 'connections-follow-up',
      instruction: 'Change the follow-up delay',
      detail: 'Outreach suggests a follow-up when a sent email has no reply after this many days.',
      until: { kind: 'signal', name: 'settings:mail-saved' },
      showMe: async () => {
        const el = await waitFor<HTMLInputElement>(sel('connections-follow-up'));
        await setNumber('connections-follow-up', Number(el?.value) === 7 ? 6 : 7);
      },
    },
    {
      kind: 'do',
      id: 'disconnect',
      target: 'connections-disconnect',
      instruction: 'Click Disconnect twice',
      detail: 'Two presses, like every destructive action: the first asks “Disconnect?”, the second does it. Your real connection is untouched.',
      until: { kind: 'signal', name: 'settings:gmail-disconnected' },
      showMe: async () => {
        await press(sel('connections-disconnect'));
        await press(sel('connections-disconnect'));
      },
    },
    {
      kind: 'do',
      id: 'address',
      target: 'connections-gmail-email',
      instruction: 'Type a Gmail address',
      detail: 'For real you add a Google app password, kept in your system keychain. In the tutorial Connect stays off (“tutorial: disabled”): nothing is checked with Google.',
      setup: disconnected,
      until: { kind: 'input', test: (v) => v.includes('@') },
      showMe: async () => {
        await typeInto(sel('connections-gmail-email'), DEMO_GMAIL);
      },
    },
  ],
  finish: { message: 'You changed the demo send cap and follow-up delay, disconnected the demo Gmail and saw the Connect form. Nothing was connected, and your real connections are unchanged.' },
};
