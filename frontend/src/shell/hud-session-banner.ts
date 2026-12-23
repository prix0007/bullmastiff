import { LitElement, css, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { SESSION_ENDED_MESSAGE, isSessionEnded, onSessionEnded } from '../api';
import '../components/hud-error';
import '../components/hud-info-tip';

const HOW_TO_REOPEN =
  'Nothing was lost. This window lost its sign-in to the local server (it restarted, or the page was opened without its one-time link). ' +
  'Quit Bullmastiff and open it again. Opened from a link? Open that link again.';

/**
 * desktop-security-hardening D1 / 9.1: the one app-wide "session ended" banner. The first 401 from
 * the API client shows it; it has no Retry (a retry cannot succeed) and no Dismiss, and is a polite
 * status, not an alert, so it never interrupts a screen reader mid-sentence.
 */
@customElement('hud-session-banner')
export class HudSessionBanner extends LitElement {
  static override styles = css`
    :host {
      display: block;
    }
    :host([hidden]) {
      display: none;
    }
    hud-error {
      margin: var(--sp-2, 8px) var(--sp-3, 12px) 0;
    }
  `;

  @state() private ended = isSessionEnded();

  override connectedCallback(): void {
    super.connectedCallback();
    onSessionEnded(() => (this.ended = true));
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    onSessionEnded(null);
  }

  override render() {
    if (!this.ended) return nothing;
    return html`<hud-error
      data-testid="session-ended"
      variant="banner"
      role="status"
      aria-live="polite"
      no-retry
      no-dismiss
      .message=${SESSION_ENDED_MESSAGE}
      ><hud-info-tip slot="action" label="How to reopen" .text=${HOW_TO_REOPEN}></hud-info-tip
    ></hud-error>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-session-banner': HudSessionBanner;
  }
}
