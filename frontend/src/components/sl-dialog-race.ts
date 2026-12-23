/**
 * Shoelace 2.20's sl-dialog (and sl-drawer) focus race (integrate-v3, the root cause of
 * polish-merge-f's "Delete everything: closing the dialog gives focus back to its opener only when
 * focus was lost").
 *
 * Opening a dialog focuses its autofocus field, or its panel, on the frame after the open
 * animation starts, through the cancelable `sl-initial-focus` event. A dialog closed before that
 * frame (Esc or Cancel right after opening, or a script) still ran it: focus jumped into the closing
 * dialog, away from wherever the user had moved it, and at `sl-after-hide` it looked lost, so it went
 * back to the opener.
 *
 * The fix: a dialog that is no longer open takes no initial focus. An open one is unchanged.
 */
export function onInitialFocus(e: Event): void {
  // The dialog itself, also inside a shadow root (at the document the target is the outer host).
  const dlg = e.composedPath()[0] as (EventTarget & { open?: boolean }) | undefined;
  if (dlg && dlg.open === false) e.preventDefault();
}

document.addEventListener('sl-initial-focus', onInitialFocus, true);
