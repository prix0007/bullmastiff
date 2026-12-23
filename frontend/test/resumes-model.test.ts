import { describe, expect, it } from 'vitest';
import {
  batchCountText,
  fmtDur,
  intelRows,
  launchPlan,
  outputName,
  pct,
  slugify,
  staleText,
  stepOf,
} from '../src/stages/resumes/resumes-model';
import type { Run } from '../src/api';

const run = (id: string, status: string, extra: Partial<Run> = {}): Run => ({
  id, job: `Job ${id}`, status, log: [], app_id: null, error: null, started_ms: 0, running_ms: null, finished_ms: null, position: null, ...extra,
});

describe('resumes model: launch', () => {
  it('a link launches on its own; the job name is optional', () => {
    expect(launchPlan({ url: ' https://x.example/j ', text: '', job: '', mode: 'jd', panelOpen: false })).toEqual({ ok: true, body: { url: 'https://x.example/j', job: '' } });
  });
  it('a pasted JD needs a job name: the error belongs to the job field', () => {
    expect(launchPlan({ url: '', text: 'React and TypeScript', job: ' ', mode: 'jd', panelOpen: true })).toEqual({
      ok: false, field: 'job', message: 'Name this mission: it becomes the file name (e.g. "Acme Senior Frontend").',
    });
    expect(launchPlan({ url: '', text: 'React', job: 'Acme', mode: 'jd', panelOpen: true })).toEqual({ ok: true, body: { jd: 'React', job: 'Acme' } });
  });
  it('a brief builds from a description; nothing typed says what to do', () => {
    expect(launchPlan({ url: '', text: 'Backend resume', job: 'Brief', mode: 'brief', panelOpen: true })).toEqual({ ok: true, body: { brief: 'Backend resume', job: 'Brief' } });
    expect(launchPlan({ url: '', text: '  ', job: 'x', mode: 'jd', panelOpen: false })).toEqual({ ok: false, field: 'url', message: 'Paste a job link or a job description first.' });
    expect(launchPlan({ url: '', text: '', job: 'x', mode: 'brief', panelOpen: true })).toEqual({ ok: false, field: 'text', message: 'Describe the resume you want first.' });
  });
  it('adds the headline and page limit when set', () => {
    const r = launchPlan({ url: 'https://x.example/j', text: '', job: '', mode: 'jd', panelOpen: false, headline: ' Lead ', pages: '1' });
    expect(r).toEqual({ ok: true, body: { url: 'https://x.example/j', job: '', headline: 'Lead', max_pages: 1 } });
  });
});

describe('resumes model: text', () => {
  it('formats percentages, durations and file names', () => {
    expect(pct(81.83)).toBe('81.8%');
    expect(pct(null)).toBe('--');
    expect(pct(Number.NaN)).toBe('--');
    expect(fmtDur(4_200)).toBe('4s');
    expect(fmtDur(65_000)).toBe('1m 05s');
    expect(slugify('Acme C++ Senior / Frontend')).toBe('Acme-Cplusplus-Senior-Frontend');
    expect(outputName('Acme Senior', 'Jordan')).toBe('Jordan-Acme-Senior-Resume.pdf');
    expect(outputName('', 'Jordan')).toBe('Jordan-…-Resume.pdf');
  });

  it('the current step skips the "->" detail lines', () => {
    expect(stepOf(run('a', 'running', { log: ['Compiling LaTeX', '  -> 1 page'] }))).toBe('Compiling LaTeX');
    expect(stepOf(run('a', 'running'))).toBe('');
  });

  it('describes a parsed batch file', () => {
    expect(batchCountText({ valid: ['a', 'b', 'c'], invalid: ['x'], duplicates: 1, truncated: 0 })).toBe('3 links · 1 invalid · 1 duplicate');
    expect(batchCountText({ valid: ['a'], invalid: [], duplicates: 2, truncated: 3 })).toBe('1 link · 2 duplicates · 3 over the limit');
  });

  it('reports per-resume edits that no longer apply', () => {
    expect(staleText(['exp/0/b/1'])).toBe('1 edit made for this resume no longer applies: the profile line changed afterwards (exp/0/b/1). The profile text is shown instead; edit the line again to override it.');
    expect(staleText(['a', 'b'])).toContain('2 edits made for this resume no longer apply');
  });

  it('intel bars show only from 3 tracked jobs (audit §4)', () => {
    expect(intelRows({ total: 2, top_gaps: [['Go', 2]] })).toEqual([{ term: 'Go', n: 2, label: '2 of 2 jobs', bar: null, common: false }]);
    expect(intelRows({ total: 4, top_gaps: [['Go', 3], ['Rust', 1]] })).toEqual([
      { term: 'Go', n: 3, label: '3 of 4 jobs', bar: 75, common: true },
      { term: 'Rust', n: 1, label: '1 of 4 jobs', bar: 25, common: false },
    ]);
  });
});
