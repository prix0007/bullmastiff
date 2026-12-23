import { press } from '../../../lib/bridge';
import type { TutorialDef } from '../../types';
import { ensureResults, searchStep } from './steps';

/**
 * Job portals and "Also search on" (T2a): the portals a search covers, the links to portals it
 * cannot search, and where to choose them. Demo links are shown but never followed (a click says
 * so), so the tutorial makes no request outside the HUD.
 */
export const jobsPortals: TutorialDef = {
  id: 'jobs-portals',
  title: 'Job portals and Also search on',
  area: 'jobs',
  summary: 'See which portals a search covers, open the ones it cannot search yourself, and choose your portals.',
  minutes: 2,
  entry: { stage: 'jobs' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    searchStep(),
    {
      kind: 'point',
      id: 'also',
      setup: ensureResults,
      target: 'jobs-also',
      instruction: 'See Also search on',
      detail: 'Some portals cannot be searched from here. Each link opens that portal’s own search for your words in a new tab; only the words go there. These are demo links: a click does not open them.',
    },
    {
      kind: 'do',
      id: 'more',
      target: 'jobs-also-more',
      instruction: 'Expand the portals to browse',
      detail: 'Portals without a search page are listed here to browse by hand.',
      until: { kind: 'signal', name: 'jobs:also-expanded' },
      showMe: async () => {
        await press('[data-tutorial="jobs-also-more"]');
      },
    },
    {
      kind: 'do',
      id: 'choose',
      target: 'jobs-also-choose',
      instruction: 'Open Choose portals',
      detail: 'Settings → Job sources switches each portal on or off and shows how each one is reached.',
      until: { kind: 'appears', selector: '[data-testid="portal-row"]' },
      showMe: async () => {
        await press('[data-tutorial="jobs-also-choose"]');
      },
    },
  ],
  finish: { message: 'Switch portals on or off here in Settings → Job sources; your next search uses them. The tutorial opened no portal.' },
};
