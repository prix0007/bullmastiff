import { DEMO_BRIEF, DEMO_BRIEF_NAME } from '../../demo-data/resumes';
import type { TutorialDef } from '../../types';
import { BUILD_FINISHED, fillIfEmpty, onResumes, openPanel, press, T, typeInto } from './steps';

/**
 * Describe the resume you want (T2b): no job description, a brief instead. The brief only picks and
 * orders what is already in the profile; the build is a demo one (design D10).
 */
export const resumesBrief: TutorialDef = {
  id: 'resumes-brief',
  title: 'Describe the resume you want',
  area: 'resumes',
  summary: 'No job post? Describe the resume, name it and build it from your profile.',
  minutes: 3,
  entry: { stage: 'resumes' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'brief-toggle',
      target: 'resumes-brief',
      instruction: 'Click Describe resume',
      detail: 'For a resume without a job post: say which skills or kind of role to put first.',
      setup: onResumes,
      until: { kind: 'appears', selector: '[data-tutorial="resumes-text"]' },
      showMe: async () => {
        await press(T('resumes-brief'));
      },
    },
    {
      kind: 'do',
      id: 'brief',
      target: 'resumes-text',
      instruction: 'Write what the resume should stress',
      detail: 'The skills it recognizes show below. A brief only picks and orders what your profile already has; it never adds a skill.',
      setup: () => openPanel('brief'),
      focus: 'target',
      until: { kind: 'signal', name: 'resumes:scanned' },
      showMe: async () => {
        await typeInto(T('resumes-text'), DEMO_BRIEF);
      },
    },
    {
      kind: 'do',
      id: 'name',
      target: 'resumes-job',
      instruction: 'Type a name for the resume',
      detail: 'A brief has no job title, so the name is yours to give. It becomes the file name.',
      setup: () => openPanel('brief'),
      until: { kind: 'input' },
      showMe: async () => {
        await typeInto(T('resumes-job'), DEMO_BRIEF_NAME);
      },
    },
    {
      kind: 'do',
      id: 'launch',
      target: 'resumes-launch',
      instruction: 'Click Launch',
      detail: 'The build starts from your description instead of a job post.',
      setup: () => openPanel('brief'),
      until: { kind: 'signal', name: 'resumes:build-started' },
      showMe: async () => {
        await fillIfEmpty('resumes-text', DEMO_BRIEF);
        await fillIfEmpty('resumes-job', DEMO_BRIEF_NAME);
        await press(T('resumes-launch'));
      },
    },
    {
      kind: 'do',
      id: 'watch',
      target: 'resumes-inflight',
      instruction: 'Watch the build',
      detail: 'It takes a few seconds here. The mission shows each step while it builds.',
      until: BUILD_FINISHED,
      showMe: async () => {
        await press(T('resumes-inflight'), 1000);
      },
    },
    {
      kind: 'point',
      id: 'tag',
      target: 'resumes-brief-tag',
      instruction: 'Find the “from brief” tag',
      detail: 'It tells a resume built from a description apart from one built for a job post. Its score counts the skills of your brief.',
    },
    {
      kind: 'do',
      id: 'open',
      target: 'resumes-open',
      instruction: 'Open the new mission',
      detail: 'The newest mission is first. Its preview, score and text work like any other.',
      until: { kind: 'signal', name: 'resumes:opened' },
      showMe: async () => {
        await press(T('resumes-open'));
      },
    },
  ],
  finish: { message: 'You built a resume from a description. Try one for real: describe the role you want and name it. Nothing from the tutorial was kept.' },
};
