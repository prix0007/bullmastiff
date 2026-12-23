import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { live } from 'lit/directives/live.js';
import { isAbort } from '../../api';
import { aiApi, refusalCode, type AiProvider, type AiStatus, type AiUsage } from '../../lib/ai-api';
import { FOR_DEVELOPERS_TIP } from '../../lib/ai-copy';
import { aiLegacy, aiStatus, loadAiStatus, switchAiProvider } from '../../lib/ai-state';
import { announce } from '../../lib/announce';
import { onSandboxChange } from '../../lib/sandbox-events';
import { SignalController } from '../../lib/signal-controller';
import { formatElapsed } from '../../lib/time';
import { toasts } from '../../lib/toast';
import {
  CHECK_CANCEL_AFTER_MS,
  checkResult,
  costDetail,
  costLine,
  keyActions,
  keyRowText,
  OFF_BLOCKED,
  parseCap,
  providerOptions,
  providerRefusal,
  statusText,
  trimKey,
  type CheckView,
} from './ai-card-model';
import './hud-ai-models';
import '../../components/hud-error';
import '../../components/hud-info-tip';
import '../../components/hud-state';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

/** Light-DOM styles, adopted by the Settings stage (the CSP refuses <style> tags). */
export const aiCardStyles = css`
  hud-settings-ai {
    display: block;
  }
  hud-settings-ai .ai-provider {
    margin: 0 0 var(--sp-3);
    padding: 0;
    border: 0;
    display: grid;
    gap: var(--sp-1);
  }
  hud-settings-ai .ai-provider legend {
    padding: 0;
    margin-bottom: var(--sp-1);
    font-weight: var(--fw-strong);
  }
  hud-settings-ai .ai-option {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1) var(--sp-2);
    min-block-size: var(--target-min);
  }
  hud-settings-ai .ai-option label {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    min-block-size: var(--target-min);
    cursor: pointer;
  }
  hud-settings-ai .ai-option input[type='radio'] {
    inline-size: 1.1rem;
    block-size: 1.1rem;
    margin: 0;
    accent-color: var(--accent);
  }
  hud-settings-ai .ai-option input:disabled + span {
    color: var(--muted);
  }
  hud-settings-ai .ai-note {
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  hud-settings-ai .ai-key-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    font-variant-numeric: tabular-nums;
  }
  hud-settings-ai .ai-key-input {
    display: flex;
    gap: var(--sp-2);
    align-items: center;
  }
  hud-settings-ai .ai-key-input .field-input {
    flex: 1;
    min-inline-size: 0;
    font-family: var(--mono);
  }
  hud-settings-ai .ai-result {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    margin: var(--sp-1) 0 0;
    font-size: var(--fs-sm);
  }
  hud-settings-ai .ai-result.ok {
    color: var(--ok);
  }
  hud-settings-ai .ai-result.warn {
    color: var(--warn);
  }
  hud-settings-ai .ai-result.bad {
    color: var(--bad);
  }
  hud-settings-ai .ai-elapsed {
    color: var(--muted);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
  }
  hud-settings-ai .ai-cap {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
  }
  hud-settings-ai .ai-cap .field-input {
    inline-size: 8rem;
  }
  hud-settings-ai .ai-cap-unit {
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  hud-settings-ai .ai-cost {
    margin: var(--sp-3) 0 var(--sp-2);
    font-variant-numeric: tabular-nums;
  }
`;

const DISARM_MS = 8_000;
const TICK_MS = 250;

const PROVIDER_NAMES: Record<AiProvider, string> = { api: 'your API key', 'claude-code': 'Claude Code', off: '' };

/**
 * Settings → Connections → AI (desktop-ai-provider 8, 9.1; renamed from "Claude"): the provider as a
 * radio group (API key, Claude Code (your own install), Off) switched live, the API key kept in the
 * system keychain (only its last four characters shown) with Replace, Check and Remove, the cost
 * estimate and an optional monthly limit. Light DOM, so the Settings styles (.panel, .btn) apply.
 */
/** The check result's icon (both names are in the copied Bootstrap set; see test/icons.test.ts). */
const resultIcon = (tone: string): string => (tone === 'ok' ? 'check-circle' : 'exclamation-triangle');

@customElement('hud-settings-ai')
export class HudSettingsAi extends LitElement {
  @property({ type: Boolean }) active = false;

