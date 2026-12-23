import type { TutorialDef } from '../../types';
import { onStage, pressOrFail, sel, shown, need, fill } from '../comms/helpers';
import { openPanel } from './assistant-steps';

/**
 * Let the assistant act for you (assistant-full-coverage C5): the assistant may offer to send,
 * submit, approve or delete one item, but only the user's click on that card does it. On the demo
 * Outreach, ask the demo assistant to send the follow-up to Riley Sample, read the green card (who
 * it goes to and the whole email) and click Send: the demo send answers in the sandbox, so nothing
 * is sent and no request reaches the server.
 */

export const ASSISTANT_ACT_ASK = 'Send the follow-up to Riley Sample';
const onOutreach = () => onStage('outreach', undefined, 'outreach-contact-name');

async function panelOpen(): Promise<void> {
  await onOutreach();
  await openPanel();
}

/** Ask once: the green Send card shows. */
async function askedOnce(): Promise<void> {
  await panelOpen();
  if (shown('assistant-gate-confirm')) return;
  await fill('assistant-input', ASSISTANT_ACT_ASK);
  await pressOrFail(sel('assistant-send'));
  await need(sel('assistant-gate-confirm'), 8000);
}

export const assistantAct: TutorialDef = {
  id: 'assistant-act',
  title: 'Let the assistant act for you',
  area: 'getting-started',
  summary: 'Ask the assistant to send a follow-up: the card shows exactly what goes and to whom, and only your click sends it (a demo send here).',
  minutes: 2,
  entry: { stage: 'outreach' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'open',
      target: 'assistant-toggle',
      instruction: 'Open the assistant',
      detail: 'The assistant can offer to do what the buttons do. This is demo Outreach: your contacts and emails are not shown or changed.',
      setup: onOutreach,
      until: { kind: 'appears', selector: sel('assistant-input') },
      showMe: async () => {
        await pressOrFail(sel('assistant-toggle'));
      },
    },
    {
      kind: 'do',
      id: 'ask',
      target: 'assistant-send',
      instruction: 'Type the request, then Send',
      detail: `Type "${ASSISTANT_ACT_ASK}" and Send. A demo assistant answers: Claude is never called.`,
      clear: ['assistant-input'],
      setup: panelOpen,
      until: { kind: 'signal', name: 'assistant:answered' },
      showMe: askedOnce,
    },
    {
      kind: 'point',
      id: 'read',
      target: 'assistant-gate-preview',
      instruction: 'Read what the card will send',
      detail: 'A send, a submit, an approval or a delete is a card you confirm yourself: it says what happens, to whom, and shows the whole email. Auto-accept never does it for you.',
      setup: askedOnce,
    },
    {
      kind: 'do',
      id: 'send',
      target: 'assistant-gate-confirm',
      instruction: 'Click Send email on the card',
      detail: 'The green button runs Outreach’s own Send with its checks. Here it is a demo send: nothing goes anywhere.',
      setup: askedOnce,
      until: { kind: 'signal', name: 'assistant:gated' },
      showMe: async () => {
        await pressOrFail(sel('assistant-gate-confirm'));
      },
    },
  ],
  finish: { message: 'You asked the assistant to send a follow-up and confirmed it on the card (a demo send: nothing was sent). For real, a send, a submit, an approval or a delete happens only when you click that card’s own button.' },
};
