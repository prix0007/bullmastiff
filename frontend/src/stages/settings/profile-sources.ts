import { LitElement, html, nothing, type PropertyValues, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { api, ApiError, isAbort, type FieldError, type ImportDoc, type SourcesDoc } from '../../api';
import { announce } from '../../lib/announce';
import { onSandboxChange } from '../../lib/sandbox-events';
import { SignalController } from '../../lib/signal-controller';
import { toasts } from '../../lib/toast';
import { acceptedIds, buildApplyRequest, defaultTicks, entriesText, entryCount, hasNew } from '../../sources/import-model';
import { cloneDraft, draftFromSources, sameLinks, toLinksInput, type LinksDraft } from '../../sources/links-model';
import { adoptSourcesStyles, fileSize } from '../../sources/styles';
import type { HudImportReview } from '../../sources/hud-import-review';
import type { HudLinkFields } from '../../sources/hud-link-fields';
import type { HudResumeDrop } from '../../sources/hud-resume-drop';
import type { HudError } from '../../components/hud-error';
import '../../sources/hud-import-review';
import '../../sources/hud-link-fields';
import '../../sources/hud-resume-drop';
import '../../components/hud-confirm-delete';
import '../../components/hud-error';
import '../../components/hud-state';
import '../../components/hud-chip';
import '../../components/hud-clamp';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';
import { sandbox } from '../../tutorials/sandbox';
import { tutorialSignal } from '../../tutorials/signals';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '../../components/hud-info-tip';

/** Unsaved links, kept while the page lives (switching tabs keeps them, like the profile drafts). */
let draft: LinksDraft | null = null;

/** Test-only: forget the unsaved links. */
export function resetSourcesDraft(): void {
  draft = null;
}

const fieldsText = (n: number) => `${n} ${n === 1 ? 'field needs' : 'fields need'} attention`;

/**
 * Settings → Profile → "Your links and resume" (add-onboarding-sources D16): the first panel of
 * the Profile tab.
 *
 * - The link fields (the wizard's, with the same test ids), with "Save links" as the one primary
 *   button: busy state, the toast "Links saved", or an error banner with Retry.
 * - "Import from resume" opens a dialog: the drop zone, then the review; "Add to profile" applies
 *   the ticked proposals (ids only) with one backup and an Undo toast. Esc or Close cancels any
 *   upload, and focus returns to "Import from resume".
 * - The stored resume files, each with "Review again" and a two-step Remove.
 * - The tutorial sandbox shows the demo sources; unsaved links are kept aside and come back (D28).
 *
 * Fires `hud-profile-changed` (bubbling, composed) after a save, an apply or an undo, so the
 * Profile tab reloads its panels and "Undo last change".
 */
@customElement('hud-profile-sources')
export class HudProfileSources extends LitElement {
  @property({ type: Boolean }) active = false;
  @state() private doc: SourcesDoc | null = null;
  @state() private loadError = '';
  @state() private links: LinksDraft | null = null;
  @state() private saving = false;
  @state() private saveError: { message: string; details: string[] } | null = null;
  @state() private dialogOpen = false;
  @state() private view: 'drop' | 'review' = 'drop';
  @state() private importDoc: ImportDoc | null = null;
  @state() private importLoading = false;
  @state() private importLoadError: { id: string; message: string } | null = null;
  @state() private ticked: ReadonlySet<string> = new Set();
  /** Roles whose title and company the user swapped in the review. */
  @state() private swapped: ReadonlySet<string> = new Set();
  @state() private applying = false;
  @state() private applyError: string = '';
  @state() private applyNote = '';
  @state() private removing = '';
  @state() private removeError = '';
  private readonly tutorial = new SignalController(this, sandbox.active);
  private offSandbox: (() => void) | null = null;
  private keptAside: { draft: LinksDraft | null } | null = null;
  private loadSeq = 0;
  private lastRemove = '';
  /** One per opening of the import dialog: a late answer from an earlier one is dropped. */
  private importSeq = 0;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    adoptSourcesStyles(this);
    this.offSandbox = onSandboxChange((on) => {
      if (on) {
        if (!this.keptAside) this.keptAside = { draft: draft ? cloneDraft(draft) : null };
        draft = null;
      } else {
        const kept = this.keptAside;
        this.keptAside = null;
        draft = kept?.draft ?? null;
      }
      this.closeImport(false);
      this.saveError = null;
      this.doc = null;
      this.links = null;
      if (this.active) void this.load();
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offSandbox?.();
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('active') && this.active) void this.load();
  }

  async load(): Promise<void> {
    const mine = ++this.loadSeq;
    try {
      const doc = await api.sources.get();
      if (mine !== this.loadSeq) return;
      this.doc = doc;
      this.loadError = '';
      this.links = draft ? cloneDraft(draft) : draftFromSources(doc.links);
    } catch (e) {
      if (isAbort(e) || mine !== this.loadSeq) return;
      this.loadError = e instanceof Error ? e.message : String(e);
    }
  }

  private get needsHttps(): ReadonlySet<string> {
    const l = this.doc?.links;
    if (!l) return new Set();
    return new Set([l.linkedin, l.github, l.x, l.portfolio, ...l.other].filter((x) => x && !x.valid).map((x) => x!.url));
  }

  private fields(): HudLinkFields | null {
    return this.querySelector('hud-link-fields');
  }

  private changed(): void {
    this.dispatchEvent(new CustomEvent('hud-profile-changed', { bubbles: true, composed: true }));
  }

  // ------------------------------------------------------------------ Save links

  private async save(): Promise<void> {
    if (this.saving || !this.doc || !this.links) return;
    const f = this.fields();
    const errs = f?.validate() ?? {};
    const n = Object.keys(errs).length;
    if (n) {
      await f?.updateComplete;
      f?.focusFirstError();
      announce(fieldsText(n));
      return;
    }
    // Save links stays focusable while busy (aria-disabled; the guard above stops a second press),
    // and a failed save's banner stays through its Retry, so focus is never dropped (d10-1).
    const hadBanner = !!this.saveError;
    this.saving = true;
    try {
      const r = await api.sources.save({ links: toLinksInput(this.links), profile_rev: this.doc.profile_rev });
      draft = null;
      this.doc = r.sources;
      this.links = draftFromSources(r.sources.links);
      this.saveError = null;
      toasts.show({ message: 'Links saved', variant: 'ok', key: 'sources' });
      announce('Links saved');
      this.changed();
      await this.updateComplete;
      this.querySelector<HTMLElement>('[data-testid="sources-save"]')?.focus();
      tutorialSignal('settings:sources-saved');
    } catch (e) {
      if (isAbort(e)) return;
      const err = e instanceof ApiError ? e : null;
      const details: string[] = [];
      if (err?.code === 'invalid_input') {
        const list = Array.isArray(err.body?.errors) ? (err.body.errors as FieldError[]) : [];
        f?.setErrors(list);
        for (const x of list) if (!x.field.startsWith('links.')) details.push(x.message);
        await f?.updateComplete;
        f?.focusFirstError();
      } else if (err?.code === 'profile_changed') {
        // The next try uses the new revision; the typed links stay.
        try {
          const fresh = await api.sources.get();
          if (this.doc) this.doc = { ...fresh };
        } catch {
          // Retry reads it again.
        }
      }
      const message = e instanceof Error ? e.message : String(e);
      this.saveError = { message, details };
      // A new banner is an alert; a banner that stays (a failed Retry) is announced here.
      if (hadBanner) announce(`Links not saved: ${message}`);
      if (err?.code !== 'invalid_input') this.focusRetry('sources-error');
    } finally {
      this.saving = false;
    }
  }

  /** After a failure the user caused, focus goes to the banner's Retry (d10-1). */
  private focusRetry(testid: string): void {
    void this.updateComplete.then(() => this.querySelector<HudError>(`[data-testid="${testid}"]`)?.focusRetry());
  }

  // ------------------------------------------------------------------ Import dialog

  private dialog(): HTMLDialogElement | null {
    return this.querySelector('dialog');
  }

  private async openImport(id?: string): Promise<void> {
    this.importSeq++;
    this.dialogOpen = true;
    this.view = id ? 'review' : 'drop';
    this.importDoc = null;
    this.ticked = new Set();
    this.swapped = new Set();
    this.applyError = '';
    this.applyNote = '';
    this.importLoadError = null;
    await this.updateComplete;
    const d = this.dialog();
    if (d && !d.open) {
      try {
        d.showModal();
      } catch {
        d.setAttribute('open', '');
      }
    }
    this.querySelector<HTMLElement>('#ps-import-title')?.focus();
    if (id) await this.loadImport(id, null);
  }

  private async loadImport(id: string, keep: ReadonlySet<string> | null): Promise<void> {
    const mine = this.importSeq;
    this.importLoading = true;
    this.importLoadError = null;
    try {
      const doc = await api.sources.importGet(id);
      if (mine !== this.importSeq || !this.dialogOpen) return;
      this.showReview(doc, keep);
    } catch (e) {
      if (isAbort(e) || mine !== this.importSeq) return;
      this.importLoadError = { id, message: e instanceof Error ? e.message : String(e) };
    } finally {
      this.importLoading = false;
    }
  }

  private showReview(doc: ImportDoc, keep: ReadonlySet<string> | null): void {
    this.importDoc = doc;
    const ids = new Set(doc.proposals.map((p) => p.id));
    this.ticked = keep ? new Set([...keep].filter((t) => ids.has(t))) : defaultTicks(doc.proposals);
    this.swapped = keep ? new Set([...this.swapped].filter((t) => ids.has(t))) : new Set();
    this.view = 'review';
    void this.updateComplete.then(() => {
      this.querySelector<HTMLElement>('#ps-import-title')?.focus();
      tutorialSignal('sources:import-ready');
    });
  }

  /** Close the dialog; any upload in flight is cancelled. Focus goes back to "Import from resume". */
  private closeImport(focus = true): void {
    if (!this.dialogOpen) return;
    this.importSeq++;
    this.importLoading = false;
    this.querySelector<HudResumeDrop>('hud-resume-drop')?.cancel(false);
    this.dialog()?.close();
    this.dialogOpen = false;
    this.importDoc = null;
    if (this.doc) void this.load();
    if (focus) void this.updateComplete.then(() => this.querySelector<HTMLElement>('[data-testid="sources-import"]')?.focus());
  }

  private async useAnother(): Promise<void> {
    this.view = 'drop';
    this.applyError = '';
    this.applyNote = '';
    await this.updateComplete;
    const drop = this.querySelector<HudResumeDrop>('hud-resume-drop');
    await drop?.updateComplete;
    drop?.focusChoose();
  }

  private async apply(): Promise<void> {
    const doc = this.importDoc;
    if (!doc || this.applying) return;
    const review = this.querySelector<HudImportReview>('hud-import-review');
    if (review && !review.checkRoles()) return;
    if (!acceptedIds(doc, this.ticked).length) {
      this.applyNote = 'Tick at least one entry to add, or close this.';
      return;
    }
    this.applyNote = '';
    this.applying = true;
    this.applyError = '';
    try {
      const r = await api.sources.apply(doc.import.id, buildApplyRequest(doc, this.ticked, undefined, undefined, this.swapped));
      const n = entryCount(r.applied);
      const same = r.skipped.filter((s) => s.code === 'same').length;
      const note = same ? `. ${same} ${same === 1 ? 'was' : 'were'} already there` : '';
      toasts.show({
        message: n ? `Added ${entriesText(n)} to your profile${note}` : `Nothing added${note}`,
        variant: 'ok',
        key: 'sources',
        action: n ? { label: 'Undo', run: () => void this.undo() } : undefined,
      });
      this.closeImport(true);
      this.changed();
      await this.updateComplete;
      tutorialSignal('sources:import-applied');
    } catch (e) {
      if (isAbort(e)) return;
      const err = e instanceof ApiError ? e : null;
      if (err?.code === 'profile_changed') await this.loadImport(doc.import.id, this.ticked);
      else if (err?.code === 'role_without_bullets' && err.field) review?.showRoleError(err.field);
      this.applyError = e instanceof Error ? e.message : String(e);
      // A role without bullets: focus is on that role (showRoleError); otherwise on Retry.
      if (!(err?.code === 'role_without_bullets' && err.field)) this.focusRetry('import-error');
    } finally {
      this.applying = false;
    }
  }

  private async undo(): Promise<void> {
    try {
      const r = await api.profile.undo();
      toasts.show({ message: r.undone ? 'Undone' : 'Nothing to undo', variant: 'ok', key: 'sources' });
      this.changed();
      void this.load();
    } catch (e) {
      toasts.show({ message: `Not undone: ${e instanceof Error ? e.message : String(e)}`, variant: 'error', key: 'sources', action: { label: 'Retry', run: () => void this.undo() } });
    }
  }

  // ------------------------------------------------------------------ Stored files

  private async removeImport(id: string): Promise<void> {
    if (this.removing) return;
    this.lastRemove = id;
    this.removing = id;
    this.removeError = '';
    try {
      await api.sources.importDelete(id);
      announce('Resume removed');
      await this.load();
      await this.updateComplete;
      this.querySelector<HTMLElement>('[data-testid="sources-import"]')?.focus();
    } catch (e) {
      if (isAbort(e)) return;
      this.removeError = e instanceof Error ? e.message : String(e);
      this.focusRetry('sources-remove-error');
    } finally {
      this.removing = '';
    }
  }

  // ------------------------------------------------------------------ render

  private files(doc: SourcesDoc): TemplateResult {
    return html`<h3 class="ps-sub" id="h-p-sources-files">Stored resumes</h3>
      ${this.removeError ? html`<hud-error variant="banner" data-testid="sources-remove-error" retry-testid="sources-remove-retry" heading="Not removed" message=${this.removeError} @hud-retry=${() => this.lastRemove && void this.removeImport(this.lastRemove)}></hud-error>` : nothing}
      <div data-testid="sources-files">
        ${doc.imports.length
          ? html`<ul class="ps-files" aria-labelledby="h-p-sources-files">
              ${doc.imports.map(
                (m) => html`<li class="ps-file">
                  <sl-icon name="file-earmark-text" class="icon-md" aria-hidden="true"></sl-icon>
                  <hud-clamp class="ps-file-name" data-testid="sources-file-name">${m.file_name}</hud-clamp>
                  <hud-chip>${m.kind.toUpperCase()}</hud-chip>
                  <span class="rd-meta">${fileSize(m.size)} · ${new Date(m.uploaded_ms).toLocaleDateString()}</span>
                  <span class="rd-actions">
                    <button type="button" class="btn sm" data-testid="sources-review-${m.id}" aria-label="Review ${m.file_name} again" @click=${() => void this.openImport(m.id)}>Review again</button>
                    <hud-confirm-delete size="sm" label="Remove" data-testid="sources-remove-${m.id}" item=${m.file_name} @hud-confirm=${() => void this.removeImport(m.id)}></hud-confirm-delete>
                  </span>
                </li>`,
              )}
            </ul>`
          : html`<p class="ps-empty">No resume stored. Import one to add roles, education and skills from it.</p>`}
      </div>`;
  }

  /**
   * One dialog element, kept in the page when closed (only its content goes): a tutorial's coach
   * mark lives inside an open modal (modal-host.ts) and must not be removed with it. Its test id
   * names it only while it is open.
   */
  private importDialog(): TemplateResult {
    return html`<dialog
      class="dlg lg ps-dialog"
      data-testid=${this.dialogOpen ? 'import-dialog' : nothing}
      aria-labelledby="ps-import-title"
      @cancel=${(e: Event) => {
        e.preventDefault();
        this.closeImport(true);
      }}
    >
      ${this.dialogOpen ? this.importContent() : nothing}
    </dialog>`;
  }

  private importContent(): TemplateResult {
    const doc = this.importDoc;
    let body: TemplateResult;
    if (this.view === 'drop') {
      body = html`<p class="wiz-hint">
          Read on this computer; nothing is added until you press Add to profile.<hud-info-tip
            in-modal
            label="About importing a resume"
            text="The file is read on this computer. You then choose, entry by entry, what goes into your profile. Nothing is added until you press Add to profile."
          ></hud-info-tip>
        </p>
        <hud-resume-drop @hud-import-ready=${(e: CustomEvent<{ doc: ImportDoc }>) => this.showReview(e.detail.doc, null)}></hud-resume-drop>`;
    } else if (this.importLoading && !doc) body = html`<hud-state kind="loading" heading="Loading what was found…"></hud-state>`;
    else if (this.importLoadError && !doc) {
      const { id } = this.importLoadError;
      body = html`<hud-error variant="block" data-testid="import-load-error" heading="Couldn't load this resume's entries" message=${this.importLoadError.message} @hud-retry=${() => void this.loadImport(id, null)}></hud-error>`;
    } else if (doc) {
      body = html`<p class="wiz-hint">
          From ${doc.import.file_name}.${hasNew(doc.proposals)
            ? html` Untick what to leave out.<hud-info-tip
                  in-modal
                  label="About the entries found"
                  text="Each entry is text from the file, word for word. New roles and projects start ticked with their bullets: untick what to leave out, and check any role marked Check before you save."
                ></hud-info-tip>`
            : nothing}
        </p>
        <hud-import-review
          .proposals=${doc.proposals}
          .ticked=${this.ticked}
          .notes=${doc.notes}
          .swapped=${this.swapped}
          .dropped=${doc.dropped}
          ?disabled=${this.applying}
          @hud-ticks-change=${(e: CustomEvent<{ ticked: Set<string> }>) => {
            this.ticked = e.detail.ticked;
            this.applyNote = '';
          }}
          @hud-swap-change=${(e: CustomEvent<{ swapped: Set<string> }>) => {
            this.swapped = e.detail.swapped;
          }}
        ></hud-import-review>`;
    } else body = html``;
    const nothingNew = this.view === 'review' && !!doc && !hasNew(doc.proposals);
    const title = this.view === 'review' ? 'Choose what to add' : 'Import from resume';
    return html`<header class="dlg-head">
        <h2 class="dlg-title" id="ps-import-title" tabindex="-1">${title}</h2>
        <button type="button" class="btn ghost icon-only sm dlg-close" data-testid="import-close" aria-label="Close ${title}" title="Close" @click=${() => this.closeImport(true)}>
          <sl-icon name="x-lg" aria-hidden="true"></sl-icon>
        </button>
      </header>
      <div class="dlg-body">${body}</div>
      ${this.applyError
        ? html`<div class="ps-error">
            <hud-error variant="banner" no-dismiss data-testid="import-error" retry-testid="import-retry" heading="Not added" message=${this.applyError} @hud-retry=${() => void this.apply()}></hud-error>
          </div>`
        : nothing}
      ${this.view === 'review' && doc
        ? html`<footer class="dlg-foot">
            ${this.applyNote ? html`<p class="field-error" role="alert" data-testid="import-apply-note">${this.applyNote}</p>` : nothing}
            <button type="button" class="btn" data-testid="import-another" @click=${() => void this.useAnother()}>Use another file</button>
            ${nothingNew
              ? html`<button type="button" class="btn primary" data-testid="import-done" @click=${() => this.closeImport(true)}>Close</button>`
              : html`<button type="button" class="btn primary" data-testid="import-apply" data-tutorial="import-apply" aria-busy=${this.applying ? 'true' : 'false'} aria-disabled=${this.applying ? 'true' : 'false'} @click=${() => void this.apply()}>
                  ${this.applying ? html`<span class="spin" aria-hidden="true"></span>Adding…` : 'Add to profile'}
                </button>`}
          </footer>`
        : nothing}`;
  }

  override render() {
    const tut = this.tutorial.value;
    let content: TemplateResult;
    if (this.loadError && !this.doc) {
      content = html`<hud-error variant="block" data-testid="sources-load-error" heading="Couldn't load your links" message=${this.loadError} @hud-retry=${() => void this.load()}></hud-error>`;
    } else if (!this.doc || !this.links) {
      content = html`<hud-state kind="loading" heading="Loading your links…"></hud-state>`;
    } else {
      const doc = this.doc;
      content = html`<div class="ps-links">
          <hud-link-fields
            anchors
            .value=${this.links}
            .needsHttps=${this.needsHttps}
            ?disabled=${this.saving}
            @hud-links-change=${(e: CustomEvent<{ value: LinksDraft }>) => {
              this.links = e.detail.value;
              draft = sameLinks(e.detail.value, draftFromSources(doc.links)) ? null : cloneDraft(e.detail.value);
            }}
          ></hud-link-fields>
        </div>
        ${this.saveError
          ? html`<hud-error variant="banner" no-dismiss data-testid="sources-error" retry-testid="sources-retry" heading="Links not saved" message=${this.saveError.message} note=${this.saveError.details.join(' ')} @hud-retry=${() => void this.save()}></hud-error>`
          : nothing}
        <div class="ps-actions">
          <button type="button" class="btn primary" data-testid="sources-save" data-tutorial="sources-save" aria-busy=${this.saving ? 'true' : 'false'} aria-disabled=${this.saving ? 'true' : 'false'} @click=${() => void this.save()}>
            ${this.saving ? html`<span class="spin" aria-hidden="true"></span>Saving…` : 'Save links'}
          </button>
          <button type="button" class="btn" data-testid="sources-import" data-tutorial="sources-import" aria-haspopup="dialog" @click=${() => void this.openImport()}>
            <sl-icon name="file-earmark-text" aria-hidden="true"></sl-icon>Import from resume
          </button>
        </div>
        ${this.files(doc)}`;
    }
    return html`<section class="panel" aria-labelledby="h-p-sources" data-testid="profile-sources" data-tutorial="sources-section">
      <h2 id="h-p-sources">Your links and resume</h2>
      <p class="note">
        ${tut
          ? 'Tutorial: these are demo links and a demo resume. Yours are not shown, read or changed.'
          : html`Links print on your resumes and are never opened.<hud-info-tip
              label="About your links"
              text="Links print on your resumes. They are stored as text and never opened. Imported resumes are read on this computer."
            ></hud-info-tip>`}
      </p>
      ${content} ${this.importDialog()}
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-profile-sources': HudProfileSources;
  }
}
