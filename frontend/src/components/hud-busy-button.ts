import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { ApiError, isAbort } from '../api';
import { announce } from '../lib/announce';
import { formatElapsed } from '../lib/time';
import { controlStyles, type ButtonSize, type ButtonVariant } from './styles';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

export type BusyAction = (signal: AbortSignal) => Promise<unknown>;

const TICK_MS = 500;

/**
 * The async-action pattern every server call goes through:
 * busy (aria-busy, acts once), elapsed time after 1 s, Cancel for long waits (aborts the request and
 * fires `hud-cancel` so the stage can call a server-side cancel), and an inline error with Retry.
 * A refusal (a 4xx the same request can't pass) shows the cause with no Retry (audit round 8, V4);
 * `no-inline-error` leaves the error to the host (an action-error banner, V3).
 * Fires `hud-done` with the action's result and `hud-error` with the error.
 */
@customElement('hud-busy-button')
export class HudBusyButton extends LitElement {
  static override styles = [
    controlStyles,
    css`
      :host {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .elapsed {
        color: var(--muted);
        font-size: var(--fs-sm);
        font-variant-numeric: tabular-nums;
      }
      .note {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .error {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-2);
        margin: 0;
        color: var(--bad);
        font-size: var(--fs-sm);
      }
    `,
  ];

  @property() label = '';
  @property({ attribute: 'busy-label' }) busyLabel = '';
  @property({ attribute: 'done-message' }) doneMessage = '';
  @property({ reflect: true }) variant: ButtonVariant = 'secondary';
  @property({ reflect: true }) size: ButtonSize = 'md';
  @property() icon = '';
  @property({ type: Boolean }) cancellable = false;
  /** The host shows the failure (e.g. a `hud-error` banner under the button): no inline error here. */
  @property({ type: Boolean, attribute: 'no-inline-error' }) noInlineError = false;
  @property({ type: Boolean, reflect: true }) disabled = false;
  @property({ attribute: false }) action: BusyAction | null = null;
  /** A `data-tutorial` anchor for the button itself (a tutorial step can point at it). */
  @property({ attribute: false }) anchor = '';

  @state() private phase: 'idle' | 'busy' | 'error' = 'idle';
  @state() private elapsedMs = 0;
  @state() private error = '';
  @state() private retryable = true;
  @state() private note = '';

  private ctrl: AbortController | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private started = 0;

  get busy(): boolean {
    return this.phase === 'busy';
  }

  /** Run the action (what a click does). Ignored while busy: one request per activation. */
  async run(): Promise<void> {
    if (this.phase === 'busy' || this.disabled || !this.action) return;
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    this.phase = 'busy';
    this.error = '';
    this.note = '';
    this.started = Date.now();
    this.elapsedMs = 0;
    this.timer = setInterval(() => {
      this.elapsedMs = Date.now() - this.started;
    }, TICK_MS);
    try {
      const result = await this.action(ctrl.signal);
      if (this.ctrl !== ctrl) return;
      this.finish();
      if (this.doneMessage) announce(this.doneMessage);
      this.dispatchEvent(new CustomEvent('hud-done', { detail: result, bubbles: true, composed: true }));
    } catch (e) {
      // A newer run, or this button's own Cancel (which already settled): nothing more to do.
      if (this.ctrl !== ctrl || ctrl.signal.aborted) return;
      if (isAbort(e)) {
        // Cancelled from below, not by this button (round 13, G10): e.g. the tutorial ended while a
        // demo answer was on its way (sandbox.ts). Not a failure, but it must settle: no stuck
        // aria-busy and no timer left running.
        this.ctrl = null;
        this.finish();
        return;
      }
      this.finish();
      this.phase = 'error';
      // Announced by the inline role="alert" (not #sr-status too, so it is read once).
      this.error = e instanceof Error && e.message ? e.message : 'Something went wrong';
      this.retryable = !(e instanceof ApiError) || e.retryable;
      this.dispatchEvent(new CustomEvent('hud-error', { detail: e, bubbles: true, composed: true }));
    }
  }

  /** Abort the running action; the stage hears `hud-cancel` to call any server-side cancel. */
  cancel(): void {
    if (this.phase !== 'busy' || !this.ctrl) return;
    const refocus = this.hasFocusWithin();
    const ctrl = this.ctrl;
    this.ctrl = null;
    ctrl.abort();
    this.finish();
    this.note = 'Cancelled.';
    announce(`${this.label} cancelled`);
    this.dispatchEvent(new CustomEvent('hud-cancel', { bubbles: true, composed: true }));
    if (refocus) void this.focusMain();
  }

  /** Retry from the inline error: the error block is replaced, so keep keyboard focus on the main button. */
  private retry(): void {
    const refocus = this.hasFocusWithin();
    void this.run();
    if (refocus) void this.focusMain();
  }

  private hasFocusWithin(): boolean {
    return this.shadowRoot?.activeElement != null;
  }

  /** Cancel and Retry vanish on activation; move focus to the main button so it never drops to <body> (WCAG 2.4.3). */
  async focusMain(): Promise<void> {
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLButtonElement>('button.main')?.focus();
  }

  private finish(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.phase = 'idle';
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.timer) clearInterval(this.timer);
    this.ctrl?.abort();
  }

  override render() {
    const busy = this.phase === 'busy';
    const text = busy ? this.busyLabel || `${this.label}…` : this.label;
    return html`
      <button
        type="button"
        part="button"
        data-tutorial=${this.anchor || nothing}
        class="btn main ${this.variant} ${this.size}"
        aria-busy=${busy ? 'true' : 'false'}
        aria-disabled=${busy || this.disabled ? 'true' : 'false'}
        @click=${() => void this.run()}
      >
        ${busy ? html`<span class="spin" aria-hidden="true"></span>` : this.icon ? html`<sl-icon name=${this.icon} aria-hidden="true"></sl-icon>` : nothing}${text}
      </button>
      ${busy && this.elapsedMs >= 1000 ? html`<span class="elapsed" role="timer" aria-label="Elapsed">${formatElapsed(this.elapsedMs)}</span>` : nothing}
      ${busy && this.cancellable
        ? html`<button type="button" class="btn ghost sm cancel" aria-label="Cancel ${this.label}" @click=${() => this.cancel()}>Cancel</button>`
        : nothing}
      ${this.note && !busy ? html`<span class="note" role="status">${this.note}</span>` : nothing}
      ${this.phase === 'error' && !this.noInlineError
        ? html`<p class="error" role="alert">
            <span>${this.error}</span>
            ${this.retryable
              ? html`<button type="button" class="btn sm retry" @click=${() => this.retry()}>
                  <sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry
                </button>`
              : nothing}
          </p>`
        : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-busy-button': HudBusyButton;
  }
}
