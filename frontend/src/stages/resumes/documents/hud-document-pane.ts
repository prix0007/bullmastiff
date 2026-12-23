import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { api, type LibraryDoc, type LibraryItem } from '../../../api';
import { controlStyles } from '../../../components/styles';
import { canCopyRich, copyRich, draftFor } from '../../../lib/clipboard';
import { announce } from '../../../lib/announce';
import { saveFile } from '../../../lib/save-file';
import { toasts } from '../../../lib/toast';
import { tutorialSignal } from '../../../tutorials/signals';
import type { HudCopyButton } from '../../../components/hud-copy-button';
import { badgeVariant, bannerText, metaLine, relativeTime, sourceName, txtFilename } from './documents-model';
import '../../../components/hud-copy-button';
import '../../../components/hud-busy-button';
import '../../../components/hud-chip';
import '../../../components/hud-state';
import '@shoelace-style/shoelace/dist/components/badge/badge.js';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

const hashLink = (u: string | null): string | null => (u && /^#\/[\w\-/%.]+$/.test(u) ? u : null);
const pathLink = (u: string | null): string | null => (u && /^\/(?!\/)[\w\-/%.]+$/.test(u) ? u : null);

export type PanePhase = 'idle' | 'loading' | 'error' | 'gone' | 'ready';

/**
 * The reading pane of Resumes → Documents (add-documents-library, design D9): the full text with
 * its status, a DRAFT banner and watermark until approved, and the actions. It only reads, copies
 * and links: approval, sending and editing stay in the source stage.
 *
 * Beside the list at 960 px and wider; inside a `hud-drawer` below that (`in-modal`: no sl-tooltip).
 * Events: `hud-pane-refresh` (Refresh the list), `hud-pane-retry` (load the item again).
 */
@customElement('hud-document-pane')
export class HudDocumentPane extends LitElement {
  static override styles = [
    controlStyles,
    css`
      :host {
        display: block;
        min-width: 0;
      }
      .head {
        display: grid;
        gap: var(--sp-2);
        margin-bottom: var(--sp-3);
      }
      .tags {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      h2 {
        margin: 0;
        font-size: var(--fs-lg);
        font-weight: var(--fw-strong);
        line-height: var(--lh-tight);
        overflow-wrap: anywhere;
      }
      h2:focus {
        outline: none;
      }
      h2:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .meta {
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
        overflow-wrap: anywhere;
      }
      .subject {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin: 0 0 var(--sp-3);
        overflow-wrap: anywhere;
      }
      .subject .k {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .banner {
        margin: 0 0 var(--sp-3);
        padding: var(--sp-2) var(--sp-3);
        border: 1px solid rgb(var(--warn-rgb) / 0.5);
        border-radius: var(--radius);
        background: rgb(var(--warn-rgb) / 0.08);
        color: var(--text);
        font-size: var(--fs-sm);
      }
      .banner.info {
        border-color: var(--line);
        background: transparent;
        color: var(--muted);
      }
      .doc-text {
        position: relative;
        margin: 0;
        padding: var(--sp-4);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
        color: var(--text);
        font: var(--fs-md) / var(--lh) var(--font);
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        overflow: hidden;
      }
      .doc-text.draft {
        border-style: dashed;
        border-color: rgb(var(--warn-rgb) / 0.6);
      }
      /* A visible DRAFT tag above a draft's text (the watermark alone is faint on a long text). */
      .draft-tag {
        display: inline-block;
        margin-bottom: var(--sp-1);
        padding: 0 var(--sp-2);
        border: 1px solid var(--warn);
        border-radius: var(--radius);
        color: var(--warn);
        font-size: var(--fs-xs);
        font-weight: var(--fw-strong);
        letter-spacing: var(--track-caps);
      }
      .doc-text:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      /* The DRAFT watermark: decoration only. The alt text "" keeps screen readers off it (the
         banner says it), and it is never part of the copied text (copied from data, D6). */
      .doc-text.draft::before {
        content: 'DRAFT' / '';
        position: absolute;
        inset: 0;
        display: grid;
        place-items: center;
        color: var(--muted);
        opacity: 0.2;
        font-size: var(--fs-3xl);
        font-weight: var(--fw-strong);
        letter-spacing: var(--track-caps);
        transform: rotate(-24deg);
        pointer-events: none;
        user-select: none;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-bottom: var(--sp-3);
      }
      .help {
        margin: calc(-1 * var(--sp-1)) 0 var(--sp-3);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      /* no-hidden-text D3: a URL in an unanswered question breaks inside the pane. */
      .answers {
        margin: var(--sp-3) 0 0;
        padding-left: var(--sp-4);
        color: var(--muted);
        font-size: var(--fs-sm);
        overflow-wrap: anywhere;
      }
    `,
  ];

  /** The list row (shown at once) and the loaded detail. */
  @property({ attribute: false }) item: LibraryItem | null = null;
  @property({ attribute: false }) doc: LibraryDoc | null = null;
  @property() phase: PanePhase = 'idle';
  @property() error = '';
  /** Inside a drawer: no sl-tooltip (ui-components D6). */
  @property({ type: Boolean, attribute: 'in-modal' }) inModal = false;

  /** Copy the open item, exactly as its Copy button does (the `c` shortcut). Focus is not moved. */
  async copy(): Promise<boolean> {
    await this.updateComplete;
    const b = this.renderRoot.querySelector<HudCopyButton>('[data-testid="doc-copy"]');
    return b ? b.copy() : false;
  }

  /** Focus the title (opened from a row), without scrolling the page. */
  async focusTitle(): Promise<void> {
    await this.updateComplete;
    const h = this.renderRoot.querySelector<HTMLElement>('h2');
    h?.scrollIntoView?.({ block: 'nearest' });
    h?.focus({ preventScroll: true });
  }

  private readonly pdfAction = async (signal: AbortSignal) => {
    const d = this.doc;
    if (!d) return null;
    const file = await api.documents.pdf(d.id, { signal });
    saveFile(file.blob, file.filename);
    return file.filename;
  };

  private saveTxt(d: LibraryDoc): void {
    const name = txtFilename(d.title);
    saveFile(new Blob([d.text], { type: 'text/plain;charset=utf-8' }), name);
    announce(`Saved ${name}`);
  }

  private async copyRich(d: LibraryDoc): Promise<void> {
    const ok = await copyRich(d.text);
    const message = ok ? `Copied as rich text: ${d.title}` : "Couldn't copy as rich text. Use Copy instead.";
    toasts.show({ message, variant: ok ? 'ok' : 'error', key: 'copy' });
    announce(message);
  }

  private renderHead(it: LibraryItem) {
    const t = relativeTime(it.updated_ms);
    const meta = [metaLine(it), it.counterpart].filter(Boolean).join(' · ');
    return html`<header class="head">
      <div class="tags">
        <hud-chip>${it.kind_label}</hud-chip>
        <sl-badge variant=${badgeVariant(it.status)} pill>${it.status_label}</sl-badge>
      </div>
      <h2 tabindex="-1" id="doc-title">${it.title}</h2>
      <p class="meta">${meta} · Updated <time datetime=${it.updated_at} title=${t.title}>${t.text}</time></p>
    </header>`;
  }

  private renderBody(raw: LibraryDoc) {
    // Links from the server reach an href only as in-app routes (#/…) or same-origin paths (/…).
    const d: LibraryDoc = { ...raw, source_link: hashLink(raw.source_link), approve_link: hashLink(raw.approve_link), pdf_url: pathLink(raw.pdf_url) };
    const banner = bannerText(d);
    const src = sourceName(d.kind);
    const draft = draftFor(d);
    // Copy and the other actions come right after the title (Tab from the title reaches Copy), then
    // the banner, the email subject and the text.
    return html`
      <div class="actions" role="group" aria-label="Document actions">
        <hud-copy-button
          data-testid="doc-copy"
          data-tutorial="documents-copy"
          keyshortcuts="c"
          variant="primary"
          tooltip="Copy the text (C)"
          @hud-copied=${(e: CustomEvent<{ ok: boolean }>) => {
            if (e.detail.ok) tutorialSignal('documents:copied');
          }}
          select-target="#doc-text"
          item-title=${d.title}
          .text=${d.text}
          draft=${draft}
          ?in-modal=${this.inModal}
        ></hud-copy-button>
        ${canCopyRich()
          ? html`<button type="button" class="btn" data-testid="doc-copy-rich" aria-label="Copy ${d.title} as rich text" title="Paragraphs and bullet lists, for an email or a document" @click=${() => void this.copyRich(d)}>
              <sl-icon name="file-richtext" aria-hidden="true"></sl-icon>Copy as rich text
            </button>`
          : nothing}
        ${d.source_link
          ? html`<a class="btn" data-testid="doc-open-source" href=${d.source_link}><sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>Open in ${src}</a>`
          : nothing}
        ${d.approve_link
          ? html`<a class="btn" data-testid="doc-approve" data-tutorial="documents-approve" href=${d.approve_link} aria-describedby="doc-approve-help"><sl-icon name="patch-check" aria-hidden="true"></sl-icon>Review and approve</a>`
          : nothing}
        ${d.has_pdf && d.pdf_url
          ? d.kind === 'recommendation_letter'
            ? html`<a class="btn" data-testid="doc-pdf" href=${d.pdf_url} target="_blank" rel="noopener"><sl-icon name="file-earmark-pdf" aria-hidden="true"></sl-icon>Open PDF</a>`
            : html`<hud-busy-button data-testid="doc-pdf" icon="file-earmark-pdf" label="Download PDF" busy-label="Rendering the PDF…" cancellable .action=${this.pdfAction}></hud-busy-button>`
          : nothing}
        <button type="button" class="btn" data-testid="doc-save-txt" aria-label="Save ${d.title} as a .txt file" @click=${() => this.saveTxt(d)}>
          <sl-icon name="file-earmark-text" aria-hidden="true"></sl-icon>Save as .txt
        </button>
      </div>
      ${d.approve_link ? html`<p class="help" id="doc-approve-help">Approval happens in ${src}, where you confirm you read this exact text.</p>` : nothing}
      ${d.source_link || d.mission_id ? nothing : html`<p class="help" data-testid="doc-outside">Made outside a mission: it can only be read and copied here.</p>`}
      ${banner ? html`<p class="banner ${d.needs_approval ? '' : 'info'}" data-testid="doc-banner" id="doc-banner">${banner}</p>` : nothing}
      ${d.kind === 'outreach_email'
        ? html`<p class="subject"><span class="k">Subject</span><span>${d.subject || '(no subject)'}</span>
            <hud-copy-button data-testid="doc-copy-subject" size="sm" label="Copy subject" tooltip="Copy the subject line" item-title=${d.title} .text=${d.subject ?? ''} draft=${draft} ?in-modal=${this.inModal}></hud-copy-button>
          </p>`
        : nothing}
      ${d.needs_approval ? html`<span class="draft-tag" aria-hidden="true">DRAFT</span>` : nothing}
      <pre class="doc-text ${d.needs_approval ? 'draft' : ''}" data-testid="doc-text" id="doc-text" role="region" tabindex="0" aria-label="${d.kind_label} text">${d.text}</pre>
      ${d.items.some((i) => !i.answered)
        ? html`<ul class="answers" aria-label="Unanswered questions">${d.items.filter((i) => !i.answered).map((i) => html`<li>${i.question}${i.note ? html` (${i.note})` : nothing}</li>`)}</ul>`
        : nothing}
    `;
  }

  override render() {
    const it = this.doc ?? this.item;
    if (this.phase === 'loading' && !it) return html`<hud-state kind="loading" compact heading="Loading the text…"></hud-state>`;
    if (this.phase === 'idle' || !it) {
      return html`<hud-state compact message="Choose a document to read it here. Copy, open it in its source, or save it as .txt."></hud-state>`;
    }
    if (this.phase === 'gone') {
      return html`${this.renderHead(it)}<hud-state kind="error" no-retry heading="This document no longer exists" message="It was deleted in its source.">
          <button slot="action" type="button" class="btn" data-testid="doc-refresh" @click=${() => this.dispatchEvent(new CustomEvent('hud-pane-refresh', { bubbles: true, composed: true }))}>
            <sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Refresh the list
          </button>
        </hud-state>`;
    }
    if (this.phase === 'error') {
      return html`${this.renderHead(it)}<hud-state kind="error" heading="Couldn't load this document" message=${this.error} @hud-retry=${(e: Event) => {
          e.stopPropagation();
          this.dispatchEvent(new CustomEvent('hud-pane-retry', { bubbles: true, composed: true }));
        }}></hud-state>`;
    }
    return html`${this.renderHead(it)}${this.phase === 'loading' || !this.doc ? html`<hud-state kind="loading" compact heading="Loading the text…"></hud-state>` : this.renderBody(this.doc)}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-document-pane': HudDocumentPane;
  }
}
