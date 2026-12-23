import { afterEach, describe, expect, it, vi } from 'vitest';
import '../../src/components/hud-chip';
import '../../src/components/hud-state';
import type { HudState } from '../../src/components/hud-state';
import { mount, settle, shadow } from '../helpers';

afterEach(() => { document.body.innerHTML = ''; });

describe('hud-chip', () => {
  it('is a tag, not a button: no button role, not focusable', async () => {
    const el = await mount('<hud-chip tone="ok">rust</hud-chip>');
    expect(shadow(el).querySelector('button')).toBeNull();
    expect(el.getAttribute('tabindex')).toBeNull();
    expect(el.getAttribute('role')).toBeNull();
  });
});

describe('hud-state', () => {
  it('empty: heading, message and an action slot', async () => {
    const el = await mount<HudState>('<hud-state kind="empty" heading="No resumes yet" message="Paste a job link to build one."><button slot="action">Paste a link</button></hud-state>');
    const root = shadow(el);
    expect(root.querySelector('h3')?.textContent).toBe('No resumes yet');
    expect(root.textContent).toContain('Paste a job link');
    expect(root.querySelector('slot[name="action"]')).not.toBeNull();
  });

  it('error: an alert with Retry that fires hud-retry', async () => {
    const el = await mount<HudState>('<hud-state kind="error" heading="Couldn\'t load jobs" message="Couldn\'t reach the HUD server"></hud-state>');
    const retry = vi.fn();
    el.addEventListener('hud-retry', retry);
    const alert = shadow(el).querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Couldn't reach the HUD server");
    (shadow(el).querySelector('button.retry') as HTMLButtonElement).click();
    await settle(el);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('loading: a busy status with its label', async () => {
    const el = await mount<HudState>('<hud-state kind="loading" heading="Loading missions…"></hud-state>');
    const status = shadow(el).querySelector('[role="status"]');
    expect(status?.getAttribute('aria-busy')).toBe('true');
    expect(status?.textContent).toContain('Loading missions…');
  });
});
