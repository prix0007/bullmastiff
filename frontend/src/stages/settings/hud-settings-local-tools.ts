import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { live } from 'lit/directives/live.js';
import { api, isAbort, type PdfBackend, type PdfTextStatus, type ToolRow } from '../../api';
import { announce } from '../../lib/announce';
import { inSandbox, onSandboxChange } from '../../lib/sandbox-events';
import { pdfBackendOptions, pdfReaderSummary, toolSourceText, toolStatusIcon, toolStatusText } from './local-tools-model';
import '../../components/hud-busy-button';
import '../../components/hud-error';
import '../../components/hud-info-tip';
import '../../components/hud-state';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';
import '@shoelace-style/shoelace/dist/components/select/select.js';
import '@shoelace-style/shoelace/dist/components/option/option.js';
import '@shoelace-style/shoelace/dist/components/spinner/spinner.js';

/** This panel's rules (light DOM: the Settings stage adopts them through privacyStyles). */
export const localToolsStyles = css`
  table.tools {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--fs-sm);
    table-layout: fixed;
  }
  table.tools th,
  table.tools td {
    padding: var(--sp-2) var(--sp-3);
    border-bottom: var(--border);
    text-align: left;
    vertical-align: middle;
    line-height: var(--lh);
  }
  table.tools th {
    color: var(--muted);
    font-weight: var(--fw-strong);
  }
  table.tools col.c-tool {
    width: 30%;
  }
  table.tools col.c-status {
    width: 9rem;
  }
  .tool-status {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    white-space: nowrap;
  }
  .tool-status.found {
    color: var(--good, inherit);
  }
  .tool-status.unsafe {
    color: var(--bad);
  }
  .tool-status.missing {
    color: var(--muted);
  }
  /* The path truncates; its tooltip (and a screen reader) has all of it. */
  code.tool-path {
    display: block;
    max-width: 100%;
    min-height: 24px;
    line-height: 24px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
    /* Read-only text, not a field: no box. */
    background: none;
    border: 0;
    padding: 0;
    border-radius: var(--radius);
  }
  code.tool-path:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .tool-meta {
    color: var(--muted);
    font-size: var(--fs-xs, var(--fs-sm));
  }
  .tools-wrap {
    overflow-x: auto;
  }
  .pdf-reader {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sp-2) var(--sp-3);
    margin-top: var(--sp-3);
  }
  .pdf-reader sl-select {
    min-width: 12rem;
  }
  .pdf-reader-status {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    min-height: 24px;
    margin: 0;
    color: var(--muted);
  }
  .pdf-reader-status.none {
    color: var(--bad);
  }
  @media (max-width: 599px) {
    table.tools,
    table.tools tbody,
    table.tools tr,
    table.tools td {
      display: block;
    }
    table.tools thead,
    table.tools colgroup {
      display: none;
    }
    table.tools tr {
      padding: var(--sp-2) 0;
      border-bottom: var(--border);
    }
    table.tools td {
      padding: var(--sp-1) 0;
      border: 0;
    }
  }
`;

/**
 * Settings → Privacy & data → Local tools (desktop-security-hardening D6, 9.1): the programs the app
 * runs on this computer, each with a text status, its vetted path (truncated, full path in a
 * tooltip), where it came from and its version. Rescan looks again after installing a tool.
 */
@customElement('hud-settings-local-tools')
export class HudSettingsLocalTools extends LitElement {
  @property({ type: Boolean }) active = false;

  @state() private rows: ToolRow[] = [];
  @state() private loading = false;
  @state() private loadError = '';
  @state() private pdf: PdfTextStatus | null = null;
  @state() private pdfSaving = false;
  @state() private pdfError = '';
  private ctrl: AbortController | null = null;
  private pdfCtrl: AbortController | null = null;
  /** A tutorial's sandbox is on: the server refuses this setting, so it is locked. */
  @state() private sandbox = inSandbox();
  private offSandbox: (() => void) | null = null;

