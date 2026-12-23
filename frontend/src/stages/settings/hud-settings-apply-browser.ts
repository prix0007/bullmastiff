import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { live } from 'lit/directives/live.js';
import { api, isAbort, type ApplyBrowserDoc, type BrowserCandidate } from '../../api';
import { announce } from '../../lib/announce';
import { applyBrowser, supportedBrowsers } from '../../lib/browser-name';
import '../../components/hud-browser-permission';
import '../../components/hud-busy-button';
import '../../components/hud-error';
import '../../components/hud-info-tip';
import '../../components/hud-state';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

/** Light-DOM styles, adopted by the Settings stage (the CSP refuses <style> tags). */
export const applyBrowserStyles = css`
  hud-settings-apply-browser {
    display: block;
  }
  hud-settings-apply-browser .ab-list {
    margin: 0 0 var(--sp-3);
    padding: 0;
    border: 0;
    display: grid;
    gap: var(--sp-1);
  }
  hud-settings-apply-browser .ab-list legend {
    padding: 0;
    margin-bottom: var(--sp-1);
    font-weight: var(--fw-strong);
  }
  hud-settings-apply-browser .ab-option label {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    min-block-size: var(--target-min);
    cursor: pointer;
  }
  hud-settings-apply-browser .ab-option input[type='radio'] {
    inline-size: 1.1rem;
    block-size: 1.1rem;
    margin: 0;
    accent-color: var(--accent);
  }
  hud-settings-apply-browser .ab-version {
    color: var(--muted);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
  }
  hud-settings-apply-browser .ab-other {
    display: grid;
    gap: var(--sp-2);
    margin-block: var(--sp-2);
  }
  hud-settings-apply-browser .ab-other .field-input {
    font-family: var(--mono);
    min-inline-size: 0;
  }
`;

/** The info tip: what the auto-apply browser is, and what it never touches. */
export const APPLY_BROWSER_TIP = `Auto-apply opens its own window of this browser, with a separate profile just for job applications. Your everyday browser profile and its sign-ins are never used. Supported: ${supportedBrowsers()}.`;

const label = (c: BrowserCandidate) => c.name;

/**
 * Settings → Preferences → "Auto-apply browser" (desktop-first-run D6): the detected browsers to
 * pick from, Check again, Test: open a window, another browser by its path (Choose…), and removing
 * the auto-apply profile's sign-ins (asked twice). A loader while it loads; each action is busy
 * while it runs and shows its error with Retry; results are announced.
 */
@customElement('hud-settings-apply-browser')
export class HudSettingsApplyBrowser extends LitElement {
  @property({ type: Boolean }) active = false;
  @state() private doc: ApplyBrowserDoc | null = null;
  @state() private loadError = '';
  @state() private choosing = '';
  @state() private chooseError = '';
  @state() private otherPath = '';
  @state() private otherError = '';
  /** Removing the profile's sign-ins: 0 idle, 1 first ask, 2 second ask. */
  @state() private resetStep: 0 | 1 | 2 = 0;
  @state() private liveText = '';

