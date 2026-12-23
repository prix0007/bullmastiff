import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { controlStyles } from './styles';
import { announce } from '../lib/announce';
import { toasts } from '../lib/toast';
import { COPY_TEXTS, canCopyLater, copyLater, copyMessage, copyText, toPlainText, type CopyDraft } from '../lib/clipboard';
import { tutorialSignal } from '../tutorials/signals';
import type { Signal } from '../tutorials/types';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';

/** How long getText may take before the button shows "Copying…". */
const BUSY_AFTER_MS = 150;

type Phase = 'idle' | 'busy' | 'done';

/**
 * Quick Copy (add-documents-library, design D10; contract/copy-button.md): one shared control on
 * every Documents row, the reading pane, the generator drawer, the Letters editor and Outreach.
 *
 * - Copies clean plain text (`toPlainText`) from data, never the DOM: no watermark, no labels.
 * - The same `<button>` is kept through idle, busy and done, so focus never moves.
 * - The result is a toast and an announcement; a draft says "not approved yet" or "not sent yet".
 * - Inside a modal (`in-modal`) the hint is a plain `title`, not `sl-tooltip` (a shown sl-tooltip
 *   eats Esc, ui-components D6). Rows move between clicks, so the tooltip is hover-only.
 * - Copying makes no server call; `getText` (rows) may fetch the text first.
 */
@customElement('hud-copy-button')
export class HudCopyButton extends LitElement {
  static override styles = [
    controlStyles,
    css`
      :host {
        display: inline-flex;
        vertical-align: middle;
      }
      /* The standard control heights (controlStyles); never below --target-min wide. */
      .btn {
        min-width: var(--target-min);
      }
      .lbl {
        white-space: nowrap;
      }
    `,
  ];

  /** The text to copy (cleaned with toPlainText). */
  @property() text = '';
  /** Used when `text` is empty: list rows fetch the item's text only when copied. */
  @property({ attribute: false }) getText: (() => string | Promise<string>) | null = null;
  /** Required: names the item in the toast and the accessible name. */
  @property({ attribute: 'item-title' }) itemTitle = '';
  @property() draft: CopyDraft = '';
  @property() label = 'Copy';
  @property() tooltip = 'Copy the text';
  @property({ reflect: true }) variant: 'secondary' | 'primary' | 'ghost' = 'secondary';
  @property({ reflect: true }) size: 'sm' | 'md' = 'md';
  @property({ type: Boolean, attribute: 'in-modal' }) inModal = false;
  /** A tutorial signal to emit after a successful copy, e.g. 'documents:copied'. */
  @property() signal = '';
  /** A selector in the host's root whose text is selected when copying fails (copy by hand). */
  @property({ attribute: 'select-target' }) selectTarget = '';
  /** A keyboard shortcut for the copy (aria-keyshortcuts on the button, e.g. "c"). */
  @property() keyshortcuts = '';
  /** Appended to the toast, e.g. " (unsaved changes included)". */
  @property() suffix = '';

  @state() private phase: Phase = 'idle';
  /** The copy has waited for getText long enough to show "Copying…". */
  @state() private busyShown = false;
  private doneTimer: ReturnType<typeof setTimeout> | null = null;

  private get empty(): boolean {
    return !this.getText && !toPlainText(this.text);
  }

