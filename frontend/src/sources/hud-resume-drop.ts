import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { api, isAbort, type ApiError, type ImportDoc } from '../api';
import { announce } from '../lib/announce';
import { SignalController } from '../lib/signal-controller';
import { sandbox } from '../tutorials/sandbox';
import { adoptSourcesStyles, fileSize } from './styles';
import type { HudError } from '../components/hud-error';
import '../components/hud-error';
import '../components/hud-chip';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

export const MAX_BYTES = 10 * 1024 * 1024;
const EXTENSIONS = ['pdf', 'docx', 'txt', 'md'] as const;
const ACCEPT = '.pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown';

export const DROP_MESSAGES = {
  one: 'Drop one file at a time.',
  type: 'Use a PDF, DOCX, TXT or MD file.',
  empty: 'This file is empty.',
  size: 'This file is larger than 10 MB.',
  tutorial: 'In a tutorial, use the demo resume. Your files are not read or sent.',
} as const;

/** The client checks before any request (D15): one file, a known extension, 1 byte to 10 MiB. */
export function precheck(files: ArrayLike<File>): string | null {
  if (files.length !== 1) return files.length ? DROP_MESSAGES.one : null;
  const f = files[0]!;
  const ext = f.name.toLowerCase().split('.').pop() ?? '';
  if (!f.name.includes('.') || !(EXTENSIONS as readonly string[]).includes(ext)) return DROP_MESSAGES.type;
  if (f.size <= 0) return DROP_MESSAGES.empty;
  if (f.size > MAX_BYTES) return DROP_MESSAGES.size;
  return null;
}

type Phase = 'idle' | 'uploading' | 'reading' | 'done' | 'error';

let seq = 0;

/**
 * The resume drop zone (D15), in wizard step 2 and the Settings import dialog.
 *
 * - Choose a file (a real button, the keyboard path) or drop one anywhere on the zone.
 * - States: idle → uploading (progress and Cancel) → reading (elapsed seconds, Cancel) → done (the
 *   file chip with Replace and Remove), or error (the server's message, Retry with the same File,
 *   and Choose another file). Polite announcements at each change, never per percent.
 * - The file is never read here (no FileReader, nothing logged): it is only sent, to this computer's
 *   server. In the tutorial sandbox, only the demo resume can be used; a real file is refused.
 *
 * Events (bubbling, composed): `hud-import-ready` { doc }, `hud-import-removed` { id },
 * `hud-upload-busy` { busy }.
 */