  @state() private loadError = '';
  @state() private today: AiUsage | null = null;
  @state() private month: AiUsage | null = null;
  @state() private usageError = false;
  /** The provider being switched to (the radio shows it while the request runs). */
  @state() private switching: AiProvider | '' = '';
  @state() private providerError = '';
  /** API key picked with no key yet: the radio shows it while the key is entered. */
  @state() private pendingApi = false;
  @state() private replacing = false;
  @state() private show = false;
  @state() private keyErr = '';
  @state() private checking = false;
  @state() private elapsed = 0;
  @state() private result: CheckView | null = null;
  @state() private saving = false;
  @state() private armed = false;
  @state() private removing = false;
  @state() private capErr = '';

  private readonly ai = new SignalController(this, aiStatus);
  private epoch = 0;
  private checkCtrl: AbortController | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private disarmTimer: ReturnType<typeof setTimeout> | null = null;
  private offSandbox: (() => void) | null = null;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.offSandbox = onSandboxChange(() => {
      this.epoch++;
      this.reset();
      if (this.active) void this.load();
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offSandbox?.();
    this.reset();
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('active') && this.active) void this.load();
  }

  private reset(): void {
    this.checkCtrl?.abort();
    this.stopTicker();
    this.disarm();
    this.checking = false;
    this.result = null;
    this.keyErr = '';
    this.providerError = '';
    this.pendingApi = false;
    this.replacing = false;
    this.show = false;
    this.capErr = '';
    this.today = this.month = null;
  }

  private get status(): AiStatus | null {
    return this.ai.value ?? null;
  }

  private async load(): Promise<void> {
    const epoch = this.epoch;
    this.loadError = '';
    try {
      await loadAiStatus();
    } catch (e) {
      if (epoch !== this.epoch || isAbort(e)) return;
      this.loadError = e instanceof Error ? e.message : String(e);
      return;
    }
    if (epoch === this.epoch) void this.loadUsage();
  }

  private async loadUsage(): Promise<void> {
    const epoch = this.epoch;
    try {
      const [today, month] = await Promise.all([aiApi.usage('today'), aiApi.usage('month')]);
      if (epoch !== this.epoch) return;
      this.today = today;
      this.month = month;
      this.usageError = false;
    } catch (e) {
      if (epoch !== this.epoch || isAbort(e)) return;
      this.usageError = true;
    }
  }

  private input(id: string): HTMLInputElement | null {
    return this.querySelector<HTMLInputElement>(`#${id}`);
  }

  private async focusKey(): Promise<void> {
    await this.updateComplete;
    const el = this.input('ai-key');
    el?.focus();
    el?.scrollIntoView?.({ block: 'nearest' });
  }

  // ------------------------------------------------------------------ provider

  private async pick(e: Event): Promise<void> {
    const radio = e.target as HTMLInputElement;
    const want = radio.value as AiProvider;
    const s = this.status;
    if (!s || this.switching || this.saving || this.removing) {
      // Busy: the radios stay enabled (aria-disabled) so focus never drops; the pick is undone.
      this.requestUpdate();
      return;
    }
    this.providerError = '';
    if (want === 'api' && !(s.api_ready ?? s.key.stored) && !aiLegacy()) {
      // Nothing to switch to yet: the key field opens, and saving the key turns the API key on.
      this.pendingApi = true;
      announce('Paste your Anthropic API key, then save it.');
      await this.focusKey();
      return;
    }
    this.pendingApi = false;
    if (want === s.provider) return;
    const epoch = this.epoch;
    const hadFocus = document.activeElement === radio || this.contains(document.activeElement);
    this.switching = want;
    try {
      const next = await switchAiProvider(want);
      if (epoch !== this.epoch) return;
      aiStatus.set(next);
      if (next.provider !== want) {
        // Before ai-core: API key with no developer key to fall back to, or Off over one.
        this.providerError = want === 'off' ? OFF_BLOCKED : providerRefusal('no_key');
        if (want === 'api') {
          this.pendingApi = true;
          void this.focusKey();
        }
        return;
      }
      const msg = want === 'off' ? 'AI is off.' : `AI is on, using ${PROVIDER_NAMES[want]}.`;
      toasts.show({ message: msg, variant: 'ok', key: 'ai' });
      void this.loadUsage();
    } catch (err) {
      if (epoch !== this.epoch || isAbort(err)) return;
      const code = refusalCode(err);
      this.providerError = providerRefusal(code, err instanceof Error ? `Couldn't switch: ${err.message}` : undefined);
      if (code === 'no_key') {
        this.pendingApi = true;
        void this.focusKey();
      }
    } finally {
      if (epoch === this.epoch) {
        this.switching = '';
        // The card re-renders for the new provider: keyboard users keep their place in the group,
        // on the option now checked (unless focus already moved on, e.g. to the key field).
        if (hadFocus)
          void this.updateComplete.then(() => {
            const active = document.activeElement;
            if (active && active !== document.body && this.contains(active)) return;
            this.querySelector<HTMLInputElement>('input[name="ai-provider"]:checked')?.focus();
          });
      }
    }
  }

