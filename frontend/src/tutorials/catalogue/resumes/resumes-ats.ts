import { DEMO_JD } from '../../demo-data/resumes';
import type { TutorialDef } from '../../types';
import { T, onMissions, onResumes, openMission, openPanel, press, typeInto } from './steps';

/**
 * The ATS score and gaps (T2b, design D38): what the score counts, and the honesty rule: a skill the
 * job asks for that the profile lacks is shown as a gap and never added to a resume.
 */
export const resumesAts: TutorialDef = {
  id: 'resumes-ats',
  title: 'The ATS score and gaps',
  area: 'resumes',
  summary: 'What the ATS match counts, and why gaps are shown but never added.',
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
      detail: 'Each mission keeps the score of its last build.',
      setup: onMissions,
      until: { kind: 'signal', name: 'resumes:opened' },
      showMe: async () => {
        await press(T('resumes-open'));
      },
    },
    {
      kind: 'point',
      id: 'score',
      target: 'resumes-ats',
      clear: ['resumes-gaps'],
      instruction: 'Read the ATS score',
      detail: 'The share of the job’s keywords this resume shows (target: 95%). The red chips under Gaps are skills the job asks for that your profile lacks: they are never added. That is the honesty rule.',
      setup: openMission,
    },
    {
      kind: 'do',
      id: 'paste-jd',
      target: 'resumes-paste-jd',
      instruction: 'Click Paste JD',
      detail: 'Before a build, the same check runs live on a pasted job description.',
      setup: onResumes,
      until: { kind: 'appears', selector: '[data-tutorial="resumes-text"]' },
      showMe: async () => {
        await press(T('resumes-paste-jd'));
      },
    },
    {
      kind: 'do',
      id: 'scan',
      target: 'resumes-text',
      instruction: 'Paste the demo job description',
      detail: 'Green is on your resume, amber is in your profile but cut for space, red is a gap: never added. To close a gap, add the skill to your profile, only if it is true.',
      setup: () => openPanel('jd'),
      focus: 'target',
      until: { kind: 'signal', name: 'resumes:scanned' },
      showMe: async () => {
        await typeInto(T('resumes-text'), DEMO_JD);
      },
    },
  ],
  finish: { message: 'You read a score and its gaps. Gaps stay gaps until your profile really has the skill. Nothing from the tutorial was kept.' },
};
