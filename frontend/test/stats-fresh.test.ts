// The counts never go back to an older answer (the polish-g3 "stat count" flake in e2e). Two races:
// - the topbar (hud-stats): a slow /api/stats answer that arrives after a newer one replaced it;
// - the Resumes stage: a status change asked for a refresh while one was in flight, got that earlier
//   refresh's (pre-change) numbers, and handed them to the topbar.
import { afterEach, describe, expect, it } from 'vitest';
import '../src/shell/hud-stats';
import '../src/stages/resumes/hud-stage-resumes';
import { HUD_EVENTS } from '../src/lib/events';
import { fakeFetch, until } from './fake-fetch';

type El = HTMLElement & { updateComplete: Promise<boolean> };
const stats = (interview: number) => ({ total: 1, by_status: { interview }, avg_match: 80, downloads: 0, top_gaps: [] });

/** A gate a fake route waits on, opened by the test. */
function gate() {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('the topbar stats keep the newest answer', () => {
  it('an older /api/stats answer arriving last does not replace a newer one', async () => {
    const first = gate();
    let n = 0;
    fakeFetch({
      'GET /api/stats': async () => {
        n++;
        if (n === 1) {
          await first.p; // the first load is slow and answers with the old count
          return stats(0);
        }
        return stats(1);
      },
    });
    const el = document.createElement('hud-stats') as El;
    document.body.append(el);
    await until(() => expect(n).toBe(1));
    window.dispatchEvent(new CustomEvent(HUD_EVENTS.refresh)); // a status changed: load again
    await until(() => expect(el.querySelector('[data-testid="stat-interview"]')?.textContent).toBe('1'));
    first.open();
    await new Promise((r) => setTimeout(r, 20));
    await el.updateComplete;
    expect(el.querySelector('[data-testid="stat-interview"]')?.textContent).toBe('1');
  });

  it('numbers handed over by a stage count as the newest answer', async () => {
    const first = gate();
    fakeFetch({
      'GET /api/stats': async () => {
        await first.p;
        return stats(0);
      },
    });
    const el = document.createElement('hud-stats') as El;
    document.body.append(el);
    window.dispatchEvent(new CustomEvent(HUD_EVENTS.stats, { detail: { stats: stats(2) } }));
    await until(() => expect(el.querySelector('[data-testid="stat-interview"]')?.textContent).toBe('2'));
    first.open();
    await new Promise((r) => setTimeout(r, 20));
    await el.updateComplete;
    expect(el.querySelector('[data-testid="stat-interview"]')?.textContent).toBe('2');
  });
});

describe('the Resumes stage refresh', () => {
  it('a refresh asked while one is in flight reads again after it (never answers with older data)', async () => {
    const first = gate();
    let interview = 0;
    let lists = 0;
    fakeFetch({
      'GET /api/applications': async () => {
        lists++;
        if (lists === 1) await first.p;
        return [];
      },
      'GET /api/stats': () => stats(interview),
    });
    const el = document.createElement('hud-stage-resumes') as unknown as El & { refresh(): Promise<void>; stats: { by_status: Record<string, number> } | null };
    const handed: number[] = [];
    window.addEventListener(HUD_EVENTS.stats, (e) => handed.push((e as CustomEvent).detail.stats.by_status.interview));
    document.body.append(el);
    await until(() => expect(lists).toBe(1)); // the first refresh is in flight (its stats read 0)
    interview = 1; // a status change lands, then asks for a refresh
    const after = el.refresh();
    first.open();
    await after;
    expect(el.stats?.by_status.interview).toBe(1);
    expect(handed.at(-1)).toBe(1);
  });
});
