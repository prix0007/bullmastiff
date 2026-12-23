import { DEMO_JD } from '../../demo-data/resumes';
import type { TutorialDef } from '../../types';
import { BUILD_DONE, closeActivity, fillIfEmpty, onResumes, openMission, openPanel, press, T, typeInto, untilBuildDone, untilBuildFinished } from './steps';

/**
 * Tailor your first resume (the Resumes primary, T2b): paste a job description, read the live
 * keyword scan, launch, watch the build, read the ATS score, see the editable text. Everything runs
 * in the sandbox: the scan, the build and the mission are demo (design D10), no PDF is built.
 */
export const firstResume: TutorialDef = {
  id: 'first-resume',
  title: 'Tailor your first resume',
  area: 'resumes',
  summary: 'Paste a job description, launch a build, watch it and read the ATS score.',
  minutes: 2,
  entry: { stage: 'resumes' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'paste-jd',
      target: 'resumes-paste-jd',
      instruction: 'Click Paste JD',
      detail: 'A resume is tailored to one job. Paste JD opens a box for the job description and a name for the file.',
      setup: onResumes,
      until: { kind: 'appears', selector: '[data-tutorial="resumes-text"]' },
      showMe: async () => {
        await press(T('resumes-paste-jd'));
      },
    },
    {
      kind: 'do',
      id: 'paste',
      target: 'resumes-text',
      instruction: 'Paste the demo job description',
      detail: 'Show me pastes a demo job. The scan below counts its keywords: green is on your resume, amber is in your profile but cut for space, red is a gap.',
      setup: () => openPanel('jd'),
      focus: 'target',
      until: { kind: 'signal', name: 'resumes:scanned' },
      showMe: async () => {
        await typeInto(T('resumes-text'), DEMO_JD);
      },
    },
    {
      kind: 'do',
      id: 'launch',
      target: 'resumes-launch',
      instruction: 'Click Launch',
      detail: 'Launch builds the resume from your profile only. The job name was filled in from the first line; change it if you like.',
      setup: () => openPanel('jd'),
      until: { kind: 'signal', name: 'resumes:build-started' },
      showMe: async () => {
        await fillIfEmpty('resumes-text', DEMO_JD);
        await press(T('resumes-launch'));
      },
    },
    {
      kind: 'do',
      id: 'watch',
      target: 'resumes-inflight',
      instruction: 'Watch the build',
      detail: 'The new mission shows each step while it builds; the preview opens it when it is done. This demo build takes a few seconds.',
      // Round 13 (b4-1): the step ends when the build does, and Activity stays closed (at 1024 it
      // covered the card and the mission): Show me only waits, it no longer opens the build log.
      setup: closeActivity,
      until: BUILD_DONE,
      showMe: async () => {
        await closeActivity();
        await untilBuildDone();
      },
    },
    {
      kind: 'point',
      id: 'score',
      target: 'resumes-ats',
      clear: ['resumes-gaps'],
      instruction: 'Read the ATS score',
      detail: 'The share of the job’s keywords your resume shows. The target is 95%. Below it, the gaps are listed: they are never added to make the number go up.',
      // Round 12 (a4-2): the build log is over; Activity would cover the ATS detail at 1024.
      setup: async () => {
        await untilBuildFinished();
        await openMission();
        await closeActivity();
      },
    },
    {
      kind: 'do',
      id: 'edit-tab',
      target: 'resumes-tab-edit',
      instruction: 'Switch to Edit text',
      detail: 'Every line of the resume can be changed here, for this resume or everywhere. The PDF rebuilds on its own.',
      setup: openMission,
      until: { kind: 'click' },
      showMe: async () => {
        await press(T('resumes-tab-edit'));
      },
    },
  ],
  finish: { message: 'You pasted a job, launched a build and read its score. Nothing was built for real: build one for real with your own job description now.' },
};
