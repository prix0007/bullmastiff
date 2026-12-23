import { ASSISTANT_SHORTCUT_LABEL } from '../../../lib/keys';
import type { TutorialDef } from '../../types';
import { onTab, pressOrFail, sel } from '../settings/helpers';
import { acceptOnce, askOnce, openPanel } from './assistant-steps';

/**
 * Meet your assistant (remove-ask-claude-entry-points): the one way to talk to Claude. Open it with
 * the shortcut (Show me clicks the Assistant button), read the context chip, ask for a change,
 * accept the card and undo it. It runs on the demo profile in the sandbox: the demo assistant
 * answers, Claude is never called, nothing reaches the server and your profile is not changed.
 */

const onProfile = onTab('profile', 'profile-undo');
export const ASSISTANT_ASK = 'Add a role: Demo researcher at Demo Labs, 2021 – 2022';

async function panelOpen(): Promise<void> {
  await onProfile();
  await openPanel();
}

async function answered(): Promise<void> {
  await onProfile();
  await askOnce(ASSISTANT_ASK);
}

async function accepted(): Promise<void> {
  await answered();
  await acceptOnce();
}

export const assistantIntro: TutorialDef = {
  id: 'assistant-intro',
  title: 'Meet your assistant',
  area: 'getting-started',
  summary: 'Open the assistant with a shortcut, see what it is about, ask for a change, accept it, undo it and meet Auto-accept.',
  minutes: 2,
  entry: { stage: 'settings', sub: 'profile' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'open',
      target: 'assistant-toggle',
      instruction: `Press ${ASSISTANT_SHORTCUT_LABEL} or click Assistant`,
      detail: `The assistant is the one place to ask Claude, on every page: the Assistant button in the title bar, or ${ASSISTANT_SHORTCUT_LABEL} from anywhere. This is a demo profile: yours is not shown or changed.`,
      setup: onProfile,
      until: { kind: 'appears', selector: sel('assistant-input') },
      showMe: async () => {
        await pressOrFail(sel('assistant-toggle'));
      },
    },
    {
      kind: 'point',
      id: 'context',
      target: 'assistant-context',
      instruction: 'Look at the context chip',
      detail: 'It names the page and the item you picked (a profile line, a letter, a resume): the assistant works on that, and its suggestions change with it. × clears it.',
      setup: panelOpen,
    },
    {
      kind: 'do',
      id: 'ask',
      target: 'assistant-send',
      instruction: 'Type a role to add, then Send',
      detail: 'Ask in your own words, or pick a suggestion above the box. In a tutorial a demo assistant answers: Claude is never called.',
      clear: ['assistant-input'],
      setup: panelOpen,
      until: { kind: 'signal', name: 'assistant:answered' },
      showMe: async () => {
        await askOnce(ASSISTANT_ASK);
      },
    },
    {
      kind: 'do',
      id: 'accept',
      target: 'assistant-accept',
      instruction: 'Click Accept on the card',
      detail: 'A change is only a card until you accept it. The card says what changes and where its content came from; anything untrue is blocked.',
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
      detail: 'Every accept can be undone: Undo puts the profile back as it was.',
      setup: accepted,
      until: { kind: 'signal', name: 'assistant:undone' },
      showMe: async () => {
        await pressOrFail(sel('assistant-undo'));
      },
    },
    {
      kind: 'do',
      id: 'auto-accept',
      target: 'assistant-auto-accept',
      instruction: 'Turn on Auto-accept',
      detail: "On, Claude's safe changes apply as they come back, each with Undo; removals and anything blocked still ask. Here it changes the demo only: yours stays off.",
      setup: panelOpen,
      until: { kind: 'signal', name: 'assistant:auto-accept-on' },
      showMe: async () => {
        await pressOrFail(sel('assistant-auto-accept'));
      },
    },
  ],
  finish: { message: `You opened the assistant, asked for a demo change, accepted it, undid it and saw Auto-accept (your own switch is unchanged: it is off until you turn it on). Open it any time with the Assistant button or ${ASSISTANT_SHORTCUT_LABEL}; it works on whatever page and item you are on.` },
};
