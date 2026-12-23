import type { TutorialDef } from '../../types';
import { T, onMissions, editTab, lineEditor, openMission, press, typeInto, waitFor } from './steps';

const NEW_TEXT = 'Redesigned the demo checkout with Demo skill A.';

/**
 * Edit the resume text (T2b): click a line, change it for this resume, then undo it with Reset. The
 * edit and the rebuild are demo (design D10); the learner's profile is never touched.
 */
export const resumesEdit: TutorialDef = {
  id: 'resumes-edit',
  title: 'Edit the resume text',
  area: 'resumes',
  summary: 'Change a line for one resume, watch it rebuild, then undo it with Reset.',
  minutes: 3,
  entry: { stage: 'resumes' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'open',
      target: 'resumes-open',
      instruction: 'Open the first demo mission',
      detail: 'Edits belong to one mission: open it first.',
      setup: onMissions,
      until: { kind: 'signal', name: 'resumes:opened' },
      showMe: async () => {
        await press(T('resumes-open'));
      },
    },
    {
      kind: 'do',
      id: 'tab',
      target: 'resumes-tab-edit',
      instruction: 'Switch to Edit text',
      detail: 'The resume’s text, line by line, grouped by section.',
      setup: openMission,
      until: { kind: 'click' },
      showMe: async () => {
        await press(T('resumes-tab-edit'));
      },
    },
    {
      kind: 'do',
      id: 'line',
      target: 'resumes-line',
      instruction: 'Click the first bullet',
      detail: 'Any line opens an editor in place.',
      setup: editTab,
      until: { kind: 'signal', name: 'resumes:edit-opened' },
      showMe: async () => {
        await press(T('resumes-line'));
      },
    },
    {
      kind: 'do',
      id: 'change',
      target: 'resumes-line-text',
      instruction: 'Change the text',
      detail: 'Say the same facts better. Only what is true belongs here.',
      setup: lineEditor,
      focus: 'target',
      until: { kind: 'input' },
      showMe: async () => {
        await typeInto(T('resumes-line-text'), NEW_TEXT);
      },
    },
    {
      kind: 'do',
      id: 'save',
      target: 'resumes-line-save',
      instruction: 'Click Save: this resume',
      detail: '“This resume” keeps the change on this mission only; “everywhere” would change your profile. The PDF rebuilds on its own.',
      setup: lineEditor,
      until: { kind: 'signal', name: 'resumes:edit-saved' },
      showMe: async () => {
        await press(T('resumes-line-save'));
      },
    },
    {
      kind: 'do',
      id: 'reopen',
      target: 'resumes-line',
      instruction: 'Click the edited bullet',
      detail: 'A changed line is tagged “this resume”. Open it again to undo the change.',
      setup: async () => {
        await editTab();
        await waitFor(`${T('resumes-line')}.overridden`, 8000);
      },
      until: { kind: 'signal', name: 'resumes:edit-opened' },
      showMe: async () => {
        await press(T('resumes-line'));
      },
    },
    {
      kind: 'do',
      id: 'reset',
      target: 'resumes-line-reset',
      instruction: 'Click Reset to undo',
      detail: 'Reset puts your profile’s text back on this resume and rebuilds it.',
      setup: lineEditor,
      until: { kind: 'signal', name: 'resumes:edit-reset' },
      showMe: async () => {
        await press(T('resumes-line-reset'));
      },
    },
  ],
  finish: { message: 'You changed a line for one resume and undid it with Reset. Edit your own resumes the same way: nothing from the tutorial was kept.' },
};
