import { DEMO_RECOMMENDER } from '../../demo-data';
import type { TutorialDef } from '../../types';
import { fill, need, onStage, press, pressOrFail, sel, shown, waitFor } from './helpers';
import { acceptOnce, openPanel, pickOnce } from '../core/assistant-steps';

/**
 * Improve a letter with the assistant (remove-ask-claude-entry-points): draft a demo letter (it
 * opens, so it is the assistant's context), open the assistant, press "Improve this letter", accept
 * the rewrite (the letter is a draft again) and undo it. The demo assistant answers in the sandbox:
 * Claude is never called and nothing reaches the server.
 */

const onLetters = () => onStage('letters', undefined, 'letters-rec-name');
/** The letter's status and its state line stay in view while a card is accepted. */
const LETTER = ['[data-testid="letter-status"]', '[data-testid="letter-state"]'];

async function aRecommender(): Promise<void> {
  await onLetters();
  if (shown('[data-testid="recommenders"] [data-rec-id]')) return;
  await fill('letters-rec-name', DEMO_RECOMMENDER.name);
  await fill('letters-rec-email', DEMO_RECOMMENDER.email);
  await fill('letters-rec-title', DEMO_RECOMMENDER.title);
  await fill('letters-rec-org', DEMO_RECOMMENDER.org);
  await fill('letters-rec-relationship', DEMO_RECOMMENDER.relationship);
  await fill('letters-rec-known_since', DEMO_RECOMMENDER.known_since);
  const box = await waitFor<HTMLInputElement>(sel('rec-evidence'));
  if (box && !box.checked) box.click();
  await press('[data-testid="rec-save"]');
  await waitFor('[data-testid="recommenders"] [data-rec-id]', 4000);
}

async function aLetter(): Promise<void> {
  await aRecommender();
  if (shown('letters-body')) return;
  await press('[data-testid="letter-generate"]');
  await need(sel('letters-body'), 4000);
}

async function panelOpen(): Promise<void> {
  await aLetter();
  await openPanel();
}

async function answered(): Promise<void> {
  await aLetter();
  await pickOnce('assistant-suggest-improve');
}

async function accepted(): Promise<void> {
  await answered();
  await acceptOnce();
}

export const lettersAssistant: TutorialDef = {
  id: 'letters-assistant',
  title: 'Improve a letter with the assistant',
  area: 'letters',
  summary: 'Draft a demo letter, ask the assistant to improve it, accept the rewrite (a draft again), then undo it.',
  minutes: 2,
  entry: { stage: 'letters' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'draft',
      target: '[data-testid="letter-generate"]',
      instruction: 'Click Draft letter',
      detail: 'A demo recommender is ready. The demo letter is fixed text; nothing is sent or stored. The open letter is what the assistant works on.',
      setup: aRecommender,
      until: { kind: 'signal', name: 'letters:generated' },
      showMe: async () => {
        await pressOrFail('[data-testid="letter-generate"]');
      },
    },
    {
      kind: 'do',
      id: 'open',
      target: 'assistant-toggle',
      instruction: 'Open the assistant',
      detail: 'Click Assistant in the title bar, or press ⌘J (Ctrl J). Its context chip names this letter.',
      setup: aLetter,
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
      instruction: 'Click Improve this letter',
      detail: 'The rewrite may only use what your recommender witnessed, in their voice. In a tutorial a demo assistant answers: Claude is never called.',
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
      detail: 'The rewrite goes into the letter, and the letter becomes a draft again: an approval is cleared until your recommender sees this version.',
      clear: LETTER,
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
      detail: 'Undo puts the text back; the letter stays a draft.',
      clear: LETTER,
      setup: accepted,
      until: { kind: 'signal', name: 'assistant:undone' },
      showMe: async () => {
        await pressOrFail(sel('assistant-undo'));
      },
    },
  ],
  finish: { message: 'You asked the assistant to improve a demo letter, accepted the rewrite and undid it. Your real letters are untouched: open one, then open the assistant.' },
};
