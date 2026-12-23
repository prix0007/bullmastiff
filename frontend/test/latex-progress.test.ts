/**
 * desktop-first-run task 5 (design D7, hud spec "Build during warm-up"): a build that waits for the
 * PDF engine's first download says so in its step and shows a labelled progress bar fed by
 * `GET /api/tools/status` (`latex`), polled every second while it downloads.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Run } from '../src/api';
import { runs } from '../src/lib/runs';
import { PDF_ENGINE_FIRST_TIME, latexProgress, waitsForPdfEngine } from '../src/shell/activity-model';
import '../src/shell/hud-activity';
import { fakeFetch, until } from './fake-fetch';

const NOW = Date.now();
const run = (log: string[], status: Run['status'] = 'running'): Run => ({
  id: 'r1',
  job: 'Acme Senior Frontend',
  status,
  log,
  app_id: null,
  error: null,
  started_ms: NOW - 5_000,
  running_ms: NOW - 4_000,
  finished_ms: status === 'running' ? null : NOW,
  position: null,
});

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
});
afterEach(() => {
  document.body.innerHTML = '';
  runs.runs.set([]);
  runs.session.set(new Set());
});

describe('PDF engine first-time step', () => {
  it('the copy matches the server line', () => {
    expect(PDF_ENGINE_FIRST_TIME).toBe('Setting up the PDF engine (first time only)…');
  });

  it('a running build whose current step is the first-time line waits for the engine', () => {
    expect(waitsForPdfEngine(run(['Compiling LaTeX (pass 1)...', PDF_ENGINE_FIRST_TIME]))).toBe(true);
    expect(waitsForPdfEngine(run(['Compiling LaTeX (pass 1)...']))).toBe(false);
    expect(waitsForPdfEngine(run([PDF_ENGINE_FIRST_TIME, '  -> 1 page']))).toBe(false);
    expect(waitsForPdfEngine(run([PDF_ENGINE_FIRST_TIME], 'failed'))).toBe(false);
  });

  it('progress is a percentage of the expected files, never 100 before ready', () => {
    expect(latexProgress({ state: 'downloading', files: 45, total: 180, bytes: 1_000_000 })).toEqual({ value: 25, text: '45 of about 180 files' });
    expect(latexProgress({ state: 'downloading', files: 400, total: 180, bytes: 9_000_000 })!.value).toBe(99);
    expect(latexProgress({ state: 'ready', files: 180, total: 180, bytes: 9_000_000 })).toBeNull();
    expect(latexProgress(null)).toBeNull();
  });

  it('the dock shows a labelled determinate progress bar while the build waits', async () => {
    let files = 45;
    fakeFetch({ 'GET /api/tools/status': () => ({ tools: [], latex: { state: 'downloading', files, total: 180, bytes: 1_000_000 } }) });
    runs.runs.set([run(['Compiling LaTeX (pass 1)...', PDF_ENGINE_FIRST_TIME])]);
    runs.session.set(new Set(['r1']));
    const el = document.createElement('hud-activity') as HTMLElement & { open: boolean };
    el.open = true;
    document.body.append(el);
    // Indeterminate until the first status answer, then determinate.
    await until(() => expect(el.querySelector('progress[aria-label="PDF engine download"][value]')).not.toBeNull());
    const bar = el.querySelector<HTMLProgressElement>('progress[aria-label="PDF engine download"]')!;
    expect(bar.getAttribute('max')).toBe('100');
    expect(bar.getAttribute('value')).toBe('25');
    expect(el.querySelector('[data-testid="pdf-engine-step"]')!.textContent).toContain(PDF_ENGINE_FIRST_TIME);
    files = 90;
    await until(() => expect(el.querySelector('progress[aria-label="PDF engine download"]')!.getAttribute('value')).toBe('50'), 3000);
    // The build moved on: no bar.
    runs.runs.set([run(['Compiling LaTeX (pass 1)...', PDF_ENGINE_FIRST_TIME, '  -> 1 page'])]);
    await until(() => expect(el.querySelector('progress[aria-label="PDF engine download"]')).toBeNull());
  });
});
