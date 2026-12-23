import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { api, isAbort, type Application, type ApplyAttempt, type DetailsDoc } from '../../api';
import { controlStyles, panelStyles } from '../../components/styles';
import { announce } from '../../lib/announce';
import { toasts } from '../../lib/toast';
import { sandbox } from '../../tutorials/sandbox';
import { attemptStateText, shortDate } from './apply-model';
import '../../components/hud-chip';
import '../../components/hud-drawer';
import '../../components/hud-error';
import '../../components/hud-state';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '../../components/hud-info-tip';

const ATS_LABEL: Readonly<Record<string, string>> = { greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', workable: 'Workable' };
const LONG = 160;
/** Links from the server are used only when they point where they should (this app's own routes). */
const SHOT = /^\/api\/apply\/attempts\/ap-[0-9]{13}-[0-9a-f]{6}\/screenshot$/;
const DOWNLOAD = /^\/download\/[a-z0-9-]+$/;
const DOC_PDF = /^\/pdf\/doc\/[a-z0-9-]+$/;

/**
 * Resumes → Apply → Copy application details (add-auto-apply, design D24): a copy-ready panel for
 * any site. Every true value with its own Copy button, "Copy all", the resume and an approved cover
 * letter to download; drafts are never copyable. Below: this mission's auto-apply history with the
 * confirmation screenshots. Nothing is sent anywhere: Copy writes to this computer's clipboard.
 *
 * Fires `hud-apply-details-close` when it closes, so the stage can return focus to the Apply trigger.
 */
@customElement('hud-apply-details')
export class HudApplyDetails extends LitElement {
  static override styles = [
    controlStyles,
    panelStyles,
    css`
      :host {
        display: contents;
      }
      .wrap {
        display: grid;
        gap: var(--sp-3);
      }
      p {
        margin: 0;
      }
      .note,
      .hint {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      ul.rows {
        display: grid;
        gap: var(--sp-2);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      li.row {
        display: grid;
        grid-template-columns: minmax(0, 2fr) minmax(0, 3fr) auto;
        align-items: start;
        gap: var(--sp-1) var(--sp-2);
        padding-block: var(--sp-2);
        border-top: var(--border);
      }
      li.row:first-child {
        border-top: 0;
        padding-top: 0;
      }
      .label {
        font-size: var(--fs-sm);
        color: var(--muted);
        overflow-wrap: anywhere;
      }
      .value {
        min-width: 0;
        font-size: var(--fs-sm);
        overflow-wrap: anywhere;
      }
      /* no-hidden-text D2: the value wraps in full (a title never shows on touch or keyboard). */
      .value .one {
        display: block;
        white-space: normal;
      }
      .row .more,
      .row .row-note {
        grid-column: 1 / -1;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .letter {
        margin: 0;
        padding: var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        font: var(--fs-sm) / var(--lh) var(--font);
        max-height: 16rem;
        overflow: auto;
      }
      .actions,
      .foot {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .foot {
        flex: 1 1 100%;
        justify-content: flex-end;
      }
      section.panel h3 {
        margin: 0 0 var(--sp-2);
        font-size: var(--fs-md);
      }
      ul.history {
        display: grid;
        gap: var(--sp-3);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      ul.history li {
        display: grid;
        gap: var(--sp-1);
      }
      ul.history .head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        font-size: var(--fs-sm);
      }
      ul.history img {
        max-width: 100%;
        max-height: 160px;
        object-fit: contain;
        justify-self: start;
        border: var(--border);
        border-radius: var(--radius);
      }
      .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
      }
      @media (max-width: 599px) {
        li.row {
          grid-template-columns: minmax(0, 1fr);
        }
      }
    `,
  ];

  @property({ type: Boolean, reflect: true }) open = false;
  @state() private app: Pick<Application, 'id' | 'job'> | null = null;
  @state() private doc: DetailsDoc | null = null;
  @state() private loading = false;
  @state() private error = '';
  @state() private attempts: ApplyAttempt[] | null = null;
  @state() private historyError = '';
  @state() private copied = '';
  private copiedTimer: ReturnType<typeof setTimeout> | null = null;
  private ctrl: AbortController | null = null;

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.ctrl?.abort();
    if (this.copiedTimer) clearTimeout(this.copiedTimer);
  }

  show(app: Pick<Application, 'id' | 'job'>): void {
    this.app = app;
    this.open = true;
    this.doc = null;
    this.attempts = null;
    void this.load();
  }

  /** Close without a trace (the tutorial ended). */
  dismiss(): void {
    this.ctrl?.abort();
    this.open = false;
    this.app = null;
    this.doc = null;
  }

  private close(): void {
    this.open = false;
    this.dispatchEvent(new CustomEvent('hud-apply-details-close', { bubbles: true, composed: true }));
  }

  private async load(): Promise<void> {
    const app = this.app;
    if (!app) return;
    this.ctrl?.abort();
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    this.loading = true;
    this.error = '';
    try {
      const doc = await api.apply.details(app.id, { signal: ctrl.signal });
      if (this.app !== app) return;
      this.doc = doc;
      announce(`Application details for ${doc.job}: ${doc.rows.filter((r) => r.copyable).length} ready to copy.`);
    } catch (e) {
      if (isAbort(e) || this.app !== app) return;
      this.error = e instanceof Error ? e.message : String(e);
    } finally {
      if (this.ctrl === ctrl) this.loading = false;
    }
    await this.loadHistory(app, ctrl.signal);
  }

  private async loadHistory(app = this.app, signal?: AbortSignal): Promise<void> {
    if (!app) return;
    this.historyError = '';
    this.attempts = null;
    try {
      const { attempts } = await api.apply.attempts(app.id, signal ? { signal } : {});
      if (this.app === app) this.attempts = attempts;
    } catch (e) {
      if (isAbort(e) || this.app !== app) return;
      this.historyError = e instanceof Error ? e.message : String(e);
    }
  }

  private async copy(label: string, text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.copied = label;
      if (this.copiedTimer) clearTimeout(this.copiedTimer);
      this.copiedTimer = setTimeout(() => (this.copied = ''), 2000);
      announce(`Copied ${label}`);
    } catch {
      toasts.show({ message: "Couldn't copy. Select the text and copy it yourself.", variant: 'error', key: 'apply-copy' });
    }
  }

  private allText(d: DetailsDoc): string {
    return d.rows
      .filter((r) => r.copyable && r.value)
      .map((r) => `${r.label}: ${r.value}`)
      .join('\n');
  }

  private renderRow(r: DetailsDoc['rows'][number]) {
    const long = r.value.length > LONG;
    const done = this.copied === r.label;
    return html`<li class="row" data-testid="apply-detail" data-key=${r.key}>
      <span class="label">${r.label}</span>
      <span class="value">
        ${r.copyable
          ? long
            ? html`<span class="one">${r.value.slice(0, LONG)}…</span>`
            : html`<span class="one">${r.value}</span>`
          : html`<span class="note">${r.note ?? 'Not available to copy.'}</span>`}
      </span>
      ${r.copyable
        ? html`<button type="button" class="btn sm ghost" data-testid="apply-copy" aria-label="${done ? 'Copied' : 'Copy'} ${r.label}" title="Copy ${r.label}" @click=${() => void this.copy(r.label, r.value)}>
            <sl-icon name=${done ? 'check2' : 'clipboard'} aria-hidden="true"></sl-icon>${done ? 'Copied' : 'Copy'}
          </button>`
        : html`<span></span>`}
      ${long && r.copyable ? html`<details class="disclosure more"><summary>Show all</summary><p>${r.value}</p></details>` : nothing}
    </li>`;
  }

  private renderHistory() {
    if (this.historyError)
      return html`<hud-error data-testid="apply-history-error" heading="Couldn't load the auto-apply history" message=${this.historyError} @hud-retry=${() => void this.loadHistory()}></hud-error>`;
    const list = this.attempts;
    if (!list) return html`<p class="note" role="status"><span class="spin" aria-hidden="true"></span> Loading the auto-apply history…</p>`;
    if (!list.length) return html`<p class="note" data-testid="apply-history-empty">No auto-apply for this mission yet.</p>`;
    return html`<ul class="history" data-testid="apply-history">
      ${list.map((a) => {
        const label = ATS_LABEL[a.ats] ?? a.ats;
        const tone = a.state === 'submitted' ? 'ok' : a.state === 'failed' ? 'bad' : 'neutral';
        return html`<li data-testid="apply-attempt" data-attempt-id=${a.attempt_id}>
          <span class="head">
            <hud-chip tone=${tone}>${attemptStateText(a.state, a.submitted_by, a.error_code)}</hud-chip>
            <span>${shortDate(a.submitted_ms ?? a.started_ms)} · ${label} · ${a.field_summary.total} fields</span>
          </span>
          ${a.screenshot_url && SHOT.test(a.screenshot_url)
            ? html`<img src=${a.screenshot_url} alt="Confirmation page from ${label}" loading="lazy" />
                <a href=${a.screenshot_url} target="_blank" rel="noopener">Open full size<span class="sr"> (opens in a new tab)</span></a>`
            : nothing}
        </li>`;
      })}
    </ul>`;
  }

  private renderBody() {
    if (this.error) return html`<hud-error data-testid="apply-details-error" heading="Couldn't load the details" message=${this.error} @hud-retry=${() => void this.load()}></hud-error>`;
    const d = this.doc;
    if (!d || this.loading) return html`<hud-state kind="loading" heading="Loading the application details…"></hud-state>`;
    const cover = d.cover_letter;
    return html`<div class="wrap">
      <p class="hint">
        Copy what a form asks for.<hud-info-tip
          in-modal
          label="About these details"
          text="Copy what a form asks for. Only true, approved values are listed; nothing is sent from here."
        ></hud-info-tip>
      </p>
      <section class="panel" aria-labelledby="apply-d-you">
        <h3 id="apply-d-you">Your details</h3>
        <ul class="rows">
          ${d.rows.filter((r) => r.key !== 'answer' && r.key !== 'cover_letter_text').map((r) => this.renderRow(r))}
        </ul>
        ${d.rows.some((r) => r.key !== 'answer' && r.key !== 'cover_letter_text') ? nothing : html`<hud-state compact kind="empty" heading="No details to copy yet" message="Add your contact details in Settings → Profile."></hud-state>`}
      </section>
      <section class="panel" aria-labelledby="apply-d-docs">
        <h3 id="apply-d-docs">Documents</h3>
        <div class="actions">
          <span class="note">Resume: ${d.resume.file}</span>
          ${sandbox.active.get() || !DOWNLOAD.test(d.resume.download_url) ? nothing : html`<a class="btn sm" data-testid="apply-details-resume" href=${d.resume.download_url} download=${d.resume.file}><sl-icon name="download" aria-hidden="true"></sl-icon>Download resume</a>`}
        </div>
        ${cover.status === 'approved' && cover.text
          ? html`<div class="actions">
                <span class="note">Approved cover letter</span>
                <button type="button" class="btn sm ghost" data-testid="apply-copy" aria-label="Copy Cover letter" @click=${() => void this.copy('Cover letter', cover.text ?? '')}>
                  <sl-icon name=${this.copied === 'Cover letter' ? 'check2' : 'clipboard'} aria-hidden="true"></sl-icon>${this.copied === 'Cover letter' ? 'Copied' : 'Copy'}
                </button>
                ${cover.pdf_url && DOC_PDF.test(cover.pdf_url) && !sandbox.active.get() ? html`<a class="btn sm" href=${cover.pdf_url} target="_blank" rel="noopener">Cover letter PDF<span class="sr"> (opens in a new tab)</span></a>` : nothing}
              </div>
              <pre class="letter" tabindex="0" aria-label="Approved cover letter">${cover.text}</pre>`
          : cover.status === 'draft' || d.rows.some((r) => r.key === 'cover_letter_text' && !r.copyable)
            ? html`<p class="note"><b>Cover letter:</b> ${d.rows.find((r) => r.key === 'cover_letter_text' && !r.copyable)?.note ?? 'Draft: approve it in Generate first.'}</p>`
            : html`<p class="note">No cover letter for this mission. Generate one in Resumes → Generate.</p>`}
      </section>
      ${d.rows.some((r) => r.key === 'answer')
        ? html`<section class="panel" aria-labelledby="apply-d-answers">
            <h3 id="apply-d-answers">Approved answers</h3>
            <ul class="rows">
              ${d.rows.filter((r) => r.key === 'answer').map((r) => this.renderRow(r))}
            </ul>
          </section>`
        : nothing}
      <section class="panel" aria-labelledby="apply-d-history">
        <h3 id="apply-d-history">Auto-apply history</h3>
        ${this.renderHistory()}
      </section>
    </div>`;
  }

  override render() {
    const d = this.doc;
    const label = `Application details: ${this.app?.job ?? ''}`;
    return html`<hud-drawer data-testid="apply-details-panel" label=${label} .open=${this.open} ?modeless=${sandbox.active.get()} .anchor=${'apply-details'} @hud-drawer-close=${() => this.close()}>
      ${this.open ? this.renderBody() : nothing}
      ${this.open && d && !this.error
        ? html`<div slot="footer" class="foot">
            ${d.listing_url && /^https?:\/\//i.test(d.listing_url)
              ? html`<a class="btn ghost info" href=${d.listing_url} target="_blank" rel="noopener noreferrer">Open listing<span class="sr"> (opens in a new tab)</span></a>`
              : nothing}
            <button type="button" class="btn primary" data-testid="apply-copy-all" ?disabled=${!d.rows.some((r) => r.copyable && r.value)} @click=${() => void this.copy('all details', this.allText(d))}>
              <sl-icon name="clipboard-check" aria-hidden="true"></sl-icon>Copy all
            </button>
          </div>`
        : nothing}
    </hud-drawer>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-apply-details': HudApplyDetails;
  }
}
