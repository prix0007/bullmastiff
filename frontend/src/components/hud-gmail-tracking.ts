import { LitElement, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { ApiError, isAbort } from '../api';
import { trackingApi, type TrackingSettings } from '../lib/tracking-api';
import { AI_SETTINGS_HREF } from '../lib/ai-copy';
import { checkMessage, statusLine, thresholdError } from '../lib/tracking-model';
import { BusyController, busyButton } from './busy-controller';
import { toasts } from '../lib/toast';
import { announce } from '../lib/announce';
import { emit, HUD_EVENTS } from '../lib/events';
import { onSandboxChange } from '../lib/sandbox-events';
import './hud-info-tip';

const MIN = 5;
const MAX = 60;
/** Re-reads the status line while the panel is on screen (a background check may finish). */
const REFRESH_MS = 30_000;

/**
 * Settings → Connections, under a connected Gmail (track-applications-from-gmail): the switch
 * "Update missions from Gmail", the interval (5-60 minutes), "Move at" (50-99%, gmail-agent-pipeline:
 * the agent moves a mission at least this sure), one line when AI is off (emails wait), the status
 * line ("Last checked 3 min ago · 2 missions moved · 1 needs you") and Check now with progress. A
 * server without the feature (404) shows nothing. Light DOM: the Settings panel styles apply.
 */
@customElement('hud-gmail-tracking')
export class HudGmailTracking extends LitElement {
  @state() private s: TrackingSettings | null = null;
  @state() private saving = '';
  @state() private intervalErr = '';
  @state() private thresholdErr = '';
  @state() private loadErr = '';
  @state() private now = Date.now();
  /** From the overview: emails that need the user, and whether the agent can run. */
  @state() private needs = 0;
  @state() private ready = true;
  private readonly check = new BusyController(this, 'Check now');
  private timer: ReturnType<typeof setInterval> | null = null;
  private offSandbox: (() => void) | null = null;
  private gone = false;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.offSandbox = onSandboxChange(() => void this.load());
    this.timer = setInterval(() => {
      this.now = Date.now();
      if (document.visibilityState === 'visible') void this.load();
    }, REFRESH_MS);
    void this.load();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offSandbox?.();
    if (this.timer) clearInterval(this.timer);
  }

  async load(): Promise<void> {
    try {
      const r = await trackingApi.overview();
      this.s = r.settings;
      this.needs = r.needs_you ?? 0;
      this.ready = r.agent_ready !== false;
      this.now = Date.now();
      this.loadErr = '';
      this.gone = false;
    } catch (e) {
      if (isAbort(e)) return;
      if (e instanceof ApiError && e.status === 404) {
        this.gone = true;
        this.s = null;
      } else {
        this.loadErr = e instanceof Error ? e.message : String(e);
      }
    }
  }

  private async save(body: Partial<Pick<TrackingSettings, 'enabled' | 'interval_min' | 'ai_match_threshold'>>, what: string): Promise<void> {
    if (this.saving) return;
    this.saving = what;
    try {
      const r = await trackingApi.saveSettings(body);
      this.s = r.settings;
      toasts.show({ message: `${what} saved`, variant: 'ok', key: 'gmail-tracking' });
    } catch (e) {
      if (isAbort(e)) return;
      toasts.show({ message: `Not saved: ${e instanceof Error ? e.message : String(e)}`, variant: 'error', key: 'gmail-tracking', action: { label: 'Retry', run: () => void this.save(body, what) } });
      void this.load();
    } finally {
      this.saving = '';
    }
  }

  private onInterval(input: HTMLInputElement): void {
    const v = Number(input.value);
    if (input.value.trim() === '' || !Number.isInteger(v) || v < MIN || v > MAX) {
      this.intervalErr = `A whole number of minutes, ${MIN} to ${MAX}.`;
      return;
    }
    this.intervalErr = '';
    if (v !== this.s?.interval_min) void this.save({ interval_min: v }, 'Check interval');
  }

  private onThreshold(input: HTMLInputElement): void {
    this.thresholdErr = thresholdError(input.value);
    const v = Number(input.value) / 100;
    if (!this.thresholdErr && v !== this.s?.ai_match_threshold) void this.save({ ai_match_threshold: v }, 'Move at');
  }

  private runCheck(): void {
    void this.check.run(async (signal) => {
      const r = await trackingApi.check({ signal });
      const msg = checkMessage(r);
      toasts.show({ message: msg, variant: r.moved || r.needs_you ? 'ok' : 'info', key: 'gmail-tracking-check' });
      announce(msg);
      await this.load();
      emit(HUD_EVENTS.appsChanged);
      emit(HUD_EVENTS.notificationsRefresh);
      return r;
    });
  }

  override render() {
    if (this.gone) return nothing;
    const s = this.s;
    if (!s) {
      return this.loadErr
        ? html`<p class="hint" role="alert" data-testid="tracking-load-error">Mission updates: ${this.loadErr} <button type="button" class="btn sm" @click=${() => void this.load()}>Retry</button></p>`
        : html`<p class="hint" role="status">Loading mission updates…</p>`;
    }
    const busy = !!this.saving;
    const checking = this.check.busy || s.running;
    return html`<div class="tracking" role="group" aria-labelledby="h-tracking" data-testid="gmail-tracking">
      <h3 id="h-tracking" class="sub-head">Mission updates</h3>
      <div class="switch-row">
        <label class="switch" data-testid="tracking-switch">
          <input
            type="checkbox"
            role="switch"
            data-testid="tracking-switch-input"
            .checked=${s.enabled}
            ?disabled=${busy || !s.gmail_connected}
            aria-describedby="tracking-status"
            @change=${(e: Event) => void this.save({ enabled: (e.target as HTMLInputElement).checked }, 'Mission updates')}
          />
          <span>Update missions from Gmail</span>
        </label>
        <hud-info-tip
          data-testid="tracking-tip"
          label="About updating missions from Gmail"
          text="The AI agent reads every new inbox email: the sender's domain, the subject and the start of the body, with addresses, numbers and links hidden. It moves a mission when it is sure and the email names it: to Applied, Interview, Rejected or Offer, each with Undo. Everything else waits for you. Every decision and its reason is in Inbox's log. Mail stays unread and untouched."
        ></hud-info-tip>
      </div>
      <div class="field tracking-interval">
        <label class="field-label" for="tracking-interval">Check every (minutes)</label>
        <input
          id="tracking-interval"
          class="field-input"
          data-testid="tracking-interval"
          type="number"
          inputmode="numeric"
          min=${MIN}
          max=${MAX}
          step="1"
          .value=${String(s.interval_min)}
          ?disabled=${busy || !s.enabled}
          aria-invalid=${this.intervalErr ? 'true' : 'false'}
          aria-describedby=${this.intervalErr ? 'tracking-interval-err' : nothing}
          @change=${(e: Event) => this.onInterval(e.target as HTMLInputElement)}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              this.onInterval(e.target as HTMLInputElement);
            }
          }}
        />
        ${this.intervalErr
          ? html`<p class="field-error" id="tracking-interval-err" data-testid="tracking-interval-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.intervalErr}</p>`
          : nothing}
      </div>
      <div class="switch-row">
        <label class="ai-at" for="tracking-threshold">Move at</label>
        <input
          id="tracking-threshold"
          class="field-input"
          data-testid="tracking-threshold"
          type="number"
          inputmode="numeric"
          min="50"
          max="99"
          step="1"
          .value=${String(Math.round((s.ai_match_threshold ?? 0.8) * 100))}
          ?disabled=${busy || !s.enabled}
          aria-invalid=${this.thresholdErr ? 'true' : 'false'}
          aria-describedby=${this.thresholdErr ? 'tracking-threshold-err' : nothing}
          @change=${(e: Event) => this.onThreshold(e.target as HTMLInputElement)}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              this.onThreshold(e.target as HTMLInputElement);
            }
          }}
        /><span aria-hidden="true">%</span>
        <hud-info-tip
          label="About Move at"
          text="The agent moves a mission only when it is at least this sure and the email names the mission. Less sure, the email needs you; from 40% its mission is pre-selected in Add to mission."
        ></hud-info-tip>
        ${this.thresholdErr
          ? html`<p class="field-error" id="tracking-threshold-err" data-testid="tracking-threshold-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.thresholdErr}</p>`
          : nothing}
      </div>
      ${this.ready ? nothing : html`<p class="hint" data-testid="tracking-ai-off">Emails wait until AI is on. <a href=${AI_SETTINGS_HREF}>AI settings</a></p>`}
      <p class="state-sub ${s.last_error ? 'fail' : ''}" id="tracking-status" data-testid="tracking-status" role="status">${checking ? 'Checking…' : statusLine(s, this.now, this.needs)}</p>
      <div class="actions">
        ${busyButton(this.check, {
          testid: 'tracking-check',
          label: 'Check now',
          busyLabel: 'Checking…',
          icon: 'arrow-clockwise',
          size: 'sm',
          disabled: !s.gmail_connected,
          title: s.gmail_connected ? 'Check Gmail for application emails now' : 'Connect Gmail first',
          onRun: () => this.runCheck(),
        })}
        <a class="btn sm ghost" data-testid="tracking-see-emails" href="#inbox"><sl-icon name="inbox" aria-hidden="true"></sl-icon>See application emails</a>
      </div>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-gmail-tracking': HudGmailTracking;
  }
}
