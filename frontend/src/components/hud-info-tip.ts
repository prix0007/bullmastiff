import { LitElement, css, html } from 'lit';
import { customElement, property, query } from 'lit/decorators.js';
import { controlStyles } from './styles';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';

/** The tooltip triggers the HUD allows (ui-components D6): hover-only on an element that moves. */
export type InfoTipTrigger = 'hover focus' | 'hover';

/**
 * A long instruction behind an info icon (ui-concise-instructions D1): the panel shows a short line,
 * and this holds the full text.
 *
 * - Outside a modal: a ghost info-circle button (a 24px target, keyboard-focusable) in an
 *   `sl-tooltip` with the full text. The button is named by `label` and described by a visually
 *   hidden copy of the text (`aria-describedby`), so a screen reader reads it without the tooltip.
 *   `trigger="hover"` on an element that moves between clicks (rows, cards; D6).
 * - Inside a modal (`in-modal`: every `hud-drawer`, dialog, the wizard, the viewer): no
 *   `sl-tooltip` (a shown one eats the dialog's Esc, D6). A small "More info" disclosure
 *   (`details.disclosure`) instead, which opens below the short line.
 *
 * Keep visible, never in here: errors, confirmation questions, what an irreversible action does
 * (send, submit, delete, the auto-apply review, user-gated cards), empty-state calls to action,
 * tutorial coach text and the assistant's answers (docs/design/ui-components.md).
 */
@customElement('hud-info-tip')
export class HudInfoTip extends LitElement {
  static override styles = [
    controlStyles,
    css`
      :host {
        display: inline-flex;
        vertical-align: middle;
        margin-inline-start: var(--sp-1);
        line-height: 1;
      }
      :host([in-modal]) {
        display: inline;
        margin-inline-start: var(--sp-2);
        line-height: inherit;
      }
      .tip {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        inline-size: var(--target-min);
        block-size: var(--target-min);
        padding: 0;
        border: 0;
        border-radius: var(--radius);
        background: transparent;
        color: var(--muted);
        font-size: var(--icon-md);
        cursor: help;
      }
      .tip:hover,
      .tip:focus-visible {
        color: var(--info);
      }
      .tip:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        padding: 0;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
        border: 0;
      }
      details.disclosure {
        display: inline;
      }
      details.disclosure > summary {
        display: inline-flex;
        min-height: var(--target-min);
        font-size: var(--fs-xs);
        font-weight: var(--fw-strong);
        color: var(--info);
      }
      details.disclosure > .body {
        display: block;
        margin: var(--sp-1) 0 0;
        color: var(--muted);
        font-size: var(--fs-xs);
        line-height: var(--lh);
        white-space: normal;
      }
    `,
  ];

  /** The full instruction. */
  @property() text = '';
  /** The info button's accessible name ("About app passwords"); say what it is about. */
  @property() label = 'More info';
  /** Inside a modal: a "More info" disclosure, never an sl-tooltip (D6). */
  @property({ type: Boolean, reflect: true, attribute: 'in-modal' }) inModal = false;
  /** The disclosure's summary inside a modal. */
  @property() summary = 'More info';
  /** `hover` on an element that moves between clicks (D6); `hover focus` otherwise. */
  @property() trigger: InfoTipTrigger = 'hover focus';
  @property() placement: 'top' | 'bottom' | 'right' | 'left' = 'top';

  @query('sl-tooltip') private tip?: HTMLElement & { open: boolean };
  /** When the tooltip last opened (a tap focuses and clicks at once: the click must not close it again). */
  private openedAt = 0;

  /**
   * A click or tap toggles the tooltip: touch has no hover and may not focus a button, and a
   * `trigger="hover"` tip must still open for keyboard (Enter) and touch users (UX review).
   */
  private toggle = () => {
    const tip = this.tip;
    if (!tip) return;
    if (tip.open && Date.now() - this.openedAt > 300) tip.open = false;
    else {
      tip.open = true;
      this.openedAt = Date.now();
    }
  };

  override render() {
    if (this.inModal) {
      return html`<details class="disclosure" part="disclosure" data-testid="info-tip-more"
        ><summary part="summary" aria-label=${this.label === 'More info' ? 'More info' : `${this.summary}: ${this.label}`}>${this.summary}</summary
        ><span class="body" part="text" id="tip-text">${this.text}</span></details
      >`;
    }
    return html`<sl-tooltip content=${this.text} trigger=${this.trigger} placement=${this.placement} hoist @sl-show=${() => (this.openedAt = Date.now())}
        ><button type="button" class="tip" part="button" data-testid="info-tip-button" aria-label=${this.label} aria-describedby="tip-text" @click=${this.toggle}>
          <sl-icon name="info-circle" aria-hidden="true"></sl-icon></button></sl-tooltip
      ><span class="sr-only" part="text" id="tip-text">${this.text}</span>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-info-tip': HudInfoTip;
  }
}