  // ------------------------------------------------------------------ key

  private startTicker(): void {
    const started = Date.now();
    this.elapsed = 0;
    this.ticker = setInterval(() => (this.elapsed = Date.now() - started), TICK_MS);
  }

  private stopTicker(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }

  /** Check the typed key (in the form) or the saved one (from the key row). Costs no tokens. */
  private async check(fromField: boolean): Promise<void> {
    if (this.checking || this.saving) return;
    const key = fromField ? trimKey(this.input('ai-key')?.value ?? '') : null;
    if (fromField && !key) {
      this.keyErr = 'Paste your API key first.';
      await this.focusKey();
      return;
    }
    const epoch = this.epoch;
    const ctrl = new AbortController();
    this.checkCtrl = ctrl;
    this.checking = true;
    this.result = null;
    this.keyErr = '';
    this.startTicker();
    try {
      const r = await aiApi.checkKey(key, { signal: ctrl.signal });
      if (epoch !== this.epoch || ctrl !== this.checkCtrl) return;
      const view = checkResult(r.code);
      if (view.invalid && fromField) {
        this.keyErr = view.text;
        void this.focusKey();
      } else {
        this.result = view;
      }
    } catch (e) {
      if (epoch !== this.epoch) return;
      this.result = isAbort(e) || ctrl.signal.aborted ? { text: 'Check cancelled.', tone: 'warn', invalid: false, saveUnchecked: false } : { text: `Couldn't check the key: ${e instanceof Error ? e.message : String(e)}`, tone: 'bad', invalid: false, saveUnchecked: false };
    } finally {
      if (ctrl === this.checkCtrl) {
        this.checkCtrl = null;
        this.stopTicker();
        this.checking = false;
      }
    }
  }

  private cancelCheck(): void {
    this.checkCtrl?.abort();
    void this.updateComplete.then(() => this.querySelector<HTMLButtonElement>('[data-testid="ai-key-check"]')?.focus());
  }

  private async save(e?: Event): Promise<void> {
    e?.preventDefault();
    if (this.saving || this.checking) return;
    const key = trimKey(this.input('ai-key')?.value ?? '');
    if (!key) {
      this.keyErr = 'Paste your API key first.';
      await this.focusKey();
      return;
    }
    const epoch = this.epoch;
    this.saving = true;
    this.keyErr = '';
    this.result = null;
    try {
      const r = await aiApi.saveKey(key);
      if (epoch !== this.epoch) return;
      const field = this.input('ai-key');
      if (field) field.value = '';
      this.replacing = false;
      this.pendingApi = false;
      this.show = false;
      await loadAiStatus();
      if (epoch !== this.epoch) return;
      this.result = r.unchecked
        ? { text: `Saved without checking. ${checkResult(r.check).text}`, tone: 'warn', invalid: false, saveUnchecked: true }
        : { text: 'Key saved. AI uses your API key.', tone: 'ok', invalid: false, saveUnchecked: false };
      toasts.show({ message: 'API key saved in your keychain', variant: 'ok', key: 'ai' });
      void this.loadUsage();
      await this.updateComplete;
      this.querySelector<HTMLElement>('[data-testid="ai-key-replace"]')?.focus();
    } catch (err) {
      if (epoch !== this.epoch || isAbort(err)) return;
      const code = refusalCode(err);
      const view = checkResult(code);
      if (view.invalid || !code) {
        this.keyErr = code ? view.text : `Not saved: ${err instanceof Error ? err.message : String(err)}`;
        void this.focusKey();
      } else {
        this.result = { ...view, text: `Not saved. ${view.text}` };
      }
    } finally {
      if (epoch === this.epoch) this.saving = false;
    }
  }

  private disarm(): void {
    if (this.disarmTimer) clearTimeout(this.disarmTimer);
    this.disarmTimer = null;
    this.armed = false;
  }

