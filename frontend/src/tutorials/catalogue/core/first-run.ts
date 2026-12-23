import { HUD_EVENTS, emit } from '../../../lib/events';
import { need, pressOrFail, sel, shown } from '../comms/helpers';
import type { TutorialDef } from '../../types';

/** The replayed wizard open (idempotent: Resume and Back open it again when it was closed). */
async function onWizard(): Promise<void> {
  if (shown('wizard-step-1') || shown('wizard-step-2') || shown('wizard-step-3')) return;
  emit(HUD_EVENTS.onboardingReplay);
  await need(sel('wizard-step-1'), 3000);
}

/**
 * Replay first-run setup (add-onboarding-sources D18, D21): the three-step wizard on the demo
 * person, in the sandbox. It saves nothing: no account, no profile, no session state.
 */
export const firstRunSetup: TutorialDef = {
  id: 'first-run-setup',
  title: 'Replay first-run setup',
  area: 'getting-started',
  summary: 'See the three setup steps again on a demo person: details, sources and review.',
  minutes: 2,
  entry: { stage: 'resumes' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'show-me',
      id: 'open',
      instruction: 'Open the setup',
      detail: 'The setup opens on a demo person. Nothing you do in it is saved.',
      run: onWizard,
      until: { kind: 'appears', selector: '[data-tutorial="wizard-step-1"]' },
    },
    {
      kind: 'point',
      id: 'about',
      target: 'wizard-step-1',
      instruction: 'Read what About you asks',
      detail: 'Name and email are required: for real, Next saves them as your account. Phone, location and a headline are optional.',
      setup: onWizard,
    },
    {
      kind: 'do',
      id: 'next-sources',
      target: 'wizard-next',
      instruction: 'Click Next',
      detail: 'Your sources come next: your links, and a resume read on this computer.',
      setup: onWizard,
      until: { kind: 'appears', selector: '[data-tutorial="wizard-step-2"]' },
      showMe: async () => {
        await pressOrFail(sel('wizard-next'));
      },
    },
    {
      kind: 'do',
      id: 'next-review',
      target: 'wizard-next',
      instruction: 'Click Next to review',
      detail: 'Add links or a resume here, or skip: every field is optional. The review shows what would be saved.',
      setup: onWizard,
      until: { kind: 'appears', selector: '[data-tutorial="wizard-step-3"]' },
      showMe: async () => {
        await pressOrFail(sel('wizard-next'));
      },
    },
    {
      kind: 'do',
      id: 'finish',
      target: 'onboard-finish',
      instruction: 'Click Finish',
      detail: 'For real, Save to profile writes everything in one change you can undo. Here, Finish closes the replay.',
      setup: onWizard,
      until: { kind: 'signal', name: 'onboarding:replay-closed' },
      showMe: async () => {
        await pressOrFail(sel('onboard-finish'));
      },
    },
  ],
  finish: { message: 'You walked through the first-run setup on a demo person. Your account and profile were not changed.' },
};
