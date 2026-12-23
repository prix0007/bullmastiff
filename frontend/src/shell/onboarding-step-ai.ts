import { LitElement, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { isAbort } from '../api';
import { aiApi, refusalCode, type AiProvider, type AiStatus } from '../lib/ai-api';
import { announce } from '../lib/announce';
import { adoptSetupStyles } from './setup-styles';
import { emptyAiDraft, type AiDraft } from './onboarding-drafts';
import '../components/hud-info-tip';
import '../components/hud-state';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

/** The rejected-key copy (the server's `KEY_INVALID_COPY`, desktop-ai-provider D2). */
export const KEY_INVALID = 'Anthropic rejected this key. Check you copied all of it.';

/** What needs AI when it is off (each line is a feature that shows "Turn on AI" without it). */
export const NEEDS_AI = ['The assistant', 'Cover letter and email drafts', 'Polishing an email'];

export { emptyAiDraft, type AiDraft };

/**
 * S3 Choose your AI (desktop-first-run D4): the same endpoints as Settings → Connections → AI.
 * Claude Code first (and preselected) when it is found and signed in, else the API key. The key is
 * checked when saved; a rejected key marks the field invalid, focuses it and says why. No AI lists
 * what needs AI. The wizard's footer runs {@link submit} as the primary.
 */
@customElement('onboarding-step-ai')
export class OnboardingStepAi extends LitElement {
  @property({ attribute: false }) draft: AiDraft = emptyAiDraft();
  @state() private status: AiStatus | null = null;
  @state() private loading = true;
  @state() private keyError = '';
  @state() private formError = '';
  private ctrl: AbortController | null = null;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    adoptSetupStyles(this);
    void this.load();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.ctrl?.abort();
  }

  private async load(): Promise<void> {
    const ctrl = (this.ctrl = new AbortController());
    this.loading = true;
    try {
      this.status = await aiApi.status({ signal: ctrl.signal });
    } catch (e) {
      if (isAbort(e)) return;
      // No status (an older server): the key and No AI still work.
      this.status = null;
    } finally {
      if (this.ctrl === ctrl) this.loading = false;
    }
    if (!this.draft.choice) {
      const cli = this.status?.cli;
      this.draft.choice = this.status?.provider === 'off' || !this.status ? (cli?.found && cli.signed_in ? 'claude-code' : 'api') : this.status.provider === 'tutorial' ? 'api' : this.status.provider;
    }
    this.changed();
  }

  private changed(): void {
    this.requestUpdate();
    this.dispatchEvent(new CustomEvent('hud-step-change', { bubbles: true }));
  }

  private get keyStored(): boolean {
    return !!this.status?.key.stored;
  }

  get primaryLabel(): string {
    switch (this.draft.choice) {
      case 'claude-code':
        return 'Use Claude Code';
      case 'off':
        return 'Continue without AI';
      default:
        return this.draft.key.trim() || !this.keyStored ? 'Save and continue' : 'Continue';
    }
  }

  private async focusKey(): Promise<void> {
    await this.updateComplete;
    this.querySelector<HTMLInputElement>('#setup-ai-key')?.focus();
  }

  /** The primary: save the choice. True when the wizard may go on. */
  async submit(signal?: AbortSignal): Promise<boolean> {
    this.keyError = '';
    this.formError = '';
    const choice = this.draft.choice ?? 'api';
    try {
      if (choice === 'api') {
        const key = this.draft.key.trim();
        if (!key) {
          if (this.keyStored) {
            await aiApi.setProvider('api', { signal });
            return true;
          }
          this.keyError = 'Paste your API key, or choose No AI for now.';
          await this.focusKey();
          return false;
        }
        const r = await aiApi.saveKey(key, { signal });
        this.draft.key = '';
        if (r.unchecked) announce('Key saved. It will be checked when you are back online.', { from: 'chrome' });
        return true;
      }
      await aiApi.setProvider(choice, { signal });
      return true;
    } catch (e) {
      if (isAbort(e)) return false;
      const code = refusalCode(e);
      const msg = e instanceof Error ? e.message : String(e);
      if (choice === 'api' && (code === 'invalid_key' || code === '')) {
        this.keyError = code === 'invalid_key' ? KEY_INVALID : msg;
        await this.focusKey();
      } else {
        this.formError = msg;
        announce(msg, { from: 'chrome' });
      }
      return false;
    } finally {
      this.requestUpdate();
    }
  }

  private choose(c: AiProvider): void {
    this.draft.choice = c;
    this.keyError = '';
    this.formError = '';
    this.changed();
  }

  private option(c: AiProvider, label: string, sub: string, testid: string) {
    return html`<label class="setup-option">
      <input type="radio" name="setup-ai" value=${c} data-testid=${testid} .checked=${this.draft.choice === c} @change=${() => this.choose(c)} @click=${() => this.choose(c)} />
      <span>${label}<span class="sub">${sub}</span></span>
    </label>`;
  }

  private keyField() {
    const described = ['setup-ai-key-help', this.keyError ? 'setup-ai-key-error' : ''].filter(Boolean).join(' ');
    return html`<div class="field">
      <label class="field-label" for="setup-ai-key">API key</label>
      <div class="setup-actions">
        <input
          id="setup-ai-key"
          data-testid="setup-ai-key"
          class="field-input"
          type=${this.draft.show ? 'text' : 'password'}
          autocomplete="off"
          spellcheck="false"
          maxlength="400"
          .value=${this.draft.key}
          aria-invalid=${this.keyError ? 'true' : 'false'}
          aria-describedby=${described}
          @input=${(e: Event) => {
            this.draft.key = (e.target as HTMLInputElement).value;
            if (this.keyError) this.keyError = '';
            this.changed();
          }}
        />
        <button type="button" class="btn ghost sm" data-testid="setup-ai-show" aria-pressed=${this.draft.show ? 'true' : 'false'} @click=${() => {
          this.draft.show = !this.draft.show;
          this.changed();
        }}>${this.draft.show ? 'Hide' : 'Show'}</button>
      </div>
      <p class="field-help" id="setup-ai-key-help">
        ${this.keyStored && !this.draft.key ? `A key ending ${this.status?.key.last4 ?? ''} is saved.` : 'Kept in your system keychain.'}<hud-info-tip
          in-modal
          label="About the API key"
          text="Create a key at console.anthropic.com under API keys, then paste it here. It is checked with Anthropic (no tokens are spent) and kept in your system keychain, never in the data folder. You pay Anthropic for what you use."
        ></hud-info-tip>
      </p>
      ${this.keyError ? html`<p class="field-error" id="setup-ai-key-error" data-testid="setup-ai-key-error">${this.keyError}</p>` : nothing}
    </div>`;
  }

  override render() {
    if (this.loading) return html`<div class="wiz-step"><hud-state kind="loading" heading="Looking for Claude Code…"></hud-state></div>`;
    const cli = this.status?.cli;
    const cliOption = cli?.found
      ? this.option('claude-code', 'Claude Code (your subscription)', cli.signed_in ? 'Found and signed in.' : 'Found. Sign in to Claude Code first.', 'setup-ai-cli')
      : nothing;
    const apiOption = this.option('api', 'My Anthropic API key', 'Pay as you go.', 'setup-ai-api');
    return html`<div class="wiz-step" data-testid="setup-ai">
      <p class="wiz-hint">
        AI drafts letters and runs the assistant. Optional.<hud-info-tip
          in-modal
          label="About AI"
          text="Only what an action needs is sent to the AI you choose. Everything else stays on this computer. You can change this any time in Settings → Connections."
        ></hud-info-tip>
      </p>
      <fieldset class="setup-choice">
        <legend>How should Bullmastiff use AI?</legend>
        ${cli?.found && cli.signed_in ? html`${cliOption}${apiOption}` : html`${apiOption}${cliOption}`}
        ${this.option('off', 'No AI for now', 'You can turn it on later.', 'setup-ai-off')}
      </fieldset>
      ${this.draft.choice === 'api' || this.draft.choice === null ? this.keyField() : nothing}
      ${this.draft.choice === 'off'
        ? html`<div data-testid="setup-ai-needs">
            <p class="wiz-hint">These need AI. Everything else works without it:</p>
            <ul class="setup-walk">
              ${NEEDS_AI.map((n) => html`<li>${n}</li>`)}
            </ul>
          </div>`
        : nothing}
      <p class="field-error" role="alert" data-testid="setup-ai-error">${this.formError}</p>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'onboarding-step-ai': OnboardingStepAi;
  }
}
