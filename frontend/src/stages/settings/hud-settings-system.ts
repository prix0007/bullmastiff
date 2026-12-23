import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { isAbort } from '../../api';
import { announce } from '../../lib/announce';
import { checkStatusIcon, checkStatusText, reportText, summaryText, systemApi, type SystemCheck, type SystemReport } from './system-model';
import '../../components/hud-busy-button';
import '../../components/hud-copy-button';
import '../../components/hud-error';
import '../../components/hud-info-tip';
import '../../components/hud-state';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

/** Light-DOM styles, adopted by the Privacy & data tab (the CSP refuses <style> tags). */
export const systemStyles = css`
  hud-settings-system {
    display: block;
  }
  hud-settings-system .system-folder {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
    margin: 0 0 var(--sp-3);
  }
  hud-settings-system .system-folder code {
    min-height: 24px;
    line-height: 24px;
    overflow-wrap: anywhere;
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  }
  hud-settings-system .system-summary {
    margin: 0 0 var(--sp-2);
    font-weight: var(--fw-strong);
  }
  hud-settings-system .system-checks {
    list-style: none;
    margin: 0;
    padding: 0;
    font-size: var(--fs-sm);
  }
  hud-settings-system .system-checks li {
    display: grid;
    grid-template-columns: 8rem minmax(0, 1fr);
    gap: var(--sp-1) var(--sp-3);
    padding: var(--sp-2) 0;
    border-bottom: var(--border);
    line-height: var(--lh);
  }
  hud-settings-system .check-status {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    min-height: 24px;
    white-space: nowrap;
  }
  hud-settings-system .check-status.warn {
    color: var(--warn, inherit);
  }
  hud-settings-system .check-status.fail {
    color: var(--bad);
  }
  hud-settings-system .check-label {
    font-weight: var(--fw-strong);
  }
  hud-settings-system .check-meta {
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  @media (max-width: 599px) {
    hud-settings-system .system-checks li {
      grid-template-columns: minmax(0, 1fr);
    }
  }
`;

/**
 * Settings → Privacy & data → System check (desktop-core-portable D7, 9.1): the `GET /api/system`
 * report as a list with a text status per row, the data folder with Copy path, Copy report, and a
 * deep check (a sample PDF build: busy button with elapsed time and Cancel). Light DOM, so the
 * Settings styles (.panel, .hint, .actions) apply.
 */
@customElement('hud-settings-system')
export class HudSettingsSystem extends LitElement {
  @property({ type: Boolean }) active = false;

  @state() private report: SystemReport | null = null;
  @state() private loading = false;
  @state() private loadError = '';
  private ctrl: AbortController | null = null;

  override createRenderRoot() {
    return this;
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('active') && this.active && !this.report) void this.load();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.ctrl?.abort();
  }

  private async load(): Promise<void> {
    this.ctrl?.abort();
    const ctrl = (this.ctrl = new AbortController());
    this.loading = true;
    this.loadError = '';
    try {
      const r = await systemApi.report(false, ctrl.signal);
      if (this.ctrl !== ctrl) return;
      this.report = r;
    } catch (e) {
      if (isAbort(e) || this.ctrl !== ctrl) return;
      this.loadError = e instanceof Error ? e.message : String(e);
    } finally {
      if (this.ctrl === ctrl) this.loading = false;
    }
  }

  private readonly recheck = async (signal: AbortSignal) => {
    const r = await systemApi.report(false, signal);
    this.report = r;
    this.loadError = '';
    announce(`Checked again. ${summaryText(r.summary)}.`);
    return r;
  };

  private readonly deepCheck = async (signal: AbortSignal) => {
    const r = await systemApi.report(true, signal);
    this.report = r;
    this.loadError = '';
    announce(`Deep check done. ${summaryText(r.summary)}.`);
    return r;
  };

  private renderCheck(c: SystemCheck) {
    return html`<li data-testid="system-check-row" data-check=${c.id}>
      <span class="check-status ${c.status}" data-testid="system-check-status"
        ><sl-icon name=${checkStatusIcon(c.status)} aria-hidden="true"></sl-icon>${checkStatusText(c.status)}</span
      >
      <div>
        <span class="check-label">${c.label}</span>: ${c.message}
        ${c.path ? html`<div class="check-meta"><code>${c.path}</code></div>` : nothing}
        ${c.hint ? html`<div class="check-meta">Fix: ${c.hint}</div>` : nothing}
      </div>
    </li>`;
  }

  private renderFolder() {
    const data = this.report?.checks.find((c) => c.id === 'data_dir');
    if (!data?.path) return nothing;
    return html`<p class="system-folder" data-testid="system-data-folder">
      <span>Data folder:</span><code>${data.path}</code
      ><hud-copy-button size="sm" variant="ghost" label="Copy path" tooltip="Copy the data folder's path" .text=${data.path}></hud-copy-button>
    </p>`;
  }

  override render() {
    const r = this.report;
    let body;
    if (this.loading && !r) body = html`<hud-state kind="loading" compact data-testid="system-loading" heading="Checking this install…"></hud-state>`;
    else if (this.loadError && !r)
      body = html`<hud-error data-testid="system-error" heading="Couldn't run the system check" message=${this.loadError} @hud-retry=${() => void this.load()}></hud-error>`;
    else if (r)
      body = html`${this.renderFolder()}
        <p class="system-summary" role="status" data-testid="system-summary">${summaryText(r.summary)}${r.deep ? ' (deep check)' : ''}</p>
        <ul class="system-checks" data-testid="system-checks" aria-label="System checks">
          ${r.checks.map((c) => this.renderCheck(c))}
        </ul>`;
    else body = nothing;
    return html`<section class="panel" aria-labelledby="h-system" data-testid="system-check">
      <h2 id="h-system">System check</h2>
      <p class="hint">
        Folders, tools and services this app uses.<hud-info-tip
          label="About the system check"
          text="The same report as the resume doctor command. It never shows email addresses, keys or tokens, and shows your home folder as ~. The deep check also builds a 1-page sample PDF, which can take a minute the first time."
        ></hud-info-tip>
      </p>
      ${body}
      <div class="actions">
        <hud-copy-button data-testid="system-copy" label="Copy report" tooltip="Copy the system check as text" .getText=${r ? () => reportText(r) : null}></hud-copy-button>
        <hud-busy-button data-testid="system-recheck" icon="arrow-clockwise" label="Check again" busy-label="Checking…" ?disabled=${this.loading} .action=${this.recheck}></hud-busy-button>
        <hud-busy-button
          data-testid="system-deep"
          icon="activity"
          label="Run deep check"
          busy-label="Building a sample…"
          cancellable
          ?disabled=${this.loading}
          .action=${this.deepCheck}
        ></hud-busy-button>
      </div>
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-settings-system': HudSettingsSystem;
  }
}
