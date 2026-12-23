import { stageHref } from '../router';

/**
 * Cross-stage actions for the command palette and the Pipeline (p4 T4b). They never call an API
 * themselves: they open a stage and press that stage's own control, so its handler, its confirm
 * and its guards run exactly as if the user had clicked it (design.md D16). Stages stay decoupled:
 * nothing here imports a stage.
 */

/** querySelector through open shadow roots, first match in document order. */
export function deepFind<T extends HTMLElement = HTMLElement>(selector: string, root: Document | ShadowRoot = document): T | null {
  const hit = root.querySelector<T>(selector);
  if (hit) return hit;
  for (const el of root.querySelectorAll('*')) {
    if (el.shadowRoot) {
      const inner = deepFind<T>(selector, el.shadowRoot);
      if (inner) return inner;
    }
  }
  return null;
}

const shown = (el: HTMLElement | null): el is HTMLElement => !!el && el.isConnected && el.getClientRects().length > 0;

/** Wait (up to `ms`) for a visible element: stage chunks load lazily and render after a fetch. */
export async function waitFor<T extends HTMLElement = HTMLElement>(selector: string, ms = 3000): Promise<T | null> {
  const end = Date.now() + ms;
  for (;;) {
    const el = deepFind<T>(selector);
    if (shown(el)) return el;
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** Open a stage (or a sub-route like `settings`, `connections`) through the router. */
export function goTo(stage: string, sub?: string): void {
  const href = stageHref(stage, sub);
  if (location.hash !== href) location.hash = href;
}

export function isDisabled(el: HTMLElement): boolean {
  return el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true';
}

/**
 * Press a stage's own control (a real click, so the stage's handler runs). Returns 'clicked',
 * 'disabled' (found, but the stage says it cannot be used now: its title says why) or 'missing'.
 */
export async function press(selector: string, ms = 3000): Promise<'clicked' | 'disabled' | 'missing'> {
  const el = await waitFor(selector, ms);
  if (!el) return 'missing';
  if (isDisabled(el)) return 'disabled';
  el.click();
  return 'clicked';
}

/** Put text into a stage's field the way typing does (an `input` event), then return the field. */
export async function typeInto(selector: string, text: string, ms = 3000): Promise<HTMLInputElement | null> {
  const el = await waitFor<HTMLInputElement>(selector, ms);
  if (!el) return null;
  el.value = text;
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  return el;
}
