import { goTo, press, waitFor } from '../../../lib/bridge';
import type { TutorialDef } from '../../types';
import { ensureResults, searchStep } from './steps';

/** The first feed row whose Build is still free (a build already queued disables its button). */
const FREE_BUILD = '[data-tutorial="job-build"]:not([disabled])';

/** Tick one more demo job (one not ticked yet), the way a click does. */
async function selectOne(): Promise<void> {
  await ensureResults();
  const box = await waitFor<HTMLInputElement>('[data-tutorial="job-select"]:not(:checked)');
  box?.click();
}

/**
 * From a job to a resume (T3; the T2a tutorial needed T2b's build mocks): Build resume on one demo
 * listing, tick another and Build selected, then follow them to Resumes. Every build is a demo
 * one (design D10): nothing is fetched, built or written.
 */
export const jobsToResume: TutorialDef = {
  id: 'jobs-to-resume',
  title: 'From a job to a resume',
  area: 'jobs',
  summary: 'Build a resume from a listing, build several at once, and find them in Resumes.',
  minutes: 2,
  entry: { stage: 'jobs' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    searchStep(),
    {
      kind: 'do',
      id: 'build',
      target: 'job-build',
      instruction: 'Click Build resume on a job',
      detail: 'A build tailors your resume to that listing: its description is the job description. It runs in the background; here it is a demo build.',
      setup: ensureResults,
      until: { kind: 'signal', name: 'jobs:build-queued' },
      showMe: async () => {
        await press(FREE_BUILD);
      },
    },
    {
      kind: 'do',
      id: 'select',
      target: 'job-select',
      instruction: 'Select another job',
      // Round 14 (c2-2): the card sat on the search bar, the "Also search on" links and Sort.
      clear: [
        '[data-testid="tutorial-banner-exit"]',
        'jobs-query',
        'jobs-location',
        'jobs-search',
        'jobs-save-search',
        '[data-testid="learn-this"]',
        'jobs-also',
        'jobs-sort',
        'jobs-build-selected',
      ],
      detail: 'Tick the box beside a listing to choose it. Tick as many as you want to build.',
      setup: ensureResults,
      until: { kind: 'signal', name: 'jobs:selected' },
      showMe: selectOne,
    },
    {
      kind: 'do',
      id: 'build-selected',
      target: 'jobs-build-selected',
      instruction: 'Click Build selected',
      detail: 'Every ticked job is queued at once; two builds run at a time.',
      setup: async () => {
        await ensureResults();
        const btn = await waitFor<HTMLButtonElement>('[data-tutorial="jobs-build-selected"]');
        if (btn?.disabled) await selectOne();
      },
      until: { kind: 'signal', name: 'jobs:built-selected' },
      showMe: async () => {
        await press('[data-tutorial="jobs-build-selected"]');
      },
    },
    {
      kind: 'do',
      id: 'open',
      target: '[data-testid="nav-resumes"]',
      instruction: 'Open Resumes',
      detail: 'Resumes lists each build as a mission with its progress, then its result. The toast’s Open Resumes does the same.',
      until: { kind: 'route', stage: 'resumes' },
      showMe: async () => {
        goTo('resumes');
      },
    },
  ],
  finish: { message: 'Your demo builds show in Resumes as each one finishes. Press Build resume on a real listing to build one for real: nothing from the tutorial is kept once you press Done.' },
};
