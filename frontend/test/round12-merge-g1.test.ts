// Round 12, merge step: G1's leftover cross-owner items.
// (a) A step's control is brought into view inside its own scroller; the window never scrolls
//     (at 1024 a window scroll of 24 px hid the top bar, jobs-search step 3).
// (c) "Tutorial finished…" stays the last live text: the area nudge's tip, which appears within
//     600 ms of the finish (the sandbox turns off), is not said over it (a3-5).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import '../src/tutorials/hud-learn-this';
import type { HudTutorialNudge } from '../src/tutorials/hud-learn-this';
import { progressStore } from '../src/tutorials/progress';
import { sandbox } from '../src/tutorials/sandbox';
import { announce, HOLD_MS, resetAnnouncements } from '../src/lib/announce';
import { account } from '../src/lib/account';
import { scrollIntoScroller } from '../src/tutorials/scroll';
import { ensureSrStatus, settle, shadow, srStatus } from './helpers';

const src = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');
const FINISHED = 'Tutorial finished. For real, open Jobs and search.';

beforeEach(() => {
  ensureSrStatus();
  resetAnnouncements();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url === '/api/tutorials/progress' && init.method !== 'PUT') return new Response(JSON.stringify({ v: 1, progress: {}, nudges: [] }), { status: 200 });
      return new Response('{"ok":true}', { status: 200 });
    }),
  );
  progressStore.reset();
});

afterEach(() => {
  vi.useRealTimers();
  sandbox.stop();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  resetAnnouncements();
});

describe('(c) the finished line stays the last live text', () => {
  it('an optional chrome tip after a finish is not said, even once the sandbox is off', () => {
    vi.useFakeTimers();
    sandbox.start();
    announce(FINISHED, { from: 'tutorial', final: true });
    sandbox.stop();
    vi.advanceTimersByTime(600);
    announce('Tip: a hands-on Jobs tutorial is available. Learn this starts it.', { from: 'chrome', optional: true });
    vi.advanceTimersByTime(HOLD_MS * 2);
    expect(srStatus()).toBe(FINISHED);
  });

  it('a non-optional message is still said, and an optional one is said when no finish is the last word', () => {
    vi.useFakeTimers();
    announce(FINISHED, { from: 'tutorial', final: true });
    vi.advanceTimersByTime(HOLD_MS + 10);
    announce('Jobs', { from: 'chrome' });
    vi.advanceTimersByTime(100);
    expect(srStatus()).toBe('Jobs');
    announce('Tip: something', { from: 'chrome', optional: true });
    vi.advanceTimersByTime(100);
    expect(srStatus()).toBe('Tip: something');
  });

  it('the area nudge does not speak over a finished tutorial', async () => {
    account.set({ name: 'Test User', email: 'test.user@example.com', tour_done: true });
    await progressStore.load();
    // As at a real finish: the finished line, then the sandbox turns off, and the nudge appears.
    sandbox.start();
    announce(FINISHED, { from: 'tutorial', final: true });
    sandbox.stop();
    await new Promise((r) => setTimeout(r, 300));
    const el = document.createElement('hud-tutorial-nudge') as HudTutorialNudge;
    el.area = 'jobs';
    document.body.append(el);
    await settle(el);
    expect(shadow(el).querySelector('[data-testid="tutorial-nudge"]')).not.toBeNull();
    await new Promise((r) => setTimeout(r, HOLD_MS + 100));
    expect(srStatus()).toBe(FINISHED);
  });
});

