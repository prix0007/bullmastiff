// p4 T2a review fixes: the watchlist draft survives a tab switch; the runs poll recovers after a
// failed request instead of showing "offline" until Activity is opened.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type Run } from '../src/api';
import { runs } from '../src/lib/runs';
import { HUD_EVENTS } from '../src/lib/events';
import '../src/stages/settings/tab-sources';
import type { HudSettingsSources } from '../src/stages/settings/tab-sources';

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('Settings > Job sources: watchlist draft', () => {
  it('keeps unsaved watchlist text when the tab is left and reopened', async () => {
    vi.spyOn(api.portals, 'list').mockResolvedValue({ categories: [], enabled_count: 0, portals: [] });
    vi.spyOn(api.jobs, 'watchlist').mockResolvedValue({ text: 'greenhouse:stripe', boards: [{}], invalid: [] });
    const el = document.createElement('hud-settings-sources') as HudSettingsSources;
    document.body.append(el);
    el.active = true;
    await el.updateComplete;
    await flush();
    await el.updateComplete;
    const ta = el.querySelector<HTMLTextAreaElement>('#jobs-watchlist')!;
    expect(ta.value).toBe('greenhouse:stripe');

    ta.value = 'greenhouse:stripe\nlever:netflix';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    el.active = false;
    await el.updateComplete;
    el.active = true;
    await el.updateComplete;
    await flush();
    await el.updateComplete;
    expect(ta.value).toBe('greenhouse:stripe\nlever:netflix');
    el.remove();
  });
});

const run = (status: Run['status']): Run => ({
  id: 'r-review',
  job: 'Acme Frontend',
  status,
  log: [],
  app_id: null,
  error: status === 'failed' ? 'boom' : null,
  started_ms: 1,
  running_ms: 2,
  finished_ms: status === 'running' ? null : 3,
  position: null,
});

describe('runs store: recovery after a failed poll', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('retries on its own after a failed request, comes back online and reports a build that finished meanwhile', async () => {
    const list = vi
      .spyOn(api.runs, 'list')
      .mockResolvedValueOnce([run('running')])
      .mockRejectedValueOnce(new Error('connection refused'))
      .mockResolvedValue([run('done')]);
    const finished: Run[] = [];
    const onFinished = (e: Event) => finished.push((e as CustomEvent<{ run: Run }>).detail.run);
    window.addEventListener(HUD_EVENTS.runFinished, onFinished);

    const p = runs.poll();
    await flush();
    expect(list).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(700);
    await p;
    expect(list).toHaveBeenCalledTimes(2);
    expect(runs.online.get()).toBe(false);

    await vi.advanceTimersByTimeAsync(31_000);
    expect(list.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(runs.online.get()).toBe(true);
    expect(finished.map((r) => r.status)).toEqual(['done']);
    window.removeEventListener(HUD_EVENTS.runFinished, onFinished);
  });
});