  /** Two steps, like every destructive action: the first arms, the second removes. */
  private async removeKey(): Promise<void> {
    if (this.removing) return;
    if (!this.armed) {
      this.armed = true;
      announce('Press again to remove the API key');
      this.disarmTimer = setTimeout(() => this.disarm(), DISARM_MS);
      return;
    }
    this.disarm();
    const epoch = this.epoch;
    this.removing = true;
    this.result = null;
    try {
      await aiApi.removeKey();
      if (epoch !== this.epoch) return;
      await loadAiStatus();
      toasts.show({ message: 'API key removed from your keychain', variant: 'ok', key: 'ai' });
      await this.updateComplete;
      this.querySelector<HTMLElement>('#ai-key')?.focus();
    } catch (err) {
      if (epoch !== this.epoch || isAbort(err)) return;
      this.result = { text: `Not removed: ${err instanceof Error ? err.message : String(err)}`, tone: 'bad', invalid: false, saveUnchecked: false };
    } finally {
      if (epoch === this.epoch) this.removing = false;
    }
  }

  // ------------------------------------------------------------------ cap

  private savedCap(): number | null {
    return this.month?.cap ?? this.today?.cap ?? null;
  }

  private async commitCap(input: HTMLInputElement): Promise<void> {
    const { value, error } = parseCap(input.value);
    this.capErr = error;
    if (error || value === this.savedCap()) return;
    const epoch = this.epoch;
    try {
      await aiApi.setCap(value);
      if (epoch !== this.epoch) return;
      const set = (u: AiUsage | null) => (u ? { ...u, cap: value } : u);
      this.today = set(this.today);
      this.month = set(this.month);
      toasts.show({ message: value === null ? 'Monthly AI limit removed' : 'Monthly AI limit saved', variant: 'ok', key: 'ai' });
    } catch (err) {
      if (epoch !== this.epoch || isAbort(err)) return;
      this.capErr = `Not saved: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private revertCap(input: HTMLInputElement): void {
    const saved = this.savedCap();
    input.value = saved === null ? '' : String(saved);
    this.capErr = '';
  }

  // ------------------------------------------------------------------ render

  /** `demo`: a tutorial shows the choices, none usable (nothing is connected in a tutorial). */
  private renderProvider(s: AiStatus, demo = false) {
    const selected = this.switching || (this.pendingApi ? 'api' : s.provider);
    const busy = demo || !!this.switching || this.saving || this.removing;
    return html`<fieldset class="ai-provider" aria-busy=${this.switching ? 'true' : 'false'} aria-describedby=${this.providerError ? 'ai-provider-err' : nothing}>
        <legend>Provider</legend>
        ${providerOptions(s).map(
          (o) => html`<div class="ai-option">
            <label>
              <input
                type="radio"
                name="ai-provider"
                data-testid="ai-provider-${o.value}"
                .value=${o.value}
                .checked=${live(selected === o.value)}
                ?disabled=${o.disabled || demo}
                aria-disabled=${busy ? 'true' : nothing}
                aria-describedby=${o.note ? `ai-note-${o.value}` : nothing}
                @change=${(e: Event) => void this.pick(e)}
              /><span>${o.label}</span>
            </label>
            ${o.note ? html`<span class="ai-note" id="ai-note-${o.value}">${o.note}</span>` : nothing}
            ${o.value === 'api'
              ? html`<hud-info-tip label="About the API key" text="Recommended. Your key is kept in your system keychain and sent only to Anthropic. You pay Anthropic for what you use."></hud-info-tip>`
              : o.value === 'claude-code'
                ? html`<hud-info-tip label="About Claude Code" text="The app runs your own Claude Code install with no tools. Its use counts toward your Claude plan under Anthropic's terms."></hud-info-tip>`
                : nothing}
            ${this.switching === o.value ? html`<span class="ai-note"><span class="spin" aria-hidden="true"></span>Switching…</span>` : nothing}
          </div>`,
        )}
      </fieldset>
      ${this.providerError
        ? html`<p class="field-error" id="ai-provider-err" data-testid="ai-provider-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.providerError}</p>`
        : nothing}`;
  }

  private renderCheckButton(fromField: boolean) {
    return html`<button
        type="button"
        class="btn sm"
        data-testid="ai-key-check"
        aria-busy=${this.checking ? 'true' : 'false'}
        aria-disabled=${this.saving ? 'true' : 'false'}
        @click=${() => void this.check(fromField)}
      >
        ${this.checking ? html`<span class="spin" aria-hidden="true"></span>Checking…` : fromField ? 'Check key' : 'Check'}
      </button>
      ${this.checking && this.elapsed >= 1000 ? html`<span class="ai-elapsed" data-testid="ai-check-elapsed" role="timer" aria-label="Elapsed">${formatElapsed(this.elapsed)}</span>` : nothing}
      ${this.checking && this.elapsed >= CHECK_CANCEL_AFTER_MS
        ? html`<button type="button" class="btn sm ghost" data-testid="ai-check-cancel" aria-label="Cancel the key check" @click=${() => this.cancelCheck()}>Cancel</button>`
        : nothing}`;
  }

  private renderKey(s: AiStatus) {
    const row = keyRowText(s.key);
    const acts = keyActions(s);
    const form = !row || this.replacing;
    const err = this.keyErr;
    return html`<div class="ai-key">
      ${row && !this.replacing
        ? html`<div class="ai-key-row">
            <span data-testid="ai-key-row">${row}${s.key.source === 'env' ? html`<hud-info-tip label="For developers" text=${FOR_DEVELOPERS_TIP}></hud-info-tip>` : nothing}</span>
            <span class="actions">
              ${acts.includes('replace')
                ? html`<button type="button" class="btn sm" data-testid="ai-key-replace" @click=${() => ((this.replacing = true), (this.result = null), void this.focusKey())}>Replace</button>`
                : nothing}
              ${acts.includes('check') ? this.renderCheckButton(false) : nothing}
              ${acts.includes('remove')
                ? html`<button
                    type="button"
                    class="btn sm danger ${this.armed ? 'armed' : ''}"
                    data-testid="ai-key-remove"
                    aria-label=${this.armed ? 'Confirm: remove the API key' : 'Remove the API key'}
                    aria-busy=${this.removing ? 'true' : 'false'}
                    @click=${() => void this.removeKey()}
                    @blur=${() => this.disarm()}
                    @keydown=${(e: KeyboardEvent) => {
                      if (e.key === 'Escape' && this.armed) {
                        e.stopPropagation();
                        this.disarm();
                        announce('Remove cancelled');
                      }
                    }}
                  >
                    ${this.removing ? html`<span class="spin" aria-hidden="true"></span>Removing…` : this.armed ? 'Remove?' : 'Remove'}
                  </button>`
                : nothing}
            </span>
          </div>`
        : nothing}
      ${form
        ? html`<form autocomplete="off" novalidate @submit=${(e: Event) => void this.save(e)}>
            <div class="field">
              <label class="field-label" for="ai-key">Anthropic API key</label>
              <div class="ai-key-input">
                <input
                  id="ai-key"
                  class="field-input"
                  data-testid="ai-key"
                  type=${this.show ? 'text' : 'password'}
                  autocomplete="off"
                  spellcheck="false"
                  placeholder="sk-ant-…"
                  aria-invalid=${err ? 'true' : 'false'}
                  aria-describedby="ai-key-help${err ? ' ai-key-err' : ''}"
                  @input=${() => {
                    if (this.keyErr) this.keyErr = '';
                  }}
                />
                <button type="button" class="btn sm ghost" data-testid="ai-key-show" aria-pressed=${this.show ? 'true' : 'false'} aria-controls="ai-key" @click=${() => (this.show = !this.show)}>Show</button>
              </div>
              <p class="field-help" id="ai-key-help">
                From the Anthropic console. Kept in your keychain.<hud-info-tip
                  label="About API keys"
                  text="Create a key at console.anthropic.com → API keys, then paste it here. Check key asks Anthropic whether it works and spends no tokens. Only its last four characters are shown again."
                ></hud-info-tip>
              </p>
              ${err ? html`<p class="field-error" id="ai-key-err" data-testid="ai-key-err" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${err}</p>` : nothing}
            </div>
            <div class="actions">
              ${this.renderCheckButton(true)}
              <button type="submit" class="btn primary sm" data-testid="ai-key-save" aria-busy=${this.saving ? 'true' : 'false'} aria-disabled=${this.checking ? 'true' : 'false'}>
                ${this.saving ? html`<span class="spin" aria-hidden="true"></span>Saving…` : 'Save key'}
              </button>
              ${this.replacing
                ? html`<button type="button" class="btn sm ghost" data-testid="ai-key-cancel-replace" @click=${() => ((this.replacing = false), (this.keyErr = ''))}>Keep the current key</button>`
                : nothing}
            </div>
          </form>`
        : nothing}
      <p class="ai-result ${this.result?.tone ?? ''}" data-testid="ai-check-result" role="status" ?hidden=${!this.result}>
        ${this.result
          ? html`<sl-icon name=${resultIcon(this.result.tone)} aria-hidden="true"></sl-icon>${this.result.text}`
          : nothing}
      </p>
    </div>`;
  }

  private renderCost() {
    const line = costLine(this.today, this.month);
    if (this.usageError) return html`<p class="hint ai-cost" data-testid="ai-cost">Cost estimate unavailable right now.</p>`;
    if (!line) return html`<p class="hint ai-cost" data-testid="ai-cost-loading"><span class="spin" aria-hidden="true"></span>Loading the cost…</p>`;
    return html`<p class="ai-cost" data-testid="ai-cost">${line} <span class="ai-note">(estimate)</span><hud-info-tip label="About the cost estimate" text=${costDetail(this.month)}></hud-info-tip></p>`;
  }

  private renderCap() {
    const saved = this.savedCap();
    const err = this.capErr;
    return html`<div class="field">
      <label class="field-label" for="ai-cap">Monthly AI limit <span class="opt">(optional)</span></label>
      <div class="ai-cap">
        <span aria-hidden="true">$</span>
        <input
          id="ai-cap"
          class="field-input"
          data-testid="ai-cap"
          type="text"
          inputmode="decimal"
          .value=${live(saved === null ? '' : String(saved))}
          ?disabled=${!this.month}
          aria-invalid=${err ? 'true' : 'false'}
          aria-describedby="ai-cap-unit ai-cap-help${err ? ' ai-cap-err' : ''}"
          @blur=${(e: Event) => void this.commitCap(e.target as HTMLInputElement)}
          @keydown=${(e: KeyboardEvent) => {
            const el = e.target as HTMLInputElement;
            if (e.key === 'Enter') {
              e.preventDefault();
              void this.commitCap(el);
            } else if (e.key === 'Escape' && err) {
              e.stopPropagation();
              this.revertCap(el);
            }
          }}
        />
        <span class="ai-cap-unit" id="ai-cap-unit" data-testid="ai-cap-unit">USD a month</span>
      </div>
      <p class="field-help" id="ai-cap-help">e.g. 10. At the limit, background AI pauses.</p>
      ${err ? html`<p class="field-error" id="ai-cap-err" data-testid="ai-cap-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${err}</p>` : nothing}
    </div>`;
  }

  private renderBody(s: AiStatus) {
    if (s.provider === 'tutorial') {
      // The choices first, then the demo's status (the finished outreach card sits beside the tabs).
      return html`${this.renderProvider(s, true)}
        <p class="hint" data-testid="claude-tutorial-note">In a tutorial nothing is connected: Claude is only called after you turn AI on here for real.</p>
        <div class="state" data-tutorial="connections-claude-status" data-testid="claude-demo-state">
          <span class="dot on" aria-hidden="true"></span>Demo AI for this tutorial: its replies are canned, nothing is sent to Claude
        </div>`;
    }
    const on = s.provider !== 'off';
    return html`<div class="state" data-testid="ai-status" data-tutorial="connections-claude-status" role="status">
        <span class="dot ${on ? 'on' : ''}" aria-hidden="true"></span>${statusText(s)}
      </div>
      ${this.renderProvider(s)} ${this.renderKey(s)} ${on && !this.switching ? html`<hud-ai-models></hud-ai-models>` : nothing} ${this.renderCost()} ${this.renderCap()}`;
  }

  override render() {
    const s = this.status;
    return html`<section class="panel" data-testid="settings-ai" aria-labelledby="h-ai" aria-busy=${!s && !this.loadError ? 'true' : 'false'}>
      <h2 id="h-ai">AI</h2>
      <p class="hint" data-testid="ai-hint">
        Polish, ranking, letters and the assistant use it.<hud-info-tip
          label="About AI"
          text="Use your own Anthropic API key (recommended), or your own Claude Code install. Off: every AI action says so and everything else works by hand. Only the text you act on is sent to Claude."
        ></hud-info-tip>
      </p>
      ${this.loadError && !s
        ? html`<hud-error variant="block" heading="Couldn't load the AI settings" message=${this.loadError} @hud-retry=${() => void this.load()}></hud-error>`
        : !s
          ? html`<hud-state kind="loading" heading="Checking AI…"></hud-state>`
          : this.renderBody(s)}
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-settings-ai': HudSettingsAi;
  }
}
