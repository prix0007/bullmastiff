import { DEMO_RECOMMENDER } from '../../demo-data';
import type { TutorialDef } from '../../types';
import { fill, onStage, press, sel, shown, waitFor } from './helpers';

/** Round 12 (a5-5): the PDF and send buttons and the letter's status line stay in view. */
const LETTER_CONTEXT = ['[data-testid="letter-state"]', '[data-testid="letter-render"]', '[data-testid="letter-send"]'];
/** Round 13 (b5-1): the same for Preview PDF (step 4), less its own control. */
const RENDER_CONTEXT = LETTER_CONTEXT.filter((s) => s !== '[data-testid="letter-render"]');

const onLetters = () => onStage('letters', undefined, 'letters-rec-name');

/** Every field the server requires (all but notes), filled only where still empty. */
async function fillDemoRecommender(): Promise<void> {
  await fill('letters-rec-name', DEMO_RECOMMENDER.name);
  await fill('letters-rec-email', DEMO_RECOMMENDER.email);
  await fill('letters-rec-title', DEMO_RECOMMENDER.title);
  await fill('letters-rec-org', DEMO_RECOMMENDER.org);
  await fill('letters-rec-relationship', DEMO_RECOMMENDER.relationship);
  await fill('letters-rec-known_since', DEMO_RECOMMENDER.known_since);
}

/** Setups that put back what earlier steps made (Resume and Back start on fresh demo data). */
async function aRecommender(): Promise<void> {
  await onLetters();
  if (shown('[data-testid="recommenders"] [data-rec-id]')) return;
  await fillDemoRecommender();
  await press('[data-testid="rec-save"]');
  await waitFor('[data-testid="recommenders"] [data-rec-id]', 4000);
}

async function aLetter(): Promise<void> {
  await aRecommender();
  if (shown('letters-body')) return;
  await press('[data-testid="letter-generate"]');
  await waitFor(sel('letters-body'), 4000);
}

const armedFor = (arm: string, confirm: string) => async () => {
  await aLetter();
  if (!shown(confirm)) await press(sel(arm));
  await waitFor(confirm, 4000);
};

/**
 * Recommendation letters (T2c): add a demo recommender with the work they saw, draft a letter,
 * edit it, preview it, then send it for review and mark it approved, each through its named
 * confirm. All dry runs on demo data: nothing is emailed, approved, rendered or stored.
 */
export const letters: TutorialDef = {
  id: 'letters',
  title: 'Recommendation letters',
  area: 'letters',
  summary: 'Add a recommender, draft and edit a letter, preview it, then send it for review and approve it.',
  minutes: 3,
  entry: { stage: 'letters' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'recommender',
      target: '[data-testid="rec-save"]',
      instruction: 'Add the demo recommender',
      detail: `Fill in every field marked * (try ${DEMO_RECOMMENDER.name}, ${DEMO_RECOMMENDER.email}, ${DEMO_RECOMMENDER.title} at ${DEMO_RECOMMENDER.org}; How they know you and Known since too), tick the work they saw first-hand, then press Save recommender. A letter only uses that work.`,
      setup: onLetters,
      until: { kind: 'signal', name: 'letters:recommender-saved' },
      showMe: async () => {
        await fillDemoRecommender();
        const box = await waitFor<HTMLInputElement>(sel('rec-evidence'));
        if (box && !box.checked) box.click();
        await press('[data-testid="rec-save"]');
      },
    },
    {
      kind: 'do',
      id: 'draft',
      target: '[data-testid="letter-generate"]',
      instruction: 'Click Draft letter',
      detail: 'For real, every sentence comes from your profile and their notes. Here it is a fixed demo letter.',
      setup: aRecommender,
      until: { kind: 'signal', name: 'letters:generated' },
      showMe: async () => {
        await press('[data-testid="letter-generate"]');
      },
    },
    {
      kind: 'do',
      id: 'edit',
      target: 'letters-body',
      instruction: 'Change a sentence in the letter',
      detail: 'The letter is a draft for your recommender to edit and sign. Signatures are never generated.',
      setup: aLetter,
      until: { kind: 'input', test: (v) => v.trim().length > 0 },
      showMe: async () => {
        const body = await waitFor<HTMLTextAreaElement>(sel('letters-body'));
        if (!body) throw new Error('the letter text did not open');
        body.value = `${body.value}\nEdited in the tutorial.`;
        body.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      },
    },
    {
      kind: 'do',
      id: 'render',
      target: '[data-testid="letter-render"]',
      instruction: 'Click Preview PDF',
      clear: RENDER_CONTEXT,
      detail: 'The PDF says DRAFT until you confirm the recommender approved this exact text. In a tutorial no PDF is built.',
      setup: aLetter,
      until: { kind: 'signal', name: 'letters:rendered' },
      showMe: async () => {
        await press('[data-testid="letter-render"]');
      },
    },
    {
      kind: 'do',
      id: 'send',
      target: 'letters-send',
      instruction: 'Click Send for review…',
      clear: LETTER_CONTEXT,
      detail: 'It emails a DRAFT copy to the recommender, after a named confirm.',
      setup: aLetter,
      until: { kind: 'appears', selector: '[data-testid="letter-send-confirm"]' },
      showMe: async () => {
        // Only arms the confirm.
        await press(sel('letters-send'));
      },
    },
    {
      kind: 'do',
      id: 'send-confirm',
      target: '[data-testid="letter-send-confirm"]',
      instruction: 'Press the review confirm',
      clear: LETTER_CONTEXT,
      detail: 'A dry run in the tutorial: the demo letter shows as sent for review, and nothing is emailed.',
      setup: armedFor('letters-send', '[data-testid="letter-send-confirm"]'),
      until: { kind: 'signal', name: 'letters:sent' },
      showMe: async () => {
        await press('[data-testid="letter-send-confirm"]');
      },
    },
    {
      kind: 'do',
      id: 'approve',
      target: 'letters-approve',
      instruction: 'Click Mark approved…',
      clear: LETTER_CONTEXT,
      detail: 'Mark it approved only once the recommender approved this exact text. It also asks you to confirm.',
      setup: aLetter,
      until: { kind: 'appears', selector: '[data-testid="letter-approve-confirm"]' },
      showMe: async () => {
        // Only arms the confirm.
        await press(sel('letters-approve'));
      },
    },
    {
      kind: 'do',
      id: 'approve-confirm',
      target: '[data-testid="letter-approve-confirm"]',
      instruction: 'Press the approval confirm',
      clear: LETTER_CONTEXT,
      detail: 'For real the PDF then loses its DRAFT watermark. Here only the demo letter shows Approved; nothing is recorded.',
      setup: armedFor('letters-approve', '[data-testid="letter-approve-confirm"]'),
      until: { kind: 'signal', name: 'letters:approved' },
      showMe: async () => {
        await press('[data-testid="letter-approve-confirm"]');
      },
    },
  ],
  finish: { message: 'You added a recommender, drafted, edited and previewed a letter, then sent it for review and approved it as dry runs. Your real letters are untouched.' },
};