@customElement('hud-resume-drop')
export class HudResumeDrop extends LitElement {
  /** The import shown as done (the wizard restores it after a reload). */
  @property({ attribute: false }) importDoc: ImportDoc | null = null;
  @state() private phase: Phase = 'idle';
  @state() private pct = 0;
  @state() private loaded = 0;
  @state() private total = 0;
  @state() private elapsed = 0;
  @state() private check = '';
  @state() private error: ApiError | Error | null = null;
  @state() private dragging = false;
  @state() private removing = false;
  private file: File | null = null;
  private ctl: AbortController | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly tutorial = new SignalController(this, sandbox.active);
  private readonly uid = `rd${++seq}`;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    adoptSourcesStyles(this);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.cancel(false);
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('importDoc')) {
      if (this.importDoc && this.phase !== 'uploading' && this.phase !== 'reading') this.phase = 'done';
      if (!this.importDoc && this.phase === 'done') this.phase = 'idle';
    }
  }

  /** Whether an upload or a read is in flight. */
  get busy(): boolean {
    return this.phase === 'uploading' || this.phase === 'reading';
  }

  /** Abort the upload in flight (Esc in the import dialog, Back in the wizard). */
  cancel(focus = true): void {
    if (!this.busy) return;
    this.ctl?.abort();
    this.ctl = null;
    this.stopTimer();
    this.phase = this.importDoc ? 'done' : 'idle';
    this.setBusy(false);
    announce('Upload cancelled');
    if (focus) void this.updateComplete.then(() => this.focusChoose());
  }

  /** Focus the way to pick a file: Choose a file (idle), Choose another file (error) or the demo. */
  focusChoose(): void {
    this.querySelector<HTMLElement>('[data-testid="resume-choose"], [data-testid="resume-demo"], [data-testid="resume-other"]')?.focus();
  }

  private setBusy(busy: boolean): void {
    this.dispatchEvent(new CustomEvent('hud-upload-busy', { detail: { busy }, bubbles: true, composed: true }));
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private take(files: ArrayLike<File> | null | undefined): void {
    if (!files || this.busy) return;
    if (this.tutorial.value) {
      // Never read, never sent: only its presence is seen.
      if (files.length) this.check = DROP_MESSAGES.tutorial;
      return;
    }
    const problem = precheck(files);
    this.check = problem ?? '';
    if (problem) {
      void this.updateComplete.then(() => this.focusChoose());
      return;
    }
    void this.upload(files[0]!);
  }

  private async upload(file: File): Promise<void> {
    // Replace: the upload shown until now is deleted once the new one is in (d10-6).
    const previous = this.importDoc?.import.id ?? null;
    this.file = file;
    this.check = '';
    this.error = null;
    this.pct = 0;
    this.loaded = 0;
    this.total = file.size;
    this.elapsed = 0;
    this.phase = 'uploading';
    this.setBusy(true);
    announce('Uploading resume');
    const ctl = new AbortController();
    this.ctl = ctl;
    // Choose (or Retry) is gone now: focus moves to Cancel, which stays through reading.
    void this.updateComplete.then(() => this.querySelector<HTMLElement>('[data-testid="resume-cancel"]')?.focus());
    try {
      const doc = await api.sources.upload(file, {
        signal: ctl.signal,
        onProgress: (pct, loaded, total) => {
          if (this.ctl !== ctl) return;
          this.pct = pct;
          if (total) {
            this.loaded = loaded;
            this.total = total;
          }
        },
        onUploaded: () => {
          if (this.ctl !== ctl || this.phase !== 'uploading') return;
          this.pct = 100;
          this.phase = 'reading';
          announce('Reading your resume');
          const start = Date.now();
          this.timer = setInterval(() => (this.elapsed = Math.floor((Date.now() - start) / 1000)), 1000);
        },
      });
      if (this.ctl !== ctl) return;
      const hadFocus = this.contains(document.activeElement);
      this.importDoc = doc;
      this.phase = 'done';
      // Cancel is gone: focus the file chip's Remove, unless the host has moved on (a review view).
      if (hadFocus) void this.updateComplete.then(() => this.querySelector<HTMLElement>('[data-testid="resume-remove"]')?.focus());
      const n = doc.proposals.length;
      announce(n ? `Found ${n} ${n === 1 ? 'entry' : 'entries'} to review` : 'No entries found to review');
      this.dispatchEvent(new CustomEvent('hud-import-ready', { detail: { doc }, bubbles: true, composed: true }));
      if (previous && previous !== doc.import.id) void this.dropPrevious(previous);
    } catch (e) {
      if (this.ctl !== ctl || isAbort(e)) return;
      this.error = e instanceof Error ? e : new Error(String(e));
      this.phase = 'error';
      announce(this.error.message);
      void this.updateComplete.then(() => this.querySelector<HTMLElement>('[data-testid="resume-error"]')?.focus());
    } finally {
      if (this.ctl === ctl) {
        this.ctl = null;
        this.stopTimer();
        this.setBusy(false);
      }
    }
  }

  private async useDemo(): Promise<void> {
    // The sandbox answers the upload with the demo import (nothing is read or sent).
    await this.upload(new File(['demo'], 'demo-resume.pdf', { type: 'application/pdf' }));
  }

  /**
   * Delete the upload a Replace superseded, as Remove does (d10-6). The host already shows the new
   * one, so it is not told; a failure is quiet (the old file stays listed in Settings, where it can
   * be removed).
   */
  private async dropPrevious(id: string): Promise<void> {
    try {
      await api.sources.importDelete(id);
    } catch {
      // Listed under Stored resumes, with its own Remove.
    }
  }

  private retry(): void {
    if (this.file) void this.upload(this.file);
  }

  private async removeImport(): Promise<void> {
    const doc = this.importDoc;
    if (!doc || this.removing) return;
    this.removing = true;
    this.error = null;
    try {
      await api.sources.importDelete(doc.import.id);
      if (this.importDoc !== doc) return;
      this.importDoc = null;
      this.file = null;
      this.phase = 'idle';
      announce('Resume removed');
      this.dispatchEvent(new CustomEvent('hud-import-removed', { detail: { id: doc.import.id }, bubbles: true, composed: true }));
      void this.updateComplete.then(() => this.focusChoose());
    } catch (e) {
      if (isAbort(e)) return;
      this.error = e instanceof Error ? e : new Error(String(e));
      announce(`Not removed: ${this.error.message}`);
      // Remove stayed focusable while busy; after the failure, focus goes to Retry (d10-1).
      void this.updateComplete.then(() => this.querySelector<HudError>('[data-testid="resume-remove-error"]')?.focusRetry());
    } finally {
      this.removing = false;
    }
  }

  private pickNative(): void {
    if (this.removing) return;
    this.querySelector<HTMLInputElement>('[data-testid="resume-file"]')?.click();
  }

  private onDrop(e: DragEvent): void {
    e.preventDefault();
    this.dragging = false;
    this.take(e.dataTransfer?.files);
  }

  private onDrag(e: DragEvent, over: boolean): void {
    e.preventDefault();
    if (!this.busy) this.dragging = over;
  }

  private chooser() {
    if (this.tutorial.value) {
      return html`<button type="button" class="btn" data-testid="resume-demo" data-tutorial="resume-demo" @click=${() => void this.useDemo()}>
        <sl-icon name="person-badge" aria-hidden="true"></sl-icon>Use the demo resume
      </button>`;
    }
    return html`<button type="button" class="btn" data-testid="resume-choose" aria-describedby="${this.uid}-hint" @click=${() => this.pickNative()}>
      <sl-icon name="arrow-up" aria-hidden="true"></sl-icon>Choose a file
    </button>`;
  }

  private body() {
    switch (this.phase) {
      case 'uploading':
      case 'reading': {
        // One template for both phases: Cancel stays the same element, so focus stays on it.
        const reading = this.phase === 'reading';
        return html`<div class="rd-status">
          <progress data-testid="resume-progress" max="100" .value=${reading ? null : this.pct} aria-label=${reading ? 'Reading the file' : 'Upload progress'}></progress>
          <p class="rd-text">
            ${reading
              ? `Reading your resume on this computer…${this.elapsed >= 1 ? ` ${this.elapsed} s` : ''}`
              : `Uploading… ${this.pct}%${this.total ? ` (${this.loaded > 0 ? fileSize(this.loaded) : '0 KB'} of ${fileSize(this.total)})` : ''}`}
          </p>
          <button type="button" class="btn sm" data-testid="resume-cancel" @click=${() => this.cancel()}>Cancel</button>
        </div>`;
      }
      case 'done': {
        const m = this.importDoc?.import;
        if (!m) return nothing;
        return html`<div class="rd-file" data-testid="resume-chip">
          <sl-icon name="file-earmark-text" class="icon-md" aria-hidden="true"></sl-icon>
          <span class="rd-name" title=${m.file_name}>${m.file_name}</span>
          <hud-chip>${m.kind.toUpperCase()}</hud-chip>
          <span class="rd-meta">${fileSize(m.size)}</span>
          <span class="rd-actions">
            ${this.tutorial.value ? nothing : html`<button type="button" class="btn sm" data-testid="resume-replace" aria-disabled=${this.removing ? 'true' : 'false'} @click=${() => this.pickNative()}>Replace</button>`}
            <button type="button" class="btn sm ghost danger" data-testid="resume-remove" aria-busy=${this.removing ? 'true' : 'false'} aria-disabled=${this.removing ? 'true' : 'false'} aria-label="Remove ${m.file_name}" @click=${() => void this.removeImport()}>
              ${this.removing ? html`<span class="spin" aria-hidden="true"></span>Removing…` : html`<sl-icon name="trash3" aria-hidden="true"></sl-icon>Remove`}
            </button>
          </span>
        </div>
          ${this.error
            ? html`<hud-error variant="banner" no-dismiss data-testid="resume-remove-error" heading="Not removed" message=${this.error.message} @hud-retry=${() => void this.removeImport()}></hud-error>`
            : nothing}`;
      }
      case 'error':
        // Two ways out (d10-4): Retry in the banner, and another file.
        return html`<hud-error
            variant="banner"
            no-dismiss
            data-testid="resume-error"
            retry-testid="resume-retry"
            heading="The resume wasn't read"
            message=${this.error?.message ?? ''}
            @hud-retry=${() => this.retry()}
          ></hud-error>
          ${this.tutorial.value
            ? this.chooser()
            : html`<button type="button" class="btn sm" data-testid="resume-other" @click=${() => this.pickNative()}>Choose another file</button>`}`;
      default:
        return nothing;
    }
  }

  override render() {
    const idle = this.phase === 'idle';
    return html`<div class="rd" role="group" aria-labelledby="${this.uid}-label" aria-describedby="${this.uid}-hint" aria-busy=${this.busy ? 'true' : 'false'}>
      <h3 class="rd-label wiz-section-title" id="${this.uid}-label">Resume file</h3>
      <p class="rd-hint" id="${this.uid}-hint">PDF, DOCX, TXT or MD, up to 10 MB. It stays on this computer.</p>
      <input
        class="sr-only"
        type="file"
        tabindex="-1"
        aria-hidden="true"
        data-testid="resume-file"
        accept=${ACCEPT}
        @change=${(e: Event) => {
          const input = e.target as HTMLInputElement;
          this.take(input.files);
          input.value = '';
        }}
      />
      <div
        class="rd-zone ${this.dragging ? 'dragging' : ''} ${this.phase === 'done' ? 'has-file' : ''}"
        data-testid="resume-drop"
        data-tutorial="resume-drop"
        @dragenter=${(e: DragEvent) => this.onDrag(e, true)}
        @dragover=${(e: DragEvent) => this.onDrag(e, true)}
        @dragleave=${(e: DragEvent) => this.onDrag(e, false)}
        @drop=${(e: DragEvent) => this.onDrop(e)}
      >
        ${this.dragging
          ? html`<p class="rd-drop-text">Drop to upload</p>`
          : idle
            ? html`<sl-icon name="file-earmark-text" class="rd-icon" aria-hidden="true"></sl-icon>
                ${this.chooser()}
                <p class="rd-or">${this.tutorial.value ? 'Your own files are not used in a tutorial.' : 'or drop it here'}</p>`
            : nothing}
        ${this.body()}
      </div>
      ${this.check ? html`<div class="field-error" role="alert" data-testid="resume-check">${this.check}</div>` : nothing}
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-resume-drop': HudResumeDrop;
  }
}
