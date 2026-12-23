/**
 * Where the coach mark must live so the learner can use it (T3, design T3-4). A modal `<dialog>`
 * (showModal, the top layer) makes everything outside it inert, a top-layer popover included, so a
 * coach card beside it can be seen but not pressed. The only place that stays usable is inside the
 * open modal itself: the coach mark moves in while it is open and back out when it closes.
 *
 * A modal that already shows the current step itself (`hud-coach-inline`, T2a-5: the bell, the Jobs
 * Preferences drawer, Save this search and the palette) is left alone, so the step is never shown
 * twice.
 */
export const modalCheck = {
  /** Whether an open dialog is modal (`:modal`); tests that run without the top layer replace it. */
  isModal(d: HTMLDialogElement): boolean {
    try {
      return d.matches(':modal');
    } catch {
      return false;
    }
  },
};

/**
 * Open modals, through shadow roots: native modal dialogs, and Shoelace dialogs (`sl-dialog[open]`),
 * whose overlay takes every click outside the dialog and whose focus trap keeps Tab inside it
 * (C29: the Delete everything dialog). Content slotted into an `sl-dialog` is inside both.
 */
function openModals(root: Document | ShadowRoot, out: Element[]): Element[] {
  for (const el of root.querySelectorAll('*')) {
    if (el instanceof HTMLDialogElement && el.open && modalCheck.isModal(el)) out.push(el);
    else if (el.localName === 'sl-dialog' && el.hasAttribute('open')) out.push(el);
    if (el.shadowRoot) openModals(el.shadowRoot, out);
  }
  return out;
}

/** Whether a `hud-coach-inline` is inside, through shadow roots and slotted content (hud-drawer slots its host's children). */
function hasInlineCoach(root: Element | ShadowRoot): boolean {
  for (const el of root.querySelectorAll('*')) {
    if (el.localName === 'hud-coach-inline') return true;
    if (el.shadowRoot && hasInlineCoach(el.shadowRoot)) return true;
    if (el instanceof HTMLSlotElement) {
      for (const a of el.assignedElements({ flatten: true })) if (a.localName === 'hud-coach-inline' || hasInlineCoach(a)) return true;
    }
  }
  return false;
}

/**
 * Whether a Shoelace dialog is still playing its open animation (final-lows 5). While its panel
 * animates `scale` it is the containing block of any `position: fixed` inside it, so the coach card
 * (placed in viewport coordinates) would show off by the panel's offset. The coach mark moves in
 * once it has opened (`sl-after-show`).
 */
export function dialogOpening(el: Element): boolean {
  if (el.localName !== 'sl-dialog') return false;
  const panel = el.shadowRoot?.querySelector('[part~="panel"]');
  try {
    return !!panel?.getAnimations?.().some((a) => a.playState === 'running' || a.playState === 'paused' || a.pending);
  } catch {
    return false;
  }
}

/** The open modal dialog the coach mark should live in, or null (the page is not inert). */
export function modalHost(): Element | null {
  const modal = openModals(document, []);
  // The last one in tree order is the one opened on top in practice (a confirm inside a drawer).
  const top = modal.at(-1) ?? null;
  return top && !hasInlineCoach(top) ? top : null;
}

/**
 * Round 12 (a2-2, a3-2, a5-1, a7-1): said on `window` when a `hud-coach-inline` note shows, changes
 * step or goes, so the coach mark hides (or shows) its floating card at once: one step UI at a time.
 */
export const INLINE_CHANGE = 'hud-coach-inline-change';

/**
 * What the app says it is doing (round 12, a3-3/a5-1): the first visible `[data-tutorial-busy]`
 * under `root` (through shadow roots), its value or else its text ("Writing the draft…"), with the
 * elapsed time when the part shows one (round 13, b5-4: "Writing the draft… 3s"); null when
 * nothing is busy.
 */
export function busyLine(root: Document | ShadowRoot | Element = document): string | null {
  for (const el of root.querySelectorAll('*')) {
    if (el.hasAttribute('data-tutorial-busy') && (el.getClientRects().length || !layoutKnown())) {
      let line = (el.getAttribute('data-tutorial-busy') || el.textContent || '').replace(/\s+/g, ' ').trim();
      const elapsed = el.querySelector('[aria-label="Elapsed"]')?.textContent?.trim();
      if (line && elapsed && el.getAttribute('data-tutorial-busy')) line = `${line} ${elapsed}`;
      if (line) return line.length > 80 ? `${line.slice(0, 79)}…` : line;
    }
    if (el.shadowRoot) {
      const inner = busyLine(el.shadowRoot);
      if (inner) return inner;
    }
  }
  return null;
}

/** Whether boxes are measured (a browser); a DOM without layout (unit tests) gives every element none. */
function layoutKnown(): boolean {
  return document.body.getClientRects().length > 0;
}

/**
 * Round 13 (b7-1): close every open drawer and dialog, as Esc would, before a tutorial starts. A
 * drawer's own `cancel` handler closes it through its host (the bell, Preferences, the palette); a
 * dialog with none is closed; a Shoelace dialog is hidden. The first step's setup opens again what
 * it needs (setups are idempotent). One that holds the first step's control (`keep`, a CSS
 * selector) stays open.
 */
export function closeOverlays(keep: string | null = null): void {
  const kept = keep ? allMatching(keep, document, []) : [];
  closeIn(document, kept);
}

function allMatching(sel: string, root: Document | ShadowRoot, out: Element[]): Element[] {
  for (const el of root.querySelectorAll('*')) {
    try {
      if (el.matches(sel)) out.push(el);
    } catch {
      return out;
    }
    if (el.shadowRoot) allMatching(sel, el.shadowRoot, out);
  }
  return out;
}

function closeIn(root: Document | ShadowRoot, kept: readonly Element[]): void {
  for (const el of root.querySelectorAll('*')) {
    if (el.shadowRoot) closeIn(el.shadowRoot, kept);
    if (kept.some((k) => holds(el, k))) continue;
    if (el instanceof HTMLDialogElement && (el.open || popoverOpen(el))) {
      const go = el.dispatchEvent(new Event('cancel', { cancelable: true }));
      if (go) {
        if (popoverOpen(el)) el.hidePopover();
        else el.close();
      }
    } else if (el.localName === 'sl-dialog' && el.hasAttribute('open')) {
      void (el as HTMLElement & { hide?: () => Promise<void> }).hide?.();
    }
  }
}

/** Whether `inner` is `outer` or inside it, through shadow roots and slots (a drawer's slotted content). */
function holds(outer: Element, inner: Element): boolean {
  for (let n: Node | null = inner; n; n = (n as Element).assignedSlot ?? n.parentNode ?? (n instanceof ShadowRoot ? n.host : null)) if (n === outer) return true;
  return false;
}

function popoverOpen(el: HTMLElement): boolean {
  try {
    return el.matches(':popover-open');
  } catch {
    return false;
  }
}
