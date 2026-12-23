import type { TutorialDef } from '../../types';
import { T, openGenerator, openMission, press, pressBusy, pressRegenerate, typeInto, waitFor } from './steps';

const PANEL = ['gen-panel'];

/**
 * Cover letter, answers and interview prep (T2b): a draft, an edit, a demo approval, Regenerate
 * asking before it replaces approved text, and Cancel. All answers come from the sandbox: nothing is
 * generated, approved for real or sent (design D7, D9). The panel is modeless during the tutorial so
 * the coach card beside it stays usable (design D39).
 */
export const resumesGenerators: TutorialDef = {
  id: 'resumes-generators',
  title: 'Cover letter, answers and interview prep',
  area: 'resumes',
  summary: 'Draft a cover letter, edit and approve it, regenerate and cancel. Answers and interview prep work the same.',
  minutes: 3,
  entry: { stage: 'resumes' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'choose',
      target: 'resumes-generate',
      instruction: 'Choose Generate, then Cover letter',
      detail: 'Generate writes a cover letter, application answers or interview prep for the open mission, from your profile only.',
      setup: openMission,
      until: { kind: 'signal', name: 'resumes:generator-opened' },
      showMe: async () => {
        await press(T('resumes-generate'));
        await press(T('resumes-gen-cover-letter'), 3000);
      },
    },
    {
      kind: 'do',
      id: 'draft',
      target: 'gen-start',
      instruction: 'Click Generate draft',
      detail: 'It shows each step and its time while it writes. This demo draft is a fixed text: nothing is generated.',
      clear: PANEL,
      setup: openGenerator,
      until: { kind: 'signal', name: 'resumes:generated' },
      showMe: async () => {
        await press(T('gen-start'));
      },
    },
    {
      kind: 'do',
      id: 'edit',
      target: 'gen-edit',
      instruction: 'Change a word and save',
      detail: 'Click Edit, change the text, then Save. For real, every claim is checked against your profile when you save.',
      clear: PANEL,
      setup: openGenerator,
      until: { kind: 'signal', name: 'resumes:gen-edited' },
      showMe: async () => {
        await press(T('gen-edit'));
        const field = await waitFor<HTMLTextAreaElement>('[data-testid="gen-edit-text"]', 3000);
        await typeInto('[data-testid="gen-edit-text"]', `${field?.value ?? ''}\n(edited in the tutorial)`);
        await pressBusy('gen-edit-save');
      },
    },
    {
      kind: 'do',
      id: 'approve',
      target: 'gen-approve',
      instruction: 'Click Approve, then confirm',
      detail: 'A draft stays a draft until you approve it, and Approve asks you to confirm you read it. Here the approval is a demo: nothing is stored or sent.',
      clear: PANEL,
      setup: openGenerator,
      until: { kind: 'signal', name: 'resumes:approved' },
      showMe: async () => {
        // Approve arms a named confirm, which carries the same anchor: the second press confirms.
        await press(T('gen-approve'));
        await pressBusy('gen-approve');
      },
    },
    {
      kind: 'do',
      id: 'regenerate',
      target: 'gen-regenerate',
      instruction: 'Click Regenerate',
      detail: 'Regenerate writes a new draft. It asks first when it would replace approved or edited text.',
      clear: PANEL,
      setup: openGenerator,
      until: { kind: 'signal', name: 'resumes:gen-replace-asked' },
      showMe: async () => {
        await pressRegenerate();
      },
    },
    {
      kind: 'do',
      id: 'replace',
      target: 'gen-replace-yes',
      instruction: 'Click Replace with a new draft',
      detail: '“Keep this text” would stop here. Replace starts a new draft; you can still cancel it.',
      clear: PANEL,
      setup: openGenerator,
      until: { kind: 'signal', name: 'resumes:gen-started' },
      showMe: async () => {
        await press(T('gen-replace-yes'));
      },
    },
    {
      kind: 'do',
      id: 'cancel',
      target: 'gen-cancel',
      instruction: 'Click Cancel',
      detail: 'Cancel stops it while it runs. Your edited, approved text is not replaced.',
      clear: PANEL,
      setup: openGenerator,
      until: { kind: 'signal', name: 'resumes:gen-cancelled' },
      showMe: async () => {
        await press(T('gen-cancel'));
      },
    },
    {
      kind: 'do',
      id: 'close',
      target: 'gen-close',
      instruction: 'Close the panel',
      detail: 'Application answers and interview prep, in the same Generate menu, work the same way.',
      clear: PANEL,
      until: { kind: 'signal', name: 'resumes:generator-closed' },
      showMe: async () => {
        await press(T('gen-close'));
      },
    },
  ],
  finish: { message: 'You drafted, edited, approved, regenerated and cancelled. Your own drafts work the same way and are never sent by themselves. Nothing from the tutorial was kept.' },
};
