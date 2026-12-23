// Round 12, merge step (cross-owner items 5 and 6): a demo request that was still loading when
// the tutorial sandbox stopped now rejects as aborted (G9, a8-1). A cancel is not a failure, so no
// stage may turn it into a "Couldn't load…" error.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { outreachStore } from '../src/lib/outreach-store';
import '../src/stages/settings/tab-profile';
import '../src/stages/settings/tab-sources';
import '../src/stages/inbox/hud-stage-inbox';
import '../src/stages/letters/hud-stage-letters';
import '../src/stages/resumes/hud-stage-resumes';
import '../src/stages/jobs/hud-stage-jobs';

type Any = Record<string, unknown> & { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Every request is cancelled, as when the sandbox stops under a demo answer. */
function abortEverything() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new DOMException('The tutorial ended', 'AbortError');
    }),
  );
}

const el = (tag: string) => document.createElement(tag) as unknown as Any;

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  abortEverything();
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('an aborted load is not a load error', () => {
  it('Settings → Profile', async () => {
    const p = el('hud-settings-profile');
    await p.load();
    expect(p.loadError).toBe('');
  });

  it('Settings → Sources', async () => {
    const s = el('hud-settings-sources');
    await s.load();
    expect(s.loadError).toBe('');
  });

  it('the outreach store (Outreach and Inbox)', async () => {
    outreachStore.reset();
    await outreachStore.refresh();
    expect(outreachStore.state.get().error).toBeNull();
  });

  it('Inbox sentiment', async () => {
    const i = el('hud-stage-inbox');
    await i.loadSentiment();
    expect(i.sentimentError).toBe('');
  });

  it('Letters', async () => {
    const l = el('hud-stage-letters');
    await l.load();
    expect(l.loadError).toBeNull();
  });

  it('Resumes', async () => {
    const r = el('hud-stage-resumes');
    await r.refresh();
    expect(r.loadError).toBe('');
  });

  it('Jobs: Saved list and a saved run', async () => {
    const j = el('hud-stage-jobs');
    await j.loadShortlist();
    expect(j.shortlistError).toBe('');
    await j.showSavedRun('run-1');
    expect(String(j.status ?? '')).not.toMatch(/Couldn't load/);
  });
});
