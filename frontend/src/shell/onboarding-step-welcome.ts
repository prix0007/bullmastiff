import { LitElement, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { api, ApiError, isAbort, request, type RestoreResult } from '../api';
import { announce } from '../lib/announce';
import { adoptSetupStyles } from './setup-styles';
import '../components/hud-info-tip';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

/** What a refused backup says, by the server's code (desktop-first-run D3). */
export function restoreErrorText(e: unknown): string {
  if (!(e instanceof ApiError)) return e instanceof Error ? e.message : String(e);
  if (e.status === 413 || e.code === 'too_large' || e.code === 'file_too_large') return 'This backup is larger than 2 GB, so it can’t be restored here.';
  if (e.code === 'not_new') return 'Restore works only in a new data folder. Your data was not changed.';
  return e.message;
}

/** The data folder from `GET /api/system` (its `data_dir` check's path), or ''. */
async function dataFolder(signal: AbortSignal): Promise<string> {
  try {
    const r = await request<Record<string, unknown>>('GET', '/api/system', undefined, { signal });
    const checks = Array.isArray(r.checks) ? (r.checks as Array<Record<string, unknown>>) : [];
    const path = checks.find((c) => c.id === 'data_dir')?.path ?? r.data_dir;
    return typeof path === 'string' ? path : '';
  } catch {
    return '';
  }
}

/**
 * S0 Welcome (desktop-first-run D3): the promise, the privacy sentence as visible text (the detail
 * and the data folder in an info tip), and Restore a backup. The wizard's footer holds the one
 * primary, Get started. A restore uploads the zip (`POST /api/import`) with progress and Cancel,
 * then fires `hud-restored` { result }; a refusal shows its cause here and changes nothing.
 */
@customElement('onboarding-step-welcome')
export class OnboardingStepWelcome extends LitElement {
  @state() private busy = false;
  /** Still sending: Cancel is offered only then (once the server applies, it finishes). */
  @state() private sending = false;
  @state() private pct = 0;
  @state() private status = '';
  @state() private error = '';
  @state() private folder = '';
  private ctrl: AbortController | null = null;
  private folderCtrl: AbortController | null = null;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    adoptSetupStyles(this);
    this.folderCtrl = new AbortController();
    void dataFolder(this.folderCtrl.signal).then((f) => (this.folder = f));
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.folderCtrl?.abort();
    this.ctrl?.abort();
  }

  /** A restore is running (the wizard keeps Get started from leaving mid-upload). */
  get restoring(): boolean {
    return this.busy;
  }

  private pick(): void {
    this.error = '';
    this.querySelector<HTMLInputElement>('#setup-restore-file')?.click();
  }

  private async restore(file: File): Promise<void> {
    if (this.busy) return;
    const ctrl = (this.ctrl = new AbortController());
    this.busy = true;
    this.sending = true;
    this.error = '';
    this.pct = 0;
    this.status = `Restoring ${file.name}…`;
    this.dispatchEvent(new CustomEvent('hud-step-change', { bubbles: true }));
    try {
      const result: RestoreResult = await api.setup.restore(file, {
        signal: ctrl.signal,
        onProgress: (pct) => (this.pct = pct),
        onUploaded: () => {
          this.sending = false;
          this.status = 'Checking the backup…';
        },
      });
      this.status = 'Restored.';
      announce('Backup restored.', { from: 'chrome' });
      this.dispatchEvent(new CustomEvent('hud-restored', { detail: { result }, bubbles: true }));
    } catch (e) {
      if (isAbort(e)) {
        this.status = 'Restore cancelled. Nothing was changed.';
        return;
      }
      this.status = '';
      this.error = restoreErrorText(e);
      await this.updateComplete;
      this.querySelector<HTMLElement>('[data-testid="setup-restore"]')?.focus();
    } finally {
      this.busy = false;
      this.sending = false;
      this.ctrl = null;
      const fi = this.querySelector<HTMLInputElement>('#setup-restore-file');
      if (fi) fi.value = '';
      this.dispatchEvent(new CustomEvent('hud-step-change', { bubbles: true }));
    }
  }

  private cancel(): void {
    this.ctrl?.abort();
  }

  override render() {
    const tip = `Your profile, resumes and applications are saved in your data folder${this.folder ? ` (${this.folder})` : ''}. AI and Gmail are optional: when you turn one on, only what an action needs is sent to it. Setup takes about 3 minutes, and every step after About you can be skipped.`;
    return html`<div class="wiz-step" data-testid="setup-welcome">
      <p class="setup-tagline">Land the job, honestly.</p>
      <p class="setup-privacy" data-testid="setup-privacy">
        Everything stays on this computer. Nothing leaves it unless you connect AI or Gmail.<hud-info-tip in-modal label="About your data" text=${tip}></hud-info-tip>
      </p>
      <div class="setup-actions">
        <button type="button" class="btn" data-testid="setup-restore" ?disabled=${this.busy} aria-describedby="setup-restore-help" @click=${() => this.pick()}>
          <sl-icon name="upload" aria-hidden="true"></sl-icon>Restore a backup
        </button>
        <span class="field-help" id="setup-restore-help">A file made with Export my data.</span>
        <input
          id="setup-restore-file"
          data-testid="setup-restore-file"
          type="file"
          accept=".zip,application/zip"
          hidden
          aria-label="Backup zip"
          @change=${(e: Event) => {
            const f = (e.target as HTMLInputElement).files?.[0];
            if (f) void this.restore(f);
          }}
        />
        ${this.busy
          ? html`<progress max="100" .value=${this.pct} aria-label="Backup upload" aria-valuenow=${this.pct}></progress>
              ${this.sending ? html`<button type="button" class="btn ghost sm" data-testid="setup-restore-cancel" @click=${() => this.cancel()}>Cancel</button>` : nothing}`
          : nothing}
      </div>
      <p class="setup-result" role="status" data-testid="setup-restore-status">${this.status}</p>
      <p class="field-error" role="alert" data-testid="setup-restore-error">${this.error}</p>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'onboarding-step-welcome': OnboardingStepWelcome;
  }
}
