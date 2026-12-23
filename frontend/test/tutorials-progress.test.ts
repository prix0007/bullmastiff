import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { progressStore, SAVE_DEBOUNCE_MS } from '../src/tutorials/progress';

type Call = { method: string; url: string; body: unknown };
let calls: Call[];
let failPuts = 0;
let stored: unknown;

beforeEach(() => {
  calls = [];
  failPuts = 0;
  stored = { v: 1, progress: { palette: { status: 'done', step: 4 }, 'jobs-search': { status: 'in_progress', step: 3 } }, nudges: ['inbox'] };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method: init.method ?? 'GET', url, body });
      if (init.method === 'PUT') {
        if (failPuts > 0) {
          failPuts--;
          return new Response(JSON.stringify({ error: 'disk full' }), { status: 500 });
        }
        stored = body;
        return new Response(JSON.stringify({ ok: true, ...(body as object) }), { status: 200 });
      }
      return new Response(JSON.stringify(stored), { status: 200 });
    }),
  );
  progressStore.reset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('tutorial progress', () => {
  it('loads the stored statuses; an unknown tutorial is new', async () => {
    await progressStore.load();
    expect(progressStore.statusOf('palette')).toBe('done');
    expect(progressStore.statusOf('jobs-search')).toBe('in_progress');
    expect(progressStore.statusOf('outreach')).toBe('new');
    expect(progressStore.entry('jobs-search')?.step).toBe(3);
    expect(progressStore.nudgeDismissed('inbox')).toBe(true);
    expect(progressStore.nudgeDismissed('jobs')).toBe(false);
  });

  it('a failed load leaves every status unknown with the error, and Retry loads again', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('{"error":"nope"}', { status: 500 }));
    await progressStore.load();
    expect(progressStore.state.get().loadError).toBe('nope');
    expect(progressStore.statusOf('palette')).toBe('unknown');
    await progressStore.load();
    expect(progressStore.state.get().loadError).toBeNull();
    expect(progressStore.statusOf('palette')).toBe('done');
  });

  it('writes are debounced: several step changes make one PUT with the latest document', async () => {
    vi.useFakeTimers();
    await progressStore.load();
    progressStore.set('jobs-search', { status: 'in_progress', step: 4 });
    progressStore.set('jobs-search', { status: 'in_progress', step: 5 });
    // Shown at once, saved later.
    expect(progressStore.entry('jobs-search')?.step).toBe(5);
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 10);
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts).toHaveLength(1);
    expect(puts[0]?.url).toBe('/api/tutorials/progress');
    expect(puts[0]?.body).toMatchObject({ v: 1, progress: { 'jobs-search': { status: 'in_progress', step: 5 }, palette: { status: 'done', step: 4 } }, nudges: ['inbox'] });
  });

  it('a dismissed nudge is saved at once, so a reload right after keeps it dismissed', async () => {
    await progressStore.load();
    progressStore.dismissNudge('jobs');
    await Promise.resolve();
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts).toHaveLength(1);
    expect(puts[0]?.body).toMatchObject({ nudges: ['inbox', 'jobs'] });
  });

  it('a failed save is retried once; failing twice shows "Progress not saved" until Retry saves the current step', async () => {
    vi.useFakeTimers();
    await progressStore.load();
    failPuts = 2;
    progressStore.set('jobs-search', { status: 'in_progress', step: 6 });
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 2_000);
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2);
    expect(progressStore.state.get().saveError).toBe('Progress not saved');
    await progressStore.retry();
    expect(progressStore.state.get().saveError).toBeNull();
    expect(stored).toMatchObject({ progress: { 'jobs-search': { step: 6 } } });
  });

  it('a reset removes one tutorial (Start again)', async () => {
    vi.useFakeTimers();
    await progressStore.load();
    progressStore.set('palette', null);
    expect(progressStore.statusOf('palette')).toBe('new');
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS + 10);
    expect((stored as { progress: Record<string, unknown> }).progress.palette).toBeUndefined();
  });
});
