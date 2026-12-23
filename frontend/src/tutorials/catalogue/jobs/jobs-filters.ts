import { press, waitFor } from '../../../lib/bridge';
import { jobsDemo } from '../../demo-data';
import type { TutorialDef } from '../../types';
import { searchStep } from './steps';

/** Pick an option in an sl-select the way the learner does: its value, then its change event. */
async function pick(selector: string, value: string): Promise<void> {
  const el = await waitFor<HTMLElement & { value: string }>(selector, 5000);
  if (!el || el.value === value) return;
  el.value = value;
  el.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
}

/**
 * Filter your results (improve-job-search D22), sandboxed: search the demo listings, set a quick
 * filter and read its chip's hidden count, see the "Only US" listing the demo preferences hide
 * ("Where you can work: India"), open a "Check eligibility" chip, remove a chip and Clear all. The
 * filters are re-applied to the demo listings in the sandbox: no portal, no Claude, and the
 * learner's preferences are neither read nor saved.
 */
export const jobsFilters: TutorialDef = {
  id: 'jobs-filters',
  title: 'Filter your results',
  area: 'jobs',
  summary: 'Narrow a search with quick filters, see what each one hides and why, check a listing’s eligibility, and clear the filters again.',
  minutes: 2,
  entry: { stage: 'jobs' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      ...searchStep('The words are filled in for you. The demo preferences say you can work in India, so a US-only demo listing is hidden from the start.'),
      setup: async () => {
        jobsDemo.seedFilters();
        await searchStep().setup?.();
      },
    },
    {
      kind: 'do',
      id: 'posted',
      target: 'jobs-filter-posted',
      instruction: 'Set Posted to Past week',
      detail: 'One demo listing is older, so it is hidden, and a chip says how many. Nothing is searched again: the filter runs on the listings already found.',
      until: { kind: 'signal', name: 'jobs:filters-changed' },
      showMe: async () => {
        await pick('[data-tutorial="jobs-filter-posted"]', '7d');
      },
    },
    {
      kind: 'do',
      id: 'hidden',
      target: 'jobs-show-hidden',
      instruction: 'Open the hidden listings',
      detail: 'Every hidden listing says why. The US-only one reads “Only US”: it cannot hire you where you work.',
      until: { kind: 'signal', name: 'jobs:hidden-shown' },
      showMe: async () => {
        await press('[data-tutorial="jobs-show-hidden"]');
      },
    },
    {
      kind: 'do',
      id: 'eligibility',
      target: 'job-eligibility-chip',
      instruction: 'Open Check eligibility',
      detail: 'When a listing’s wording is unclear (“CA” can be California or Canada), it is kept and the chip quotes its words, so you can decide.',
      until: { kind: 'signal', name: 'jobs:eligibility-opened' },
      showMe: async () => {
        await press('[data-tutorial="job-eligibility-chip"]');
      },
    },
    {
      kind: 'do',
      id: 'remove',
      target: 'jobs-chip-remove-posted',
      instruction: 'Press × on the Posted chip',
      detail: 'Removing a chip turns that filter off for this search: the hidden listing comes back.',
      until: { kind: 'signal', name: 'jobs:filter-chip-removed' },
      showMe: async () => {
        await press('[data-tutorial="jobs-chip-remove-posted"]');
      },
    },
    {
      kind: 'do',
      id: 'clear',
      target: 'jobs-chips-clear',
      instruction: 'Press Clear all',
      detail: 'Clear all turns every filter off for this search, saved ones too. Your saved preferences stay as they are.',
      until: { kind: 'signal', name: 'jobs:filters-cleared' },
      showMe: async () => {
        await press('[data-tutorial="jobs-chips-clear"]');
      },
    },
  ],
  finish: { message: 'Filters you use every time belong in Preferences: More filters → “Save as my preferences” saves the ones on screen.' },
};
