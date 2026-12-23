import { LitElement, css, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { isAbort } from '../../api';
import { controlStyles } from '../../components/styles';
import { announce } from '../../lib/announce';
import { emit, HUD_EVENTS } from '../../lib/events';
import { onSandboxChange } from '../../lib/sandbox-events';
import { toasts } from '../../lib/toast';
import { trackingApi, type TrackingSettings } from '../../lib/tracking-api';
import { checkMessage, waitingCount } from '../../lib/tracking-model';
import { syncLine } from './pipeline-model';
import '../../components/hud-info-tip';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';

/** The relative times tick, and the status is read again, once a minute. */
const TICK_MS = 60_000;

/**
 * The Pipeline's Gmail sync line (pipeline-gmail-sync-status): "Gmail synced 4m ago · next in ~11m"
 * and Check now. Hidden without a connected Gmail (or a server without tracking). It re-reads
 * `GET /api/tracking` each minute while shown, after a check, and when the bell or the board is told
 * to reload; Check now reloads the board and the bell itself.
 */
@customElement('hud-pipeline-sync')
export class HudPipelineSync extends LitElement {
  static override styles = [
    controlStyles,
    css`
      :host {
        display: inline-flex;
        min-width: 0;
      }
      :host([hidden]) {
        display: none;
      }
      .sync {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0 var(--sp-1);
        min-width: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
        line-height: var(--lh);
      }
      /* no-hidden-text pipeline-2 (D3): a long address or URL in the error tip wraps inside it. */
      hud-info-tip {
        overflow-wrap: anywhere;
      }
      .warn {
        color: var(--warn);
      }
      .waiting {
        color: var(--accent);
        font-weight: var(--fw-strong);
      }
      time {
        border-radius: var(--radius);
        text-decoration: underline dotted;
        text-underline-offset: 2px;
      }
      time:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
    `,
  ];

  @state() private s: TrackingSettings | null = null;
  @state() private now = Date.now();
  @state() private busy = false;
  /** Application emails that wait for the user (gmail-ack-flow): suggestions and Needs you. */
  @state() private waiting = 0;
  /** gmail-agent-pipeline: emails waiting for the agent (AI off, a limit, offline, this check's budget). */
  @state() private agent = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private offSandbox: (() => void) | null = null;
  private seq = 0;
  private readonly reload = () => void this.load();

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(HUD_EVENTS.notificationsRefresh, this.reload);
    window.addEventListener(HUD_EVENTS.appsChanged, this.reload);
    this.offSandbox = onSandboxChange(this.reload);
    this.timer = setInterval(() => {
      this.now = Date.now();
      // Only while the Pipeline is on screen (a hidden stage has no layout box).
      if (document.visibilityState === 'visible' && this.getClientRects().length) void this.load();
    }, TICK_MS);
    void this.load();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener(HUD_EVENTS.notificationsRefresh, this.reload);
    window.removeEventListener(HUD_EVENTS.appsChanged, this.reload);
    this.offSandbox?.();
    if (this.timer) clearInterval(this.timer);
  }

  async load(): Promise<void> {
    const n = ++this.seq;
    try {
      const r = await trackingApi.overview();
      if (n !== this.seq) return;
      this.s = r.settings;
      this.waiting = r.needs_you ?? waitingCount(r.items ?? []);
      this.agent = r.waiting ?? 0;
    } catch (e) {
      // Best effort: a server without tracking (404) or a failure leaves the line hidden.
      if (isAbort(e) || n !== this.seq) return;
      this.s = null;
    }
    this.now = Date.now();
  }

  private async check(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const r = await trackingApi.check();
      const msg = checkMessage(r);
      announce(msg);
      toasts.show({ message: msg, variant: r.moved || r.needs_you ? 'ok' : 'info', key: 'gmail-tracking-check' });
      emit(HUD_EVENTS.notificationsRefresh);
      emit(HUD_EVENTS.appsChanged);
    } catch (e) {
      if (isAbort(e)) return;
      const msg = `Gmail check failed: ${e instanceof Error ? e.message : String(e)}`;
      announce(msg);
      toasts.show({ message: msg, variant: 'error', key: 'gmail-tracking-check' });
    } finally {
      this.busy = false;
    }
    await this.load();
  }

  protected override willUpdate(): void {
    this.hidden = syncLine(this.s, this.now).kind === 'hidden';
  }

  override render() {
    const l = syncLine(this.busy && this.s ? { ...this.s, running: true } : this.s, this.now);
    if (l.kind === 'hidden') return nothing;
    const text = l.rel
      ? html`${l.text.slice(0, -l.rel.length)}<sl-tooltip content=${l.full} data-testid="gmail-sync-tip"
            ><time tabindex="0" datetime=${new Date(l.at!).toISOString()} data-testid="gmail-sync-time" aria-label="${l.rel}, ${l.full}">${l.rel}</time></sl-tooltip
          >`
      : l.text;
    const checking = l.kind === 'checking';
    return html`<div class="sync" role="group" aria-label="Gmail sync" data-testid="gmail-sync">
      ${l.kind === 'error' ? html`<sl-icon class="warn" name="exclamation-triangle" aria-hidden="true"></sl-icon>` : nothing}
      <span data-testid="gmail-sync-text">${text}</span>
      ${l.kind === 'error' ? html`<hud-info-tip data-testid="gmail-sync-error" label="Why the Gmail check failed" text="The last check failed: ${l.error}"></hud-info-tip>` : nothing}
      ${l.next ? html`<span aria-hidden="true">·</span><span data-testid="gmail-sync-next">${l.next}</span>` : nothing}
      ${this.waiting
        ? html`<a class="btn ghost sm waiting" href="#inbox-needs-you" data-testid="gmail-sync-waiting" aria-label="${this.waiting} application ${this.waiting === 1 ? 'email' : 'emails'} waiting for you in Inbox"
            ><sl-icon name="envelope-exclamation" aria-hidden="true"></sl-icon>${this.waiting} waiting for you</a
          >`
        : nothing}
      ${this.agent
        ? html`<a class="btn ghost sm" href="#inbox-log-waiting" data-testid="gmail-sync-agent" aria-label="${this.agent} application ${this.agent === 1 ? 'email' : 'emails'} waiting for the agent in Inbox"
            ><sl-icon name="hourglass-split" aria-hidden="true"></sl-icon>${this.agent} waiting for the agent</a
          >`
        : nothing}
      ${l.kind === 'off'
        ? html`<a class="btn ghost sm" href="#settings-connections-gmail" data-testid="gmail-sync-settings" aria-label="Gmail tracking settings"><sl-icon name="gear" aria-hidden="true"></sl-icon>Settings</a>`
        : html`<button type="button" class="btn ghost sm" data-testid="gmail-sync-check" aria-busy=${checking ? 'true' : 'false'} @click=${() => void this.check()}>
            <sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>${checking ? 'Checking…' : 'Check now'}
          </button>`}
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-pipeline-sync': HudPipelineSync;
  }
}
