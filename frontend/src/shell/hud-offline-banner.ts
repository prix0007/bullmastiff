import { LitElement, css, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { request } from '../api';
import { announce } from '../lib/announce';
import { BACK_ONLINE, OFFLINE_BANNER, online, watchNetwork } from '../lib/network';
import '../components/hud-error';

/**
 * desktop-first-run D10: the one app-wide offline banner. The host is a polite live region that is
 * always there (created empty, filled when the network drops), so the drop is read once. It has no
 * Retry and no Dismiss: it clears by itself on reconnect, with the announcement "Back online".
 * A drop the browser reports is confirmed by `GET /api/setup/status` when the server has it: a
 * server that says it is online wins (the browser can be wrong behind some VPNs).
 */
@customElement('hud-offline-banner')
export class HudOfflineBanner extends LitElement {
  static override styles = css`
    :host {
      display: block;
    }
    hud-error {
      margin: var(--sp-2, 8px) var(--sp-3, 12px) 0;
    }
  `;

  @state() private offline = !online.get();
  private off: (() => void) | null = null;
  private seq = 0;

  override connectedCallback(): void {
    super.connectedCallback();
    this.setAttribute('role', 'status');
    this.setAttribute('aria-live', 'polite');
    watchNetwork();
    this.offline = !online.get();
    this.off = online.subscribe((on) => void this.follow(on));
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.off?.();
    this.off = null;
  }

  private async follow(on: boolean): Promise<void> {
    const mine = ++this.seq;
    if (on) {
      if (this.offline) announce(BACK_ONLINE, { from: 'chrome' });
      this.offline = false;
      return;
    }
    this.offline = true;
    const confirmed = await serverSaysOnline();
    if (mine !== this.seq || !confirmed) return;
    // The server reached the internet: the browser's drop was a false alarm.
    this.offline = false;
    online.set(true);
  }

  override render() {
    if (!this.offline) return nothing;
    return html`<hud-error data-testid="offline-banner" variant="banner" role="presentation" no-retry no-dismiss .message=${OFFLINE_BANNER}></hud-error>`;
  }
}

/** true only when the server's setup status says it is online; any failure (or no endpoint) is false. */
async function serverSaysOnline(): Promise<boolean> {
  try {
    const s = await request<{ network?: { online?: boolean } }>('GET', '/api/setup/status');
    return s?.network?.online === true;
  } catch {
    return false;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-offline-banner': HudOfflineBanner;
  }
}
