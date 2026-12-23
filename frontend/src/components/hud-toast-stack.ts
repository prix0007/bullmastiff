import { LitElement, css, html, nothing } from 'lit';
import { demoChip } from '../lib/tutorial-chip';
import { customElement } from 'lit/decorators.js';
import { SignalController } from '../lib/signal-controller';
import { toasts, type ToastOptions, type ToastVariant } from '../lib/toast';
import { controlStyles } from './styles';
import './hud-chip';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

/** One icon per variant (polish p0-14), so a toast's kind does not rest on its border colour alone. */
export const TOAST_ICONS: Readonly<Record<ToastVariant, string>> = { info: 'info-circle', ok: 'check-circle', error: 'exclamation-octagon' };

/**
 * The toast region, bottom-right above the Activity dock (never over the banner or the command
 * row: audit R1). Errors are alerts, the rest status messages; every toast times out (lib/toast).
 * Stages call `toasts.show(...)`, or dispatch `hud-toast` on window with the same options.
 * A toast shown during a tutorial (`demo`) starts with the Tutorial chip (round 11, Y8).
 */
@customElement('hud-toast-stack')
export class HudToastStack extends LitElement {
  // no-hidden-text (round 13, shell-6): icon, message, close on the first row; the action goes under the message, so a long message keeps the toast's width instead of a narrow column.
  static override styles = [
    controlStyles,
    css`
      :host {
        position: fixed;
        right: var(--sp-4);
        bottom: calc(var(--dock-offset, 0px) + var(--sp-4));
        z-index: var(--z-toast);
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: var(--sp-2);
        width: min(360px, calc(100vw - var(--sp-8)));
        pointer-events: none;
      }
      .toast {
        pointer-events: auto;
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        align-items: start;
        gap: var(--sp-1) var(--sp-2);
        width: 100%;
        padding: var(--sp-2) var(--sp-2) var(--sp-2) var(--sp-3);
        border: var(--border);
        border-left: 3px solid var(--accent);
        border-radius: var(--radius);
        background: var(--panel-3);
        box-shadow: var(--elev-3);
        color: var(--text);
        font-size: var(--fs-sm);
      }
      .toast.ok {
        border-left-color: var(--ok);
      }
      .toast.error {
        border-left-color: var(--bad);
      }
      /* The variant icon sits on the first text line (polish p0-14). */
      .variant {
        font-size: var(--icon-md);
        margin-block: var(--sp-1);
        color: var(--accent);
      }
      .ok .variant {
        color: var(--ok);
      }
      .error .variant {
        color: var(--bad);
      }
      /* Round 11 (Y8): a toast from a tutorial says so, like every demo item. */
      .body {
        grid-column: 2;
        min-width: 0;
      }
      .tut-chip {
        margin-block: var(--sp-1);
        margin-inline-end: var(--sp-1);
      }
      .msg {
        display: inline;
        padding-block: var(--sp-1);
        overflow-wrap: anywhere;
      }
      .body > .msg:only-child {
        display: block;
      }
      .action {
        grid-column: 2;
        grid-row: 2;
        justify-self: start;
      }
      .close {
        grid-column: 3;
        grid-row: 1;
      }
    `,
  ];

  private readonly items = new SignalController(this, toasts.items);

  private readonly onEvent = (e: Event) => {
    const detail = (e as CustomEvent<ToastOptions>).detail;
    if (detail && typeof detail.message === 'string') toasts.show(detail);
  };

  override connectedCallback(): void {
    super.connectedCallback();
    this.setAttribute('role', 'region');
    this.setAttribute('aria-label', 'Messages');
    window.addEventListener('hud-toast', this.onEvent);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener('hud-toast', this.onEvent);
  }

  override render() {
    return this.items.value.map(
      (t) => html`<div class="toast ${t.variant}" role=${t.variant === 'error' ? 'alert' : 'status'} data-id=${t.id} data-key=${t.key ?? nothing}>
        <sl-icon class="variant" name=${TOAST_ICONS[t.variant]} aria-hidden="true"></sl-icon>
        <span class="body"
          >${t.demo ? html`${demoChip('From the tutorial: a demo outcome, nothing was saved', 'toast-tutorial-chip')}` : nothing}<span class="msg">${t.message}</span></span
        >
        ${t.action
          ? html`<button
              type="button"
              class="btn sm action"
              @click=${() => {
                t.action?.run();
                toasts.dismiss(t.id);
              }}
            >
              ${t.action.label}
            </button>`
          : nothing}
        <button type="button" class="btn ghost sm icon-only close" aria-label="Dismiss notification" @click=${() => toasts.dismiss(t.id)}>
          <sl-icon name="x-lg" aria-hidden="true"></sl-icon>
        </button>
      </div>`,
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-toast-stack': HudToastStack;
  }
}
