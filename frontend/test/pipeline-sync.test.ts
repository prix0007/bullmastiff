// pipeline-gmail-sync-status: the Pipeline's Gmail sync line (model and element).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TrackingSettings } from '../src/lib/tracking-api';
import { inCompact, relAge, syncLine } from '../src/stages/pipeline/pipeline-model';
import { HUD_EVENTS } from '../src/lib/events';
import { toasts } from '../src/lib/toast';
import '../src/stages/pipeline/hud-pipeline-sync';
import { deep, fakeFetch, until } from './fake-fetch';
import { ensureSrStatus, srStatus } from './helpers';

const NOW = Date.UTC(2026, 11, 10, 9, 30);
const MIN = 60_000;

const settings = (over: Partial<TrackingSettings> = {}): TrackingSettings => ({
  enabled: true,
  chosen: null,
  interval_min: 15,
  gmail_connected: true,
  last_check_ms: NOW - 4 * MIN,
  last_moved: 0,
  last_error: null,
  next_check_ms: NOW + 11 * MIN,
  running: false,
  ai_match_threshold: 0.8,
  ...over,
});

describe('sync line model', () => {
  it('words times compactly', () => {
    expect(relAge(NOW - 20_000, NOW)).toBe('just now');
    expect(relAge(NOW - 4 * MIN, NOW)).toBe('4m ago');
    expect(relAge(NOW - 125 * MIN, NOW)).toBe('2h ago');
    expect(relAge(NOW - 3 * 24 * 60 * MIN, NOW)).toBe('3d ago');
    expect(relAge(NOW + MIN, NOW)).toBe('just now');
    expect(inCompact(NOW + 11 * MIN, NOW)).toBe('~11m');
    expect(inCompact(NOW + 10_000, NOW)).toBe('<1m');
    expect(inCompact(NOW - MIN, NOW)).toBe('<1m');
    expect(inCompact(0, NOW)).toBe('<1m');
    expect(inCompact(NOW + 130 * MIN, NOW)).toBe('~2h');
  });

  it('says when Gmail was synced and when the next check is due', () => {
    const l = syncLine(settings(), NOW);
    expect(l.kind).toBe('ok');
    expect(l.text).toBe('Gmail synced 4m ago');
    expect(l.next).toBe('next in ~11m');
    expect(l.at).toBe(NOW - 4 * MIN);
    expect(l.rel).toBe('4m ago');
    expect(l.full).toMatch(/^Last checked .*2026/);
  });

  it('covers every state', () => {
    expect(syncLine(null, NOW).kind).toBe('hidden');
    expect(syncLine(settings({ gmail_connected: false, enabled: false }), NOW).kind).toBe('hidden');
    const never = syncLine(settings({ last_check_ms: null, next_check_ms: 0 }), NOW);
    expect([never.kind, never.text, never.next, never.at]).toEqual(['never', 'Gmail not checked yet', 'next in <1m', null]);
    const off = syncLine(settings({ enabled: false, chosen: false, next_check_ms: null }), NOW);
    expect([off.kind, off.text, off.next]).toEqual(['off', 'Gmail tracking off', '']);
    const err = syncLine(settings({ last_error: 'Gmail rejected the app password' }), NOW);
    expect([err.kind, err.text, err.error]).toEqual(['error', 'Gmail check failed 4m ago', 'Gmail rejected the app password']);
    expect(syncLine(settings({ running: true }), NOW).text).toBe('Checking Gmail…');
    expect(syncLine(settings({ running: true }), NOW).kind).toBe('checking');
  });
});

type El = HTMLElement & { updateComplete: Promise<boolean> };

