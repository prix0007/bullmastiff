import type { TutorialDef } from '../../types';
import { T, openMission, press, typeInto, waitFor } from './steps';

const CARD = ['apply-panel'];

/** The auto-apply card is open on the demo session (Back and Resume run this again). */
async function openCard(): Promise<void> {
  await openMission();
  if (await waitFor(T('apply-card'), 300)) return;
  await press(T('resumes-apply'), 3000);
  await press(T('resumes-apply-auto'), 3000);
  await waitFor(T('apply-card'), 3000);
}

/**
 * Auto-apply to a listing (add-auto-apply, design D28): a demo session on a fictional ATS
 * (`demo-ats.example.com`). The card shows a demo form pane in place of the Brave window; every
 * /api/apply call is answered by the sandbox, so no browser opens and the Submit is a dry run.
 */
export const resumesAutoApply: TutorialDef = {
  id: 'resumes-auto-apply',
  title: 'Auto-apply to a listing',
  area: 'resumes',
  summary: 'Let Bullmastiff fill a demo application, review what it filled, and send it with one click (a demo: nothing is sent).',
  minutes: 3,
  entry: { stage: 'resumes' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'open',
      target: 'resumes-apply',
      instruction: 'Open Apply, then Auto-apply',
      detail: 'Auto-apply fills a listing on Greenhouse, Lever, Ashby or Workable for you. Here it is a demo listing on a fictional ATS.',
      setup: openMission,
      until: { kind: 'signal', name: 'resumes:apply-opened' },
      showMe: async () => {
        await press(T('resumes-apply'));
        await press(T('resumes-apply-auto'), 3000);
      },
    },
    {
      kind: 'do',
      id: 'watch',
      target: 'apply-card',
      instruction: 'Watch it fill the form',
      detail: 'Each field shows where its value came from. For real, you watch it fill in a browser window; here a demo form stands in.',
      clear: CARD,
      setup: openCard,
      until: { kind: 'signal', name: 'apply:review' },
      showMe: async () => {
        await waitFor(T('apply-card'), 3000);
      },
    },
    {
      kind: 'do',
      id: 'notice',
      target: 'apply-needs-you',
      instruction: 'Fill in the notice period',
      detail: 'Fields marked Needs you have no true source yet. Type the answer here; it is never guessed.',
      clear: CARD,
      setup: openCard,
      until: { kind: 'signal', name: 'apply:field-set' },
      showMe: async () => {
        await press(T('apply-needs-you'), 3000);
        await typeInto('[data-testid="apply-edit-input"]', '4 weeks');
        await press('[data-testid="apply-edit-save"]', 3000);
      },
    },
    {
      kind: 'do',
      id: 'draft',
      target: 'apply-accept-draft',
      instruction: 'Review the draft answer',
      detail: 'Draft answers need your review. Read it, then press Use this answer, or change it.',
      clear: CARD,
      setup: openCard,
      until: { kind: 'signal', name: 'apply:draft-accepted' },
      showMe: async () => {
        await press(T('apply-accept-draft'), 3000);
      },
    },
    {
      kind: 'do',
      id: 'submit',
      target: 'apply-submit',
      instruction: 'Click Submit application',
      detail: 'Nothing is sent until you press Submit. On a real site, CAPTCHAs and logins are handed to you. Here nothing is sent at all.',
      clear: CARD,
      setup: openCard,
      until: { kind: 'signal', name: 'apply:submitted' },
      showMe: async () => {
        await press(T('apply-submit'), 3000);
      },
    },
    {
      kind: 'do',
      id: 'done',
      target: 'apply-done',
      instruction: 'Click Done',
      detail: 'The card says what was sent and where. Here it was a dry run: Done closes it.',
      until: { kind: 'signal', name: 'apply:closed' },
      showMe: async () => {
        await press(T('apply-done'), 3000);
      },
    },
  ],
  finish: {
    message:
      'Nothing was sent: it was a demo. For real, open a mission built from a Greenhouse, Lever, Ashby or Workable listing in Resumes, choose Apply, then Auto-apply, and review before you submit.',
  },
};
