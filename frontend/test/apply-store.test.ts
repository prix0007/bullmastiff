// add-auto-apply B1 (design D23, D27): the auto-apply store. It recovers the session after a reload,
// follows the event stream (refetching the snapshot on the events that change what the card shows),
// falls back to polling after two stream errors, and never opens an EventSource in a tutorial.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApplySnapshot } from '../src/api';
import { applySession, applyStore, POLL_MS } from '../src/lib/apply-store';
import { sandbox } from '../src/tutorials/sandbox';
import { applyContract } from './apply-contract';
import { fakeFetch, until } from './fake-fetch';

class FakeES {
  static all: FakeES[] = [];
  url: string;
  closed = false;
  private listeners = new Map<string, Array<(e: MessageEvent | Event) => void>>();
  onerror: ((e: Event) => void) | null = null;
  constructor(url: string) {
    this.url = url;
    FakeES.all.push(this);
  }
  addEventListener(type: string, fn: (e: MessageEvent | Event) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  removeEventListener(): void {}
  close(): void {
    this.closed = true;
  }
  /** The server sends `event: apply` with JSON data. */
  emit(data: Record<string, unknown>): void {
    for (const fn of this.listeners.get('apply') ?? []) fn(new MessageEvent('apply', { data: JSON.stringify(data) }));
  }
  fail(): void {
    const e = new Event('error');
    this.onerror?.(e);
    for (const fn of this.listeners.get('error') ?? []) fn(e);
  }
}

const review = () => applyContract<ApplySnapshot>('session-review.json');
const needsInput = () => applyContract<ApplySnapshot>('session-needs-input.json');
const ev = (s: ApplySnapshot, type: string, extra: Record<string, unknown> = {}) => ({ seq: s.event_seq + 1, session_id: s.session_id, type, state: s.state, step: s.step, progress: s.progress, review_rev: s.review_rev, at_ms: Date.now(), ...extra });

beforeEach(() => {
  FakeES.all = [];
  vi.stubGlobal('EventSource', FakeES);
  applyStore.reset();
  sandbox.delayMs = 0;
});

afterEach(() => {
  sandbox.stop();
  applyStore.reset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('apply-store (D23, D27)', () => {
  it('recovers the live session after a reload (GET /api/apply/current) and follows its event stream', async () => {
    const s = needsInput();
    const f = fakeFetch({ 'GET /api/apply/current': () => ({ session: s }) });
    await applyStore.init();
    expect(applySession.get()?.session_id).toBe(s.session_id);
    expect(f.calls.map((c) => c.path)).toEqual(['/api/apply/current']);
    expect(FakeES.all).toHaveLength(1);
    expect(FakeES.all[0]!.url).toBe(`/api/apply/sessions/${s.session_id}/events`);
    // Once only.
    await applyStore.init();
    expect(f.calls).toHaveLength(1);
  });

  it('nothing running: no stream', async () => {
    fakeFetch({ 'GET /api/apply/current': () => ({ session: null }) });
    await applyStore.init();
    expect(applySession.get()).toBeNull();
    expect(FakeES.all).toHaveLength(0);
  });

  it('refetches the snapshot on review, handoff, site_errors, done and snapshot events; state and progress only patch it', async () => {
    const s = needsInput();
    const fresh = review();
    const f = fakeFetch({ [`GET /api/apply/sessions/${s.session_id}`]: () => fresh });
    applyStore.track(s);
    const es = FakeES.all[0]!;
    es.emit(ev(s, 'progress', { step: 'Filling 9 fields', progress: { done: 3, total: 9 } }));
    expect(applySession.get()?.step).toBe('Filling 9 fields');
    expect(applySession.get()?.progress).toEqual({ done: 3, total: 9 });
    expect(f.calls).toHaveLength(0);
    es.emit(ev(s, 'review', { seq: s.event_seq + 2 }));
    expect(applyStore.stale()).toBe(true);
    await until(() => expect(applySession.get()?.state).toBe('review'));
    expect(f.calls.map((c) => c.path)).toEqual([`/api/apply/sessions/${s.session_id}`]);
    expect(applyStore.stale()).toBe(false);
    // An old event (replayed) changes nothing.
    es.emit(ev(s, 'review', { seq: 1 }));
    await applyStore.settled();
    expect(f.calls).toHaveLength(1);
  });

  it('after two stream errors in a row, closes the stream and polls the session every second', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
    const s = needsInput();
    const f = fakeFetch({ [`GET /api/apply/sessions/${s.session_id}`]: () => s });
    applyStore.track(s);
    const es = FakeES.all[0]!;
    es.fail();
    expect(es.closed).toBe(false);
    es.fail();
    expect(es.closed).toBe(true);
    expect(POLL_MS).toBe(1000);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(f.calls.length).toBeGreaterThanOrEqual(2);
    expect(FakeES.all).toHaveLength(1);
  });

  it('a done event ends the stream and tells the stage (to reload the missions doc)', async () => {
    const s = review();
    const done = applyContract<ApplySnapshot>('session-submitted.json');
    fakeFetch({ [`GET /api/apply/sessions/${s.session_id}`]: () => done });
    const finished = vi.fn();
    const off = applyStore.onFinished(finished);
    applyStore.track(s);
    FakeES.all[0]!.emit(ev(s, 'done', { state: 'submitted' }));
    await until(() => expect(applySession.get()?.state).toBe('submitted'));
    expect(FakeES.all[0]!.closed).toBe(true);
    expect(finished).toHaveBeenCalledOnce();
    off();
  });

  it('requestOpen bumps a counter the Resumes stage follows (the Activity row opens the card)', () => {
    const before = applyStore.openRequest.get();
    applyStore.requestOpen();
    expect(applyStore.openRequest.get()).toBe(before + 1);
  });

  it('in the tutorial sandbox: no EventSource, the demo session is polled, and the real one comes back after', async () => {
    const real = needsInput();
    fakeFetch({});
    applyStore.track(real);
    expect(FakeES.all).toHaveLength(1);
    sandbox.start();
    expect(FakeES.all[0]!.closed).toBe(true);
    expect(applySession.get(), 'the real session is kept aside').toBeNull();
    const demo = { ...review(), session_id: 'ap-1765000000001-00d3e0', app_id: 'tutorial-app' } as ApplySnapshot;
    applyStore.track(demo);
    expect(applySession.get()?.session_id).toBe(demo.session_id);
    expect(FakeES.all, 'never an EventSource in a tutorial').toHaveLength(1);
    sandbox.stop();
    expect(applySession.get()?.session_id).toBe(real.session_id);
    expect(FakeES.all, 'the real stream again').toHaveLength(2);
  });
});
