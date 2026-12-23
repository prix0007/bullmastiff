import { LitElement, css, html, nothing, type CSSResultGroup, type PropertyValues } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { api, isAbort, type AuditEntry } from '../../api';
import { announce } from '../../lib/announce';
import { deepActiveElement } from '../../lib/keys';
import { emit, HUD_EVENTS } from '../../lib/events';
import { saveFile } from '../../lib/save-file';
import { AUDIT_KINDS, AUDIT_PAGE, DELETE_PHRASE, auditKindLabel, auditSummary, auditTime, phraseMatches } from './privacy-model';
import type { HudBusyButton } from '../../components/hud-busy-button';
import type SlDialog from '@shoelace-style/shoelace/dist/components/dialog/dialog.js';
import '../../components/hud-busy-button';
import '../../components/hud-chip';
import '../../components/hud-error';
import '../../components/hud-state';
import '@shoelace-style/shoelace/dist/components/dialog/dialog.js';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/select/select.js';
import '@shoelace-style/shoelace/dist/components/option/option.js';
import { echoInput, tabStyles } from './tab-kit';
import { SignalController } from '../../lib/signal-controller';
import { onSandboxChange } from '../../lib/sandbox-events';
import { tutorialChip } from '../../lib/tutorial-chip';
import { sandbox } from '../../tutorials/sandbox';
import { tutorialSignal } from '../../tutorials/signals';
import '../../components/hud-info-tip';
import { localToolsStyles } from './hud-settings-local-tools';
import { desktopStyles } from './hud-settings-desktop';
import { systemStyles } from './hud-settings-system';
import { aboutStyles } from './about-card';
import './about-card';
import './hud-settings-import';

/** Styles for this tab only (it renders into the Settings shadow root, next to settingsStyles). */
const privacyOnly = css`
  .audit-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: var(--sp-3);
    margin-bottom: var(--sp-3);
  }
  .audit-bar sl-select {
    width: 220px;
    max-width: 100%;
  }
  .audit-wrap {
    overflow-x: auto;
  }
  table.audit {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--fs-sm);
  }
  table.audit th,
  table.audit td {
    padding: var(--sp-2) var(--sp-3);
    border-bottom: var(--border);
    text-align: left;
    /* Polish G7 (p6-17): one baseline per row, the kind chip included. */
    vertical-align: middle;
    line-height: var(--lh);
  }
  table.audit th {
    color: var(--muted);
    font-weight: var(--fw-strong);
  }
  table.audit td.when {
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
  }
  table.audit td.kind {
    white-space: nowrap;
  }
  /* no-hidden-text (D3): long URLs and addresses in a summary wrap at every width, so the table
     fits its box and Result (Failed) stays in view. */
  table.audit td.what {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .outcome-failed {
    color: var(--bad);
  }
  /* Polish G7 (p6-1): below 600 each entry is a card: when and kind on top, then what happened. */
  @media (max-width: 599px) {
    table.audit,
    table.audit tbody,
    table.audit tr,
    table.audit td {
      display: block;
    }
    table.audit thead {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
    table.audit tr {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      gap: var(--sp-1) var(--sp-2);
      align-items: center;
      padding: var(--sp-3);
      border: var(--border);
      border-radius: var(--radius);
    }
    table.audit tr + tr {
      margin-top: var(--sp-2);
    }
    table.audit td {
      padding: 0;
      border: 0;
    }
    table.audit td.what {
      grid-column: 1 / -1;
    }
    table.audit td.result {
      grid-column: 1 / -1;
      color: var(--muted);
    }
    table.audit td.result::before {
      content: 'Result: ';
    }
    table.audit td.result.outcome-failed {
      color: var(--bad);
    }
  }
  .danger-zone {
    border-color: rgb(var(--bad-rgb) / 0.5);
  }
  /* Your data and Delete everything side by side, as wide together as the audit log (audit round 8, V8). */
  .privacy-cards {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-4);
    align-items: stretch;
    margin-bottom: var(--sp-4);
  }
  /* Polish G7 (p6-16), F3 (q6-3): the cards share rows (subgrid): title, hint, actions, then the result
     under its button. Both buttons sit on one line even when an export result or error shows. */
  .privacy-cards > .panel {
    display: grid;
    grid-row: span 5;
    grid-template-rows: subgrid;
    row-gap: 0;
    align-content: start;
    margin: 0;
  }
  .privacy-cards > .panel > .actions {
    margin-top: 0;
    padding-top: var(--sp-3);
  }
  .privacy-cards .hint {
    max-width: 70ch;
  }
  @media (max-width: 959px) {
    .privacy-cards {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .export-error {
    margin-top: var(--sp-3);
  }
  #delete-form > :first-child {
    margin-top: 0;
  }
  /* p6-2: the list's bullets sit inside the dialog's text column. */
  .delete-list {
    margin: var(--sp-2) 0 var(--sp-3);
    padding-inline-start: var(--sp-5);
  }
  .delete-list li + li {
    margin-top: var(--sp-1);
  }
  /* p6-3: the note's icon sits on its first line, the hint clears the field. */
  #delete-form .alert {
    align-items: flex-start;
    flex-wrap: nowrap;
    margin: var(--sp-3) 0 var(--sp-4);
  }
  #delete-form .alert > sl-icon {
    flex: none;
    margin-top: calc((1lh - 1em) / 2);
  }
  #delete-form .field {
    margin-top: 0;
  }
  /* p7-8: the hint clears the field; the footer clears the form. */
  #delete-form .field-help {
    margin-top: var(--sp-1);
  }
  #delete-form hud-error {
    display: block;
    margin-top: var(--sp-3);
  }
  /* D8 (width, a right-aligned footer with a gap) comes from sl-parts; Keep my data (ghost) first and
     Delete everything (danger) last. The footer clears the form. */
  #delete-dialog::part(footer) {
    padding-top: var(--sp-3);
  }
  #import-dialog::part(footer) {
    padding-top: var(--sp-3);
  }
  table.import-compare {
    margin: var(--sp-3) 0;
  }
  table.import-compare td {
    font-variant-numeric: tabular-nums;
  }
  /* The compare table is small enough to stay a table on a phone. */
  @media (max-width: 599px) {
    table.import-compare,
    table.import-compare thead {
      display: table;
      position: static;
      clip-path: none;
      width: 100%;
      height: auto;
    }
    table.import-compare thead {
      display: table-header-group;
    }
    table.import-compare tbody {
      display: table-row-group;
    }
    table.import-compare tr {
      display: table-row;
    }
    table.import-compare td {
      display: table-cell;
      padding: var(--sp-2);
    }
  }
  .backup-path {
    overflow-wrap: anywhere;
  }
  /* Once deleted the dialog can't be dismissed ("Set up again" is the way on): no close button. */
  sl-dialog.done::part(close-button) {
    display: none;
  }
`;

