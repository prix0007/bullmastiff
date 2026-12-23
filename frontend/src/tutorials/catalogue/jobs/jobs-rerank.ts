import { press, waitFor } from '../../../lib/bridge';
import type { TutorialDef } from '../../types';
import { check, closePrefs, onJobsWithQuery, openPrefs, savePrefs } from './steps';

/**
 * Rank with Claude before results (improve-job-search D22; was "Claude rerank", T2a), sandboxed:
 * switch the ranking on in the Jobs Preferences drawer, search, watch the "Ranking with Claude…"
 * step before any row, read a reason, go back to the match-score order, then search again and press
 * "Show without Claude". Claude is never called: the sandbox answers with a fixed demo order whose
 * reasons are marked "Demo reason" (design D9, D22).
 */
export const jobsRerank: TutorialDef = {
  id: 'jobs-rerank',
  title: 'Rank with Claude before results',
  area: 'jobs',
  summary: 'Let Claude rank your best results before they show, read why, go back to the match-score order, and skip a ranking that is running.',
  minutes: 3,
  entry: { stage: 'jobs' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'turn-on',
      // The demo words are typed in already, so a search the learner starts first finds the demo listings.
      setup: onJobsWithQuery,
      target: 'jobs-prefs-open',
      instruction: 'Turn on Claude ranking',
      detail: 'Open Preferences, switch on “Rank results with Claude before showing them”, then press Save. In this tutorial Claude is not called: the ranking is a fixed demo.',
      until: { kind: 'signal', name: 'jobs:prefs-saved' },
      showMe: async () => {
        await openPrefs();
        await check('[data-testid="prefs-rerank"]');
        await savePrefs();
      },
    },
    {
      kind: 'do',
      id: 'search',
      target: 'jobs-search',
      instruction: 'Search the demo listings',
      detail: 'With Claude ranking on, the results wait for the ranking. The words are filled in for you; no job board is searched.',
      setup: async () => {
        await closePrefs();
        await onJobsWithQuery();
      },
      until: { kind: 'signal', name: 'jobs:rank-step-started' },
      showMe: async () => {
        await press('[data-tutorial="jobs-search"]');
      },
    },
    {
      kind: 'do',
      id: 'ranking',
      target: 'jobs-rank-step',
      instruction: 'Watch Claude rank the results',
      detail: 'No row shows until the ranking is ready: the step says what it ranks and how long it may take (up to 20 s). The demo takes a few seconds.',
      until: { kind: 'signal', name: 'jobs:rank-step-done' },
      showMe: async () => {
        await waitFor('[data-tutorial="job-reranked"]', 15_000);
      },
    },
    {
      kind: 'point',
      id: 'reason',
      target: 'job-reranked',
      instruction: 'Read Claude’s reason',
      // Round 12 (a3-3): the step shows once the reranked listing is there, not a waiting card.
      setup: async () => {
        await waitFor('[data-tutorial="job-reranked"]', 15_000);
      },
      detail: 'A listing Claude moved says where it was. Its reason is under Why this ranks; real reasons are checked so they never claim a skill you do not have.',
    },
    {
      kind: 'do',
      id: 'undo',
      target: 'jobs-rerank-undo',
      instruction: 'Use the match-score order',
      detail: 'One press puts the match-score order back; another uses Claude’s order again. Nothing is asked twice.',
      until: { kind: 'signal', name: 'jobs:rerank-undone' },
      showMe: async () => {
        await press('[data-tutorial="jobs-rerank-undo"]');
      },
    },
    {
      kind: 'do',
      id: 'skip',
      target: 'jobs-rank-step-skip',
      instruction: 'Press Show without Claude',
      detail: 'Searching again starts a new ranking. “Show without Claude” shows the match-score order at once; “Rank with Claude” asks again later.',
      setup: async () => {
        await onJobsWithQuery();
        if (await waitFor('[data-tutorial="jobs-rank-step-skip"]', 0)) return;
        await press('[data-tutorial="jobs-search"]');
        await waitFor('[data-tutorial="jobs-rank-step-skip"]', 8000);
      },
      until: { kind: 'signal', name: 'jobs:rank-step-cancelled' },
      showMe: async () => {
        await press('[data-tutorial="jobs-rank-step-skip"]', 8000);
      },
    },
  ],
  finish: { message: 'To use it for real, connect Claude in Settings → Connections and switch the ranking on in Preferences. It only sends the top results and a summary of your profile, never your name or contacts.' },
};
