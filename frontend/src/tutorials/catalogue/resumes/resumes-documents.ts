import type { TutorialDef } from '../../types';
import { deepFind, goTo, press, typeInto, waitFor } from '../../../lib/bridge';
import { chooseSl, pressInner } from '../settings/helpers';
import { T } from './steps';

/** The Resumes stage in its Documents view (`#resumes-documents`), with the demo list loaded. */
async function onDocuments(): Promise<void> {
  goTo('resumes', 'documents');
  await waitFor(T('documents-search'), 6000);
}

const KIND_LABEL: Record<string, string> = { cover_letter: 'Cover letter', answers: 'Application answers' };

/** The first row shows this kind (the list has reloaded after a filter). */
async function firstRowIs(kind: string, ms = 4000): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    const open = await waitFor(T('documents-row-open'), 300);
    const chip = open?.closest('li')?.querySelector('hud-chip')?.textContent?.trim();
    if (open && chip === KIND_LABEL[kind]) return true;
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** The Documents list filtered to one type (only when it is not already), with its rows loaded. */
async function onType(kind: string): Promise<void> {
  await onDocuments();
  const el = deepFind<HTMLElement & { value: string }>(T('documents-type'));
  if (el?.value !== kind) await chooseSl('documents-type', () => kind);
  await firstRowIs(kind);
}

/** The first row of a type is open in the reading pane (or its drawer below 960 px). */
async function openFirst(kind: string, anchor: string): Promise<void> {
  await onType(kind);
  const sel = anchor.startsWith('[') ? anchor : T(anchor);
  // Already open on an item of this kind (the pane's chip names it)?
  const open = deepFind('[data-testid="doc-pane"]')?.shadowRoot?.querySelector('hud-chip')?.textContent?.trim();
  if (open === KIND_LABEL[kind] && (await waitFor(sel, 300))) return;
  await press(T('documents-row-open'), 3000);
  await waitFor(sel, 3000);
}

/** Close the reading drawer (below 960 px) so the view switch shows again. */
async function closeDrawer(): Promise<void> {
  const close = await waitFor('[data-tutorial="doc-close"]', 200);
  close?.click();
}

/**
 * Find and copy your documents (add-documents-library, design D15): Resumes → Documents lists every
 * cover letter, set of answers, interview prep, recommendation letter and outreach email. Search,
 * filter, open one and copy it. Runs in the sandbox on fictional demo documents: the list, the
 * text and the toasts are demo; the copy goes to the clipboard on this computer only.
 */
export const resumesDocuments: TutorialDef = {
  id: 'resumes-documents',
  title: 'Find and copy your documents',
  area: 'resumes',
  summary: 'Every letter, answer and email in one list: search, filter, open and copy clean text.',
  minutes: 2,
  entry: { stage: 'resumes' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'view',
      target: 'resumes-view',
      instruction: 'Choose Documents',
      detail: 'Documents lists everything Bullmastiff wrote for you, with its status and its job. Missions is one click back.',
      setup: async () => {
        goTo('resumes');
        await waitFor(T('resumes-view'), 6000);
      },
      until: { kind: 'signal', name: 'documents:view-opened' },
      showMe: async () => {
        await press(`${T('resumes-view')} sl-radio-button[value="documents"]`);
      },
    },
    {
      kind: 'do',
      id: 'search',
      target: 'documents-search',
      instruction: 'Type “example” in Search',
      detail: 'Search looks in the title, the job, the company, the person and the text itself.',
      setup: onDocuments,
      until: { kind: 'signal', name: 'documents:searched' },
      showMe: async () => {
        await typeInto(T('documents-search'), 'example');
      },
    },
    {
      kind: 'do',
      id: 'type',
      target: 'documents-type',
      instruction: 'Set Type to Cover letter',
      detail: 'Type and Status narrow the list; Group by job puts each job’s documents together.',
      setup: onDocuments,
      until: { kind: 'signal', name: 'documents:filtered' },
      showMe: async () => {
        await chooseSl('documents-type', () => 'cover_letter');
      },
    },
    {
      kind: 'do',
      id: 'open',
      target: 'documents-row-open',
      instruction: 'Open the cover letter',
      detail: 'The reading pane shows the full text, its status and where it lives.',
      setup: () => onType('cover_letter'),
      until: { kind: 'signal', name: 'documents:opened' },
      showMe: async () => {
        await press(T('documents-row-open'));
      },
    },
    {
      kind: 'do',
      id: 'copy',
      target: 'documents-copy',
      instruction: 'Click Copy',
      detail: 'Copy puts clean plain text on your clipboard, ready to paste into an application. C does the same.',
      setup: () => openFirst('cover_letter', 'documents-copy'),
      until: { kind: 'signal', name: 'documents:copied' },
      showMe: async () => {
        await pressInner('documents-copy');
      },
    },
    {
      kind: 'point',
      id: 'draft',
      target: '[data-testid="doc-banner"]',
      instruction: 'Look at a draft before you use it',
      detail: 'These answers are a draft: the pane marks them DRAFT, and copying says “not approved yet”. For your own drafts, Review and approve opens them in the generator, where you approve them.',
      setup: () => openFirst('answers', '[data-testid="doc-banner"]'),
    },
    {
      kind: 'do',
      id: 'missions',
      target: 'resumes-view',
      instruction: 'Switch back to Missions',
      detail: 'Copy is on every letter and email too: in the generator, Letters and Outreach.',
      setup: async () => {
        await onDocuments();
        await closeDrawer();
      },
      until: { kind: 'state', test: () => deepFind<HTMLElement & { value: string }>(T('resumes-view'))?.value === 'missions' },
      showMe: async () => {
        await closeDrawer();
        await press(`${T('resumes-view')} sl-radio-button[value="missions"]`);
      },
    },
  ],
  finish: { message: 'You found, opened and copied a document. Your own letters, answers and emails are in Resumes → Documents; nothing from the tutorial was kept.' },
};