describe('(a) a step control scrolls into view inside its scroller, never the window', () => {
  it('scrolls the nearest scrolling ancestor (through a shadow root) and leaves the window alone', () => {
    const scroller = document.createElement('div');
    scroller.style.overflowY = 'auto';
    Object.defineProperty(scroller, 'scrollHeight', { value: 2000 });
    Object.defineProperty(scroller, 'clientHeight', { value: 500 });
    scroller.getBoundingClientRect = () => ({ top: 100, bottom: 600, left: 0, right: 800, height: 500, width: 800, x: 0, y: 100, toJSON: () => ({}) });
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    const target = document.createElement('button');
    root.append(target);
    scroller.append(host);
    document.body.append(scroller);
    target.getBoundingClientRect = () => ({ top: 900, bottom: 940, left: 10, right: 110, height: 40, width: 100, x: 10, y: 900, toJSON: () => ({}) });
    const sBy = vi.fn();
    scroller.scrollBy = sBy as unknown as typeof scroller.scrollBy;
    const wBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => undefined);
    const wTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const siv = vi.fn();
    target.scrollIntoView = siv;
    scrollIntoScroller(target, 'auto');
    // Centred: the control's middle (920) to the scroller's middle (350).
    expect(sBy).toHaveBeenCalledWith({ top: 570, behavior: 'auto' });
    expect(siv).not.toHaveBeenCalled();
    expect(wBy).not.toHaveBeenCalled();
    expect(wTo).not.toHaveBeenCalled();
  });

  it('nested scrollers: every scrolling ancestor below the page moves (the stage pane too), still never the window', () => {
    const rect = (top: number, h: number) => () => ({ top, bottom: top + h, left: 0, right: 800, height: h, width: 800, x: 0, y: top, toJSON: () => ({}) });
    const outer = document.createElement('main');
    outer.style.overflowY = 'auto';
    Object.defineProperty(outer, 'scrollHeight', { value: 3000 });
    Object.defineProperty(outer, 'clientHeight', { value: 700 });
    outer.getBoundingClientRect = rect(48, 700);
    const inner = document.createElement('div');
    inner.style.overflowY = 'auto';
    Object.defineProperty(inner, 'scrollHeight', { value: 1000 });
    Object.defineProperty(inner, 'clientHeight', { value: 400 });
    let innerTop = 600;
    inner.getBoundingClientRect = () => rect(innerTop, 400)();
    const target = document.createElement('button');
    let targetTop = 900;
    target.getBoundingClientRect = () => rect(targetTop, 40)();
    inner.append(target);
    outer.append(inner);
    document.body.append(outer);
    // Each scroll moves what it holds (instant, as with 'auto').
    inner.scrollBy = ((o: ScrollToOptions) => { targetTop -= o.top ?? 0; }) as typeof inner.scrollBy;
    const oBy = vi.fn((o: ScrollToOptions) => { innerTop -= o.top ?? 0; targetTop -= o.top ?? 0; });
    outer.scrollBy = oBy as unknown as typeof outer.scrollBy;
    const wBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => undefined);
    scrollIntoScroller(target, 'auto');
    expect(oBy).toHaveBeenCalled();
    expect(wBy).not.toHaveBeenCalled();
    // The control ends in the middle of the stage pane.
    expect(Math.round(targetTop + 20)).toBe(48 + 350);
  });

  it('the coach mark never calls scrollIntoView (it would scroll the window too)', () => {
    expect(src('../src/tutorials/hud-coachmark.ts')).not.toMatch(/\.scrollIntoView\(/);
  });
});

describe('(b) the finished card slides along an edge when no corner is clear', () => {
  it('jobs-portals at 1024: between the Settings tab strip and the portal group, clear of both', async () => {
    const { placeFinished, intersects } = await import('../src/tutorials/placement');
    const vp = { w: 1024, h: 768 };
    const card = { w: 360, h: 207 };
    const tabs = { left: 202, top: 172, right: 991, bottom: 225 };
    const group = { left: 219, top: 434, right: 974, bottom: 1775 };
    const p = placeFinished(null, card, vp, [tabs, group]);
    const r = { left: p.x, top: p.y, right: p.x + card.w, bottom: p.y + card.h };
    expect(intersects(r, tabs)).toBe(false);
    expect(intersects(r, group)).toBe(false);
    expect(p.scroll).toBe(0);
  });

  it('still prefers a clear corner, and takes the least covered corner when nothing fits', async () => {
    const { placeFinished } = await import('../src/tutorials/placement');
    const vp = { w: 1024, h: 768 };
    const card = { w: 360, h: 207 };
    // Polish G9 (p8-6): the inset is EDGE = 16.
    expect(placeFinished(null, card, vp, [])).toEqual({ x: 16, y: 768 - 207 - 16, side: 'corner', scroll: 0 });
    const all = { left: 0, top: 0, right: 1024, bottom: 768 };
    expect(placeFinished(null, card, vp, [all]).side).toBe('corner');
  });
});

describe('the sticky sandbox banner never sits on a sticky stage bar (Preferences Save, G7 x prefs)', () => {
  it('the banner height is published on #main as --tut-sticky-top, and cleared without a banner', async () => {
    const { syncStickyTop } = await import('../src/shell/sticky-offset');
    const main = document.createElement('main');
    const banner = document.createElement('div');
    Object.defineProperty(banner, 'offsetHeight', { value: 42 });
    syncStickyTop(main, banner);
    expect(main.style.getPropertyValue('--tut-sticky-top')).toBe('42px');
    syncStickyTop(main, null);
    expect(main.style.getPropertyValue('--tut-sticky-top')).toBe('');
  });

  it('the Preferences bar sticks below the banner', () => {
    expect(src('../src/stages/settings/settings-styles.ts')).toMatch(/\.prefs-bar\s*\{[^}]*top:\s*var\(--tut-sticky-top,\s*0(px)?\)/);
  });
});
