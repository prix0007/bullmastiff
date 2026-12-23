// add-feature-tutorials T2a: the Jobs & discovery tutorials (palette, Jobs, saved searches, the bell,
// Learning, Pipeline). Catalogue shape, sandbox classification and the demo state the mocks keep.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api';
import { PLANNED, TODO_AREAS, TUTORIALS, primaryFor, tutorialById, tutorialsFor } from '../src/tutorials/catalogue';
import { interactiveCount } from '../src/tutorials/engine';
import { classify, sandbox } from '../src/tutorials/sandbox';
import { jobsDemo } from '../src/tutorials/demo-data';
import { isShown, type DoStep } from '../src/tutorials/types';

const T2A = {
  palette: 'getting-started',
  'jobs-feedback': 'jobs',
  'jobs-preferences': 'jobs',
  'jobs-rerank': 'jobs',
  'jobs-portals': 'jobs',
  'jobs-save-search': 'jobs',
  bell: 'jobs',
  'pipeline-board': 'pipeline',
} as const;

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchSpy = vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fetchSpy);
  sandbox.delayMs = 0;
});

afterEach(() => {
  sandbox.stop();
  vi.unstubAllGlobals();
});

describe('the T2a catalogue', () => {
  it('registers one tutorial per Jobs & discovery feature, in its area', () => {
    for (const [id, area] of Object.entries(T2A)) {
      const t = tutorialById(id);
      expect(t, id).toBeTruthy();
      expect(t?.area, id).toBe(area);
    }
    expect(TUTORIALS.filter((t) => t.id in T2A).map((t) => t.id).sort()).toEqual(Object.keys(T2A).sort());
  });

  it('every T2a tutorial has 3 to 8 shown steps, Show me on each hands-on step, and a finish message', () => {
    for (const id of Object.keys(T2A)) {
      const t = tutorialById(id)!;
      const n = interactiveCount(t);
      expect(n, id).toBeGreaterThanOrEqual(3);
      expect(n, id).toBeLessThanOrEqual(8);
      for (const s of t.steps) if (s.kind === 'do') expect(typeof (s as DoStep).showMe, `${id}/${s.id}`).toBe('function');
      expect(t.finish?.message, id).toBeTruthy();
    }
  });

  it('every T2a tutorial with a write runs in the sandbox, which it turns on first', () => {
    for (const id of Object.keys(T2A)) {
      const t = tutorialById(id)!;
      if (id === 'palette') {
        expect(t.sandbox, 'the palette tutorial only opens, types and moves').toBe(false);
        continue;
      }
      expect(t.sandbox, id).toBe(true);
      expect(t.steps[0], id).toMatchObject({ kind: 'sandbox', on: true });
    }
  });

  it('the planned list no longer holds a built T2a tutorial; Pipeline has its Learn this tutorial', () => {
    for (const id of Object.keys(T2A)) expect(PLANNED.some((p) => p.id === id), id).toBe(false);
    expect(PLANNED.some((p) => p.id === 'jobs-to-resume')).toBe(false);
    expect(primaryFor('pipeline')?.id).toBe('pipeline-board');
    expect(TODO_AREAS).not.toContain('pipeline');
    // T3 adds From a job to a resume (it needed T2b's build mocks).
    expect(tutorialsFor('jobs').map((t) => t.id)).toEqual(['jobs-search', 'jobs-feedback', 'jobs-preferences', 'jobs-rerank', 'jobs-filters', 'jobs-portals', 'jobs-save-search', 'jobs-to-resume', 'bell']);
  });

  it('hands-on steps never wait on Next: each waits for a signal, a route or a control to appear', () => {
    for (const id of Object.keys(T2A)) {
      for (const s of tutorialById(id)!.steps) {
        if (!isShown(s) || s.kind !== 'do') continue;
        expect(['signal', 'route', 'appears', 'input'], `${id}/${s.id}`).toContain(s.until.kind);
      }
    }
  });
});

