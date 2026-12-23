import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { api, type FillAllDoc } from '../../api';
import { announce } from '../../lib/announce';
import { onSandboxChange } from '../../lib/sandbox-events';
import { FILL_ALL_CONFIRM, FILL_ALL_COVERS, FILL_ALL_NEVER, fillAllRequest } from './apply-defaults-model';
import '../../components/hud-error';
import '../../components/hud-info-tip';
import '../../components/hud-state';
import '@shoelace-style/shoelace/dist/components/switch/switch.js';

const TIP = `When on, Claude may also fill: ${FILL_ALL_COVERS.join('; ')}. ${FILL_ALL_NEVER.join('. ')}. Every such field is marked on the review card so you can change it.`;

/**
 * Settings → Preferences → "Let Claude fill every field" (apply-agent A7): off by default; turning
 * it on asks one explicit confirm that names what it covers. Short copy; the detail is in the info
 * tip. The assistant can never turn it on (the server refuses it in `settings.set`). Light DOM,
 * styled with the Preferences form around it.
 */
@customElement('hud-apply-fill-all')
export class HudApplyFillAll extends LitElement {
  @property({ type: Boolean }) active = false;
  @state() private doc: FillAllDoc | null = null;
  @state() private confirming = false;
  @state() private busy = false;
  @state() private error = '';
  @state() private loadError = '';
  private offSandbox: (() => void) | null = null;
  private gen = 0;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.offSandbox = onSandboxChange(() => {
      this.gen++;
      this.doc = null;
      this.confirming = false;
      if (this.active) void this.load();
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offSandbox?.();
    this.offSandbox = null;
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('active') && this.active) void this.load();
  }

  private async load(): Promise<void> {
    const gen = ++this.gen;
    this.loadError = '';
    try {
      const d = await api.apply.fillAll();
      if (gen === this.gen) this.doc = d;
    } catch (e) {
      if (gen === this.gen) this.loadError = e instanceof Error ? e.message : String(e);
    }
  }

  private async save(on: boolean): Promise<void> {
    this.busy = true;
    this.error = '';
    try {
      this.doc = await api.apply.saveFillAll(fillAllRequest(on));
      this.confirming = false;
      announce(on ? 'Claude may now fill every field. You still review and submit.' : 'Claude fills only what it is sure of.');
      await this.updateComplete;
      this.querySelector<HTMLElement>('[data-testid="fill-all-switch"]')?.focus();
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.busy = false;
    }
  }

  private onToggle(e: Event): void {
    const sw = e.currentTarget as HTMLInputElement;
    if (sw.checked) {
      // Not on until the user confirms: the switch shows the stored state meanwhile.
      sw.checked = false;
      this.confirming = true;
      void this.updateComplete.then(() => this.querySelector<HTMLElement>('[data-testid="fill-all-confirm-cancel"]')?.focus());
    } else {
      void this.save(false);
    }
  }

  override render() {
    if (!this.active) return nothing;
    const head = html`<h2 id="h-fill-all">Let Claude fill every field</h2>`;
    if (!this.doc) {
      return html`<section class="panel" aria-labelledby="h-fill-all" data-testid="fill-all" aria-busy=${this.loadError ? 'false' : 'true'}>
        ${head}
        ${this.loadError
          ? html`<hud-error variant="block" heading="Couldn't load this setting" message=${this.loadError} @hud-retry=${() => void this.load()}></hud-error>`
          : html`<hud-state kind="loading" heading="Loading…"></hud-state>`}
      </section>`;
    }
    const on = this.doc.enabled;
    return html`<section class="panel" aria-labelledby="h-fill-all" data-testid="fill-all">
      ${head}
      <p class="hint" id="fill-all-help">
        Off: Claude leaves qualification, consent and self-identification to you.<hud-info-tip label="What this setting covers" text=${TIP}></hud-info-tip>
      </p>
      <sl-switch
        data-testid="fill-all-switch"
        aria-describedby="fill-all-help"
        aria-busy=${this.busy ? 'true' : 'false'}
        .checked=${on}
        ?disabled=${this.busy || this.confirming}
        @sl-change=${(e: Event) => this.onToggle(e)}
        >${on ? 'On: Claude fills every field it can back up' : 'Off'}</sl-switch
      >
      ${this.confirming
        ? html`<div class="confirm-row" role="group" aria-labelledby="fill-all-q" data-testid="fill-all-confirm">
            <p class="q" id="fill-all-q"><strong>${FILL_ALL_CONFIRM}</strong></p>
            <ul class="fill-all-list">
              ${FILL_ALL_COVERS.map((c) => html`<li>${c}</li>`)}
              ${FILL_ALL_NEVER.map((c) => html`<li class="never">${c}</li>`)}
            </ul>
            <div class="actions">
              <button type="button" class="btn ghost" data-testid="fill-all-confirm-cancel" ?disabled=${this.busy} @click=${() => {
                  this.confirming = false;
                  void this.updateComplete.then(() => this.querySelector<HTMLElement>('[data-testid="fill-all-switch"]')?.focus());
                }}>Cancel</button>
              <button type="button" class="btn warning solid" data-testid="fill-all-confirm-on" aria-busy=${this.busy ? 'true' : 'false'} ?disabled=${this.busy} @click=${() => void this.save(true)}>
                ${this.busy ? html`<span class="spin" aria-hidden="true"></span>Turning on…` : 'Turn it on'}
              </button>
            </div>
          </div>`
        : nothing}
      ${this.error
        ? html`<hud-error variant="banner" no-dismiss data-testid="fill-all-error" heading="Setting not saved" message=${this.error} @hud-retry=${() => void this.save(this.confirming || !on)}></hud-error>`
        : nothing}
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-apply-fill-all': HudApplyFillAll;
  }
}
