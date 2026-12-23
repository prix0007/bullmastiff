import type { TutorialDef } from '../../types';
import { onTab, press, sel, waitFor } from './helpers';

const onResume = onTab('resume', 'rd-pages');

/**
 * Settings → Resume defaults (add-resume-build-options), on demo defaults: read the page limit, pick
 * 1 page, and save. Nothing is saved for real and no resume is rebuilt.
 */
export const settingsResumeDefaults: TutorialDef = {
  id: 'settings-resume',
  title: 'Settings → Resume defaults',
  area: 'settings-resume',
  summary: 'Set how every resume is built: the page limit, headline, summary, sections and contact links.',
  minutes: 1,
  entry: { stage: 'settings', sub: 'resume' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'point',
      id: 'pages',
      target: 'rd-pages',
      instruction: 'Read the page limit',
      detail: 'Every resume without its own options is fitted to this. Fitting only leaves out whole lower-relevance bullets and projects; Fit content leaves nothing out.',
      setup: onResume,
    },
    {
      kind: 'do',
      id: 'one-page',
      target: 'rd-pages',
      instruction: 'Choose 1 page',
      detail: 'Headline, summary, sections and contact links work the same way: automatic until you pick.',
      setup: onResume,
      until: { kind: 'signal', name: 'settings:resume-defaults-changed' },
      showMe: async () => {
        (await waitFor<HTMLElement>(`${sel('rd-pages')} sl-radio-button[value="1"]`, 3000))?.click();
      },
    },
    {
      kind: 'do',
      id: 'save',
      target: 'rd-save',
      instruction: 'Save the defaults',
      detail: 'Resumes built before are then marked “Profile changed” in Resumes, where Rebuild all stale builds them again. In the tutorial nothing is saved.',
      until: { kind: 'signal', name: 'settings:resume-defaults-saved' },
      showMe: async () => {
        await press(sel('rd-save'));
      },
    },
  ],
  finish: { message: 'You set a page limit and saved your resume defaults (demo). Your real defaults are unchanged.' },
};
