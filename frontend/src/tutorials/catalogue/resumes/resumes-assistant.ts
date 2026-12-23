import type { TutorialDef } from '../../types';
import { T, onMissions, openChat, openMission, press } from './steps';
import { pressOrFail } from '../comms/helpers';

/**
 * Ask the assistant about a resume (T2b, add-assistant 7.1; remove-ask-claude-entry-points): open a
 * demo mission (it becomes the assistant's context), open the assistant from the title bar, press
 * "Review against the JD" and accept the line edit. The demo assistant answers with a fixed reply
 * (no Claude call, design D9): one line edit to accept and one the fact guard blocked.
 */
export const resumesAssistant: TutorialDef = {
  id: 'resumes-assistant',
  title: 'Ask the assistant about a resume',
  area: 'resumes',
  summary: 'Open a resume, ask the assistant to review it and accept a suggested edit: blocked ones explain why.',
  minutes: 2,
  entry: { stage: 'resumes' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'open',
      target: 'resumes-open',
      instruction: 'Open the first demo mission',
      detail: 'The open resume is what the assistant works on.',
      setup: onMissions,
      until: { kind: 'signal', name: 'resumes:opened' },
      showMe: async () => {
        await press(T('resumes-open'));
      },
    },
    {
      kind: 'do',
      id: 'assistant',
      target: 'assistant-toggle',
      instruction: 'Open the assistant',
      detail: 'Click Assistant in the title bar, or press ⌘J (Ctrl J). Its context chip names this resume.',
      setup: openMission,
      // Ready, not only shown: the chips are disabled until the assistant's status is in.
      until: { kind: 'appears', selector: `${T('assistant-suggest-review')}:not([disabled])` },
      showMe: async () => {
        await pressOrFail(T('assistant-toggle'));
      },
    },
    {
      kind: 'do',
      id: 'review',
      target: 'assistant-suggest-review',
      instruction: 'Click Review against the JD',
      detail: 'Or type your own question. In this tutorial a demo assistant answers: Claude is not called.',
      setup: openChat,
      until: { kind: 'signal', name: 'assistant:answered' },
      showMe: async () => {
        await pressOrFail(T('assistant-suggest-review'), 8000);
      },
    },
    {
      kind: 'do',
      id: 'apply',
      target: 'assistant-accept',
      instruction: 'Click Accept on the line edit',
      detail: 'A change is only a card until you accept it, and Undo puts it back. The second card was blocked: it names a skill your profile does not have, and gaps are never added.',
      until: { kind: 'signal', name: 'assistant:accepted' },
      showMe: async () => {
        await pressOrFail(T('assistant-accept'), 8000);
      },
    },
  ],
  finish: { message: 'You asked the assistant about a resume and accepted an edit. Connect Claude in Settings → Connections to ask about your own resumes; nothing from the tutorial was kept.' },
};
