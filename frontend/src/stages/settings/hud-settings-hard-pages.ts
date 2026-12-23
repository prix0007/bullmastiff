import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { live } from 'lit/directives/live.js';
import { api, isAbort } from '../../api';
import '../../components/hud-state';
import '../../components/hud-error';
import '../../components/hud-info-tip';
import '@shoelace-style/shoelace/dist/components/switch/switch.js';
import type SlSwitch from '@shoelace-style/shoelace/dist/components/switch/switch.js';

/** The info tip: what the switch does, and what it never does. */
export const HARD_PAGES_TIP =
  "Some job pages only show their text after scripts run. When a link can't be read any other way, open it in the separate auto-apply browser to read it. Never your everyday browser or its sign-ins. Off: paste the job description instead.";

/**
 * Settings → Job sources → "Read hard pages" (desktop-security-hardening D5): whether the job-link
 * fetch may fall back to the separate auto-apply browser. Off by default. A loader while it loads,
 * busy while saving, a failed save reverts with Retry, and the result is announced.
 */
@customElement('hud-settings-hard-pages')
export class HudSettingsHardPages extends LitElement {
  @property({ type: Boolean }) active = false;
  @state() private on: boolean | null = null;
  @state() private loadError = '';
  @state() private saving = false;
  @state() private saveError: { message: string; want: boolean } | null = null;
  @state() private liveText = '';

  override createRenderRoot() {
    return this;
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('active') && this.active) void this.load();
  }

  private async load(): Promise<void> {
    this.loadError = '';
    try {
      this.on = (await api.fetchFallback.get()).on;
    } catch (e) {
      if (isAbort(e)) return;
      this.loadError = e instanceof Error ? e.message : String(e);
    }
  }

  private async save(want: boolean, focusAfter = false): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    this.saveError = null;
    try {
      this.on = (await api.fetchFallback.set({ on: want })).on;
      this.say(`Read hard pages is ${this.on ? 'on' : 'off'}.`);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.saveError = { message, want };
      this.say(`Read hard pages was not saved: ${message}`);
    } finally {
      this.saving = false;
    }
    await this.updateComplete;
    if (this.saveError) {
      this.querySelector<HTMLElement & { focusRetry?: () => void }>('[data-testid="hard-pages-error"]')?.focusRetry?.();
    } else if (focusAfter) {
      this.querySelector<SlSwitch>('[data-testid="hard-pages-switch"]')?.focus();
    }
  }

  private say(text: string): void {
    this.liveText = '';
    setTimeout(() => (this.liveText = text), 30);
  }

  private renderBody() {
    if (this.on === null) {
      return this.loadError
        ? html`<hud-error variant="block" data-testid="hard-pages-load-error" heading="Couldn't load this setting" message=${this.loadError} @hud-retry=${() => void this.load()}></hud-error>`
        : html`<hud-state kind="loading" data-testid="hard-pages-loading" heading="Loading…"></hud-state>`;
    }
    return html`<div class="actions hard-pages-row" data-testid="hard-pages-row" aria-busy=${this.saving ? 'true' : 'false'}>
        <sl-switch
          data-testid="hard-pages-switch"
          aria-describedby="hard-pages-hint"
          .checked=${live(this.on)}
          ?disabled=${this.saving}
          @sl-change=${(e: Event) => void this.save((e.target as SlSwitch).checked)}
          >Read hard pages</sl-switch
        >
        <hud-info-tip label="About Read hard pages" text=${HARD_PAGES_TIP}></hud-info-tip>
        ${this.saving ? html`<span class="note" role="status"><span class="spin" aria-hidden="true"></span> Saving…</span>` : nothing}
      </div>
      <p class="hint" id="hard-pages-hint">Uses the separate auto-apply browser.</p>
      ${this.saveError
        ? html`<hud-error
            variant="banner"
            no-dismiss
            data-testid="hard-pages-error"
            retry-testid="hard-pages-retry"
            heading="Not saved"
            message=${this.saveError.message}
            @hud-retry=${() => void this.save(this.saveError?.want ?? !this.on, true)}
          ></hud-error>`
        : nothing}`;
  }

  override render() {
    return html`<section class="panel" data-testid="hard-pages-panel" aria-labelledby="h-hard-pages">
      <h2 id="h-hard-pages">Job links</h2>
      ${this.renderBody()}
      <div class="sr-only" data-testid="hard-pages-live" role="status" aria-live="polite">${this.liveText}</div>
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-settings-hard-pages': HudSettingsHardPages;
  }
}