describe('the T2a sandbox routes', () => {
  it('mocks every Jobs-area write and the reads that show its demo state', () => {
    const mocked: Array<[Parameters<typeof classify>[0], string]> = [
      ['GET', '/api/preferences'],
      ['PUT', '/api/preferences'],
      ['GET', '/api/saved-searches'],
      ['POST', '/api/saved-searches'],
      ['POST', '/api/saved-searches/7/run'],
      ['POST', '/api/saved-searches/7/cancel'],
      ['GET', '/api/search-runs/tutorial-run-1'],
      ['GET', '/api/notifications'],
      ['POST', '/api/notifications/read-all'],
      ['POST', '/api/notifications/tutorial-n1/read'],
      ['GET', '/api/applications'],
      ['PATCH', '/api/applications/tutorial-app-1'],
    ];
    for (const [m, p] of mocked) expect(classify(m, p)?.mode, `${m} ${p}`).toBe('mock');
    // T3: Settings → Saved searches (T2c) edits and deletes demo searches in the same demo store,
    // and Learning answers a demo status and a demo retrain; the real model is never trained.
    expect(classify('PUT', '/api/saved-searches/7')?.mode).toBe('mock');
    expect(classify('DELETE', '/api/saved-searches/7')?.mode).toBe('mock');
    expect(classify('POST', '/api/learning/retrain')?.mode).toBe('mock');
    // Still refused: connecting Claude or Gmail, a batch outside its mock, and Delete everything.
    expect(classify('POST', '/api/chat/connect')?.mode).toBe('block');
    expect(classify('PUT', '/api/mail/account')?.mode).toBe('block');
    expect(classify('POST', '/api/delete-all')?.mode).toBe('block');
  });

  it('nothing in the Jobs-area tutorials reaches the network', async () => {
    sandbox.start();
    await api.preferences.get();
    await api.preferences.save({ remote_only: true });
    await api.jobs.search({ q: 'x' });
    const s = await api.savedSearches.create({ q: 'Demo designer', interval_hours: 24, min_score: 60 });
    await api.savedSearches.run(String(s.id));
    await api.notifications.list();
    await api.notifications.readAll();
    await api.applications.list();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('the Jobs demo state', () => {
  it('Remote only hides the on-site demo listing and says why', async () => {
    sandbox.start();
    const before = (await api.jobs.search({ q: 'x' })) as unknown as { results: Array<{ id: string }>; filtered: unknown[] };
    expect(before.results.map((l) => l.id)).toContain('tutorial-job-2');
    expect(before.filtered).toEqual([]);
    const prefs = (await api.preferences.get()).preferences as Record<string, unknown>;
    await api.preferences.save({ ...prefs, remote_ok: true, remote_only: true });
    const after = (await api.jobs.search({ q: 'x' })) as unknown as {
      results: Array<{ id: string }>;
      filtered: Array<{ listing: { id: string; tutorial: boolean }; reasons: Array<{ filter: string; message: string }> }>;
      filtered_counts: Record<string, number>;
    };
    expect(after.results.map((l) => l.id)).not.toContain('tutorial-job-2');
    expect(after.filtered[0]?.listing.id).toBe('tutorial-job-2');
    expect(after.filtered[0]?.listing.tutorial).toBe(true);
    expect(after.filtered[0]?.reasons[0]?.filter).toBe('remote');
    expect(after.filtered_counts).toEqual({ remote: 1 });
    // The preferences are demo ones: never the user's, gone with the sandbox.
    sandbox.stop();
    sandbox.start();
    expect(((await api.preferences.get()).preferences as { remote_only: boolean }).remote_only).toBe(false);
  });

  it('with the demo rerank on, a search offers a rerank and the rerank answers a fixed demo order with reasons', async () => {
    sandbox.start();
    const prefs = (await api.preferences.get()).preferences as Record<string, unknown>;
    await api.preferences.save({ ...prefs, rerank: { enabled: true, top_n: 20, daily_cap: 20 } });
    const r = (await api.jobs.search({ q: 'x' })) as unknown as { search_id: string; rerank: { enabled: boolean; connected: boolean } };
    expect(r.rerank).toMatchObject({ enabled: true, connected: true });
    const rr = (await api.jobs.rerank({ search_id: r.search_id })) as { status: string; order: string[]; reranked: Array<{ id: string; reason: string }> };
    expect(rr.status).toBe('applied');
    expect(rr.order.every((id) => id.startsWith('tutorial-job-'))).toBe(true);
    for (const x of rr.reranked) expect(x.reason).toMatch(/demo/i);
  });

  it('a saved demo search runs, makes a notification, and read / read-all count down', async () => {
    sandbox.start();
    // T3: one store with Settings → Saved searches, which starts with its two demo searches.
    expect((await api.savedSearches.list()).items.map((x) => String(x.id))).toEqual(['tutorial-saved-1', 'tutorial-saved-2']);
    expect((await api.notifications.list()).unread).toBe(0);
    const s = await api.savedSearches.create({ q: 'Demo designer', location: null, remote_only: false, interval_hours: 24, min_score: 60 });
    expect(String(s.id)).toMatch(/^tutorial-/);
    expect((await api.savedSearches.list()).items.map((x) => String(x.id))[0]).toBe(String(s.id));
    const run = await api.savedSearches.run(String(s.id));
    expect(run.run.status).toBe('ok');
    expect(run.run.new_count).toBeGreaterThan(0);
    const n = await api.notifications.list();
    expect(n.unread).toBe(1);
    const results = (await api.savedSearches.runResults(String(run.run.id))) as { results: Array<{ id: string; tutorial: boolean }>; new: string[] };
    expect(results.results.every((l) => l.tutorial)).toBe(true);
    expect(results.new.length).toBe(run.run.new_count);
    expect((await api.notifications.read(String(n.items[0]!.id))).unread).toBe(0);
  });

  it('the bell tutorial seeds two demo notifications; read-all reads them', async () => {
    sandbox.start();
    jobsDemo.seedNotifications();
    jobsDemo.seedNotifications();
    const n = await api.notifications.list();
    expect(n.items).toHaveLength(2);
    expect(n.unread).toBe(2);
    expect((await api.notifications.readAll()).unread).toBe(0);
    expect((await api.notifications.list()).items.every((x) => x.read)).toBe(true);
  });

  it('the Pipeline tutorial seeds demo applications; a move is answered without the server', async () => {
    sandbox.start();
    // T3: one demo application store. It starts with the two Resumes demo missions (T2b) ...
    expect((await api.applications.list()).map((a) => a.id)).toEqual(['tutorial-app-1', 'tutorial-app-2']);
    jobsDemo.seedApplications();
    jobsDemo.seedApplications();
    // ... and the Pipeline tutorial adds its cards in the other columns, once (the setup is idempotent).
    const apps = await api.applications.list();
    expect(apps.map((a) => a.id).sort()).toEqual(['tutorial-app-1', 'tutorial-app-2', 'tutorial-app-3', 'tutorial-app-4']);
    expect(apps.find((a) => a.id === 'tutorial-app-3')?.status).toBe('applied');
    expect(apps.find((a) => a.id === 'tutorial-app-4')?.status).toBe('interview');
    for (const a of apps) expect((a as unknown as { tutorial: boolean }).tutorial).toBe(true);
    const first = apps.find((a) => a.status === 'generated')!;
    const moved = await api.applications.update(first.id, { status: 'applied' });
    expect(moved.status).toBe('applied');
    expect((await api.applications.list()).find((a) => a.id === first.id)?.status).toBe('applied');
    sandbox.stop();
    sandbox.start();
    expect((await api.applications.list()).map((a) => a.id)).toEqual(['tutorial-app-1', 'tutorial-app-2']);
  });

  it('demo "Also search on" links are marked as tutorial links on example domains', async () => {
    sandbox.start();
    const r = (await api.jobs.search({ q: 'x' })) as unknown as { also: Array<{ url: string; tutorial: boolean; access: string }> };
    expect(r.also.length).toBeGreaterThanOrEqual(2);
    expect(r.also.some((l) => l.access === 'search')).toBe(true);
    expect(r.also.some((l) => l.access !== 'search')).toBe(true);
    for (const l of r.also) {
      expect(l.tutorial).toBe(true);
      expect(new URL(l.url).hostname).toMatch(/(^|\.)example\.(com|test)$/);
    }
  });
});
