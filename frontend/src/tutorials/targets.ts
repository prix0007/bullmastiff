import { deepFind } from '../lib/bridge';

/**
 * Step targets (design D1): a plain id names a stable `data-tutorial="<id>"` anchor; a value that
 * starts with `[`, `#` or `.` is a CSS selector used as it is (the Welcome tour's `data-testid`
 * targets, an `appears` condition on `#id` or `.class`; T3).
 */
export function selectorFor(target: string): string {
  return /^[[#.]/.test(target) ? target : `[data-tutorial="${target}"]`;
}

export const isVisible = (el: Element | null): el is HTMLElement => !!el && el.isConnected && el.getClientRects().length > 0;

/** The target element, found through open shadow roots; only a visible one unless asked otherwise. */
export function findTarget(target: string, opts: { visibleOnly?: boolean } = {}): HTMLElement | null {
  const el = deepFind(selectorFor(target));
  if (opts.visibleOnly === false) return el;
  return isVisible(el) ? el : null;
}
