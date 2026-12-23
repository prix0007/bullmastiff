import { DEMO_BATCH_FILE, DEMO_BATCH_TEXT } from '../../demo-data/resumes';
import type { TutorialDef } from '../../types';
import { T, deepFind, onResumes, press, waitFor } from './steps';

/** The Batch panel is open (idempotent: Back and Resume run it again). */
async function batchOpen(): Promise<void> {
  await onResumes();
  const toggle = await waitFor(T('resumes-batch'), 3000);
  if (toggle?.getAttribute('aria-expanded') !== 'true') await press(T('resumes-batch'));
  await waitFor(T('resumes-batch-file'), 3000);
}

/**
 * Choose the demo file the way the file picker does: the field's own change handler reads it.
 * Round 13 (G9): the panel is opened first (it may have been closed since the step's setup), and a
 * field that still isn't there is said on the card, never a Show me that silently does nothing.
 */
async function chooseDemoFile(): Promise<void> {
  await batchOpen();
  // The step's control is the visible "Choose a .txt file" button; the file input behind it is
  // hidden (polish G3), so it is looked up without the visibility wait.
  const input = (await waitFor(T('resumes-batch-file'), 3000)) ? deepFind<HTMLInputElement>('[data-testid="batch-file"]') : null;
  if (!input) throw new Error('the file field did not open');
  const dt = new DataTransfer();
  dt.items.add(new File([DEMO_BATCH_TEXT], DEMO_BATCH_FILE, { type: 'text/plain' }));
  input.files = dt.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * Batch builds from a file (T3; the spec's tutorial T2b left planned): attach a .txt of job links,
 * see what it found, process them, and watch the builds in Activity. The links are demo ones on
 * example domains, never fetched: the sandbox parses the file and answers each build (design D10).
 */
export const resumesBatch: TutorialDef = {
  id: 'resumes-batch',
  title: 'Batch builds from a file',
  area: 'resumes',
  summary: 'Attach a .txt of job links, check what it found, and build them all at once.',
  minutes: 2,
  entry: { stage: 'resumes' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'open',
      target: 'resumes-batch',
      instruction: 'Click Attach .txt of links',
      detail: 'A batch builds one resume per job link in a plain text file: one link per line or separated by commas.',
      setup: onResumes,
      until: { kind: 'signal', name: 'resumes:batch-opened' },
      showMe: async () => {
        await batchOpen();
      },
    },
    {
      kind: 'do',
      id: 'file',
      target: 'resumes-batch-file',
      instruction: 'Choose a .txt file of links',
      detail: `Show me picks a demo file (${DEMO_BATCH_FILE}) with three demo links, a repeated one and a line that is not a link. The count says what was found.`,
      setup: batchOpen,
      until: { kind: 'signal', name: 'resumes:batch-parsed' },
      showMe: chooseDemoFile,
    },
    {
      kind: 'do',
      id: 'process',
      target: 'resumes-batch-process',
      instruction: 'Click Process all',
      detail: 'Untick a link first to leave it out (then Process selected). Two builds run at a time; the rest wait in the queue.',
      setup: async () => {
        await batchOpen();
        if (!(await waitFor(T('resumes-batch-process'), 300))) await chooseDemoFile();
        await waitFor(T('resumes-batch-process'), 3000);
      },
      until: { kind: 'signal', name: 'resumes:batch-queued' },
      showMe: async () => {
        await press(T('resumes-batch-process'));
      },
    },
    {
      kind: 'do',
      id: 'close',
      target: 'activity-close',
      instruction: 'Close Activity',
      detail: 'Activity lists every build of the batch with its log. Each one becomes a mission in Resumes when it is done; Activity keeps them for this session.',
      until: { kind: 'click' },
      showMe: async () => {
        await press(T('activity-close'));
      },
    },
  ],
  finish: { message: 'The demo builds show in Missions as each one finishes. Attach your own .txt of job links to build them for real: nothing from the tutorial is kept once you press Done.' },
};
