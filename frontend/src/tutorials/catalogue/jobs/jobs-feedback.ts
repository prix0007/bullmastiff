import { press } from '../../../lib/bridge';
import type { TutorialDef } from '../../types';
import { ensureResults, searchStep } from './steps';

/**
 * Round 14 (c2-2): what the card keeps clear of on the later steps (it sat on these at 1440 and
 * 1024): the sandbox banner's Exit button, the search bar and Learn this, which stay in use.
 */
const EXIT = '[data-testid="tutorial-banner-exit"]';
const SEARCH_BAR = ['jobs-query', 'jobs-location', 'jobs-search', 'jobs-save-search', '[data-testid="learn-this"]'];

/**
 * Save, dismiss and teach the ranking (T2a): Save, Dismiss, Show dismissed and bring one back,
 * then how those events teach the ranking, ending on Settings → Learning ("Learned from N events").
 * Every Save and Dismiss is a demo one (the sandbox mocks feedback): nothing is recorded or trained
 * on. Learning shows a demo count during the tutorial (one demo store per route, T3) and the
 * user's real, untouched count again after Done.
 */
export const jobsFeedback: TutorialDef = {
  id: 'jobs-feedback',
  title: 'Save, dismiss and teach the ranking',
  area: 'jobs',
  summary: 'Save and Dismiss listings, bring a dismissed one back, and see how your feedback teaches the ranking.',
  minutes: 3,
  entry: { stage: 'jobs' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    searchStep(),
    {
      kind: 'do',
      id: 'save',
      setup: ensureResults,
      target: 'job-save',
      instruction: 'Save the first listing',
      detail: 'Save keeps a listing under Saved and tells the ranking you want more like it.',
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
      clear: [EXIT, ...SEARCH_BAR],
      detail: 'Dismiss hides a listing and ranks ones like it lower. Undo shows for a few seconds right after.',
      until: { kind: 'signal', name: 'jobs:dismissed' },
      showMe: async () => {
        await press('[data-tutorial="job-dismiss"]');
      },
    },
    {
      kind: 'do',
      id: 'show-dismissed',
      target: 'jobs-show-dismissed',
      instruction: 'Open Show dismissed',
      clear: [EXIT, ...SEARCH_BAR, 'jobs-build-selected'],
      detail: 'Missed the Undo? Every listing you dismissed from this search waits here.',
      until: { kind: 'signal', name: 'jobs:dismissed-shown' },
      showMe: async () => {
        await press('[data-tutorial="jobs-show-dismissed"]');
      },
    },
    {
      kind: 'do',
      id: 'restore',
      target: 'job-restore',
      instruction: 'Press Restore to bring it back',
      // Round 12 (a2-4): the dismissed hint and the "N hidden" summary stay in view.
      // Round 14 (c2-2): and the Undo toast of the dismiss just made, and the Exit button.
      clear: ['#jobs-dismissed .sub', '[data-testid="jobs-filtered"]', '[data-testid="feedback-toast"]', EXIT],
      detail: 'A dismissed listing’s button reads Restore. Pressing it takes the dismiss back: the listing returns to its place in the results.',
      until: { kind: 'signal', name: 'jobs:undone' },
      showMe: async () => {
        if ((await press('[data-tutorial="job-restore"]', 500)) === 'clicked') return;
        await press('[data-tutorial="jobs-show-dismissed"]', 1000);
        await press('[data-tutorial="job-restore"]', 1000);
      },
    },
    {
      kind: 'point',
      id: 'ranking',
      target: 'jobs-ranking',
      instruction: 'Read how the ranking learns',
      detail: 'Each Save, Dismiss and Pipeline move is a feedback event. After 30 of them the ranking may learn your taste, and this label then says “Learned ranking”. These demo events were not recorded.',
    },
    {
      kind: 'do',
      id: 'learning',
      target: 'jobs-learning-link',
      instruction: 'Open what the ranking learned',
      detail: 'Settings → Learning says how many feedback events the ranking learned from and whether a learned model ranks yet. In the tutorial it shows a demo count; yours is back when you press Done.',
      until: { kind: 'appears', selector: '[data-testid="learning-signals"]' },
      showMe: async () => {
        await press('[data-tutorial="jobs-learning-link"]');
      },
    },
  ],
  finish: { message: 'Learning counts only your real feedback: the Saves and Dismisses from this tutorial were never recorded. Save and Dismiss in your own searches to teach it.' },
};
