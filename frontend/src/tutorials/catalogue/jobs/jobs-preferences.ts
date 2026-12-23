import { press, waitFor } from '../../../lib/bridge';
import type { TutorialDef } from '../../types';
import { check, ensureResults, key, openPrefs, savePrefs, searchStep, showResultsStep } from './steps';

/**
 * Preferences from Jobs (T2a): change a hard filter in the inline Preferences drawer, see the
 * listing it hides and why, and move through the feed with j and k. The preferences are demo ones
 * (the sandbox mocks GET and PUT /api/preferences): the user's own are never read or changed.
 */
export const jobsPreferences: TutorialDef = {
  id: 'jobs-preferences',
  title: 'Preferences from Jobs',
  area: 'jobs',
  summary: 'Change a filter without leaving Jobs, see what it hides and why, and move through the feed by keyboard.',
  minutes: 2,
  entry: { stage: 'jobs' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    searchStep(),
    {
      kind: 'do',
      id: 'remote-only',
      setup: ensureResults,
      target: 'jobs-prefs-open',
      instruction: 'Choose Remote only in Preferences',
      detail: 'Open Preferences, pick “Remote only” under Remote or on-site, then press Save. Jobs searches again at once. These are demo preferences: yours stay as they are.',
      until: { kind: 'signal', name: 'jobs:prefs-saved' },
      showMe: async () => {
        await openPrefs();
        await check('[data-testid="prefs-remote-only"]');
        await savePrefs();
      },
    },
    showResultsStep(),
    {
      kind: 'do',
      id: 'show-hidden',
      target: 'jobs-show-hidden',
      instruction: 'Expand the hidden listings',
      detail: 'Listings your filters hide are never lost: they wait here, each with the reason.',
      until: { kind: 'signal', name: 'jobs:hidden-shown' },
      showMe: async () => {
        await press('[data-tutorial="jobs-show-hidden"]');
      },
    },
    {
      kind: 'point',
      id: 'reason',
      target: 'job-hidden-reason',
      instruction: 'Read why it was hidden',
      detail: 'Each chip names the filter that hid the listing. A listing that does not say where it is, or what it pays, is never hidden for it.',
    },
    {
      kind: 'do',
      id: 'feed',
      target: 'jobs-results',
      instruction: 'Press j to move down the feed',
      detail: 'Tab to a listing’s checkbox (or click a listing), then j and k move between listings and Enter opens Why this ranks.',
      until: { kind: 'signal', name: 'jobs:feed-moved' },
      showMe: async () => {
        const first = await waitFor('#jobs-results .job-row');
        if (!first) throw new Error('no listing in the feed');
        first.focus();
        key(first, 'j');
      },
    },
  ],
  finish: { message: 'Preferences in Jobs are the same as in Settings → Preferences: change them here and the results update at once. Nothing from this tutorial was saved.' },
};