  override createRenderRoot() {
    return this;
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('active') && this.active && !this.doc) void this.load();
  }

  private take(doc: ApplyBrowserDoc): void {
    this.doc = doc;
    if (doc.selected) applyBrowser.set({ name: doc.selected.name });
  }

  private async load(): Promise<void> {
    this.loadError = '';
    try {
      this.take(await api.apply.browser());
    } catch (e) {
      if (isAbort(e)) return;
      this.loadError = e instanceof Error ? e.message : String(e);
    }
  }

  private say(text: string): void {
    this.liveText = '';
    setTimeout(() => (this.liveText = text), 30);
  }

  @state() private testFailed = false;

  private readonly recheck = async (signal: AbortSignal) => {
    const doc = await api.apply.browser({ refresh: true }, { signal });
    this.take(doc);
    this.say(doc.found.length ? `Found ${doc.found.length} browser${doc.found.length === 1 ? '' : 's'}.` : 'No supported browser found.');
    return doc;
  };

  private readonly test = async (signal: AbortSignal) => {
    this.testFailed = false;
    try {
      const r = await api.apply.testBrowser({ signal });
      this.say('The browser opened and closed.');
      return r;
    } catch (e) {
      this.testFailed = !isAbort(e);
      throw e;
    }
  };

  private async choose(path: string, other = false): Promise<void> {
    if (this.choosing) return;
    this.choosing = path;
    this.chooseError = '';
    this.otherError = '';
    try {
      this.take(await api.apply.chooseBrowser(path));
      this.say(`Auto-apply uses ${this.doc?.selected?.name ?? 'the chosen browser'}.`);
      if (other) this.otherPath = '';
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (other) this.otherError = message;
      else this.chooseError = message;
      this.say(`Not changed: ${message}`);
    } finally {
      this.choosing = '';
    }
  }

  private readonly reset = async (signal: AbortSignal) => {
    const r = await api.apply.resetBrowserProfile({ signal });
    this.resetStep = 0;
    announce('Auto-apply sign-ins removed.');
    await this.updateComplete;
    this.querySelector<HTMLElement>('[data-testid="apply-browser-reset"]')?.focus();
    return r;
  };

  private async ask(step: 0 | 1 | 2, focus: string): Promise<void> {
    this.resetStep = step;
    await this.updateComplete;
    this.querySelector<HTMLElement>(focus)?.focus();
  }

  private option(c: BrowserCandidate, testid: string, checked: boolean, disabled: boolean, onChange: (() => void) | null) {
    return html`<div class="ab-option">
      <label>
        <input
          type="radio"
          name="apply-browser"
          data-testid=${testid}
          .value=${c.path}
          .checked=${live(checked)}
          ?disabled=${disabled}
          @change=${() => onChange?.()}
        /><span>${label(c)}</span>
        ${c.version ? html`<span class="ab-version">${c.version}</span>` : nothing}
      </label>
      ${onChange ? nothing : html`<hud-info-tip label=${`Where ${label(c)} is`} text=${c.path}></hud-info-tip>`}
      ${this.choosing === c.path ? html`<span class="note" role="status"><span class="spin" aria-hidden="true"></span>Saving…</span>` : nothing}
    </div>`;
  }

  private renderList(d: ApplyBrowserDoc) {
    const sel = d.selected?.path ?? '';
    // A browser chosen by its path (or saved outside the searched folders) isn't in `found`:
    // it gets its own checked row so the browser in use is always named.
    const extra = d.selected && !d.found.some((c) => c.path === sel) ? d.selected : null;
    if (!d.found.length && !extra) {
      return html`<hud-state kind="empty" data-testid="apply-browser-none" heading="No supported browser found" text=${`Install ${supportedBrowsers()}, then Check again.`}></hud-state>`;
    }
    const busy = d.overridden || !!this.choosing;
    return html`<fieldset class="ab-list" data-testid="apply-browser-list" aria-busy=${this.choosing ? 'true' : 'false'} aria-describedby=${this.chooseError ? 'apply-browser-err' : nothing}>
        <legend>Browser</legend>
        ${extra ? this.option(extra, 'apply-browser-option-chosen', true, busy, null) : nothing}
        ${d.found.map((c, i) => this.option(c, `apply-browser-option-${i}`, sel === c.path, busy, () => void this.choose(c.path)))}
      </fieldset>
      ${this.chooseError
        ? html`<p class="field-error" id="apply-browser-err" data-testid="apply-browser-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.chooseError}</p>`
        : nothing}`;
  }

  private renderOther(d: ApplyBrowserDoc) {
    if (d.overridden) return nothing;
    const busy = !!this.choosing;
    return html`<details class="disclosure" data-testid="apply-browser-other" ?open=${!!this.otherError}>
      <summary>Use another browser…</summary>
      <form
        class="ab-other"
        @submit=${(e: Event) => {
          e.preventDefault();
          const p = this.otherPath.trim();
          if (!p) {
            this.otherError = "Enter the browser program's full path.";
            return;
          }
          void this.choose(p, true);
        }}
      >
        <label for="apply-browser-path">Program path<hud-info-tip label="About the program path" text="The program inside the browser's app, for example /Applications/Example.app/Contents/MacOS/Example. It must be a Chromium-family browser, owned by you or the system."></hud-info-tip></label>
        <input
          id="apply-browser-path"
          class="field-input"
          data-testid="apply-browser-path"
          autocomplete="off"
          spellcheck="false"
          .value=${live(this.otherPath)}
          aria-invalid=${this.otherError ? 'true' : 'false'}
          aria-describedby=${this.otherError ? 'apply-browser-path-err' : nothing}
          @input=${(e: Event) => (this.otherPath = (e.target as HTMLInputElement).value)}
        />
        ${this.otherError
          ? html`<p class="field-error" id="apply-browser-path-err" data-testid="apply-browser-path-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.otherError}</p>`
          : nothing}
        <div class="actions">
          <button type="submit" class="btn" data-testid="apply-browser-use" aria-busy=${busy ? 'true' : 'false'} ?disabled=${busy}>${busy ? 'Saving…' : 'Use this browser'}</button>
        </div>
      </form>
    </details>`;
  }

  private renderReset() {
    if (this.resetStep === 0) {
      return html`<button type="button" class="btn danger" data-testid="apply-browser-reset" @click=${() => void this.ask(1, '[data-testid="apply-browser-reset-next"]')}>Remove auto-apply sign-ins</button>`;
    }
    const first = this.resetStep === 1;
    return html`<div class="alert warn" role="group" aria-labelledby="apply-browser-reset-q" data-testid="apply-browser-reset-ask">
      <span id="apply-browser-reset-q">${first ? 'This signs you out of every job site in the auto-apply window.' : "Remove them now? This can't be undone."}</span>
      <div class="actions">
        <button type="button" class="btn ghost" data-testid="apply-browser-reset-keep" @click=${() => void this.ask(0, '[data-testid="apply-browser-reset"]')}>Keep</button>
        ${first
          ? html`<button type="button" class="btn danger" data-testid="apply-browser-reset-next" @click=${() => void this.ask(2, '[data-testid="apply-browser-reset-confirm"] button')}>Remove sign-ins</button>`
          : html`<hud-busy-button data-testid="apply-browser-reset-confirm" variant="danger" label="Yes, remove" busy-label="Removing…" .action=${this.reset}></hud-busy-button>`}
      </div>
    </div>`;
  }

  private renderBody() {
    const d = this.doc;
    if (!d) {
      return this.loadError
        ? html`<hud-error variant="block" data-testid="apply-browser-load-error" heading="Couldn't check the browsers" message=${this.loadError} @hud-retry=${() => void this.load()}></hud-error>`
        : html`<hud-state kind="loading" data-testid="apply-browser-loading" heading="Looking for browsers…"></hud-state>`;
    }
    return html`${d.overridden ? html`<p class="hint" data-testid="apply-browser-override">Set by RESUME_APPLY_BROWSER: ${d.selected?.name ?? ''}.</p>` : nothing}
      ${this.renderList(d)}
      <div class="actions">
        ${d.selected
          ? html`<hud-busy-button data-testid="apply-browser-test" variant="primary" icon="window" label="Test: open a window" busy-label="Opening…" cancellable .action=${this.test}></hud-busy-button>`
          : nothing}
        <hud-busy-button data-testid="apply-browser-recheck" variant=${d.selected ? 'secondary' : 'primary'} icon="arrow-clockwise" label="Check again" busy-label="Checking…" .action=${this.recheck}></hud-busy-button>
      </div>
      ${d.selected ? html`<hud-browser-permission ?open=${this.testFailed}></hud-browser-permission>` : nothing}
      ${this.renderOther(d)}
      ${this.renderReset()}`;
  }

  override render() {
    return html`<section class="panel" data-testid="apply-browser-panel" aria-labelledby="h-apply-browser">
      <h2 id="h-apply-browser">Auto-apply browser<hud-info-tip label="About the auto-apply browser" text=${APPLY_BROWSER_TIP}></hud-info-tip></h2>
      ${this.renderBody()}
      <div class="sr-only" data-testid="apply-browser-live" role="status" aria-live="polite">${this.liveText}</div>
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-settings-apply-browser': HudSettingsApplyBrowser;
  }
}