/**
 * Everything the Settings tabs of polish G7 add (the stage adopts this group after settingsStyles):
 * the shared field and panel looks, the tab layouts, and this tab's own rules.
 */
export const privacyStyles: CSSResultGroup = [tabStyles, privacyOnly, localToolsStyles, systemStyles, desktopStyles, aboutStyles];

/**
 * Settings → Privacy & data (v2 final, P6 T3): Export my data (a download, with progress, Cancel and
 * Retry), Delete everything (typed confirmation in a focus-trapped dialog, a backup first, then back to
 * onboarding) and the audit log (newest first, filter by kind, Load more, loader, empty state, Retry).
 */
@customElement('hud-settings-privacy')
export class HudSettingsPrivacy extends LitElement {
  @property({ type: Boolean }) active = false;

  @state() private exported = '';
  /** The export was the tutorial's demo bundle: nothing was saved to Downloads. */
  @state() private exportedDemo = false;
  /** A tutorial's sandbox is on: Delete everything stays off (spec: Delete everything is never run). */
  private readonly tutorial = new SignalController(this, sandbox.active);
  private offSandbox: (() => void) | null = null;
  @state() private exportError = '';
  /** Application id -> job name, so the audit log names jobs, not slugs (audit round 8, V9). */
  @state() private jobs: ReadonlyMap<string, string> = new Map();
  @state() private entries: AuditEntry[] = [];
  @state() private cursor: number | null = null;
  @state() private kind = '';
  @state() private loading = false;
  @state() private loadingMore = false;
  @state() private loadError = '';
  @state() private phrase = '';
  @state() private deleting = false;
  @state() private deleteError = '';
  @state() private deleted: { backup: string; warning?: string } | null = null;

  @query('#delete-dialog') private dialog!: SlDialog;
  @query('[data-testid="export-btn"]') private exportBtn!: HudBusyButton;
  private ctrl: AbortController | null = null;
  private startingOver = false;

