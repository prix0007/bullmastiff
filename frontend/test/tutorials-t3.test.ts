// add-feature-tutorials T3: the two tutorials the merge found missing from the spec's list
// ("From a job to a resume" and "Batch builds from a file") and the sandbox answers they use.
// Nothing here may reach `fetch`.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api';
import { primaryFor, tutorialById, tutorialsFor } from '../src/tutorials/catalogue';
import { interactiveCount } from '../src/tutorials/engine';
import { DEMO_LISTINGS } from '../src/tutorials/demo-data/jobs';
import { DEMO_BATCH_FILE, DEMO_BATCH_TEXT, resumesDemoClock } from '../src/tutorials/demo-data/resumes';
import { buildBody } from '../src/stages/jobs/jobs-model';
import { classify, sandbox } from '../src/tutorials/sandbox';
import { isShown } from '../src/tutorials/types';

let fetchSpy: ReturnType<typeof vi.fn>;
let clock = 1_000_000;

beforeEach(() => {
  fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchSpy);
  sandbox.delayMs = 0;
  clock = 1_000_000;
  resumesDemoClock.now = () => clock;
});

afterEach(() => {
  sandbox.stop();
  resumesDemoClock.now = () => Date.now();
  vi.unstubAllGlobals();
});

describe('From a job to a resume (jobs-to-resume)', () => {
  it('is a sandboxed Jobs tutorial: search, Build resume, select, Build selected, open Resumes', () => {
    const t = tutorialById('jobs-to-resume')!;
    expect(t).toBeTruthy();
    expect(t.title).toBe('From a job to a resume');
    expect(t.area).toBe('jobs');
    expect(t.sandbox).toBe(true);
    expect(tutorialsFor('jobs').map((x) => x.id)).toContain('jobs-to-resume');
    expect(primaryFor('jobs')?.id).toBe('jobs-search');
    const shown = t.steps.filter(isShown);
    expect(shown.map((s) => s.id)).toEqual(['search', 'build', 'select', 'build-selected', 'open']);
    expect(interactiveCount(t)).toBe(5);
  });

  it('a demo listing builds from its description with its own name, and the build is a demo one', async () => {
    for (const l of DEMO_LISTINGS) {
      const body = buildBody(l as never);
      expect(body.jd?.length, l.id).toBeGreaterThanOrEqual(80);
      expect(body.job, l.id).toContain(l.company);
    }
    sandbox.start();
    const { run_id } = await api.runs.start(buildBody(DEMO_LISTINGS[0] as never));
    expect(run_id).toMatch(/^tutorial-/);
    clock += 10_000;
    const run = await api.runs.get(run_id);
    expect(run.status).toBe('done');
    const apps = await api.applications.list();
    expect(apps.some((a) => a.id === run.app_id && a.job.includes(DEMO_LISTINGS[0]!.company))).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('Batch builds from a file (resumes-batch)', () => {
  it('is a sandboxed Resumes tutorial: open Batch, choose the file, Process all, watch it', () => {
    const t = tutorialById('resumes-batch')!;
    expect(t).toBeTruthy();
    expect(t.area).toBe('resumes');
    expect(t.sandbox).toBe(true);
    expect(t.steps.filter(isShown).map((s) => s.id)).toEqual(['open', 'file', 'process', 'close']);
  });

  it('the demo file is fictional: example domains only, one invalid line and one duplicate to show the counts', () => {
    expect(DEMO_BATCH_FILE).toMatch(/\.txt$/);
    const links = DEMO_BATCH_TEXT.split(/[\n,]/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    for (const l of links.filter((x) => /^https?:/.test(x))) expect(new URL(l).hostname, l).toMatch(/(^|\.)example\.(com|test)$/);
  });

  it('parse and batch are demo answers: links are counted the way the server does, and each queued link is a demo build', async () => {
    expect(classify('POST', '/api/batch/parse')?.mode).toBe('mock');
    expect(classify('POST', '/api/batch')?.mode).toBe('mock');
    sandbox.start();
    const parsed = await api.batch.parse({ text: DEMO_BATCH_TEXT });
    expect(parsed.valid.length).toBe(3);
    expect(parsed.invalid.length).toBe(1);
    expect(parsed.duplicates).toBe(1);
    const res = await api.batch.start({ urls: parsed.valid });
    expect(res.queued).toHaveLength(3);
    expect(res.rejected).toEqual([]);
    clock += 10_000;
    for (const q of res.queued) expect((await api.runs.get(q.run_id)).status).toBe('done');
    expect((await api.applications.list()).length).toBe(2 + 3);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a link that is not http(s) is refused per link, like the server does', async () => {
    sandbox.start();
    const res = await api.batch.start({ urls: ['ftp://jobs.demo.example.com/x', 'https://jobs.demo.example.com/ok'] });
    expect(res.queued).toHaveLength(1);
    expect(res.rejected).toHaveLength(1);
  });
});

describe('build steps never dead-end when the build is already over (T3, found by the Show me run)', () => {
  const WATCH: Array<[string, string]> = [
    ['first-resume', 'watch'],
    ['resumes-link', 'watch'],
    ['resumes-brief', 'watch'],
    ['resumes-result', 'watch'],
  ];

  it('"Watch the build" waits for the build state, not a one-time signal that may already have fired', () => {
    for (const [id, step] of WATCH) {
      const s = tutorialById(id)!.steps.find((x) => x.id === step);
      expect(s, `${id}/${step}`).toBeTruthy();
      const until = s && 'until' in s ? s.until : undefined;
      expect(until?.kind, `${id}/${step}`).toBe('state');
    }
  });

  it('a step that waits for Activity to open is met when Activity is already open', () => {
    for (const id of ['resumes-link', 'resumes-result']) {
      for (const s of tutorialById(id)!.steps) {
        const until = 'until' in s ? s.until : undefined;
        if (until?.kind === 'signal') expect(until.name, `${id}/${s.id}`).not.toBe('activity:opened');
      }
    }
  });

  it('the build-state condition is met once the followed demo build is done', async () => {
    const { runs } = await import('../src/lib/runs');
    const { buildFinished } = await import('../src/tutorials/catalogue/resumes/steps');
    runs.runs.set([{ id: 'r1', job: 'Demo', status: 'running', log: [], app_id: null, error: null, started_ms: 0, running_ms: 0, finished_ms: null, position: null } as never]);
    runs.follow.set('r1');
    expect(buildFinished()).toBe(false);
    runs.runs.set([{ id: 'r1', job: 'Demo', status: 'done', log: [], app_id: null, error: null, started_ms: 0, running_ms: 0, finished_ms: 1, position: null } as never]);
    expect(buildFinished()).toBe(true);
    runs.runs.set([]);
    runs.follow.set(null);
  });
});

describe('the build-state condition ignores older runs (T3, full E2E)', () => {
  it('a followed build not listed yet is not over, even when older runs are all done', async () => {
    const { runs } = await import('../src/lib/runs');
    const { buildFinished } = await import('../src/tutorials/catalogue/resumes/steps');
    runs.runs.set([{ id: 'old', job: 'Old', status: 'done', log: [], app_id: 'a', error: null, started_ms: 0, running_ms: 0, finished_ms: 1, position: null } as never]);
    runs.follow.set('new-run');
    expect(buildFinished()).toBe(false);
    runs.follow.set(null);
    expect(buildFinished()).toBe(false);
    runs.runs.set([]);
  });
});

describe('Show me waits for a control that is still loading (T3, found by the keyboard run)', () => {
  it('the T2c helpers press a control once it is enabled, instead of giving up on a disabled one', async () => {
    const { press } = await import('../src/tutorials/catalogue/comms/helpers');
    const btn = document.createElement('button');
    btn.setAttribute('data-tutorial', 'slow-control');
    btn.disabled = true;
    document.body.append(btn);
    const clicked = vi.fn();
    btn.addEventListener('click', clicked);
    setTimeout(() => (btn.disabled = false), 120);
    expect(await press('[data-tutorial="slow-control"]')).toBe('clicked');
    expect(clicked).toHaveBeenCalledTimes(1);
    btn.remove();
  });
});
