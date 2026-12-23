import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { live } from 'lit/directives/live.js';
import { isAbort } from '../../api';
import { announce } from '../../lib/announce';
import { restartToUpdate, UPDATE_EVENT } from '../../lib/desktop-events';
import { backupLabel, desktopApi, isDesktopMissing, restartNote, updateLine, type PreUpdateBackup, type UpdateStatus } from './desktop-model';
import '../../components/hud-copy-button';
import '../../components/hud-error';
import '../../components/hud-info-tip';
import '../../components/hud-state';
import '@shoelace-style/shoelace/dist/components/dialog/dialog.js';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/switch/switch.js';

/** Light-DOM styles, adopted by the Privacy & data tab (the CSP refuses <style> tags). */
export const desktopStyles = css`
  hud-settings-desktop {
    display: block;
  }
  hud-settings-desktop .restore-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--sp-2);
  }
  hud-settings-desktop .restore-list li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    font-variant-numeric: tabular-nums;
  }
`;

type Verify = { state: 'checking' } | { state: 'ok'; rows: number; tables: number } | { state: 'bad'; message: string };

/**
 * Settings → Privacy & data, the desktop parts (desktop-shell-macos D4, D7, D11): the Open at login
 * switch (only in the app), Restore from a pre-update backup (a two-step confirm: check, then
 * restore and restart) and Diagnostics → Copy report (redacted by the server).
 * Light DOM, so the Settings styles (.panel, .btn, .hint) apply.
 */
@customElement('hud-settings-desktop')
export class HudSettingsDesktop extends LitElement {
  @property({ type: Boolean }) active = false;

  /** null: not the desktop app (or not known yet). */
  @state() private login: boolean | null = null;
  @state() private loginBusy = false;
  @state() private loginError = '';
  /** null: not the desktop app. */
  @state() private updates: UpdateStatus | null = null;
  @state() private updateError = '';
  @state() private backups: PreUpdateBackup[] | null = null;
  @state() private loadError = '';
  /** The backup in the confirm dialog. */
  @state() private picked: PreUpdateBackup | null = null;
  @state() private verify: Verify | null = null;
  @state() private restoring = false;
  @state() private restoreError = '';
  @state() private restored = '';
  private ctrl: AbortController | null = null;

