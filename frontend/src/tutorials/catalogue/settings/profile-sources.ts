import { DEMO_PORTFOLIO } from '../../demo-data';
import { validateLink } from '../../../sources/links-model';
import type { TutorialDef } from '../../types';
import { deepFind } from '../../../lib/bridge';
import { need, onTab, pressOrFail, sel, shown, typeOrFail } from './helpers';

const onSources = onTab('profile', 'sources-portfolio');

/** The import dialog open on the drop zone (idempotent: Resume and Back start here again). */
async function onImport(): Promise<void> {
  if (shown('resume-demo') || shown('import-apply')) return;
  await onSources();
  await pressOrFail(sel('sources-import'));
  await need(sel('resume-demo'), 3000);
}

/** The demo resume's entries on screen. */
async function onReview(): Promise<void> {
  if (shown('import-apply')) return;
  await onImport();
  if (!shown('import-apply')) await pressOrFail(sel('resume-demo'));
  await need(sel('import-apply'), 5000);
}

/**
 * Settings → Profile → Your links and resume (add-onboarding-sources D18): on a demo person, add a
 * portfolio link, save the links, import the demo resume, read where an entry comes from, untick a
 * role (its bullets go too) and add the rest. Your profile, links and files are never shown, read,
 * uploaded or changed.
 */
export const settingsProfileSources: TutorialDef = {
  id: 'settings-profile-sources',
  title: 'Your links and resume',
  area: 'settings-profile',
  summary: 'On demo data: save your links, then import entries from a resume, word for word.',
  minutes: 2,
  entry: { stage: 'settings', sub: 'profile' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'portfolio',
      target: 'sources-portfolio',
      instruction: 'Add your portfolio link',
      detail: 'This is where your links live: they print on your resumes and are never opened. Try https://jordan.example.com.',
      setup: onSources,
      until: { kind: 'input', test: (v) => v.trim().length > 0 && validateLink('portfolio', v) === null },
      showMe: async () => {
        await onSources();
        await typeOrFail(sel('sources-portfolio'), DEMO_PORTFOLIO);
      },
    },
    {
      kind: 'do',
      id: 'save',
      target: 'sources-save',
      instruction: 'Click Save links',
      detail: 'For real, the links are written to your profile with a backup, so Undo last change brings the old ones back.',
      setup: onSources,
      until: { kind: 'signal', name: 'settings:sources-saved' },
      showMe: async () => {
        await pressOrFail(sel('sources-save'));
      },
    },
    {
      kind: 'do',
      id: 'import',
      target: 'sources-import',
      instruction: 'Click Import from resume',
      detail: 'A resume is read on this computer. Nothing goes into your profile until you choose it.',
      setup: onSources,
      until: { kind: 'appears', selector: '[data-testid="import-dialog"]' },
      showMe: async () => {
        await pressOrFail(sel('sources-import'));
      },
    },
    {
      kind: 'do',
      id: 'demo',
      target: 'resume-demo',
      instruction: 'Use the demo resume',
      detail: 'In a tutorial your own files are not read or sent: the demo resume stands in for yours.',
      setup: onImport,
      until: { kind: 'signal', name: 'sources:import-ready' },
      showMe: async () => {
        await pressOrFail(sel('resume-demo'));
      },
    },
    {
      kind: 'point',
      id: 'excerpt',
      target: 'import-excerpt',
      instruction: 'Read where each entry comes from',
      detail: 'Every entry is text from the resume, word for word. The highlighted part is what would be added; nothing is reworded.',
      setup: onReview,
    },
    {
      kind: 'do',
      id: 'role',
      target: 'import-check-role',
      instruction: 'Click the first role to untick it',
      detail: 'New roles and projects start ticked with their bullets. Unticking a role unticks its bullets; ticking a bullet ticks its role or project again, because each needs at least one bullet.',
      setup: onReview,
      until: { kind: 'input', test: (v) => v === 'false' },
      showMe: async () => {
        // Press only a ticked role: pressing an unticked one would tick it again (Back, a second Show me).
        const box = deepFind<HTMLInputElement>(sel('import-check-role'));
        if (!box || box.checked) await pressOrFail(sel('import-check-role'));
      },
    },
    {
      kind: 'do',
      id: 'apply',
      target: 'import-apply',
      instruction: 'Click Add to profile',
      detail: 'For real, the ticked entries are added in one write with one backup, and the toast offers Undo.',
      setup: onReview,
      until: { kind: 'signal', name: 'sources:import-applied' },
      showMe: async () => {
        await pressOrFail(sel('import-apply'));
      },
    },
  ],
  finish: { message: 'You added links and imported entries from a demo resume. Your own profile and files were not touched.' },
};
