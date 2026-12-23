import { DEMO_OUTREACH_CONTACT } from '../../demo-data';
import type { TutorialDef } from '../../types';
import { fill, onStage, press, sel, shown, waitFor } from './helpers';

const onOutreach = () => onStage('outreach', undefined, 'outreach-contact-name');

/** Round 13 (b6-1): the contact fields the step asks for (or the learner just filled) stay in view. */
const CONTACT_FIELDS = ['[data-testid="contact-name"]', '[data-testid="contact-email"]', '[data-testid="contact-role"]'];

/**
 * Setups that put back what earlier steps made, for Resume and Back (each tutorial starts on fresh
 * demo data): the demo contact, then its open draft, then the armed confirm. Idempotent.
 */
async function aContact(): Promise<void> {
  await onOutreach();
  if (shown('[data-testid="draft-btn"]') || shown('[data-testid="draft-editor"]')) return;
  await fill('outreach-contact-name', DEMO_OUTREACH_CONTACT.name);
  await fill('outreach-contact-email', DEMO_OUTREACH_CONTACT.email);
  await press('[data-testid="contact-add"]');
  await waitFor('[data-testid="draft-btn"]', 4000);
}

async function aDraft(): Promise<void> {
  await aContact();
  if (shown('[data-testid="draft-editor"]')) return;
  await press('[data-testid="draft-btn"]');
  await waitFor('[data-testid="draft-editor"]', 4000);
}

async function armed(): Promise<void> {
  await aDraft();
  if (!shown('[data-testid="draft-send-confirm"]')) await press(sel('outreach-send'));
  await waitFor('[data-testid="draft-send-confirm"]', 4000);
}

/**
 * Outreach (T2c): add a contact, draft, polish, attach the resume, press Send and its named
 * confirm (a dry run), see the follow-ups, then open the mail settings. Everything runs on demo
 * data in the sandbox: no mail is sent, no model is called, the daily count and audit log stay.
 */
export const outreach: TutorialDef = {
  id: 'outreach',
  title: 'Outreach',
  area: 'outreach',
  summary: 'Add a contact, draft and polish an email, attach the resume and confirm a dry-run send.',
  minutes: 3,
  entry: { stage: 'outreach' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'add-contact',
      target: '[data-testid="contact-add"]',
      instruction: 'Add the demo contact',
      // Round 12 (a6-3): the contacts hint and the follow-ups stay in view. Round 13 (b6-1): first
      // the fields the step asks the learner to fill.
      clear: [...CONTACT_FIELDS, '#contact-hint', '[data-testid="followups"]'],
      detail: `Type a name and an email you found yourself, for example ${DEMO_OUTREACH_CONTACT.name}, ${DEMO_OUTREACH_CONTACT.email}, then press Add contact. It belongs to the demo application picked above.`,
      setup: onOutreach,
      until: { kind: 'signal', name: 'outreach:contact-added' },
      showMe: async () => {
        await fill('outreach-contact-name', DEMO_OUTREACH_CONTACT.name);
        await fill('outreach-contact-email', DEMO_OUTREACH_CONTACT.email);
        await press('[data-testid="contact-add"]');
      },
    },
    {
      kind: 'do',
      id: 'draft',
      target: '[data-testid="draft-btn"]',
      instruction: 'Click Draft email',
      // Round 12 (a1-6): the contact just added stays in view.
      clear: ['[data-testid="contacts"]'],
      detail: 'For real, the draft is written from the strongest matching bullets in your profile. Here it is a demo draft, and nothing is sent.',
      setup: aContact,
      until: { kind: 'signal', name: 'outreach:drafted' },
      showMe: async () => {
        await press('[data-testid="draft-btn"]');
      },
    },
    {
      kind: 'do',
      id: 'polish',
      target: '[data-testid="draft-polish"]',
      instruction: 'Click Polish with Claude',
      // Round 12 (a6-3): the message, where the polished text appears, stays in view.
      clear: ['[data-testid="draft-editor"] textarea'],
      detail: 'Polish rewords the draft and is rejected if it adds any fact. In a tutorial the answer is a fixed demo text: no model is called.',
      setup: aDraft,
      until: { kind: 'signal', name: 'outreach:polished' },
      showMe: async () => {
        await press('[data-testid="draft-polish"]');
      },
    },
    {
      kind: 'do',
      id: 'attach',
      target: 'outreach-attach',
      instruction: 'Check Attach the tailored resume',
      detail: 'The email can carry the resume you tailored for this application as a PDF.',
      setup: aDraft,
      until: { kind: 'input', test: (v) => v === 'true' },
      showMe: async () => {
        const box = await waitFor<HTMLInputElement>(sel('outreach-attach'));
        if (box && !box.checked) box.click();
      },
    },
    {
      kind: 'do',
      id: 'send',
      target: 'outreach-send',
      instruction: 'Click Send…',
      detail: 'Send never sends at once. It saves the draft and arms a named confirm that shows the address and whether the resume is attached.',
      // Round 11 (Y7): the messages (the "Polished…" one from the step before) stay in view.
      clear: ['#toasts'],
      setup: aDraft,
      until: { kind: 'appears', selector: '[data-testid="draft-send-confirm"]' },
      showMe: async () => {
        // Only arms the confirm: the next step is the learner's.
        await press(sel('outreach-send'));
      },
    },
    {
      kind: 'do',
      id: 'confirm',
      target: '[data-testid="draft-send-confirm"]',
      instruction: 'Press the named confirm',
      // Round 12 (a1-6): the follow-ups the next step reads stay in view. Round 13 (b6-2): first
      // the draft body the confirm sends.
      clear: ['[data-testid="draft-body"]', '[data-testid="followups"]'],
      detail: 'For real, this is the only button that sends mail. In the tutorial it is a dry run: the demo email shows as sent and nothing leaves this computer.',
      setup: armed,
      until: { kind: 'signal', name: 'outreach:sent' },
      showMe: async () => {
        await press('[data-testid="draft-send-confirm"]');
      },
    },
    {
      kind: 'point',
      id: 'followups',
      target: 'outreach-followups',
      instruction: 'Read the follow-ups due',
      // Round 13 (b6-1): the contact form stays in view beside the follow-ups.
      clear: CONTACT_FIELDS,
      detail: 'A follow-up is suggested when a sent email gets no reply for a few days. Draft follow-up writes one, and it is sent only after the same confirm.',
      setup: onOutreach,
    },
    {
      kind: 'do',
      id: 'mail-settings',
      target: 'outreach-mail-settings',
      instruction: 'Open the mail settings',
      detail: 'The Gmail connection, the daily send cap and the follow-up delay live in Settings → Connections.',
      // Round 13 (b6-3): the finished card (in Settings → Connections) keeps the Gmail form clear.
      // Only the finished card meets it: it is not on the Outreach stage.
      clear: ['[aria-labelledby="h-gmail"]'],
      setup: onOutreach,
      until: { kind: 'route', stage: 'settings' },
      showMe: async () => {
        await press(sel('outreach-mail-settings'));
      },
    },
  ],
  finish: {
    message: 'You added a contact, drafted and polished an email, attached the resume and confirmed a dry-run send. For real, connect Gmail in Settings → Connections: nothing is ever sent without the named confirm.',
  },
};
