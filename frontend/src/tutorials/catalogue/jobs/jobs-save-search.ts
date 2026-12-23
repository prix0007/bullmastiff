import { goTo, press, typeInto, waitFor } from '../../../lib/bridge';
import { DEMO_QUERY } from '../../demo-data';
import type { TutorialDef } from '../../types';
import { onJobs } from './steps';

/**
 * Save this search (T2a): save a search, run it now in Settings → Saved searches, see the bell
 * count the new matches, and open them in Jobs. All on demo state (the sandbox mocks saved
 * searches, runs and notifications): nothing is scheduled and no portal is searched.
 */
export const jobsSaveSearch: TutorialDef = {
  id: 'jobs-save-search',
  title: 'Save this search',
  area: 'jobs',
  summary: 'Save a search, run it now, and open its new matches from the bell.',
  minutes: 2,
  entry: { stage: 'jobs' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'type',
      target: 'jobs-query',
      instruction: 'Type a job title',
      detail: `Type what you look for, for example “${DEMO_QUERY}”. A saved search keeps these words, the location and Remote only.`,
      setup: onJobs,
      until: { kind: 'input', test: (v) => v.trim().length >= 2 },
      showMe: async () => {
        await typeInto('[data-tutorial="jobs-query"]', DEMO_QUERY);
      },
    },
    {
      kind: 'do',
      id: 'save',
      target: 'jobs-save-search',
      instruction: 'Save this search',
      detail: 'Choose how often it runs and the lowest score worth a notification, then press Save search. It is a demo: nothing is scheduled.',
      until: { kind: 'signal', name: 'jobs:search-saved' },
      showMe: async () => {
        await press('[data-tutorial="jobs-save-search"]');
        await press('[data-testid="ss-save"]', 3000);
      },
    },
    {
      kind: 'do',
      id: 'run',
      target: '[data-testid="saved-run"]',
      stage: 'settings',
      instruction: 'Press Run now',
      detail: 'Settings → Saved searches lists your saved searches. Run now runs one at once instead of waiting for its schedule; Cancel stops it.',
      setup: async () => {
        goTo('settings', 'saved');
        // Round 13 (b3-3): the step shows once the list has rendered the search just saved (the
        // first row, newest first), not over "Loading your saved searches"; when step 2 was
        // skipped there is none, and any row's Run now will do.
        if (!(await waitFor('[data-testid="saved-row"][data-id^="tutorial-new-search"] [data-testid="saved-run"]', 5000))) await waitFor('[data-testid="saved-run"]', 2000);
      },
      until: { kind: 'signal', name: 'bell:updated' },
      showMe: async () => {
        await press('[data-testid="saved-run"]');
      },
    },
    {
      kind: 'do',
      id: 'bell',
      target: 'notif-bell',
      instruction: 'Open the bell',
      detail: 'The bell counts new matches from your saved searches.',
      until: { kind: 'signal', name: 'bell:opened' },
      showMe: async () => {
        await press('[data-tutorial="notif-bell"]');
      },
    },
    {
      kind: 'do',
      id: 'open',
      target: 'notif-item',
      instruction: 'Open the match in Jobs',
      detail: 'Jobs shows that run’s listings, the new ones marked New.',
      until: { kind: 'signal', name: 'jobs:run-shown' },
      showMe: async () => {
        await press('[data-tutorial="notif-item"]');
      },
    },
  ],
  finish: { message: 'Save your own search in Jobs: it runs on its schedule and the bell tells you about new matches. Nothing from this tutorial was saved.' },
};
