import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../src/components/hud-busy-button';
import type { HudBusyButton } from '../../src/components/hud-busy-button';
import { ApiError } from '../../src/api';
import { $, ensureSrStatus, mount, settle, shadow, srStatus } from '../helpers';

function deferred<T = unknown>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.useFakeTimers();
  ensureSrStatus();
});
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('hud-busy-button', () => {
  it('shows busy with aria-busy and acts once on a double click', async () => {
    const el = await mount<HudBusyButton>('<hud-busy-button label="Search"></hud-busy-button>');
    const d = deferred();
    const action = vi.fn(() => d.promise);
    el.action = action;
    const btn = $(el, 'button.main');
    btn.click();
    btn.click();
    await settle(el);
    expect(action).toHaveBeenCalledTimes(1);
    expect(btn.getAttribute('aria-busy')).toBe('true');
    expect(btn.getAttribute('aria-disabled')).toBe('true');
    d.resolve('ok');
    await settle(el);
    expect(btn.getAttribute('aria-busy')).toBe('false');
  });

  it('shows elapsed time after 1 s, not before', async () => {
    const el = await mount<HudBusyButton>('<hud-busy-button label="Build" busy-label="Building…"></hud-busy-button>');
    const d = deferred();
    el.action = () => d.promise;
    $(el, 'button.main').click();
    await settle(el);
    expect($(el, 'button.main').textContent).toContain('Building…');
    expect(shadow(el).querySelector('.elapsed')).toBeNull();
    await vi.advanceTimersByTimeAsync(1100);
    await settle(el);
    expect($(el, '.elapsed').textContent).toBe('1s');
    await vi.advanceTimersByTimeAsync(2000);
    await settle(el);
    expect($(el, '.elapsed').textContent).toBe('3s');
    d.resolve(null);
    await settle(el);
  });

  it('Cancel aborts the signal, fires hud-cancel and returns to idle with a note', async () => {
    const el = await mount<HudBusyButton>('<hud-busy-button label="Run now" cancellable></hud-busy-button>');
    let seen: AbortSignal | null = null;
    el.action = (signal) => {
      seen = signal;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new ApiError({ status: 0, kind: 'aborted', message: 'aborted' }))));
    };
    const onCancel = vi.fn();
    el.addEventListener('hud-cancel', onCancel);
    $(el, 'button.main').click();
    await settle(el);
    const cancel = $(el, 'button.cancel');
    expect(cancel.textContent?.trim()).toBe('Cancel');
    cancel.click();
    await settle(el);
    expect(seen!.aborted).toBe(true);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect($(el, 'button.main').getAttribute('aria-busy')).toBe('false');
    expect($(el, '.note').textContent).toContain('Cancelled');
    expect(shadow(el).querySelector('[role="alert"]')).toBeNull();
  });

  it('no Cancel unless cancellable', async () => {
    const el = await mount<HudBusyButton>('<hud-busy-button label="Save"></hud-busy-button>');
    el.action = () => new Promise(() => {});
    $(el, 'button.main').click();
    await settle(el);
    expect(shadow(el).querySelector('button.cancel')).toBeNull();
  });

  it('on failure shows an inline error (role=alert, read once) with Retry, and Retry repeats the action', async () => {
    const el = await mount<HudBusyButton>('<hud-busy-button label="Save"></hud-busy-button>');
    const action = vi.fn()
      .mockRejectedValueOnce(new ApiError({ status: 0, kind: 'network', message: "Couldn't reach the HUD server" }))
      .mockResolvedValueOnce({ ok: true });
    el.action = action;
    const done = vi.fn();
    el.addEventListener('hud-done', done);
    $(el, 'button.main').click();
    await settle(el);
    const alert = $(el, '[role="alert"]');
    expect(alert.textContent).toContain("Couldn't reach the HUD server");
    // Announced once, by the alert (not also through #sr-status).
    expect(srStatus()).not.toContain("Couldn't reach the HUD server");
    expect($(el, 'button.main').getAttribute('aria-busy')).toBe('false');
    $(el, 'button.retry').click();
    await settle(el);
    expect(action).toHaveBeenCalledTimes(2);
    expect(done).toHaveBeenCalledTimes(1);
    expect((done.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({ ok: true });
    expect(shadow(el).querySelector('[role="alert"]')).toBeNull();
  });

  it('Cancel by keyboard keeps focus on the main button, not <body> (WCAG 2.4.3)', async () => {
    const el = await mount<HudBusyButton>('<hud-busy-button label="Run now" cancellable></hud-busy-button>');
    el.action = (signal) =>
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(new ApiError({ status: 0, kind: 'aborted', message: 'aborted' }))));
    $(el, 'button.main').click();
    await settle(el);
    const cancel = $(el, 'button.cancel');
    cancel.focus();
    expect(shadow(el).activeElement).toBe(cancel);
    cancel.click();
    await settle(el);
    expect(shadow(el).querySelector('button.cancel')).toBeNull();
    expect(shadow(el).activeElement).toBe($(el, 'button.main'));
    expect(document.activeElement).toBe(el);
  });

  it('Retry by keyboard keeps focus on the main button when the error block is replaced', async () => {
    const el = await mount<HudBusyButton>('<hud-busy-button label="Save"></hud-busy-button>');
    const d = deferred();
    el.action = vi.fn()
      .mockRejectedValueOnce(new ApiError({ status: 0, kind: 'network', message: "Couldn't reach the HUD server" }))
      .mockImplementationOnce(() => d.promise);
    $(el, 'button.main').click();
    await settle(el);
    const retry = $(el, 'button.retry');
    retry.focus();
    expect(shadow(el).activeElement).toBe(retry);
    retry.click();
    await settle(el);
    expect(shadow(el).querySelector('button.retry')).toBeNull();
    expect(shadow(el).activeElement).toBe($(el, 'button.main'));
    expect(document.activeElement).toBe(el);
    d.resolve(null);
    await settle(el);
  });

  it('Cancel from code does not steal focus when focus is outside the host', async () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    const el = await mount<HudBusyButton>('<hud-busy-button label="Run now" cancellable></hud-busy-button>');
    el.action = (signal) =>
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(new ApiError({ status: 0, kind: 'aborted', message: 'aborted' }))));
    void el.run();
    await settle(el);
    outside.focus();
    el.cancel();
    await settle(el);
    expect(document.activeElement).toBe(outside);
  });

  it('the busy button keeps its accessible name stable (label in name)', async () => {
    const el = await mount<HudBusyButton>('<hud-busy-button label="Search"></hud-busy-button>');
    expect($(el, 'button.main').textContent?.trim()).toBe('Search');
  });
});
