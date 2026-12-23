import type { TutorialDef } from '../../types';
import { onStage, press, sel } from './helpers';

const onInbox = () => onStage('inbox', undefined, 'inbox-sentiment');

/**
 * Inbox (T2c): read the pipeline sentiment, check the inbox (busy state and elapsed time) and open
 * the new reply, which marks it seen and shows its sentiment cues. Demo replies only: Gmail is not
 * contacted and no application changes status.
 */
export const inbox: TutorialDef = {
  id: 'inbox',
  title: 'Inbox',
  area: 'inbox',
  summary: 'Read the pipeline sentiment, check for replies and open one to see its mood and cues.',
  minutes: 1,
  entry: { stage: 'inbox' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'point',
      id: 'sentiment',
      target: 'inbox-sentiment',
      instruction: 'Read the pipeline sentiment',
      detail: 'Response rate, median reply time and net mood across every application you emailed. Here they come from demo emails and replies.',
      setup: onInbox,
    },
    {
      kind: 'do',
      id: 'check',
      target: '[data-testid="inbox-check"]',
      instruction: 'Click Check inbox now',
      detail: 'It reads only replies from your contacts or on threads you started. In the tutorial a demo reply arrives: Gmail is not contacted.',
      setup: onInbox,
      until: { kind: 'signal', name: 'inbox:checked' },
      showMe: async () => {
        await press('[data-testid="inbox-check"]');
      },
    },
    {
      kind: 'do',
      id: 'open-reply',
      target: 'inbox-reply',
      instruction: 'Open the new reply',
      detail: 'Each reply has a mood label (interview, positive, neutral, auto-reply, rejection) and the cues behind it. Opening it marks it seen.',
      until: { kind: 'signal', name: 'inbox:seen' },
      showMe: async () => {
        await press(sel('inbox-reply'));
      },
    },
  ],
  finish: { message: 'You checked the inbox and opened a reply with its mood and cues. For real, connect Gmail in Settings → Connections; the inbox is then checked every 5 minutes while the app runs.' },
};
