import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { live } from 'lit/directives/live.js';
import { styleProps } from '../../lib/style-props';
import { SignalController } from '../../lib/signal-controller';
import { formatElapsed } from '../../lib/time';
import { learningView, switchHint } from './learning-model';
import { learning } from './learning-store';
import '../../components/hud-error';
import '../../components/hud-chip';
import '../../components/hud-info-tip';

/**
 * "Learning from your feedback": labelled events towards the 30 a model needs, the last gate
 * decision in plain words, the "Use learned ranking" switch, and Retrain now (progress with elapsed
 * time, Cancel, an inline error with Retry). Shown in Settings → Learning and under Preferences;
 * only the instance in the visible tab renders, so ids stay unique.
 */
@customElement('hud-settings-learning')
export class HudSettingsLearning extends LitElement {
  @property({ type: Boolean }) active = false;

  private readonly status = new SignalController(this, learning.status);
  private readonly loadError = new SignalController(this, learning.loadError);
  private readonly loading = new SignalController(this, learning.loading);
  private readonly error = new SignalController(this, learning.error);
  private readonly note = new SignalController(this, learning.note);
  private readonly liveText = new SignalController(this, learning.live);
  private readonly retraining = new SignalController(this, learning.retraining);
  private readonly elapsed = new SignalController(this, learning.elapsedMs);
  private readonly saving = new SignalController(this, learning.saving);
  private readonly focusReq = new SignalController(this, learning.focus);

  override createRenderRoot() {
    return this;
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('active') && this.active) void learning.load();
  }

  override updated(): void {
    const want = this.focusReq.value;
    if (!this.active || !want) return;
    learning.focus.set(null);
    if (want === 'retry') this.querySelector<HTMLElement & { focusRetry?: () => void }>('[data-testid="learning-error"]')?.focusRetry?.();
    else this.querySelector<HTMLElement>('[data-testid="learning-retrain"]')?.focus();
  }

  private retrainClick(): void {
    if (this.retraining.value) return;
    void learning.retrain();
  }

  override render() {
    if (!this.active) return nothing;
    const st = this.status.value;
    const v = st ? learningView(st) : null;
    const busy = this.retraining.value;
    const saving = this.saving.value;
    const checked = saving ?? !!st?.use_learned;
    const err = this.error.value;
    // A failed first load is the error alone, as on every stage (audit round 5, T5 and S3).
    if (!st && this.loadError.value && !this.loading.value) {
      return html`<section class="panel learning" aria-labelledby="h-learning" data-testid="learning-panel">
        <h2 id="h-learning">Learning from your feedback</h2>
        <hud-error variant="block" data-testid="learning-load-error" heading="Couldn't load what the ranking learned" message=${this.loadError.value} @hud-retry=${() => void learning.load()}></hud-error>
      </section>`;
    }
    // Until the status arrives the switch and Retrain are disabled: they would show a wrong state (T5).
    const pending = !st;
    return html`<section class="panel learning" aria-labelledby="h-learning" data-testid="learning-panel" aria-busy=${pending ? 'true' : 'false'}>
      <h2 id="h-learning">Learning from your feedback</h2>
      <div class="learning-head">
        ${pending
          ? html`<span class="learning-state loading" data-testid="learning-loading" role="status" aria-busy="true"><span class="spin" aria-hidden="true"></span>Loading what the ranking learned…</span>`
          : html`<hud-chip class="learning-state" tone=${v?.learned ? 'ok' : 'neutral'} data-testid="learning-state">${v?.state ?? ''}</hud-chip>`}
        <span class="note" data-testid="learning-signals">${v?.signals ?? ''}</span>
      </div>
      <p class="hint" id="learning-what">
        Save, Dismiss, builds and Pipeline moves teach the ranking what you like.<hud-info-tip
          label="About learning"
          text="Save, Dismiss, builds and moving an application to Applied, Interview or Offer teach the ranking what you like (a rejection is the employer's call, so it is not counted). A model learned from them ranks your searches only when it beats your weights on your newest feedback by 0.03 AUC or more; otherwise your weights stay. It only reorders listings that pass your hard filters, and never changes your profile or resumes."
        ></hud-info-tip>
      </p>
      <div class="learning-progress" data-tutorial="learning-progress">
        <div
          class="learning-track"
          data-testid="learning-progress"
          role="progressbar"
          aria-label="Labelled events towards a learned model"
          aria-valuemin="0"
          aria-valuemax=${v?.valueMax ?? 30}
          aria-valuenow=${v?.valueNow ?? 0}
          aria-valuetext=${v?.count ?? nothing}
        >
          <span style=${styleProps({ width: `${Math.round(v?.pct ?? 0)}%` })}></span>
        </div>
        <span class="note" data-testid="learning-count">${v?.count ?? ''}</span>
      </div>
      <p class="learning-decision" data-testid="learning-decision">${v?.decision ?? ''}</p>
      <sl-switch
        id="learning-use"
        data-testid="learning-use"
        data-tutorial="learning-use"
        aria-busy=${saving !== null ? 'true' : 'false'}
        .checked=${live(checked)}
        .disabled=${!st}
        @sl-change=${(e: Event) => {
          void learning.setUseLearned((e.currentTarget as HTMLInputElement).checked);
          this.requestUpdate();
        }}
        >Use learned ranking when it passes the check
        <span slot="help-text" id="learning-use-hint" data-testid="learning-use-hint">${switchHint(checked, st)}</span>
      </sl-switch>
      <div class="actions">
        <button
          type="button"
          class="btn"
          data-testid="learning-retrain"
          data-tutorial="learning-retrain"
          aria-busy=${busy ? 'true' : 'false'}
          aria-disabled=${busy ? 'true' : 'false'}
          ?disabled=${pending}
          @click=${() => this.retrainClick()}
        >
          ${busy
            ? html`<span class="spin" aria-hidden="true"></span>Retraining… ${formatElapsed(this.elapsed.value)}`
            : html`<sl-icon name="arrow-repeat" aria-hidden="true"></sl-icon>Retrain now`}
        </button>
        <button type="button" class="btn ghost" data-testid="learning-cancel" data-tutorial="learning-cancel" aria-label="Cancel the retrain" ?hidden=${!busy} @click=${() => learning.cancel()}>Cancel</button>
      </div>
      ${err
        ? html`<hud-error
            variant="banner"
            data-testid="learning-error"
            retry-testid="learning-error-retry"
            heading=${err.message}
            @hud-retry=${() => {
              learning.error.set(null);
              err.retry();
            }}
            @hud-dismiss=${() => learning.error.set(null)}
          ></hud-error>`
        : nothing}
      <p class="note" data-testid="learning-note" role="status">${this.note.value}</p>
      <div class="sr-only" data-testid="learning-live" role="status" aria-live="polite">${this.liveText.value}</div>
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-settings-learning': HudSettingsLearning;
  }
}