  override createRenderRoot() {
    return this;
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('active') && this.active) {
      void this.load();
      void this.loadPdf();
    }
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.sandbox = inSandbox();
    this.offSandbox = onSandboxChange((on) => (this.sandbox = on));
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offSandbox?.();
    this.offSandbox = null;
    this.ctrl?.abort();
    this.pdfCtrl?.abort();
  }

  /** The PDF text reader's status (desktop-core-portable D6). */
  private async loadPdf(): Promise<void> {
    this.pdfCtrl?.abort();
    const ctrl = new AbortController();
    this.pdfCtrl = ctrl;
    this.pdfError = '';
    try {
      const r = await api.tools.pdfText({ signal: ctrl.signal });
      if (this.pdfCtrl === ctrl) this.pdf = r;
    } catch (e) {
      if (isAbort(e) || this.pdfCtrl !== ctrl) return;
      this.pdfError = e instanceof Error ? e.message : String(e);
    }
  }

  private async savePdf(backend: PdfBackend): Promise<void> {
    if (!this.pdf || this.sandbox || backend === this.pdf.setting) return;
    this.pdfCtrl?.abort();
    const ctrl = new AbortController();
    this.pdfCtrl = ctrl;
    this.pdfSaving = true;
    this.pdfError = '';
    try {
      const r = await api.tools.savePdfText(backend, { signal: ctrl.signal });
      if (this.pdfCtrl !== ctrl) return;
      this.pdf = r;
      announce(`Saved. ${pdfReaderSummary(r)}`);
    } catch (e) {
      if (isAbort(e) || this.pdfCtrl !== ctrl) return;
      this.pdfError = `Couldn't save the PDF text reader. ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      if (this.pdfCtrl === ctrl) this.pdfSaving = false;
      // A refused choice is not kept in the dropdown: the saved one is shown again.
      this.requestUpdate();
    }
  }

  private renderPdfReader() {
    const p = this.pdf;
    if (!p && !this.pdfError) return html`<div class="pdf-reader" data-testid="pdf-reader"><hud-state kind="loading" heading="Checking the PDF text reader…"></hud-state></div>`;
    const summary = p ? pdfReaderSummary(p) : '';
    return html`<div class="pdf-reader" data-testid="pdf-reader">
      ${p
        ? html`<sl-select
            label="PDF text reader"
            hoist
            size="small"
            data-testid="pdf-reader-select"
            .value=${live(p.setting)}
            ?disabled=${this.pdfSaving || this.sandbox}
            help-text=${this.sandbox ? 'Locked during a tutorial.' : ''}
            @sl-change=${(e: Event) => void this.savePdf((e.target as HTMLSelectElement).value as PdfBackend)}
          >
            ${pdfBackendOptions.map((o) => html`<sl-option value=${o.value}>${o.label}</sl-option>`)}
          </sl-select>`
        : nothing}
      <p class="pdf-reader-status ${p && !p.active ? 'none' : ''}" data-testid="pdf-reader-status" role="status">
        ${this.pdfSaving ? html`<sl-spinner aria-hidden="true"></sl-spinner>Saving…` : this.pdfError || summary}
      </p>
      <hud-info-tip
        label="About the PDF text reader"
        text="The ATS check and resume import read your PDF's text with this. Automatic uses pdftotext when it is installed, else Pdfium. Set RESUME_PDF_BACKEND to override it for one run."
      ></hud-info-tip>
    </div>`;
  }

  private async load(): Promise<void> {
    this.ctrl?.abort();
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    this.loading = true;
    this.loadError = '';
    try {
      const r = await api.tools.status({ signal: ctrl.signal });
      if (this.ctrl !== ctrl) return;
      this.rows = r.tools;
    } catch (e) {
      if (isAbort(e) || this.ctrl !== ctrl) return;
      this.loadError = e instanceof Error ? e.message : String(e);
    } finally {
      if (this.ctrl === ctrl) this.loading = false;
    }
  }

  private readonly rescan = async (signal: AbortSignal) => {
    const r = await api.tools.rescan({ signal });
    this.rows = r.tools;
    this.loadError = '';
    void this.loadPdf();
    const found = r.tools.filter((t) => t.status === 'found').length;
    announce(`Rescanned. ${found} of ${r.tools.length} tools found.`);
    return r;
  };

  private renderRow(t: ToolRow) {
    const status = toolStatusText(t);
    const meta = t.status === 'found' ? [toolSourceText(t.source), t.version].filter(Boolean).join(' · ') : (t.detail ?? '');
    return html`<tr data-testid="tool-row">
      <th scope="row">${t.label}</th>
      <td>
        <span class="tool-status ${t.status}" data-testid="tool-status"><sl-icon name=${toolStatusIcon(t)} aria-hidden="true"></sl-icon>${status}</span>
      </td>
      <td>
        ${t.path
          ? html`<sl-tooltip content=${t.path} hoist><code class="tool-path" data-testid="tool-path" tabindex="0">${t.path}</code></sl-tooltip>`
          : html`<span class="tool-meta">None</span>`}
        ${meta ? html`<div class="tool-meta">${meta}</div>` : nothing}
      </td>
    </tr>`;
  }

  override render() {
    let body;
    if (this.loading && !this.rows.length) body = html`<hud-state kind="loading" data-testid="tools-loading" heading="Looking for local tools…"></hud-state>`;
    else if (this.loadError && !this.rows.length)
      body = html`<hud-error data-testid="tools-error" heading="Couldn't check local tools" message=${this.loadError} @hud-retry=${() => void this.load()}></hud-error>`;
    else
      body = html`<div class="tools-wrap">
        <table class="tools" data-testid="tools-list" aria-labelledby="h-tools">
          <colgroup><col class="c-tool" /><col class="c-status" /><col /></colgroup>
          <thead>
            <tr><th scope="col">Tool</th><th scope="col">Status</th><th scope="col">Path</th></tr>
          </thead>
          <tbody>
            ${this.rows.map((t) => this.renderRow(t))}
          </tbody>
        </table>
      </div>`;
    return html`<section class="panel" aria-labelledby="h-tools" data-testid="local-tools">
      <h2 id="h-tools">Local tools</h2>
      <p class="hint" data-testid="tools-hint">
        Programs the app runs on this computer.<hud-info-tip
          label="About local tools"
          text="The app runs these programs only from the paths shown. It skips any copy in a folder other users can write to, or owned by another user. Set RESUME_TECTONIC, RESUME_PDFTOTEXT or RESUME_CLAUDE_BIN to choose a path yourself. After installing a tool, press Rescan."
        ></hud-info-tip>
      </p>
      ${body} ${this.renderPdfReader()}
      <div class="actions">
        <hud-busy-button
          data-testid="tools-rescan"
          icon="arrow-clockwise"
          label="Rescan"
          busy-label="Rescanning…"
          ?disabled=${this.loading}
          .action=${this.rescan}
        ></hud-busy-button>
      </div>
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-settings-local-tools': HudSettingsLocalTools;
  }
}