  override createRenderRoot() {
    return this;
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('active') && this.active) void this.load();
  }

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(UPDATE_EVENT, this.onUpdate);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener(UPDATE_EVENT, this.onUpdate);
    this.ctrl?.abort();
  }

  private readonly onUpdate = (e: Event): void => {
    this.updates = (e as CustomEvent<UpdateStatus>).detail;
  };

  private async load(): Promise<void> {
    this.ctrl?.abort();
    const ctrl = (this.ctrl = new AbortController());
    this.loadError = '';
    this.backups = null;
    const [login, list, update] = await Promise.allSettled([desktopApi.autostart(ctrl.signal), desktopApi.backups(ctrl.signal), desktopApi.update(ctrl.signal)]);
    if (ctrl.signal.aborted) return;
    this.login = login.status === 'fulfilled' ? login.value.enabled : null;
    this.updates = update.status === 'fulfilled' ? update.value : null;
    if (list.status === 'fulfilled') this.backups = list.value.backups;
    else if (!isAbort(list.reason)) {
      this.backups = [];
      this.loadError = isDesktopMissing(list.reason) ? '' : (list.reason as Error).message || 'Something went wrong.';
    }
  }

  private async toggleLogin(e: Event): Promise<void> {
    const sw = e.currentTarget as HTMLInputElement;
    const want = sw.checked;
    this.loginBusy = true;
    this.loginError = '';
    try {
      this.login = (await desktopApi.setAutostart(want)).enabled;
      announce(this.login ? 'Bullmastiff opens at login.' : 'Bullmastiff no longer opens at login.');
    } catch (err) {
      this.loginError = (err as Error).message || "Couldn't change Open at login.";
      sw.checked = !want;
    } finally {
      this.loginBusy = false;
    }
  }

  private async toggleUpdates(e: Event): Promise<void> {
    const sw = e.currentTarget as HTMLInputElement;
    const want = sw.checked;
    this.updateError = '';
    try {
      this.updates = await desktopApi.setAutoUpdate(want);
      announce(want ? 'Automatic updates are on.' : 'Automatic updates are off.');
    } catch (err) {
      this.updateError = (err as Error).message || "Couldn't change automatic updates.";
      sw.checked = !want;
    }
  }

  private async checkUpdates(): Promise<void> {
    this.updateError = '';
    try {
      this.updates = await desktopApi.checkUpdate();
    } catch (err) {
      this.updateError = (err as Error).message || "Couldn't check for updates.";
    }
  }

  /** Step 1: open the dialog and check the backup. */
  private async pick(b: PreUpdateBackup): Promise<void> {
    this.picked = b;
    this.restoreError = '';
    this.restored = '';
    this.verify = { state: 'checking' };
    await this.updateComplete;
    void (this.querySelector('#restore-dialog') as (HTMLElement & { show(): Promise<void> }) | null)?.show();
    try {
      const v = await desktopApi.verify(b.name);
      if (this.picked?.name !== b.name) return;
      this.verify = { state: 'ok', rows: v.rows, tables: v.tables };
    } catch (err) {
      if (this.picked?.name !== b.name) return;
      this.verify = { state: 'bad', message: (err as Error).message || "This backup can't be used." };
    }
  }

  /** Step 2: restore and restart. */
  private async restore(): Promise<void> {
    const b = this.picked;
    if (!b || this.restoring) return;
    this.restoring = true;
    this.restoreError = '';
    try {
      const r = await desktopApi.restore(b.name);
      this.restored = restartNote(r.restart);
      announce(this.restored);
    } catch (err) {
      this.restoreError = (err as Error).message || "Couldn't restore the backup.";
    } finally {
      this.restoring = false;
    }
  }

  private closeDialog(): void {
    void (this.querySelector('#restore-dialog') as (HTMLElement & { hide(): Promise<void> }) | null)?.hide();
  }

  private onRequestClose(e: Event): void {
    // No closing mid-restore: the server is staging the swap.
    if (this.restoring) e.preventDefault();
  }

  private renderLogin() {
    if (this.login === null) return nothing;
    return html`<section class="panel" aria-labelledby="h-login" data-testid="desktop-login">
      <h2 id="h-login">This Mac</h2>
      <sl-switch data-testid="open-at-login" .checked=${live(this.login)} ?disabled=${this.loginBusy} @sl-change=${(e: Event) => void this.toggleLogin(e)}
        >Open at login (in the menu bar)</sl-switch
      ><hud-info-tip
        label="About Open at login"
        text="Bullmastiff starts hidden in the menu bar when you log in, so Gmail checks and saved searches keep running. Off by default."
      ></hud-info-tip>
      ${this.loginError ? html`<p class="field-error" role="alert">${this.loginError}</p>` : nothing}
    </section>`;
  }

  private renderUpdates() {
    const u = this.updates;
    if (!u) return nothing;
    const busy = u.state === 'checking' || u.state === 'downloading' || u.state === 'installing';
    return html`<section class="panel" aria-labelledby="h-updates" data-testid="desktop-updates">
      <h2 id="h-updates">Updates</h2>
      <p class=${u.state === 'failed' ? 'field-error' : 'note'} role="status" data-testid="update-line">
        ${busy ? html`<span class="spin" aria-hidden="true"></span>` : nothing}${updateLine(u)}
      </p>
      ${u.state === 'unavailable'
        ? nothing
        : html`<sl-switch data-testid="auto-update" .checked=${live(u.auto)} @sl-change=${(e: Event) => void this.toggleUpdates(e)}>Update automatically</sl-switch
            ><hud-info-tip
              label="About automatic updates"
              text="Every few hours Bullmastiff asks GitHub for a newer version and downloads it. It's installed when you restart to update or quit, never in the middle of your work. Only a version signed by the developer is installed. Nothing about you is sent."
            ></hud-info-tip>
            <div class="actions">
              ${u.state === 'ready'
                ? html`<button type="button" class="btn primary" data-testid="update-restart" @click=${() => void restartToUpdate()}>Restart to update</button>`
                : html`<button type="button" class="btn" data-testid="update-check" ?disabled=${busy} @click=${() => void this.checkUpdates()}>Check for updates</button>`}
            </div>`}
      ${this.updateError ? html`<p class="field-error" role="alert">${this.updateError}</p>` : nothing}
    </section>`;
  }

  private renderBackups() {
    let body;
    if (this.backups === null) body = html`<hud-state kind="loading" compact heading="Loading backups…"></hud-state>`;
    else if (this.loadError)
      body = html`<hud-error variant="banner" heading="Couldn't list the backups" message=${this.loadError} @hud-retry=${() => void this.load()}></hud-error>`;
    else if (!this.backups.length) body = html`<p class="note" data-testid="restore-empty">No pre-update backups yet.</p>`;
    else
      body = html`<ul class="restore-list" data-testid="restore-list">
        ${this.backups.map(
          (b) => html`<li>
            <span>${backupLabel(b)}</span>
            <button type="button" class="btn" aria-haspopup="dialog" data-testid="restore-open" @click=${() => void this.pick(b)}>
              Restore…<span class="sr-only"> ${backupLabel(b)}</span>
            </button>
          </li>`,
        )}
      </ul>`;
    return html`<section class="panel" aria-labelledby="h-restore" data-testid="restore-panel">
      <h2 id="h-restore">Restore from a pre-update backup</h2>
      <p class="hint">
        Go back to your data as it was before an update.<hud-info-tip
          label="About pre-update backups"
          text="Before an update changes how your data is stored, Bullmastiff saves a checked copy (the four newest are kept, in backups/ in your data folder). Restoring one replaces your current data; the current database is kept in backups/ too. The app then restarts onto the backup."
        ></hud-info-tip>
      </p>
      ${body}
    </section>`;
  }

  private renderDiagnostics() {
    return html`<section class="panel" aria-labelledby="h-diag" data-testid="diagnostics">
      <h2 id="h-diag">Diagnostics</h2>
      <p class="hint">
        A report for a bug, with private details removed.<hud-info-tip
          label="About the report"
          text="Copies the app version, your OS, the last crash and the end of the log. Email addresses, keys, tokens, app passwords and your home folder name are removed. Nothing is sent: paste it where you choose."
        ></hud-info-tip>
      </p>
      <div class="actions">
        <hud-copy-button data-testid="copy-report" label="Copy report" tooltip="Copy the diagnostics report" .getText=${async () => (await desktopApi.report()).text}></hud-copy-button>
      </div>
    </section>`;
  }

  private renderDialog() {
    const b = this.picked;
    const v = this.verify;
    const canRestore = v?.state === 'ok' && !this.restored;
    return html`<sl-dialog id="restore-dialog" data-testid="restore-dialog" label="Restore this backup?" @sl-request-close=${(e: Event) => this.onRequestClose(e)}>
      ${b ? html`<p>${backupLabel(b)}</p>` : nothing}
      ${v?.state === 'checking' ? html`<p role="status"><span class="spin" aria-hidden="true"></span>Checking the backup…</p>` : nothing}
      ${v?.state === 'ok' && !this.restored
        ? html`<p role="status">Checked: ${v.tables} tables, ${v.rows} rows. Your current data is replaced, and kept in <code>backups/</code>.</p>`
        : nothing}
      ${v?.state === 'bad' ? html`<p class="field-error" role="alert">${v.message}</p>` : nothing}
      ${this.restoreError ? html`<p class="field-error" role="alert">${this.restoreError}</p>` : nothing}
      ${this.restored ? html`<p class="note ok" role="status" data-testid="restore-done">${this.restored}</p>` : nothing}
      <button slot="footer" type="button" class="btn" ?disabled=${this.restoring} @click=${() => this.closeDialog()}>${this.restored ? 'Close' : 'Keep my data'}</button>
      ${canRestore
        ? html`<button slot="footer" type="button" class="btn danger" data-testid="restore-confirm" ?disabled=${this.restoring} @click=${() => void this.restore()}>
            ${this.restoring ? html`<span class="spin" aria-hidden="true"></span>Restoring…` : 'Restore and restart'}
          </button>`
        : nothing}
    </sl-dialog>`;
  }

  override render() {
    return html`${this.renderLogin()} ${this.renderUpdates()} ${this.renderBackups()} ${this.renderDiagnostics()} ${this.renderDialog()}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-settings-desktop': HudSettingsDesktop;
  }
}
