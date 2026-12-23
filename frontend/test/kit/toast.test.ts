import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../src/components/hud-toast-stack';
import type { HudToastStack } from '../../src/components/hud-toast-stack';
import { toasts, TOAST_TIMEOUTS } from '../../src/lib/toast';
import { mount, settle, shadow } from '../helpers';

beforeEach(() => { vi.useFakeTimers(); toasts.clear(); });
afterEach(() => { vi.useRealTimers(); toasts.clear(); document.body.innerHTML = ''; });

describe('toasts', () => {
  it('every toast times out, including errors and toasts with an action', async () => {
    toasts.show({ message: 'Saved' });
    toasts.show({ message: 'Failed', variant: 'error' });
    toasts.show({ message: 'Removed', action: { label: 'Undo', run: () => {} } });
    expect(toasts.list()).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(TOAST_TIMEOUTS.info + 10);
    expect(toasts.list().map((t) => t.message)).toEqual(['Failed', 'Removed']);
    await vi.advanceTimersByTimeAsync(TOAST_TIMEOUTS.action);
    expect(toasts.list()).toHaveLength(0);
    expect(TOAST_TIMEOUTS.action).toBe(20_000);
  });

  it('a keyed toast replaces the earlier one with the same key', () => {
    toasts.show({ message: 'Searching 1', key: 'search' });
    toasts.show({ message: 'Other' });
    toasts.show({ message: 'Searching 2', key: 'search' });
    expect(toasts.list().map((t) => t.message)).toEqual(['Other', 'Searching 2']);
  });

  it('dismiss by key', () => {
    toasts.show({ message: 'x', key: 'k' });
    toasts.dismiss('k');
    expect(toasts.list()).toHaveLength(0);
  });

  it('the stack renders errors as alerts, others as status, each with a named close button', async () => {
    const el = await mount<HudToastStack>('<hud-toast-stack></hud-toast-stack>');
    toasts.show({ message: 'Saved' });
    toasts.show({ message: 'Broke', variant: 'error' });
    await settle(el);
    const root = shadow(el);
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Broke');
    expect(root.querySelector('[role="status"]')?.textContent).toContain('Saved');
    const close = root.querySelectorAll('button.close');
    expect(close).toHaveLength(2);
    expect(close[0]?.getAttribute('aria-label')).toBe('Dismiss notification');
  });

  it('an action runs and dismisses its toast', async () => {
    const el = await mount<HudToastStack>('<hud-toast-stack></hud-toast-stack>');
    const run = vi.fn();
    toasts.show({ message: 'Removed', action: { label: 'Undo', run } });
    await settle(el);
    (shadow(el).querySelector('button.action') as HTMLButtonElement).click();
    await settle(el);
    expect(run).toHaveBeenCalledTimes(1);
    expect(toasts.list()).toHaveLength(0);
  });
});

// Final check 2026-12-07: after the wizard's Finish the Welcome tour (a modal with a backdrop and a
// focus trap) covered the "Saved to your profile" toast, so its Undo could not be reached by mouse
// or keyboard. The tour waits until the keyed toast with an action is gone.
describe('afterActionToast', () => {
  it('runs at once when no toast with the key and an action is shown', () => {
    const fn = vi.fn();
    toasts.show({ message: 'Welcome' });
    toasts.afterActionToast('onboarding-saved', fn);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('waits while the keyed toast with an action shows, then runs once when it is dismissed', async () => {
    const fn = vi.fn();
    toasts.show({ message: 'Saved to your profile: 4 entries', variant: 'ok', key: 'onboarding-saved', action: { label: 'Undo', run: () => {} } });
    toasts.afterActionToast('onboarding-saved', fn);
    toasts.show({ message: 'Welcome' });
    await Promise.resolve();
    expect(fn).not.toHaveBeenCalled();
    toasts.dismiss('onboarding-saved');
    await Promise.resolve();
    expect(fn).toHaveBeenCalledTimes(1);
    toasts.show({ message: 'Again', key: 'onboarding-saved', action: { label: 'Undo', run: () => {} } });
    toasts.dismiss('onboarding-saved');
    await Promise.resolve();
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('runs when the toast times out', async () => {
    const fn = vi.fn();
    toasts.show({ message: 'Saved', key: 'onboarding-saved', action: { label: 'Undo', run: () => {} } });
    toasts.afterActionToast('onboarding-saved', fn);
    await vi.advanceTimersByTimeAsync(TOAST_TIMEOUTS.action + 10);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('keeps waiting when the toast is replaced by one with an action (a failed Undo offers Retry)', async () => {
    const fn = vi.fn();
    toasts.show({ message: 'Saved', key: 'onboarding-saved', action: { label: 'Undo', run: () => {} } });
    toasts.afterActionToast('onboarding-saved', fn);
    toasts.show({ message: 'Not undone', variant: 'error', key: 'onboarding-saved', action: { label: 'Retry', run: () => {} } });
    await Promise.resolve();
    expect(fn).not.toHaveBeenCalled();
    toasts.show({ message: 'Undone', variant: 'ok', key: 'onboarding-saved' });
    await Promise.resolve();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
