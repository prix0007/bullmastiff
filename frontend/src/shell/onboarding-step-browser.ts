import { LitElement, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { api, ApiError, isAbort, type ApplyBrowserDoc, type BrowserCandidate } from '../api';
import { announce } from '../lib/announce';
import { applyBrowser, supportedBrowsers } from '../lib/browser-name';
import { adoptSetupStyles } from './setup-styles';
import { emptyBrowserDraft, type BrowserDraft } from './onboarding-drafts';
import '../components/hud-browser-permission';
import '../components/hud-info-tip';
import '../components/hud-state';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

export type { BrowserCandidate };

export { emptyBrowserDraft, type BrowserDraft };

export const NONE_FOUND = `No supported browser found. Install ${supportedBrowsers()}, then Check again.`;
/** A server with auto-apply turned off (RESUME_NO_APPLY_BROWSER=1) has no browser routes. */
export const APPLY_OFF = 'Auto-apply is turned off on this computer. Everything else works without it.';

/**
 * S5 Auto-apply browser (desktop-first-run D6): the supported browsers found on this computer
 * (`GET /api/apply/browser`, the same `BrowserPicker` auto-apply launches from), the one in use
 * preselected, Test: open a window, and a primary that names the choice ("Use Edge"). With none
 * found it says which are supported and that everything else works. RESUME_APPLY_BROWSER wins
 * over any choice, so it is shown and nothing is offered.
 */
@customElement('onboarding-step-browser')
export class OnboardingStepBrowser extends LitElement {
  @property({ attribute: false }) draft: BrowserDraft = emptyBrowserDraft();
  @state() private doc: ApplyBrowserDoc | null = null;
  @state() private unavailable = '';
  @state() private loading = true;
  @state() private testing = false;
  @state() private result = '';
  @state() private testFailed = false;
  @state() private formError = '';
  @state() private custom = '';
  @state() private customError = '';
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

  /** Every browser offered: the found ones, plus the one in use when it was chosen by its path. */
  private get options(): BrowserCandidate[] {
    const d = this.doc;
    if (!d) return [];
    const found = Array.isArray(d.found) ? d.found : [];
    const sel = d.selected;
    return sel && !found.some((b) => b.path === sel.path) ? [sel, ...found] : found;
  }

  private take(doc: ApplyBrowserDoc): void {
    this.doc = doc;
    if (doc.selected?.name) applyBrowser.set({ name: doc.selected.name });
    const opts = this.options;
    if (doc.overridden || !this.draft.selected || !opts.some((b) => b.path === this.draft.selected)) this.draft.selected = doc.selected?.path ?? opts[0]?.path ?? null;
  }

  async load(refresh = false): Promise<void> {
    this.ctrl?.abort();
    const ctrl = (this.ctrl = new AbortController());
    this.loading = true;
    this.unavailable = '';
    try {
      this.take(await api.apply.browser({ refresh }, { signal: ctrl.signal }));
    } catch (e) {
      if (isAbort(e)) return;
      this.doc = null;
      // No browser routes: auto-apply is off on this server (or an older one): say what it uses.
      try {
        const s = await api.setup.status({ signal: ctrl.signal });
        this.unavailable = s.browser.name ? `Auto-apply uses ${s.browser.name}.` : APPLY_OFF;
      } catch {
        this.unavailable = e instanceof ApiError && e.status === 404 ? APPLY_OFF : 'Auto-apply uses the browser it found on this computer.';
      }
    } finally {
      if (this.ctrl === ctrl) this.loading = false;
      this.dispatchEvent(new CustomEvent('hud-step-change', { bubbles: true }));
    }
  }

  private get chosen(): BrowserCandidate | null {
    return this.options.find((b) => b.path === this.draft.selected) ?? null;
  }

  /** The choice differs from what auto-apply launches now. */
  private get changed(): boolean {
    const c = this.chosen;
    return !!c && !this.doc?.overridden && c.path !== this.doc?.selected?.path;
  }

  get primaryLabel(): string {
    const c = this.chosen;
    return c ? `Use ${c.name}` : 'Continue';
  }

  private async save(c: BrowserCandidate, signal?: AbortSignal): Promise<void> {
    this.take(await api.apply.chooseBrowser(c.path, { signal }));
  }

  /** The primary: save the choice (when it changed). True when the wizard may go on. */
  async submit(signal?: AbortSignal): Promise<boolean> {
    const c = this.chosen;
    if (!c || !this.changed) return true;
    this.formError = '';
    try {
      await this.save(c, signal);
      return true;
    } catch (e) {
      if (isAbort(e)) return false;
      if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return true;
      this.formError = e instanceof Error ? e.message : String(e);
      announce(this.formError, { from: 'chrome' });
      return false;
    }
  }

  /** Test: open a window. The server opens the browser in use, so a new choice is saved first. */
  private async test(): Promise<void> {
    const c = this.chosen;
    if (!c || this.testing) return;
    this.testing = true;
    this.testFailed = false;
    this.result = '';
    const signal = this.ctrl?.signal;
    try {
      if (this.changed) await this.save(c, signal);
      await api.apply.testBrowser({ signal });
      this.result = `${c.name} opened and closed. It works.`;
    } catch (e) {
      if (isAbort(e)) return;
      this.testFailed = !(e instanceof ApiError && e.status === 404);
      this.result = e instanceof ApiError && e.status === 404 ? 'Test isn’t available in this version.' : `${c.name} didn’t open: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      this.testing = false;
    }
  }

  /** Choose another…: a browser program the detection missed (the server vets the path). */
  private async useCustom(): Promise<void> {
    const path = this.custom.trim();
    this.customError = '';
    if (!path.startsWith('/')) {
      this.customError = 'Enter the full path of the browser program, like /Applications/Example.app/Contents/MacOS/Example.';
      return;
    }
    try {
      this.take(await api.apply.chooseBrowser(path, { signal: this.ctrl?.signal }));
      this.draft.selected = this.doc?.selected?.path ?? this.draft.selected;
      this.custom = '';
      this.dispatchEvent(new CustomEvent('hud-step-change', { bubbles: true }));
    } catch (e) {
      if (isAbort(e)) return;
      this.customError = e instanceof ApiError && e.status === 404 ? 'Choosing another browser isn’t available in this version.' : e instanceof Error ? e.message : String(e);
    }
  }

  private chooseAnother() {
    return html`<details class="setup-folder" data-testid="setup-browser-other">
      <summary>Choose another…</summary>
      <div class="row">
        <div class="field">
          <label class="field-label" for="setup-browser-path">Program path</label>
          <input
            id="setup-browser-path"
            class="field-input"
            data-testid="setup-browser-path"
            spellcheck="false"
            .value=${this.custom}
            aria-invalid=${this.customError ? 'true' : 'false'}
            aria-describedby=${this.customError ? 'setup-browser-path-error' : nothing}
            @input=${(e: Event) => (this.custom = (e.target as HTMLInputElement).value)}
            @keydown=${(e: KeyboardEvent) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void this.useCustom();
              }
            }}
          />
        </div>
        <button type="button" class="btn" data-testid="setup-browser-path-use" @click=${() => void this.useCustom()}>Use this browser</button>
      </div>
      ${this.customError ? html`<p class="field-error" id="setup-browser-path-error">${this.customError}</p>` : nothing}
    </details>`;
  }

  override render() {
    if (this.loading) return html`<div class="wiz-step"><hud-state kind="loading" heading="Looking for browsers…"></hud-state></div>`;
    const hint = html`<p class="wiz-hint">
      Auto-apply fills forms in its own browser window. Optional.<hud-info-tip
        in-modal
        label="About the auto-apply browser"
        text=${`Auto-apply opens a separate window with its own profile, so your everyday browsing is untouched. ${supportedBrowsers()} work. You review every form before anything is sent.`}
      ></hud-info-tip>
    </p>`;
    const d = this.doc;
    const opts = this.options;
    let body;
    if (!d) body = html`<p data-testid="setup-browser-current">${this.unavailable}</p>`;
    else if (d.overridden) body = html`<p data-testid="setup-browser-current">Auto-apply uses ${d.selected?.name ?? 'the browser'} (set by RESUME_APPLY_BROWSER).</p>`;
    else if (!opts.length)
      body = html`<p data-testid="setup-browser-none">${NONE_FOUND}</p>
        <p class="wiz-hint">Everything else works without it.</p>
        <button type="button" class="btn" data-testid="setup-browser-recheck" @click=${() => void this.load(true)}>Check again</button>
        ${this.chooseAnother()}`;
    else
      body = html`<fieldset class="setup-choice">
          <legend>Browser for auto-apply</legend>
          ${opts.map(
            (b) => html`<label class="setup-option">
              <input
                type="radio"
                name="setup-browser"
                value=${b.path}
                data-testid="setup-browser-${b.id}"
                .checked=${this.draft.selected === b.path}
                @change=${() => {
                  this.draft.selected = b.path;
                  this.result = '';
                  this.requestUpdate();
                  this.dispatchEvent(new CustomEvent('hud-step-change', { bubbles: true }));
                }}
              />
              <span>${b.name}${b.version ? html`<span class="sub">Version ${b.version}</span>` : nothing}</span>
            </label>`,
          )}
        </fieldset>
        <div class="setup-actions">
          <button type="button" class="btn" data-testid="setup-browser-test" aria-busy=${this.testing ? 'true' : 'false'} ?disabled=${this.testing} @click=${() => void this.test()}>
            ${this.testing ? html`<span class="spin" aria-hidden="true"></span>Opening…` : 'Test: open a window'}
          </button>
        </div>
        ${this.chooseAnother()}`;
    return html`<div class="wiz-step" data-testid="setup-browser">
      ${hint} ${body}
      <p class="setup-result" role="status" data-testid="setup-browser-result">${this.result}</p>
      ${d && opts.length ? html`<hud-browser-permission ?open=${this.testFailed}></hud-browser-permission>` : nothing}
      <p class="field-error" role="alert" data-testid="setup-browser-error">${this.formError}</p>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'onboarding-step-browser': OnboardingStepBrowser;
  }
}
