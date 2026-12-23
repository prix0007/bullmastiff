import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { api } from '../api';
import { IS_MAC } from '../lib/keys';
import { controlStyles } from './styles';

/**
 * How to allow the auto-apply browser on a Mac. Bullmastiff starts the browser, so when the browser
 * updates its own app files macOS blames Bullmastiff: it blocks the change, says Bullmastiff "was
 * prevented from modifying apps", and only the user can allow it, under App Management.
 * `open` shows the steps at once (after a failed test). Nothing is shown on other systems.
 */
@customElement('hud-browser-permission')
export class HudBrowserPermission extends LitElement {
  static override styles = [
    controlStyles,
    css`
      :host {
        display: block;
        margin-block: var(--sp-3);
      }
      summary {
        cursor: pointer;
        min-height: var(--target-min);
      }
      p,
      ol {
        margin: var(--sp-2) 0;
        max-width: 68ch;
      }
      ol {
        padding-inline-start: var(--sp-5);
      }
      li + li {
        margin-top: var(--sp-1);
      }
      .note {
        color: var(--muted);
      }
    `,
  ];

  @property({ type: Boolean }) open = false;
  /** Tests set it; elsewhere it is this computer. */
  @property({ attribute: false }) mac = IS_MAC;
  @state() private error = '';

  private async openSettings(): Promise<void> {
    this.error = '';
    try {
      await api.apply.openBrowserPermission();
    } catch {
      this.error = "Couldn't open System Settings. Follow step 1 yourself.";
    }
  }

  override render() {
    if (!this.mac) return nothing;
    return html`<details ?open=${this.open} data-testid="browser-permission">
      <summary>Did macOS block it? Allow Bullmastiff</summary>
      <p>If the browser opened, you can leave this off. If macOS stopped it:</p>
      <ol>
        <li>Open <strong>System Settings → Privacy &amp; Security → App Management</strong>.</li>
        <li>Turn on <strong>Bullmastiff</strong>, or your terminal app if you started it from there.</li>
        <li>Quit Bullmastiff, open it again, then run the test here.</li>
      </ol>
      <button type="button" class="btn" data-testid="browser-permission-open" @click=${() => void this.openSettings()}>Open App Management</button>
      <p role="alert" data-testid="browser-permission-error">${this.error}</p>
      <p class="note">It happens when the browser updates itself: macOS counts that as Bullmastiff.</p>
    </details>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-browser-permission': HudBrowserPermission;
  }
}
