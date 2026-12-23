import type { TutorialDef } from '../../types';
import { T, deepFind, onMissions, press, typeInto, waitFor } from './steps';

/** On a phone the stage toggles are in the "Filters (N)" popover: open it (idempotent). */
async function filtersShown(): Promise<void> {
  await onMissions();
  const toggle = deepFind<HTMLElement>(T('resumes-filters-toggle'));
  if (toggle && toggle.getClientRects().length && toggle.getAttribute('aria-expanded') !== 'true') await press(T('resumes-filters-toggle'));
  await waitFor(T('resumes-filter-stage'), 3000);
}

/**
 * Filter your missions (missions-filter): search, a stage toggle and Clear filters on the demo
 * missions. The learner's own filter is put aside while the sandbox is on and comes back after.
 */
export const resumesFilter: TutorialDef = {
  id: 'resumes-filter',
  title: 'Filter your missions',
  area: 'resumes',
  summary: 'Search your missions, show one stage, and clear the filters.',
  minutes: 1,
  entry: { stage: 'resumes' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'search',
      target: 'resumes-filter-search',
      instruction: 'Search for Sample',
      detail: 'The search looks at the job, the company and the role. Only the demo mission at Sample Studio is left.',
      setup: onMissions,
      until: { kind: 'signal', name: 'resumes:filtered' },
      showMe: async () => {
        await typeInto(T('resumes-filter-search'), 'Sample');
      },
    },
    {
      kind: 'do',
      id: 'stage',
      target: 'resumes-filter-stage',
      instruction: 'Press Applied',
      detail: 'Each stage shows how many missions it has. The demo missions are not applied yet, so nothing is left.',
      setup: filtersShown,
      until: { kind: 'signal', name: 'resumes:filtered' },
      showMe: async () => {
        await filtersShown();
        await press(T('resumes-filter-stage'));
      },
    },
    {
      kind: 'do',
      id: 'clear',
      target: 'resumes-filter-clear',
      instruction: 'Press Clear filters',
      detail: 'Clear filters brings every mission back. Your filter stays when you reload.',
      setup: onMissions,
      until: { kind: 'signal', name: 'resumes:filters-cleared' },
      showMe: async () => {
        await press(T('resumes-filter-clear'));
      },
    },
  ],
  finish: { message: 'You searched, showed one stage and cleared the filters. Your own filter is as you left it.' },
};
