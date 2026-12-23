import { goTo, press, typeInto, waitFor } from '../../../lib/bridge';
import { DEMO_QUERY } from '../../demo-data';
import type { TutorialDef } from '../../types';

/** Open Jobs and wait until its search field is there (the stage chunk loads lazily). */
const onJobs = async () => {
  goTo('jobs');
  await waitFor('[data-tutorial="jobs-query"]', 5000);
};

/**
 * Search and rank jobs (reference tutorial, T1): type, Search, read the score, Why this ranks,
 * Save, Dismiss and Undo, all on demo listings in the sandbox. No portal is contacted and no
 * feedback is recorded or trained on (the sandbox mocks search, feedback and the shortlist).
 */
export const jobsSearch: TutorialDef = {
  id: 'jobs-search',
  title: 'Search and rank jobs',
  area: 'jobs',
  summary: 'Search, read the match score and “Why this ranks”, then Save, Dismiss and Undo.',
  minutes: 3,
  entry: { stage: 'jobs' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'type-query',
      target: 'jobs-query',
      instruction: 'Type a job title',
      detail: `Type what you are looking for, for example “${DEMO_QUERY}”. In this tutorial the results are demo listings: no job board is searched.`,
      setup: onJobs,
      until: { kind: 'input', test: (v) => v.trim().length >= 2 },
      showMe: async () => {
        await typeInto('[data-tutorial="jobs-query"]', DEMO_QUERY);
      },
    },
    {
      kind: 'do',
      id: 'search',
      target: 'jobs-search',
      instruction: 'Click Search',
      detail: 'Search ranks every listing 0 to 100 by how much of what it asks for is already in your profile.',
      setup: onJobs,
      until: { kind: 'signal', name: 'jobs:results' },
      showMe: async () => {
        const field = await waitFor<HTMLInputElement>('[data-tutorial="jobs-query"]');
        if (field && !field.value.trim()) await typeInto('[data-tutorial="jobs-query"]', DEMO_QUERY);
        await press('[data-tutorial="jobs-search"]');
      },
    },
    {
      kind: 'point',
      id: 'score',
      target: 'job-fit',
      instruction: 'Read the match score',
      detail: 'Green is a strong match (70+), red a weak one (under 40). The score only counts what your profile really has.',
    },
    {
      kind: 'do',
      id: 'why',
      target: 'job-why-toggle',
      instruction: 'Open Why this ranks',
      detail: 'It lists each ranking signal, the skills you match and the gaps. Gaps are never added to your resume.',
      until: { kind: 'signal', name: 'jobs:why-opened' },
      showMe: async () => {
        await press('[data-tutorial="job-why-toggle"]');
      },
    },
    {
      kind: 'do',
      id: 'save',
      target: 'job-save',
      instruction: 'Save the first listing',
      detail: 'Save keeps it under Saved and tells the ranking you want more like it. Here it is a demo save: nothing is recorded.',
      until: { kind: 'signal', name: 'jobs:saved' },
      showMe: async () => {
        await press('[data-tutorial="job-save"]');
      },
    },
    {
      kind: 'do',
      id: 'dismiss',
      target: 'job-dismiss',
      instruction: 'Dismiss a listing',
      detail: 'Dismiss hides a listing and ranks ones like it lower. An Undo button appears right after.',
      until: { kind: 'signal', name: 'jobs:dismissed' },
      showMe: async () => {
        await press('[data-tutorial="job-dismiss"]');
      },
    },
    {
      kind: 'do',
      id: 'undo',
      target: 'feedback-undo',
      instruction: 'Undo the dismiss',
      detail: 'Undo brings the listing back where it was. Missed it? Open “Show dismissed” and press Restore on it.',
      focus: 'target',
      clear: ['[data-testid="feedback-toast"]'],
      until: { kind: 'signal', name: 'jobs:undone' },
      showMe: async () => {
        if ((await press('[data-tutorial="feedback-undo"]', 300)) === 'clicked') return;
        await press('[data-testid="jobs-show-dismissed"]', 1000);
        await press('#jobs-dismissed [data-tutorial="job-restore"]', 1000);
      },
    },
  ],
  finish: { message: 'You searched, read why a listing ranks, saved one and undid a dismiss. Try it on your own search now: nothing from the tutorial was kept.' },
};
