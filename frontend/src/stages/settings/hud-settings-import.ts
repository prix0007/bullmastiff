import { LitElement, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { api, ApiError, isAbort, type ImportCheck } from '../../api';
import { announce } from '../../lib/announce';
import type SlDialog from '@shoelace-style/shoelace/dist/components/dialog/dialog.js';
import '@shoelace-style/shoelace/dist/components/dialog/dialog.js';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '../../components/hud-error';
import '../../components/hud-info-tip';

const ROWS: ReadonlyArray<[keyof ImportCheck['now'], string]> = [
  ['applications', 'Applications'],
  ['documents', 'Generated documents'],
  ['letters', 'Recommendation letters'],
  ['contacts', 'Contacts'],
];

function why(e: unknown): string {
  if (e instanceof ApiError && e.status === 413) return 'This backup is larger than 2 GB, so it can’t be imported.';
  return e instanceof Error ? e.message : String(e);
}

/**
 * Settings → Privacy & data → Import data: choose an export, see what it holds next to what is here
 * now, then replace everything. The server saves the current data first and the last step names that
 * file; nothing changes before "Replace my data".
 */
@customElement('hud-settings-import')
export class HudSettingsImport extends LitElement {
  /** A tutorial is on: importing stays off. */
  @property({ type: Boolean }) disabled = false;

  @state() private step: 'pick' | 'checking' | 'preview' | 'replacing' | 'done' = 'pick';
  @state() private pct = 0;
  @state() private found: ImportCheck | null = null;
  @state() private savedTo = '';
  @state() private error = '';
  @query('sl-dialog') private dialog!: SlDialog;
  @query('input[type="file"]') private input!: HTMLInputElement;
  private ctrl: AbortController | null = null;

  override createRenderRoot() {
    return this;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.ctrl?.abort();
  }

  private open(): void {
    this.step = 'pick';
    this.error = '';
    this.found = null;
    void this.dialog.show();
  }

  private async check(file: File): Promise<void> {
    const ctrl = (this.ctrl = new AbortController());
    this.step = 'checking';
    this.pct = 0;
    this.error = '';
    try {
      this.found = await api.privacy.importCheck(file, { signal: ctrl.signal, onProgress: (p) => (this.pct = p) });
      if (ctrl.signal.aborted) return;
      this.step = 'preview';
      announce('The backup is ready to import. Nothing has changed yet.');
    } catch (e) {
      if (this.ctrl !== ctrl) return;
      this.step = 'pick';
      if (!isAbort(e)) this.error = why(e);
    }
  }

  private async replace(): Promise<void> {
    if (!this.found || this.step !== 'preview') return;
    this.step = 'replacing';
    this.error = '';
    try {
      this.savedTo = (await api.privacy.importReplace(this.found.id)).before;
      this.step = 'done';
      announce('Your data was replaced.');
    } catch (e) {
      this.error = why(e);
      // Refused while something was running: the checked file is still there. Otherwise start over.
      this.step = e instanceof ApiError && e.status === 409 ? 'preview' : 'pick';
    }
    await this.updateComplete;
    this.querySelector<HTMLElement>('[data-testid="import-reload"], [data-testid="import-replace"], [data-testid="import-choose"]')?.focus();
  }

  private onRequestClose(e: Event): void {
    // The page still shows the old data once replaced: reloading is the only way on.
    if (this.step === 'replacing' || this.step === 'done') e.preventDefault();
  }

  private onAfterHide(e: Event): void {
    if (e.target !== this.dialog) return;
    this.ctrl?.abort();
    this.ctrl = null;
    if (this.found) void api.privacy.importForget().catch(() => undefined);
    this.found = null;
    this.step = 'pick';
    this.querySelector<HTMLElement>('[data-testid="import-open"]')?.focus();
  }

  private renderPreview(f: ImportCheck) {
    const when = f.made_ms ? new Date(f.made_ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
    return html`<p>
        Backup${f.name ? html` of <strong>${f.name}</strong>` : nothing}${when ? html`, made ${when}` : nothing}.
      </p>
      <table class="audit import-compare" data-testid="import-preview">
        <thead>
          <tr><td></td><th scope="col">Here now</th><th scope="col">In the backup</th></tr>
        </thead>
        <tbody>
          ${ROWS.map(([k, label]) => html`<tr><th scope="row">${label}</th><td>${f.now[k]}</td><td>${f.backup[k]}</td></tr>`)}
        </tbody>
      </table>
      <p><strong>Importing replaces everything in the app</strong>, your profile and settings too.</p>
      <p class="hint">
        What you have now is saved to a file first.<hud-info-tip
          in-modal
          label="About importing"
          text="Passwords and API keys are not in backups: on another computer, connect Gmail and AI again. Found jobs come back with the next search."
        ></hud-info-tip>
      </p>`;
  }

  private renderBody() {
    if (this.step === 'done')
      return html`<div role="status" data-testid="import-done">
          <p><strong>Your data was replaced.</strong> What you had before is saved here; import that file to go back:</p>
          <p class="backup-path"><code>${this.savedTo}</code></p>
        </div>
        <button slot="footer" type="button" class="btn primary" data-testid="import-reload" @click=${() => location.reload()}>Reload the app</button>`;
    const busy = this.step === 'checking' || this.step === 'replacing';
    const preview = this.found && this.step !== 'pick' && this.step !== 'checking';
    return html`${preview && this.found
        ? this.renderPreview(this.found)
        : html`<p>Choose a file made with <strong>Export my data</strong>. You see what is in it before anything changes.</p>`}
      <p class="hint" role="status">${this.step === 'checking' ? (this.pct < 100 ? `Reading the file… ${this.pct}%` : 'Checking the backup…') : ''}</p>
      ${this.error ? html`<hud-error data-testid="import-error" heading="Nothing was imported" message=${this.error} no-retry></hud-error>` : nothing}
      <button slot="footer" type="button" class="btn ghost" data-testid="import-cancel" ?disabled=${this.step === 'replacing'} @click=${() => void this.dialog.hide()}>
        ${preview ? 'Keep my data' : 'Cancel'}
      </button>
      ${preview
        ? html`<button slot="footer" type="button" class="btn danger solid" data-testid="import-replace" aria-busy=${busy ? 'true' : 'false'} ?disabled=${busy} @click=${() => void this.replace()}>
            ${busy ? html`<span class="spin" aria-hidden="true"></span>Saving yours, then importing…` : 'Replace my data'}
          </button>`
        : html`<button slot="footer" type="button" class="btn primary" data-testid="import-choose" aria-busy=${busy ? 'true' : 'false'} ?disabled=${busy} @click=${() => this.input.click()}>
            ${busy ? html`<span class="spin" aria-hidden="true"></span>Checking…` : 'Choose a file…'}
          </button>`}`;
  }

  override render() {
    return html`<button type="button" class="btn" data-testid="import-open" aria-haspopup="dialog" ?disabled=${this.disabled} @click=${() => this.open()}>
        <sl-icon name="upload" aria-hidden="true"></sl-icon>Import data…
      </button>
      <input
        type="file"
        hidden
        accept=".zip,application/zip"
        aria-label="Backup file"
        data-testid="import-file"
        @change=${(e: Event) => {
          const el = e.target as HTMLInputElement;
          const f = el.files?.[0];
          el.value = '';
          if (f) void this.check(f);
        }}
      />
      <sl-dialog
        id="import-dialog"
        class=${this.step === 'done' ? 'done' : ''}
        label=${this.step === 'done' ? 'Import finished' : 'Import data'}
        @sl-request-close=${(e: Event) => this.onRequestClose(e)}
        @sl-after-hide=${(e: Event) => this.onAfterHide(e)}
        >${this.renderBody()}</sl-dialog
      >`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-settings-import': HudSettingsImport;
  }
}
