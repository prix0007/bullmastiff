import { onStage } from '../comms/helpers';

export * from '../comms/helpers';

/** Open Settings on a tab and wait for one of its anchors (the tab renders after its first load). */
export const onTab = (tab: string, anchor: string) => () => onStage('settings', tab, anchor);

/**
 * Polish G7: pick in an sl-select the way the user does (the value, then `sl-change`; the tab echoes a
 * composed `input`, which a tutorial step waits for).
 */
export async function chooseSl(target: string, pick: (options: string[], current: string) => string | undefined): Promise<void> {
  const { need, sel } = await import('../comms/helpers');
  const el = await need<HTMLElement & { value: string }>(sel(target));
  const options = [...el.querySelectorAll<HTMLElement & { value: string }>('sl-option')].map((o) => o.value);
  const value = pick(options, String(el.value ?? ''));
  if (value === undefined) return;
  el.value = value;
  // What a real pick fires, in order (the tutorial waits hear sl-input; no stage relay since the merge).
  el.dispatchEvent(new CustomEvent('sl-input', { bubbles: true, composed: true }));
  el.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
}

/** Press the button inside a component's shadow root (hud-confirm-delete), as a click on it does. */
export async function pressInner(target: string, ms = 3000): Promise<void> {
  const { need, sel } = await import('../comms/helpers');
  const host = await need(sel(target), ms);
  // The action (part="button"): an armed hud-confirm-delete puts Cancel before it (polish G5).
  const btn = host.shadowRoot?.querySelector<HTMLButtonElement>('button[part="button"]') ?? host.shadowRoot?.querySelector<HTMLButtonElement>('button');
  if (!btn || btn.disabled) throw new Error(`${target} is not available`);
  btn.click();
}
