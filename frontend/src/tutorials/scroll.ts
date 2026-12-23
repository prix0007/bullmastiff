/**
 * Bring a step's control into view inside its own scroller (round 12, merge step for G1).
 *
 * `scrollIntoView` scrolls every scrolling ancestor, the window included. The shell is one 100dvh
 * grid whose panes scroll, but at 1024 the document can still be a few pixels taller than the
 * window, so `scrollIntoView` moved the window by 24 px and hid the top bar (jobs-search step 3).
 * Here only the scrolling ancestors below the page move (through shadow roots): the control's middle
 * goes to each one's middle. The window is never scrolled.
 */
export function scrollIntoScroller(target: Element, behavior: ScrollBehavior): void {
  // Like scrollIntoView, every scrolling ancestor below the page moves, innermost first (a list
  // inside the stage pane, then the pane, so the control comes out from under the sticky sandbox
  // banner). The inner ones jump, so the next one measures where the control really is; only the
  // outermost uses `behavior`.
  const scrollers = scrollersOf(target);
  scrollers.forEach((scroller, i) => {
    const t = target.getBoundingClientRect();
    const s = scroller.getBoundingClientRect();
    const top = Math.round(t.top + t.height / 2 - (s.top + s.height / 2));
    if (top) scroller.scrollBy({ top, behavior: i === scrollers.length - 1 ? behavior : 'auto' });
  });
}

function parentOf(el: Element): Element | null {
  // A slotted control lives in its slot's scroller (a hud-drawer's body), not its host's parent.
  const host = el.parentElement;
  if (host?.shadowRoot) {
    const name = el.getAttribute('slot');
    const slot = el.assignedSlot ?? host.shadowRoot.querySelector(name ? `slot[name="${CSS.escape(name)}"]` : 'slot:not([name])');
    if (slot) return slot;
  }
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

function scrollersOf(target: Element): HTMLElement[] {
  const page = document.scrollingElement;
  const out: HTMLElement[] = [];
  for (let el = parentOf(target); el; el = parentOf(el)) {
    if (el === page || el === document.body || el === document.documentElement) break;
    if (!(el instanceof HTMLElement)) continue;
    const y = getComputedStyle(el).overflowY;
    if ((y === 'auto' || y === 'scroll' || y === 'overlay') && el.scrollHeight > el.clientHeight) out.push(el);
  }
  return out;
}

/**
 * Whether the control's middle is outside one of its scrollers' boxes: scrolled out of its pane
 * (above it, under the top bar and the sandbox banner; or below it), even though it is inside the
 * window. The coach then brings it into view (integration: tutorials-t3 settings-profile 6-7, with
 * the assistant open beside the stage the pane is longer and the toolbar was left above its top).
 */
export function outOfScroller(target: Element): boolean {
  const t = target.getBoundingClientRect();
  if (t.height <= 0) return false;
  const mid = t.top + t.height / 2;
  return scrollersOf(target).some((s) => {
    const b = s.getBoundingClientRect();
    return mid < b.top || mid > b.bottom;
  });
}
