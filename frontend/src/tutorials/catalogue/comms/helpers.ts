import { deepFind, goTo, press as pressNow, typeInto, waitFor } from '../../../lib/bridge';
import { selectorFor } from '../../targets';

/**
 * Small Show me and setup helpers for the T2c tutorials (Outreach, Inbox, Letters, Settings). Like
 * the bridge, they only drive a stage's own controls (a real click, `input` or `change` event), so
 * the stage's handler, its guards and its confirms run exactly as for the learner.
 */

/** `[data-tutorial="x"]` for an anchor id (or the selector as it is). */
export const sel = (target: string): string => selectorFor(target);

/** Open a stage (or a Settings tab) and wait until the anchor shows (stage chunks load lazily). */
export async function onStage(stage: string, sub: string | undefined, anchor: string, ms = 6000): Promise<void> {
  goTo(stage, sub);
  await waitFor(sel(anchor), ms);
}

/** Type into a field only when it is still empty (Show me never overwrites what the learner typed). */
export async function fill(target: string, text: string): Promise<void> {
  const el = await waitFor<HTMLInputElement>(sel(target));
  if (el && !el.value.trim()) await typeInto(sel(target), text);
}

/** Pick a value in a select the way the user does (`input`, then `change`). */
export async function choose(target: string, pick: (options: string[], current: string) => string | undefined): Promise<void> {
  const el = await waitFor<HTMLSelectElement>(sel(target));
  if (!el) throw new Error(`${target} did not appear`);
  const value = pick([...el.options].map((o) => o.value), el.value);
  if (value === undefined) return;
  el.value = value;
  // As a user's pick does: `input` (composed, so a tutorial step sees it) and then `change`.
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Another option than the current one (the first non-empty one, else the empty one). */
export const another = (options: string[], current: string): string | undefined => options.find((v) => v && v !== current) ?? options.find((v) => v !== current);

/** Put a number into a number field and commit it (`change`), as typing and leaving it does. */
export async function setNumber(target: string, value: number): Promise<void> {
  const el = await waitFor<HTMLInputElement>(sel(target));
  if (!el) throw new Error(`${target} did not appear`);
  el.value = String(value);
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
}

/** Type into a chip field and press Enter (the field adds the chip on Enter). */
export async function typeAndEnter(target: string, text: string): Promise<void> {
  const el = await typeInto(sel(target), text);
  el?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true, cancelable: true }));
}

/** Press a control and wait for the next one to appear (two-step controls, forms that open). */
export async function pressThen(target: string, next: string, ms = 3000): Promise<void> {
  await press(sel(target), ms);
  await waitFor(sel(next), ms);
}

/** Whether a control is on screen now (for Show me branches). */
export const shown = (target: string): boolean => {
  const el = deepFind(sel(target));
  return !!el && el.isConnected && el.getClientRects().length > 0;
};

/**
 * Press a stage's control for Show me, waiting (up to `ms`) while it is still disabled: a tab that is
 * reloading its data after the sandbox turned on disables its buttons for a moment (T3).
 */
export async function press(selector: string, ms = 3000): Promise<'clicked' | 'disabled' | 'missing'> {
  const end = Date.now() + ms;
  for (;;) {
    const r = await pressNow(selector, Math.max(0, end - Date.now()));
    if (r !== 'disabled' || Date.now() >= end) return r;
    await new Promise((res) => setTimeout(res, 50));
  }
}

/** Show me's press: like `press`, but a control that never appears (or stays disabled) throws, so
 *  the coach card says "Show me didn't work" instead of nothing happening (round 13 merge rule). */
export async function pressOrFail(selector: string, ms = 3000): Promise<void> {
  const r = await press(selector, ms);
  if (r !== 'clicked') throw new Error(`${selector} ${r === 'disabled' ? 'stayed disabled' : 'did not appear'}`);
}

/** Whether a control is disabled now (missing counts as disabled). */
export const isDisabledNow = (target: string): boolean => {
  const el = deepFind<HTMLButtonElement>(sel(target));
  return !el || el.disabled || el.getAttribute('aria-disabled') === 'true';
};

/** Wait for a control and throw when it never appears. */
export async function need<T extends HTMLElement = HTMLElement>(selector: string, ms = 3000): Promise<T> {
  const el = await waitFor<T>(selector, ms);
  if (!el) throw new Error(`${selector} did not appear`);
  return el;
}

/** Type into a field for Show me; a field that never appears throws. */
export async function typeOrFail(selector: string, text: string, ms = 3000): Promise<void> {
  if (!(await typeInto(selector, text, ms))) throw new Error(`${selector} did not appear`);
}

export { typeInto, waitFor };
