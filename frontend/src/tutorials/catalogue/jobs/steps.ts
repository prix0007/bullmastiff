import { goTo, press, typeInto, waitFor } from '../../../lib/bridge';
import { DEMO_QUERY } from '../../demo-data';
import type { DoStep } from '../../types';

/**
 * Steps and helpers the Jobs & discovery tutorials (T2a) share. Show me always presses the stage's
 * own control through the bridge, so its handler, guards and the sandbox's mocks run as for real.
 */

/** Open Jobs and wait for its search field (the stage chunk loads lazily). */
export async function onJobs(): Promise<void> {
  goTo('jobs');
  await waitFor('[data-tutorial="jobs-query"]', 5000);
}

/** Open Jobs with the demo words in the search field, unless the learner typed their own. */
export async function onJobsWithQuery(): Promise<void> {
  await onJobs();
  const field = await waitFor<HTMLInputElement>('[data-tutorial="jobs-query"]');
  if (field && !field.value.trim()) await typeInto('[data-tutorial="jobs-query"]', DEMO_QUERY);
}

/** "Search the demo listings": the first step of most Jobs tutorials. */
export function searchStep(detail = 'The words are filled in for you. In a tutorial the results are demo listings: no job board is searched.'): DoStep {
  return {
    kind: 'do',
    id: 'search',
    target: 'jobs-search',
    instruction: 'Search the demo listings',
    detail,
    setup: onJobsWithQuery,
    until: { kind: 'signal', name: 'jobs:results' },
    showMe: async () => {
      await onJobsWithQuery();
      await press('[data-tutorial="jobs-search"]');
    },
  };
}

/**
 * Make sure demo results are on screen (a later step's setup: after a reload, Resume finds an
 * empty feed, so it searches the demo listings again; with results there it does nothing).
 */
export async function ensureResults(): Promise<void> {
  await onJobsWithQuery();
  if (await waitFor('#jobs-results .job-row', 0)) return;
  await press('[data-tutorial="jobs-search"]');
  await waitFor('#jobs-results .job-row', 5000);
}

/** Open the inline Preferences drawer (if it is not open) and wait for its form. */
export async function openPrefs(): Promise<void> {
  if (!(await waitFor('[data-testid="prefs-save"]', 0))) await press('[data-tutorial="jobs-prefs-open"]');
  await waitFor('[data-testid="prefs-save"]', 5000);
}

/** Close the Preferences drawer if it is open (its Close button, so the stage's own handler runs). */
export async function closePrefs(): Promise<void> {
  if (await waitFor('[data-testid="prefs-save"]', 0)) await press('[data-tutorial="jobs-prefs-close"]');
}

/** Check a radio or switch in the Preferences form the way a click does (its change handler runs). */
export async function check(selector: string): Promise<void> {
  const el = await waitFor<HTMLInputElement>(selector, 5000);
  if (el && !el.checked) el.click();
}

/** Press the form's Save and wait for it to be enabled first (it is disabled until something changed). */
export async function savePrefs(): Promise<void> {
  for (let i = 0; i < 40; i++) {
    if ((await press('[data-testid="prefs-save"]', 1000)) !== 'disabled') return;
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** "Press Show results": close the drawer once Preferences saved and Jobs searched again. */
export function showResultsStep(): DoStep {
  return {
    kind: 'do',
    id: 'show-results',
    target: 'jobs-prefs-results',
    instruction: 'Press Show results',
    detail: 'The note above the form says what your change did to the results. Show results closes Preferences and shows them.',
    until: { kind: 'signal', name: 'jobs:prefs-closed' },
    showMe: async () => {
      await press('[data-tutorial="jobs-prefs-results"]');
    },
  };
}

/** Press a key on an element the way a keyboard does (the stage's own keydown handler runs). */
export function key(el: Element, k: string): void {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, cancelable: true }));
}
