import SlSelect from '@shoelace-style/shoelace/dist/components/select/select.js';

/**
 * Shoelace 2.20's sl-select reopen race (polish merge F, the root cause of the flaky "reopen after
 * Esc" and "option not stable" E2E failures, and a real keyboard bug: Esc then ArrowDown at once
 * showed nothing).
 *
 * `handleOpenChange` is async: it starts the popup's close animation, awaits it, then sets
 * `listbox.hidden = true` and `popup.active = false`. Its `stopAnimations(this)` cancels only the
 * host's own animations, never the popup's (they run in the shadow root), so a reopen during the
 * close animation does not stop it. The stale close then ends last and hides the list of a select
 * whose `open` is true. A second press toggles `open` off, so the user sees nothing at all.
 *
 * The fix keeps Shoelace's code and reconciles once each run ends: the listbox and popup follow
 * `open`, whichever run finished last.
 */
type Racy = { open: boolean; listbox?: HTMLElement; popup?: { active: boolean }; handleOpenChange(): Promise<void> };

export function patchSelectReopenRace(proto: Racy = SlSelect.prototype as unknown as Racy): void {
  const marked = proto as Racy & { __hudReopenFix?: boolean };
  if (marked.__hudReopenFix) return;
  marked.__hudReopenFix = true;
  const original = proto.handleOpenChange;
  proto.handleOpenChange = async function (this: Racy) {
    await original.call(this);
    const { listbox, popup } = this;
    if (!listbox || !popup) return;
    if (this.open && listbox.hidden) {
      listbox.hidden = false;
      popup.active = true;
    } else if (!this.open && !listbox.hidden) {
      listbox.hidden = true;
      popup.active = false;
    }
  };
}

type Opt = { current: boolean; tabIndex: number; focus(): void };
type LateFocus = { open: boolean; currentOption: Opt | null; getAllOptions(): Opt[]; setCurrentOption(option: Opt | null): void };

/**
 * Shoelace 2.20 also focuses an option after its list has closed (integrate-v3, the root cause of
 * polish-g3's status-select flake, polish-g6's "focus returns to the select" and polish-merge-f's
 * "Esc then ArrowDown at once"). Opening queues `setCurrentOption(currentOption)` on an animation
 * frame, and `setCurrentOption` always calls `option.focus()`. An Esc or Enter pressed before that
 * frame closes the list first; the late call then focuses a hidden option, so the next key reaches
 * no handler (the combobox's is not on its path, the document's was removed on close) and focus
 * drops to the page.
 *
 * The fix: on a closed select, `setCurrentOption` keeps its bookkeeping (current and the roving
 * tabindex) but leaves focus where it is. An open select behaves exactly as before.
 */
export function patchSelectLateFocus(proto: LateFocus = SlSelect.prototype as unknown as LateFocus): void {
  const marked = proto as LateFocus & { __hudLateFocusFix?: boolean };
  if (marked.__hudLateFocusFix) return;
  marked.__hudLateFocusFix = true;
  const original = proto.setCurrentOption;
  proto.setCurrentOption = function (this: LateFocus, option: Opt | null) {
    if (this.open || !option) return original.call(this, option);
    for (const el of this.getAllOptions()) {
      el.current = false;
      el.tabIndex = -1;
    }
    this.currentOption = option;
    option.current = true;
    option.tabIndex = 0;
  };
}

patchSelectReopenRace();
patchSelectLateFocus();
