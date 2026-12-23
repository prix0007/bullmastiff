import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { controlStyles } from './styles';
import { isSessionEnded } from '../api';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

export type ErrorVariant = 'block' | 'banner';

/**
 * The one error pattern of the HUD (audit round 5, T2). The host is the `role="alert"`.
 *
 * - **block**: a first load that failed, nothing else on screen: icon, title ("Couldn't load X"),
 *   the cause in plain words, and Retry.
 * - **banner**: a refresh or an action that failed over data still on screen: one line
 *   ("<heading>: <cause>. <note>") with Retry and Dismiss. Dismiss hides it until the error changes.
 *
 * Events: `hud-retry` (Retry) and `hud-dismiss` (Dismiss), both bubbling and composed.
 */
@customElement('hud-error')
export class HudError extends LitElement {
  static override shadowRootOptions = { ...LitElement.shadowRootOptions, delegatesFocus: true };
  static override styles = [
    controlStyles,
    css`
      /* Room under every error, so Retry never touches the next heading (audit round 5, T9). */
      :host {
        display: block;
        min-width: 0;
        margin-block-end: var(--sp-4);
      }
      .block {
        display: grid;
        justify-items: start;
        gap: var(--sp-2);
        padding: var(--sp-6);
        border: 1px solid rgb(var(--bad-rgb) / 0.5);
        border-radius: var(--radius);
        color: var(--muted);
      }
      h3 {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        margin: 0;
        color: var(--bad);
        font-size: var(--fs-lg);
        font-weight: var(--fw-strong);
      }
      p {
        margin: 0;
        max-width: 60ch;
        overflow-wrap: anywhere;
      }
      /* The banner stacks: the text gets the full width, the buttons go under it (T3). */
      .banner {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        gap: var(--sp-2);
        padding: var(--sp-2) var(--sp-3);
        border: 1px solid rgb(var(--bad-rgb) / 0.6);
        border-radius: var(--radius);
        background: rgb(var(--bad-rgb) / 0.08);
        color: var(--text);
        font-size: var(--fs-sm);
      }
      /* The line takes the banner's width, and a long unbroken token in the message (a path, a URL)
         wraps inside it instead of running past the edge (no-hidden-text outreach-2). */
      .banner .line {
        display: flex;
        align-self: stretch;
        align-items: baseline;
        gap: var(--sp-2);
        min-width: 0;
      }
      .banner .msg {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .banner .line sl-icon {
        color: var(--bad);
        font-size: var(--fs-md);
        transform: translateY(1px);
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-2);
      }
      .block .actions {
        margin-top: var(--sp-2);
      }
    `,
  ];

  @property({ reflect: true }) variant: ErrorVariant = 'block';
  /** Block: the title. Banner: the lead ("Couldn't refresh the board"). */
  @property() heading = '';
  /** The cause, in plain words. */
  @property() message = '';
  /** Banner only: what is on screen meanwhile ("Showing what was loaded before."). */
  @property() note = '';
  /** false: no Retry (e.g. a send, where pressing the named confirm again is the retry). */
  @property({ type: Boolean, attribute: 'no-retry' }) noRetry = false;
  @property({ type: Boolean, attribute: 'no-dismiss' }) noDismiss = false;
  @property({ attribute: 'retry-label' }) retryLabel = 'Retry';
  @property({ attribute: 'retry-testid' }) retryTestid = '';
  @state() private dismissed = false;

  override connectedCallback(): void {
    super.connectedCallback();
    if (!this.hasAttribute('role')) this.setAttribute('role', 'alert');
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('message') || changed.has('heading') || changed.has('note')) this.dismissed = false;
    this.hidden = this.dismissed;
  }

  /** Move focus to Retry (after a failure the user caused, e.g. a switch that did not save). */
  focusRetry(): void {
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLButtonElement>('button.retry')?.focus());
  }

  private fire(name: 'hud-retry' | 'hud-dismiss'): void {
    this.dispatchEvent(new CustomEvent(name, { bubbles: true, composed: true }));
  }

  private retryBtn() {
    // After a 401 nothing can succeed until the window is reopened: no dead Retry (D1, 9.1).
    if (this.noRetry || isSessionEnded()) return nothing;
    return html`<button type="button" class="btn sm retry" data-testid=${this.retryTestid || nothing} @click=${() => this.fire('hud-retry')}>
      <sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>${this.retryLabel}
    </button>`;
  }

  override render() {
    if (this.variant === 'banner') {
      const lead = this.heading && this.message ? `${this.heading}: ${this.message}` : this.heading || this.message;
      const text = this.note ? `${lead.replace(/[.\s]+$/, '')}. ${this.note}` : lead;
      return html`<div class="banner" part="box">
        <div class="line"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon><span class="cause msg">${text}</span></div>
        <div class="actions">
          ${this.retryBtn()}
          ${this.noDismiss
            ? nothing
            : html`<button
                type="button"
                class="btn sm ghost dismiss"
                aria-label="Dismiss the error"
                @click=${() => {
                  this.dismissed = true;
                  this.fire('hud-dismiss');
                }}
              >Dismiss</button>`}
          <slot name="action"></slot>
        </div>
      </div>`;
    }
    return html`<div class="block" part="box">
      <h3><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>${this.heading || 'Something went wrong'}</h3>
      ${this.message ? html`<p class="cause">${sentence(this.message)}</p>` : nothing}
      <div class="actions">${this.retryBtn()}<slot name="action"></slot></div>
    </div>`;
  }
}

/** A server cause as a sentence: its first letter upper case (audit round 9, W3). */
function sentence(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-error': HudError;
  }
}