  override createRenderRoot() {
    return this;
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (!changed.has('active')) return;
    if (this.active) void this.load();
    else {
      // An export outcome describes a moment: on a later visit it would read as new, and a stale
      // failure would hide Export my data (round 6 U1 rule; audit round 9, W1).
      this.exportError = '';
      this.exported = '';
    }
  }

  override connectedCallback(): void {
    super.connectedCallback();
    // A tutorial's sandbox turned on or off (design D28): drop the outcome and the dialog of the
    // other side, and reload the audit log (demo rows, or the real ones again).
    this.offSandbox = onSandboxChange(() => {
      this.exported = '';
      this.exportedDemo = false;
      this.exportError = '';
      this.phrase = '';
      this.deleteError = '';
      if (!this.deleted) void this.dialog?.hide();
      if (this.active) void this.load();
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.ctrl?.abort();
    this.offSandbox?.();
  }

  // ---------------------------------------------------------------- audit log

  /** Load the first page (more = false) or the next one. A newer load replaces an older one. */
  private async load(more = false): Promise<void> {
    this.ctrl?.abort();
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    if (more) this.loadingMore = true;
    else {
      this.loading = true;
      this.entries = [];
      this.cursor = null;
    }
    this.loadError = '';
    if (!more) void this.loadJobs(ctrl.signal);
    try {
      const page = await api.privacy.auditLog({ kind: this.kind || undefined, limit: AUDIT_PAGE, cursor: more ? this.cursor : null }, { signal: ctrl.signal });
      if (this.ctrl !== ctrl) return;
      this.entries = more ? [...this.entries, ...page.entries] : page.entries;
      this.cursor = page.next_cursor;
      if (more) announce(`${page.entries.length} more audit entries`);
    } catch (e) {
      if (isAbort(e) || this.ctrl !== ctrl) return;
      this.loadError = e instanceof Error ? e.message : String(e);
    } finally {
      if (this.ctrl === ctrl) {
        this.loading = false;
        this.loadingMore = false;
      }
    }
  }

  /** Best effort: without it the log shows application ids. */
  private async loadJobs(signal: AbortSignal): Promise<void> {
    try {
      const apps = await api.applications.list({ signal });
      this.jobs = new Map(apps.map((a) => [a.id, a.job]));
    } catch {
      /* the ids stay */
    }
  }

  private setKind(kind: string): void {
    this.kind = kind;
    void this.load();
  }

  // ---------------------------------------------------------------- export

  private readonly exportAction = async (signal: AbortSignal) => {
    // A new export replaces the last outcome: never a failure beside an old success (audit round 8, V3).
    this.exported = '';
    this.exportedDemo = false;
    this.exportError = '';
    const file = await api.privacy.exportAll({ signal });
    const demo = (file as { tutorial?: boolean }).tutorial === true;
    // The tutorial's demo bundle is offered on screen only: nothing is written to Downloads.
    if (!demo) saveFile(file.blob, file.filename);
    this.exportedDemo = demo;
    return file.filename;
  };

  private onExportFailed(e: CustomEvent<unknown>): void {
    const err = e.detail;
    this.exportError = err instanceof Error && err.message ? err.message : 'Something went wrong';
  }

  /** The banner's Retry runs the export again from the button, whose progress and Cancel then show. */
  private async retryExport(): Promise<void> {
    this.exportError = '';
    void this.exportBtn.run();
    await this.updateComplete;
    void this.exportBtn.focusMain();
  }

  private async dismissExportError(): Promise<void> {
    this.exportError = '';
    await this.updateComplete;
    void this.exportBtn.focusMain();
  }

  private onExported(e: CustomEvent<string>): void {
    this.exported = e.detail;
    announce(this.exportedDemo ? `Tutorial: the demo bundle ${e.detail} is ready. Nothing was saved to your Downloads folder.` : `Exported. ${e.detail} was saved to your Downloads folder.`);
    void this.load();
    void this.updateComplete.then(() => tutorialSignal('settings:exported'));
  }

  // ---------------------------------------------------------------- delete

  private openDelete(): void {
    this.phrase = '';
    this.deleteError = '';
    this.deleted = null;
    this.startingOver = false;
    void this.dialog.show();
  }

  private async confirmDelete(e?: Event): Promise<void> {
    e?.preventDefault();
    if (this.deleting || !phraseMatches(this.phrase) || sandbox.active.get()) return;
    this.deleting = true;
    this.deleteError = '';
    try {
      const r = await api.privacy.deleteAll(DELETE_PHRASE);
      this.deleted = { backup: r.backup, ...(r.warning ? { warning: r.warning } : {}) };
      announce(`All your data was deleted. A backup was saved first in ${r.backup}.`);
      await this.updateComplete;
      this.querySelector<HTMLElement>('[data-testid="delete-continue"]')?.focus();
    } catch (err) {
      this.deleteError = err instanceof Error ? err.message : String(err);
    } finally {
      this.deleting = false;
    }
  }

  /** Done: close and hand over to the shell's onboarding (the account is gone with the data). */
  private startOver(): void {
    this.startingOver = true;
    this.deleted = null;
    void this.dialog.hide();
    this.exported = '';
    this.entries = [];
    emit(HUD_EVENTS.dataDeleted);
  }

  private onRequestClose(e: Event): void {
    // Never close mid-delete; once deleted, the only way on is "Set up again".
    if (this.deleting || this.deleted) e.preventDefault();
  }

  /** Shoelace returns focus to nothing useful: back to "Delete everything…" (not after Set up again). */
  private onAfterHide(e: Event): void {
    if (e.target !== this.dialog || this.startingOver) return;
    // Back to the opener only when focus was lost (Shoelace blurs it as the dialog starts closing).
    // A user who moved on during the close animation (Tab to the tutorial card's Done) keeps their
    // place (polish merge F: tutorials-t3's keyboard walk).
    const at = deepActiveElement();
    let inDialog = false;
    for (let n: Element | null = at; n && !inDialog; n = n.parentElement ?? ((n.getRootNode() as ShadowRoot).host ?? null)) inDialog = n === this.dialog;
    if (at && at !== document.body && at.isConnected && !inDialog) return;
    this.querySelector<HTMLElement>('[data-testid="delete-open"]')?.focus();
  }

  // ---------------------------------------------------------------- render

  private renderAudit() {
    let body;
    if (this.loading) body = html`<hud-state kind="loading" data-testid="audit-loading" heading="Loading the audit log…"></hud-state>`;
    else if (this.loadError && !this.entries.length)
      body = html`<hud-error data-testid="audit-error" heading="Couldn't load the audit log" message=${this.loadError} @hud-retry=${() => void this.load()}></hud-error>`;
    else if (!this.entries.length)
      body = html`<div class="empty" data-testid="audit-empty">
        <p>${this.kind ? `No ${auditKindLabel(this.kind).toLowerCase()} entries yet.` : 'Nothing recorded yet. Sends, approvals, profile edits, imports, exports and deletions show up here.'}</p>
      </div>`;
    else
      body = html`<div class="audit-wrap">
          <table class="audit" aria-labelledby="h-audit" aria-describedby="audit-hint">
            <thead>
              <tr><th scope="col">When</th><th scope="col">Kind</th><th scope="col">What happened</th><th scope="col">Result</th></tr>
            </thead>
            <tbody>
              ${this.entries.map(
                (e) => html`<tr data-testid="audit-row">
                  <td class="when"><time datetime=${new Date(e.at_ms).toISOString()}>${auditTime(e.at_ms)}</time></td>
                  <td class="kind"><hud-chip tone=${e.kind === 'delete' ? 'bad' : e.kind === 'send' ? 'accent' : 'neutral'}>${auditKindLabel(e.kind)}</hud-chip> ${tutorialChip(e as { tutorial?: boolean }, 'audit entry')}</td>
                  <td class="what">${auditSummary(e.summary, this.jobs)}${e.auto ? html` <hud-chip tone="neutral" data-testid="audit-auto">Auto-accepted</hud-chip>` : nothing}</td>
                  <td class="result ${e.outcome === 'failed' ? 'outcome-failed' : ''}">${e.outcome === 'ok' ? 'Done' : e.outcome === 'pending' ? 'Started' : 'Failed'}</td>
                </tr>`,
              )}
            </tbody>
          </table>
        </div>
        ${this.loadError
          ? html`<hud-error data-testid="audit-error" heading="Couldn't load more" message=${this.loadError} @hud-retry=${() => void this.load(true)}></hud-error>`
          : nothing}
        ${this.cursor
          ? html`<div class="actions">
              <button type="button" class="btn" data-testid="audit-more" aria-busy=${this.loadingMore ? 'true' : 'false'} ?disabled=${this.loadingMore} @click=${() => void this.load(true)}>
                ${this.loadingMore ? html`<span class="spin" aria-hidden="true"></span>Loading…` : 'Load more'}
              </button>
            </div>`
          : nothing}`;
    return html`<section class="panel" aria-labelledby="h-audit">
      <h2 id="h-audit">Audit log</h2>
      <p class="hint" id="audit-hint">
        What the app sent or changed for you, newest first.<hud-info-tip
          label="About the audit log"
          text="What the app sent or changed for you, newest first. It records what happened and when, never message bodies, contact details or keys. It can't be edited; it is cleared only by Delete everything."
        ></hud-info-tip>
      </p>
      <div class="audit-bar">
        <sl-select
          id="audit-kind"
          label="Show"
          hoist
          data-testid="audit-kind"
          data-tutorial="privacy-audit-kind"
          .value=${this.kind || 'all'}
          @sl-change=${(e: Event) => {
            const v = echoInput(e);
            this.setKind(v === 'all' ? '' : v);
          }}
        >
          <sl-option value="all">Everything</sl-option>
          ${AUDIT_KINDS.map((k) => html`<sl-option value=${k.id}>${k.label}</sl-option>`)}
        </sl-select>
      </div>
      ${body}
    </section>`;
  }

  private renderDeleteDialog() {
    const ok = phraseMatches(this.phrase);
    const tut = this.tutorial.value;
    const content = this.deleted
      ? html`<div data-testid="delete-done" role="status">
            <p><strong>Everything was deleted.</strong> A backup of your data was saved first, in your data folder under <code>backups</code>:</p>
            <p class="backup-path"><code>${this.deleted.backup}</code></p>
            <p class="hint">Keep it if you may want your data back; delete the folder yourself when you don't. Your uploaded resumes were removed. Your profile file and built PDFs stay on disk.</p>
            ${this.deleted.warning ? html`<p class="field-error">${this.deleted.warning}</p>` : nothing}
          </div>
          <button slot="footer" type="button" class="btn primary" data-testid="delete-continue" @click=${() => this.startOver()}>Set up again</button>`
      : html`<form id="delete-form" novalidate @submit=${(e: Event) => void this.confirmDelete(e)}>
            <p>This removes all your data from the app:</p>
            <ul class="delete-list">
              <li>applications, notes and their history</li>
              <li>jobs, matches, feedback and saved searches</li>
              <li>outreach emails, contacts, letters and generated documents</li>
              <li>chats, overrides, settings and your account (you set it up again)</li>
              <li>the resumes you uploaded in Settings → Profile → Your links and resume</li>
              <li>the auto-apply browser profile and confirmation screenshots</li>
            </ul>
            <p class="alert info"><sl-icon name="info-circle" aria-hidden="true"></sl-icon><span><strong>A backup is made first.</strong> The database, a full export and your profile are copied to <code>backups/</code> in your data folder before anything is deleted. If the backup fails, nothing is deleted.</span></p>
            <div class="field">
            <label class="field-label" for="delete-phrase">Type <code>${DELETE_PHRASE}</code> to confirm</label>
            <input
              id="delete-phrase"
              class="field-input"
              data-testid="delete-phrase"
              data-tutorial="privacy-delete-phrase"
              autocomplete="off"
              spellcheck="false"
              autofocus
              aria-describedby="delete-phrase-hint"
              .value=${this.phrase}
              ?disabled=${this.deleting}
              @input=${(e: Event) => (this.phrase = (e.target as HTMLInputElement).value)}
            />
            <p class="field-help" id="delete-phrase-hint">
              ${tut
                ? ok
                  ? 'Phrase matches. In real use the Delete button now turns on; in a tutorial it stays off, so nothing can be deleted. Press Keep my data.'
                  : 'In a tutorial, Delete everything stays off even when the phrase matches: nothing can be deleted here.'
                : ok
                  ? 'Confirmed. The Delete button is now enabled.'
                  : `The Delete button stays off until the phrase matches exactly.`}
            </p>
            </div>
            ${this.deleteError
              ? html`<hud-error data-testid="delete-error" heading="Nothing was deleted" message=${this.deleteError} @hud-retry=${() => void this.confirmDelete()}></hud-error>`
              : nothing}
          </form>
          <button slot="footer" type="button" class="btn ghost" data-testid="delete-cancel" data-tutorial="privacy-keep" ?disabled=${this.deleting} @click=${() => void this.dialog.hide()}>Keep my data</button>
          <button
            slot="footer"
            type="button"
            class="btn danger ${ok && !this.deleting && !tut ? 'solid armed' : ''}"
            data-testid="delete-confirm"
            aria-busy=${this.deleting ? 'true' : 'false'}
            aria-describedby="delete-phrase-hint"
            ?disabled=${!ok || this.deleting || tut}
            @click=${(e: Event) => void this.confirmDelete(e)}
          >
            ${this.deleting ? html`<span class="spin" aria-hidden="true"></span>Backing up, then deleting…` : tut ? 'Delete everything (tutorial: disabled)' : 'Delete everything'}
          </button>`;
    return html`<sl-dialog
      id="delete-dialog"
      data-testid="delete-dialog"
      class=${this.deleted ? 'done' : ''}
      label=${this.deleted ? 'Everything deleted' : 'Delete everything?'}
      @sl-request-close=${(e: Event) => this.onRequestClose(e)}
      @sl-after-hide=${(e: Event) => this.onAfterHide(e)}
      >${content}</sl-dialog
    >`;
  }

  override render() {
    return html`<div class="privacy-cards"><section class="panel" aria-labelledby="h-export" data-tutorial="privacy-export">
        <h2 id="h-export">Your data</h2>
        <p class="hint">
          Stays on this computer; passwords and keys are never exported.<hud-info-tip
            label="About the export"
            text="Everything the app keeps is on this computer. Export it as one file with your profile, applications, letters, saved job descriptions and PDFs, and import that file here or on another computer. Found jobs are left out, because the app finds them again. Passwords, API keys and tokens are never included."
          ></hud-info-tip>
        </p>
        <!-- While the failure shows, its Retry is the one way to try again (audit round 8, V4). -->
        <div class="actions" ?hidden=${!!this.exportError}>
          <hud-busy-button
            data-testid="export-btn"
            variant="primary"
            icon="download"
            label="Export my data"
            busy-label="Exporting…"
            cancellable
            no-inline-error
            .action=${this.exportAction}
            @hud-done=${(e: CustomEvent<string>) => this.onExported(e)}
            @hud-error=${(e: CustomEvent<unknown>) => this.onExportFailed(e)}
          ></hud-busy-button>
          <hud-settings-import ?disabled=${this.tutorial.value}></hud-settings-import>
        </div>
        ${this.exportError
          ? html`<hud-error
              class="export-error"
              variant="banner"
              data-testid="export-error"
              heading="Couldn't export your data"
              message=${this.exportError}
              @hud-retry=${() => void this.retryExport()}
              @hud-dismiss=${() => this.dismissExportError()}
            ></hud-error>`
          : nothing}
        ${this.exported
          ? this.exportedDemo
            ? html`<p class="note ok" data-testid="export-done" role="status">Tutorial: the demo bundle <code>${this.exported}</code> is ready. It holds only demo data, and nothing was saved to your Downloads folder.</p>`
            : html`<p class="note ok" data-testid="export-done" role="status">Exported <code>${this.exported}</code>. Your browser saved it to your Downloads folder.</p>`
          : nothing}
      </section>
      <section class="panel danger-zone" aria-labelledby="h-delete">
        <h2 id="h-delete">Delete everything</h2>
        <p class="hint">
          Remove all your data and start over.<hud-info-tip
            label="About Delete everything"
            text="Remove all your data from the app and start over. A backup is made first. You confirm by typing a phrase."
          ></hud-info-tip>
        </p>
        <div class="actions">
          <button type="button" class="btn danger" data-testid="delete-open" data-tutorial="privacy-delete-open" aria-haspopup="dialog" @click=${() => this.openDelete()}>
            <sl-icon name="trash3" aria-hidden="true"></sl-icon>Delete everything…
          </button>
        </div>
      </section></div>
      <hud-settings-local-tools .active=${this.active}></hud-settings-local-tools>
      <hud-settings-system .active=${this.active}></hud-settings-system>
      <hud-settings-desktop .active=${this.active}></hud-settings-desktop>
      ${this.renderAudit()}
      <hud-settings-about></hud-settings-about>
      ${this.renderDeleteDialog()}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-settings-privacy': HudSettingsPrivacy;
  }
}
