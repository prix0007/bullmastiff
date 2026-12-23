import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { controlStyles } from './styles';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

export type StateKind = 'empty' | 'error' | 'loading';

/**
 * Empty, error and loading states. Empty states carry a next step (slot "action"); errors are
 * alerts with Retry (`hud-retry`); loading is a busy status. `compact`: an empty state as one row
 * (message, then the action) for a list inside a panel.
 */
@customElement('hud-state')
export class HudState extends LitElement {
  static override styles = [
    controlStyles,
    css`
      :host {
        display: block;
      }
      .box {
        display: grid;
        justify-items: start;
        gap: var(--sp-2);
        padding: var(--sp-6);
        border: 1px dashed var(--line);
        border-radius: var(--radius);
        color: var(--muted);
      }
      h3 {
        margin: 0;
        color: var(--text);
        font-size: var(--fs-lg);
        font-weight: var(--fw-strong);
      }
      p {
        margin: 0;
        max-width: 60ch;
      }
      .error {
        border-style: solid;
        border-color: rgb(var(--bad-rgb) / 0.5);
      }
      .error h3 {
        color: var(--bad);
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-2);
        margin-top: var(--sp-2);
      }
      /* The shared .spin (controlStyles), a step larger and in the accent. */
      .loading .spin {
        width: var(--sp-4);
        height: var(--sp-4);
        color: var(--accent);
      }
      /* Compact (polish G4 p3-15): one row inside a panel, the message then the action inline. */
      .box.compact {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--sp-2) var(--sp-3);
        padding: var(--sp-2) var(--sp-3);
        font-size: var(--fs-sm);
      }
      .compact h3 {
        font-size: var(--fs-md);
      }
      .compact p {
        flex: 1 1 24ch;
      }
      .compact .actions {
        margin-top: 0;
      }
    `,
  ];

  @property({ reflect: true }) kind: StateKind = 'empty';
  @property() heading = '';
  @property() message = '';
  /** One row with the action inline, for an empty list inside a panel. */
  @property({ type: Boolean, reflect: true }) compact = false;
  /** An error that retrying cannot fix (the item was deleted): the slotted action only. */
  @property({ type: Boolean, attribute: 'no-retry' }) noRetry = false;

  override render() {
    if (this.kind === 'loading') {
      return html`<div class="box loading" role="status" aria-busy="true">
        <span class="spin" aria-hidden="true"></span>
        <h3>${this.heading || 'Loading…'}</h3>
        ${this.message ? html`<p>${this.message}</p>` : nothing}
      </div>`;
    }
    if (this.kind === 'error') {
      return html`<div class="box error" role="alert">
        <h3><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon> ${this.heading || 'Something went wrong'}</h3>
        ${this.message ? html`<p>${this.message}</p>` : nothing}
        <div class="actions">
          ${this.noRetry
            ? nothing
            : html`<button type="button" class="btn retry" @click=${() => this.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }))}>
                <sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry
              </button>`}
          <slot name="action"></slot>
        </div>
      </div>`;
    }
    return html`<div class="box empty ${this.compact ? 'compact' : ''}">
      ${this.heading || !this.compact ? html`<h3>${this.heading}</h3>` : nothing}
      ${this.message ? html`<p>${this.message}</p>` : nothing}
      <div class="actions"><slot name="action"></slot></div>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-state': HudState;
  }
}
