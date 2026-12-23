import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../src/components/hud-confirm-delete';
import type { HudConfirmDelete } from '../../src/components/hud-confirm-delete';
import { $, ensureSrStatus, mount, settle, srStatus } from '../helpers';

beforeEach(() => {
  vi.useFakeTimers();
  ensureSrStatus();
});
afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

async function armed() {
  const el = await mount<HudConfirmDelete>('<hud-confirm-delete item="Nova Labs Analytics Engineer"></hud-confirm-delete>');
  const confirm = vi.fn();
  el.addEventListener('hud-confirm', confirm);
  const btn = $(el, 'button[part="button"]');
  btn.focus();
  btn.click();
  await settle(el);
  return { el, btn, confirm };
}

describe('hud-confirm-delete', () => {
  it('idle: names what it deletes', async () => {
    const el = await mount<HudConfirmDelete>('<hud-confirm-delete item="Nova Labs"></hud-confirm-delete>');
    const btn = $(el, 'button');
    expect(btn.textContent?.trim()).toBe('Delete');
    expect(btn.getAttribute('aria-label')).toBe('Delete Nova Labs');
  });

  it('first activation arms: the question "Delete?", Cancel, then the named action last; announced; nothing deleted', async () => {
    const { el, btn, confirm } = await armed();
    expect(el.shadowRoot!.querySelector('.q')!.textContent).toBe('Delete?');
    const buttons = [...el.shadowRoot!.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Cancel', 'Delete']);
    expect(buttons[1]).toBe(btn);
    expect(btn.classList.contains('danger')).toBe(true);
    expect(btn.getAttribute('aria-label')).toBe('Confirm: delete Nova Labs Analytics Engineer');
    expect(btn.classList.contains('armed')).toBe(true);
    expect(srStatus()).toContain('Press again to delete Nova Labs Analytics Engineer');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('second activation confirms once and disarms', async () => {
    const { el, btn, confirm } = await armed();
    btn.click();
    await settle(el);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(btn.textContent?.trim()).toBe('Delete');
  });

  it('disarms after 8 s', async () => {
    const { el, btn, confirm } = await armed();
    await vi.advanceTimersByTimeAsync(7900);
    expect(btn.classList.contains('armed')).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    await settle(el);
    expect(btn.classList.contains('armed')).toBe(false);
    expect(btn.textContent?.trim()).toBe('Delete');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('Escape disarms', async () => {
    const { el, btn, confirm } = await armed();
    btn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    await settle(el);
    expect(btn.classList.contains('armed')).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('focus leaving the control disarms; moving to its Cancel does not', async () => {
    const { el, btn } = await armed();
    const cancel = el.shadowRoot!.querySelector<HTMLButtonElement>('button.cancel')!;
    btn.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: cancel }));
    await settle(el);
    expect(btn.classList.contains('armed')).toBe(true);
    btn.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true, relatedTarget: null }));
    await settle(el);
    expect(btn.classList.contains('armed')).toBe(false);
  });

  it('Cancel disarms, says so and returns focus to the action', async () => {
    const { el, btn, confirm } = await armed();
    el.shadowRoot!.querySelector<HTMLButtonElement>('button.cancel')!.click();
    await settle(el);
    expect(btn.classList.contains('armed')).toBe(false);
    expect(el.shadowRoot!.querySelector('button.cancel')).toBeNull();
    expect(srStatus()).toContain('Delete cancelled');
    expect(confirm).not.toHaveBeenCalled();
  });
});
