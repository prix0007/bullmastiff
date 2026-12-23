import type { TutorialDef } from '../../types';
import { assistantContext } from '../../../lib/assistant-context';
import { onTab, pressOrFail, sel } from './helpers';
import { acceptOnce, openPanel, pickOnce } from '../core/assistant-steps';

/**
 * Improve your profile with the assistant (remove-ask-claude-entry-points): on the demo profile,
 * click a bullet (it becomes the assistant's context), open the assistant, press "Improve this
 * item", accept the card and undo it. The demo assistant answers in the sandbox: Claude is never
 * called, nothing reaches the server and your profile is not shown or changed.
 */

const onProfile = onTab('profile', 'profile-undo');

async function selected(): Promise<void> {
  await onProfile();
  if (assistantContext.get().item?.kind !== 'profile_item') await pressOrFail(sel('profile-item'));
}

async function panelOpen(): Promise<void> {
  await selected();
  await openPanel();
}

async function answered(): Promise<void> {
  await selected();
  await pickOnce('assistant-suggest-improve');
}

async function accepted(): Promise<void> {
  await answered();
  await acceptOnce();
}

export const profileAssistant: TutorialDef = {
  id: 'profile-assistant',
  title: 'Improve your profile with the assistant',
  area: 'settings-profile',
  summary: 'On a demo profile: pick a bullet, ask the assistant to improve it, accept the change and undo it.',
  minutes: 2,
  entry: { stage: 'settings', sub: 'profile' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'select',
      target: 'profile-item',
      instruction: 'Click the first bullet',
      detail: 'The line you click or tab to is what the assistant works on. This is a demo profile: yours is not shown or changed.',
      setup: onProfile,
      until: { kind: 'signal', name: 'profile:item-selected' },
      showMe: async () => {
        await pressOrFail(sel('profile-item'));
      },
    },
    {
      kind: 'do',
      id: 'open',
      target: 'assistant-toggle',
      instruction: 'Open the assistant',
      detail: 'Click Assistant in the title bar, or press ⌘J (Ctrl J). Its context chip names the bullet you picked.',
      setup: selected,
      // Ready, not only shown: the chips are disabled until the assistant's status is in.
      until: { kind: 'appears', selector: `${sel('assistant-suggest-improve')}:not([disabled])` },
      showMe: async () => {
        await pressOrFail(sel('assistant-toggle'));
      },
    },
    {
      kind: 'do',
      id: 'improve',
      target: 'assistant-suggest-improve',
      instruction: 'Click Improve this item',
      detail: 'A suggestion asks for you. A change may only use facts already in your profile. In a tutorial a demo assistant answers: Claude is never called.',
      setup: panelOpen,
      until: { kind: 'signal', name: 'assistant:answered' },
      showMe: async () => {
        await pressOrFail(sel('assistant-suggest-improve'), 8000);
      },
    },
    {
      kind: 'do',
      id: 'accept',
      target: 'assistant-accept',
      instruction: 'Click Accept on the card',
      detail: 'The card shows the old and new text. In your own profile the change is written in one backed-up edit, for every future build.',
      setup: answered,
      until: { kind: 'signal', name: 'assistant:accepted' },
      showMe: async () => {
        await pressOrFail(sel('assistant-accept'));
      },
    },
    {
      kind: 'do',
      id: 'undo',
      target: 'assistant-undo',
      instruction: 'Click Undo on the card',
      detail: 'Undo puts the bullet back, like Undo last change in the profile toolbar.',
      setup: accepted,
      until: { kind: 'signal', name: 'assistant:undone' },
      showMe: async () => {
        await pressOrFail(sel('assistant-undo'));
      },
    },
  ],
  finish: { message: 'You improved a demo bullet with the assistant and undid it. Your own profile is back on screen, unchanged: click any line, then open the assistant.' },
};