  private busyTimer: ReturnType<typeof setTimeout> | null = null;

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.doneTimer) clearTimeout(this.doneTimer);
    if (this.busyTimer) clearTimeout(this.busyTimer);
    this.doneTimer = null;
    this.busyTimer = null;
    this.phase = 'idle';
  }

  /** Copy now (what a click does). Focus is not moved. Resolves to whether the text was copied. */
  async copy(): Promise<boolean> {
    if (this.phase === 'busy' || this.empty) return false;
    // What this copy is about, fixed now: a reused row button may be given another item meanwhile.
    const snap = { title: this.itemTitle, draft: this.draft, suffix: this.suffix, signal: this.signal };
    if (this.doneTimer) clearTimeout(this.doneTimer);
    this.doneTimer = null;
    this.phase = 'busy';
    // Only a slow getText shows "Copying…": a quick copy goes straight to "Copied".
    this.busyShown = false;
    this.busyTimer = setTimeout(() => (this.busyShown = true), BUSY_AFTER_MS);
    const settle = () => {
      if (this.busyTimer) clearTimeout(this.busyTimer);
      this.busyTimer = null;
    };
    let ok = false;
    const own = toPlainText(this.text);
    if (!own && this.getText) {
      const getText = this.getText;
      const later = Promise.resolve().then(() => getText()).then((t) => toPlainText(t));
      // A text that is fetched first: write the clipboard now, inside the click, with a promise for
      // its contents, so browsers that need a user gesture (Safari) still allow it.
      const early = canCopyLater() ? copyLater(later) : Promise.resolve(false);
      let text = '';
      try {
        text = await later;
      } catch (e) {
        settle();
        this.phase = 'idle';
        const why = e instanceof Error && e.message ? `: ${e.message}` : '';
        this.report(`Couldn't load the text to copy${why}`, false, snap.title);
        return false;
      }
      ok = (await early) || (text ? await copyText(text) : false);
    } else {
      ok = own ? await copyText(own) : false;
    }
    settle();
    if (!ok) {
      this.phase = 'idle';
      this.report(COPY_TEXTS.failure, false, snap.title);
      this.selectFallback();
      return false;
    }
    this.phase = 'done';
    this.doneTimer = setTimeout(() => {
      this.doneTimer = null;
      this.phase = 'idle';
    }, COPY_TEXTS.doneMs);
    this.report(copyMessage(snap.title, snap.draft, snap.suffix), true, snap.title);
    if (snap.signal) tutorialSignal(snap.signal as Signal);
    return true;
  }

  private report(message: string, ok: boolean, title: string): void {
    toasts.show({ message, variant: ok ? 'ok' : 'error', key: COPY_TEXTS.toastKey });
    announce(message);
    this.dispatchEvent(new CustomEvent('hud-copied', { detail: { title, ok }, bubbles: true, composed: true }));
  }

  /** Copying failed: select the shown text (in the host's root) so the user can copy it by hand. */
  private selectFallback(): void {
    if (!this.selectTarget) return;
    const root = this.getRootNode() as Document | ShadowRoot;
    const target = root.querySelector?.(this.selectTarget);
    if (!target) return;
    if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
      // A field's selection only copies while it has focus: move focus there (the one exception to
      // focus staying on the button), so ⌘C copies it by hand.
      target.focus({ preventScroll: false });
      target.setSelectionRange(0, target.value.length);
      return;
    }
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(target);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  override render() {
    const empty = this.empty;
    const busy = this.phase === 'busy' && this.busyShown;
    const done = this.phase === 'done';
    const state: Phase = busy ? 'busy' : done ? 'done' : 'idle';
    const tip = empty ? COPY_TEXTS.emptyTooltip : this.tooltip;
    const cls = ['btn', this.variant === 'secondary' ? '' : this.variant, this.size === 'sm' ? 'sm' : ''].filter(Boolean).join(' ');
    const button = html`<button
      type="button"
      part="button"
      class=${cls}
      data-state=${state}
      aria-label="${this.label} ${this.itemTitle}"
      aria-busy=${busy ? 'true' : 'false'}
      aria-keyshortcuts=${this.keyshortcuts || nothing}
      title=${this.inModal ? tip : nothing}
      ?disabled=${empty}
      @click=${() => void this.copy()}
    >
      ${busy ? html`<span class="spin" aria-hidden="true"></span>` : html`<sl-icon name=${done ? 'check2' : 'clipboard'} aria-hidden="true"></sl-icon>`}<span class="lbl"
        >${busy ? COPY_TEXTS.busyLabel : done ? COPY_TEXTS.doneLabel : this.label}</span
      >
    </button>`;
    return this.inModal ? button : html`<sl-tooltip content=${tip} trigger="hover">${button}</sl-tooltip>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-copy-button': HudCopyButton;
  }
}