async function mount(): Promise<El> {
  const el = document.createElement('hud-pipeline-sync') as El;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

const q = (el: Element, id: string) => deep(el.shadowRoot!, `[data-testid="${id}"]`);

describe('hud-pipeline-sync', () => {
  beforeEach(() => ensureSrStatus());
  afterEach(() => {
    document.body.querySelectorAll('hud-pipeline-sync').forEach((e) => e.remove());
    toasts.clear?.();
  });

  it('shows the last sync, the next check and Check now', async () => {
    fakeFetch({ 'GET /api/tracking': () => ({ settings: settings({ last_check_ms: Date.now() - 4 * MIN, next_check_ms: Date.now() + 11 * MIN }), items: [], unread: 0 }) });
    const el = await mount();
    await until(() => expect(q(el, 'gmail-sync')).not.toBeNull());
    expect(q(el, 'gmail-sync-text')!.textContent).toContain('Gmail synced 4m ago');
    expect(q(el, 'gmail-sync-next')!.textContent).toContain('next in ~11m');
    expect(q(el, 'gmail-sync-time')!.getAttribute('datetime')).toMatch(/^2\d{3}-/);
    expect(q(el, 'gmail-sync-check')!.tagName).toBe('BUTTON');
  });

  it('is hidden without Gmail and on a server without tracking', async () => {
    fakeFetch({ 'GET /api/tracking': () => ({ settings: settings({ gmail_connected: false, enabled: false }), items: [], unread: 0 }) });
    const el = await mount();
    await new Promise((r) => setTimeout(r, 20));
    expect(q(el, 'gmail-sync')).toBeNull();
    el.remove();
    fakeFetch({});
    const gone = await mount();
    await new Promise((r) => setTimeout(r, 20));
    expect(q(gone, 'gmail-sync')).toBeNull();
  });

  it('off links to Settings → Connections', async () => {
    fakeFetch({ 'GET /api/tracking': () => ({ settings: settings({ enabled: false, chosen: false, next_check_ms: null }), items: [], unread: 0 }) });
    const el = await mount();
    await until(() => expect(q(el, 'gmail-sync-settings')).not.toBeNull());
    expect(q(el, 'gmail-sync-text')!.textContent).toContain('Gmail tracking off');
    expect(q(el, 'gmail-sync-settings')!.getAttribute('href')).toBe('#settings-connections-gmail');
    expect(q(el, 'gmail-sync-next')).toBeNull();
  });

  it('a failed check shows a warning and the error in an info tip', async () => {
    fakeFetch({ 'GET /api/tracking': () => ({ settings: settings({ last_error: 'Gmail rejected the app password' }), items: [], unread: 0 }) });
    const el = await mount();
    await until(() => expect(q(el, 'gmail-sync-error')).not.toBeNull());
    expect(q(el, 'gmail-sync-error')!.getAttribute('text')).toContain('Gmail rejected the app password');
    expect(deep(el.shadowRoot!, 'sl-icon[name="exclamation-triangle"]')).not.toBeNull();
  });

  it('Check now is busy, announces the result and tells the board to reload', async () => {
    let checked = false;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    fakeFetch({
      'GET /api/tracking': () => ({ settings: settings({ last_check_ms: checked ? Date.now() : Date.now() - 20 * MIN }), items: [], unread: 0 }),
      'POST /api/tracking/check': async () => {
        await gate;
        checked = true;
        return { read: 2, moved: 1, needs_you: 1, skipped: 0, no_change: 0, waiting: 0 };
      },
    });
    let reloaded = 0;
    const onApps = () => reloaded++;
    window.addEventListener(HUD_EVENTS.appsChanged, onApps);
    const el = await mount();
    await until(() => expect(q(el, 'gmail-sync-check')).not.toBeNull());
    const btn = q(el, 'gmail-sync-check') as HTMLButtonElement;
    btn.click();
    await el.updateComplete;
    expect(btn.getAttribute('aria-busy')).toBe('true');
    expect(btn.textContent).toContain('Checking…');
    release();
    await until(() => expect(srStatus()).toContain('Gmail: 1 mission moved · 1 needs you'));
    await until(() => expect(q(el, 'gmail-sync-text')!.textContent).toContain('Gmail synced just now'));
    expect(reloaded).toBeGreaterThan(0);
    expect((q(el, 'gmail-sync-check') as HTMLButtonElement).getAttribute('aria-busy')).toBe('false');
    window.removeEventListener(HUD_EVENTS.appsChanged, onApps);
  });
});
