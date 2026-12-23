import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { repeat } from 'lit/directives/repeat.js';
import { ApiError, api, isAbort, type LibraryDoc, type LibraryItem, type LibraryKind, type LibrarySort, type LibraryStatus } from '../../../api';
import { controlStyles } from '../../../components/styles';
import { formStyles } from '../../../components/form-styles';
import { announce } from '../../../lib/announce';
import { draftFor } from '../../../lib/clipboard';
import { documentsHref, isLibraryKind, replaceHash } from '../../../lib/deep-links';
import { shortcut } from '../../../lib/keys';
import { onSandboxChange } from '../../../lib/sandbox-events';
import { below } from '../../../design/breakpoints';
import { tutorialSignal } from '../../../tutorials/signals';
import { sandbox } from '../../../tutorials/sandbox';
import { DEFAULT_TOOLBAR, KIND_OPTIONS, SORT_OPTIONS, STATUS_OPTIONS, badgeVariant, filtersActive, groupByJob, metaLine, queryFor, relativeTime, resultLine, type ToolbarState } from './documents-model';
import type { HudDocumentPane, PanePhase } from './hud-document-pane';
import './hud-document-pane';
import '../../../components/hud-copy-button';
import '../../../components/hud-busy-button';
import '../../../components/hud-chip';
import '../../../components/hud-drawer';
import '../../../components/hud-state';
import '@shoelace-style/shoelace/dist/components/select/select.js';
import '@shoelace-style/shoelace/dist/components/option/option.js';
import '@shoelace-style/shoelace/dist/components/badge/badge.js';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

const SEARCH_DEBOUNCE_MS = 250;
/** sl-select cannot select an empty value: "All" is this sentinel in the control, '' in the state. */
const ALL = 'all';

const keyOf = (kind: string, id: string) => `${kind}/${id}`;

/**
 * Resumes → Documents (add-documents-library, design D1, D9): every generated text in one list,
 * with search, Type, Status, Sort and Group by job, and a reading pane (beside the list at 960 px
 * and wider, a drawer below). Read-only: it reads, copies and links into the source stages.
 *
 * Events: `hud-documents-missions` ("Go to Missions" in the empty state; the stage switches views).
 */
@customElement('hud-documents')
export class HudDocuments extends LitElement {
  static override styles = [
    controlStyles,
    formStyles,
    css`
      :host {
        display: block;
        min-width: 0;
      }
      .vh {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      .layout {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: var(--sp-4);
        align-items: start;
      }
      @media (min-width: 960px) {
        .layout.has-pane {
          grid-template-columns: minmax(18rem, 2fr) minmax(0, 3fr);
        }
        .pane-col {
          position: sticky;
          top: calc(var(--tut-sticky-top, 0px) + var(--sp-2));
          max-height: calc(100dvh - var(--sp-12) - var(--sp-12));
          overflow: auto;
          overscroll-behavior: contain;
        }
      }
      /* The list's own width decides the row layout (the pane beside it leaves ~300 px at 1024). */
      .list-col {
        container-type: inline-size;
      }
      .panel {
        min-width: 0;
        padding: var(--sp-4);
        border: var(--border);
        border-radius: var(--radius-panel);
        background: var(--panel);
      }
      .toolbar {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        gap: var(--sp-2) var(--sp-3);
        margin-bottom: var(--sp-3);
      }
      .toolbar .search {
        flex: 1 1 16rem;
        min-width: 0;
        margin: 0;
      }
      .toolbar sl-select {
        flex: 1 1 12rem;
        min-width: 12rem;
      }
      .result {
        flex: 1 0 100%;
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      @media (max-width: 599px) {
        .toolbar .search {
          flex-basis: 100%;
        }
        .toolbar sl-select,
        .toolbar .group {
          flex: 1 1 calc(50% - var(--sp-3));
        }
      }
      ul.rows {
        display: grid;
        gap: var(--sp-2);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      ul.rows[aria-busy='true'] {
        opacity: 0.6;
      }
      li.row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: center;
        gap: var(--sp-2) var(--sp-3);
        padding: var(--sp-2) var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      li.row.current {
        border-color: var(--accent);
      }
      .row-main {
        display: grid;
        gap: var(--sp-1);
        min-width: 0;
      }
      .row-open {
        justify-self: start;
        max-width: 100%;
        min-height: var(--target-min);
        padding: 0;
        border: 0;
        background: none;
        color: var(--text);
        font: inherit;
        font-weight: var(--fw-strong);
        text-align: left;
        overflow-wrap: anywhere;
        cursor: pointer;
      }
      .row-open:hover {
        text-decoration: underline;
      }
      .row-open:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
        border-radius: var(--radius);
      }
      .row-meta {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-2);
        color: var(--muted);
        font-size: var(--fs-sm);
        overflow-wrap: anywhere;
      }
      .row-side {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: flex-end;
        gap: var(--sp-2);
      }
      .row-side time {
        color: var(--muted);
        font-size: var(--fs-sm);
        white-space: nowrap;
      }
      @media (max-width: 599px) {
        li.row {
          grid-template-columns: minmax(0, 1fr);
        }
        .row-side {
          justify-content: flex-start;
        }
      }
      /* no-hidden-text D3: an unbroken mission name wraps; the count stays beside it. */
      h3.group-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        min-width: 0;
        overflow-wrap: anywhere;
        margin: var(--sp-3) 0 var(--sp-2);
        font-size: var(--fs-sm);
        font-weight: var(--fw-strong);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
        color: var(--muted);
      }
      h3.group-head sl-badge {
        flex: none;
      }
      h3.group-head:first-child {
        margin-top: 0;
      }
      .more {
        margin-top: var(--sp-3);
      }
      .not-listed {
        margin: 0 0 var(--sp-2);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      /* Last, so it wins over the base row and toolbar rules above (same specificity). */
      @container (max-width: 34rem) {
        li.row {
          grid-template-columns: minmax(0, 1fr);
        }
        .row-side {
          justify-content: flex-start;
        }
        .toolbar .search {
          flex-basis: 100%;
        }
        .toolbar sl-select,
        .toolbar .group {
          flex: 1 1 calc(50% - var(--sp-3));
          min-width: 0;
        }
      }

    `,
  ];

  /** The Documents view is the one shown (the stage sets it): loads on first show, `c` works only then. */
  @property({ type: Boolean }) active = false;

  @state() private toolbar: ToolbarState = { ...DEFAULT_TOOLBAR };
  @state() private items: LibraryItem[] = [];
  @state() private total = 0;
  @state() private nextOffset: number | null = null;
  /** 'idle' until the view is first shown: nothing loads or shows busy while it is hidden. */
  @state() private phase: 'idle' | 'loading' | 'error' | 'ready' = 'idle';
  @state() private listBusy = false;
  @state() private error = '';
  @state() private openKey: string | null = null;
  @state() private openItem: LibraryItem | null = null;
  @state() private doc: LibraryDoc | null = null;
  @state() private panePhase: PanePhase = 'idle';
  @state() private paneError = '';
  @state() private narrow = false;
  @state() private drawerOpen = false;

  private loaded = false;
  private listCtrl: AbortController | null = null;
  private detailCtrl: AbortController | null = null;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  /** The filters the user had when a tutorial's sandbox turned on (put back after it). */
  private kept: ToolbarState | null = null;
  private offs: Array<() => void> = [];
  private narrowQuery: MediaQueryList | null = null;
  private readonly onNarrow = () => {
    const was = this.narrow;
    this.narrow = !!this.narrowQuery?.matches;
    if (was && !this.narrow) this.drawerOpen = false;
    else if (!was && this.narrow && this.openKey) this.drawerOpen = true;
  };

  override connectedCallback(): void {
    super.connectedCallback();
    this.narrowQuery = typeof window.matchMedia === 'function' ? window.matchMedia(below('md')) : null;
    this.narrowQuery?.addEventListener?.('change', this.onNarrow);
    this.narrow = !!this.narrowQuery?.matches;
    this.offs.push(
      shortcut('c', (e) => this.onCopyKey(e)),
      onSandboxChange((on) => this.sandboxChanged(on)),
    );
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.narrowQuery?.removeEventListener?.('change', this.onNarrow);
    for (const off of this.offs) off();
    this.offs = [];
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.listCtrl?.abort();
    this.detailCtrl?.abort();
  }

  protected override updated(changed: PropertyValues<this>): void {
    // Load on the first show, and again on each later show (a letter may have been approved meanwhile).
    if (changed.has('active') && this.active) void this.load();
  }

  // ---------------------------------------------------------------- data

  /** Load the first page for the toolbar's state (a newer request supersedes an older one). */
  async load(): Promise<void> {
    this.listCtrl?.abort();
    const ctrl = new AbortController();
    this.listCtrl = ctrl;
    if (!this.loaded || this.phase === 'error') this.phase = 'loading';
    this.listBusy = true;
    try {
      const page = await api.library.list(queryFor(this.toolbar), { signal: ctrl.signal });
      if (ctrl !== this.listCtrl) return;
      this.items = page.items;
      this.total = page.total;
      this.nextOffset = page.next_offset;
      this.phase = 'ready';
      this.error = '';
      this.loaded = true;
    } catch (e) {
      if (isAbort(e) || ctrl !== this.listCtrl) return;
      this.error = e instanceof Error ? e.message : String(e);
      this.phase = 'error';
    } finally {
      if (ctrl === this.listCtrl) this.listBusy = false;
    }
  }

  /** Show more: the next page, appended. Focus stays on Show more (or the first new row when it goes). */
  private readonly moreAction = async (signal: AbortSignal) => {
    // Disabled while a load runs or a search waits; checked again in case one started meanwhile.
    if (this.listBusy || this.searchTimer) return 0;
    const offset = this.items.length;
    const list = this.listCtrl;
    const shown = this.items;
    const page = await api.library.list(queryFor(this.toolbar, offset), { signal });
    // A newer list (a filter, search or the tutorial sandbox) replaced the one this page belongs to.
    if (list !== this.listCtrl || shown !== this.items) return 0;
    const first = page.items[0];
    this.items = [...this.items, ...page.items];
    this.total = page.total;
    this.nextOffset = page.next_offset;
    await this.updateComplete;
    if (page.next_offset === null && first) this.rowButton(keyOf(first.kind, first.id))?.focus();
    return page.items.length;
  };

  /** The text a row's Copy writes: the open item's, or fetched now. */
  private async textOf(it: LibraryItem): Promise<string> {
    if (this.doc && this.doc.kind === it.kind && this.doc.id === it.id) return this.doc.text;
    // A row's copy waits at most 15 s for its text (a hung request must not leave it busy).
    const d = await api.library.get(it.kind, it.id, { signal: AbortSignal.timeout?.(15_000) });
    return d.text;
  }

  /**
   * Open one item in the pane (a row, or a deep link `#/resumes/documents/{kind}/{id}`). An earlier
   * detail request still on its way is aborted. `focus`: move focus to the pane's title (a row).
   */
  async open(kind: LibraryKind, id: string, opts: { focus?: boolean } = {}): Promise<void> {
    this.detailCtrl?.abort();
    const ctrl = new AbortController();
    this.detailCtrl = ctrl;
    const key = keyOf(kind, id);
    this.openKey = key;
    this.openItem = this.items.find((i) => keyOf(i.kind, i.id) === key) ?? null;
    this.doc = null;
    this.paneError = '';
    this.panePhase = 'loading';
    if (this.narrow) this.drawerOpen = true;
    if (this.active) replaceHash(documentsHref(kind, id));
    // Focus the title once: at once when the row is known, else when the text arrives (never again
    // after the user may have moved on).
    const focusNow = !!(opts.focus && this.openItem);
    if (focusNow) void this.focusPaneTitle();
    try {
      const d = await api.library.get(kind, id, { signal: ctrl.signal });
      if (ctrl !== this.detailCtrl) return;
      this.doc = d;
      this.openItem = d;
      this.panePhase = 'ready';
      announce(`${d.title} opened, ${d.status_label}`);
      await this.updateComplete;
      if (opts.focus && !focusNow) void this.focusPaneTitle();
      tutorialSignal('documents:opened');
    } catch (e) {
      if (isAbort(e) || ctrl !== this.detailCtrl) return;
      this.panePhase = e instanceof ApiError && e.status === 404 ? 'gone' : 'error';
      this.paneError = e instanceof Error ? e.message : String(e);
    }
  }

  /** Close the open item (the drawer closed, or the view was left). */
  private closeItem(): void {
    this.detailCtrl?.abort();
    this.openKey = null;
    this.openItem = null;
    this.doc = null;
    this.panePhase = 'idle';
    this.drawerOpen = false;
    if (this.active) replaceHash(documentsHref());
  }

  private async focusPaneTitle(): Promise<void> {
    await this.updateComplete;
    await this.pane()?.focusTitle();
  }

  private pane(): HudDocumentPane | null {
    return this.renderRoot.querySelector<HudDocumentPane>('hud-document-pane');
  }

  private rowButton(key: string): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(`li.row[data-key="${CSS.escape(key)}"] .row-open`);
  }

  private onDrawerClose(): void {
    const key = this.openKey;
    this.closeItem();
    void this.updateComplete.then(() => (key ? this.rowButton(key) : null)?.focus());
  }

  // ---------------------------------------------------------------- the toolbar

  /** Change the toolbar and reload. `filtered`: a Type or Status pick (a tutorial step waits for it). */
  private setToolbar(next: Partial<ToolbarState>, filtered = false): void {
    this.toolbar = { ...this.toolbar, ...next };
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = null;
    void this.load().then(() => {
      if (filtered) void this.updateComplete.then(() => tutorialSignal('documents:filtered'));
    });
  }

  private onSearchInput(value: string): void {
    this.toolbar = { ...this.toolbar, q: value };
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => {
      this.searchTimer = null;
      void this.load().then(() => {
        if (this.toolbar.q.trim()) void this.updateComplete.then(() => tutorialSignal('documents:searched'));
      });
    }, SEARCH_DEBOUNCE_MS);
  }

  private onSearchKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || !this.toolbar.q) return;
    // Esc clears the search first; a second Esc goes on to whatever else listens.
    e.preventDefault();
    e.stopPropagation();
    (e.target as HTMLInputElement).value = '';
    this.setToolbar({ q: '' });
  }

  private clearFilters(): void {
    this.setToolbar({ q: '', kind: '', status: '' });
    const input = this.renderRoot.querySelector<HTMLInputElement>('#doc-search');
    if (input) input.value = '';
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLInputElement>('#doc-search')?.focus());
  }

  // ---------------------------------------------------------------- c, sandbox

  /** `c`: copy the open item, only while this view shows and an item is open (lib/keys skips typing). */
  private onCopyKey(e: KeyboardEvent): void {
    const host = (this.getRootNode() as ShadowRoot).host as HTMLElement | undefined;
    if (!this.active || host?.hidden || !this.openKey || this.panePhase !== 'ready') return;
    if (this.narrow && !this.drawerOpen) return;
    e.preventDefault();
    void this.pane()?.copy();
  }

  /**
   * A tutorial's sandbox turned on or off (design D28, D15): the demo library replaces the real one
   * and back. The filters the user had are kept aside and put back afterwards.
   */
  private sandboxChanged(on: boolean): void {
    if (on && !this.kept) this.kept = { ...this.toolbar };
    const back = on ? null : this.kept;
    if (!on) this.kept = null;
    this.detailCtrl?.abort();
    this.openKey = null;
    this.openItem = null;
    this.doc = null;
    this.panePhase = 'idle';
    this.drawerOpen = false;
    this.toolbar = back ? { ...back } : { ...DEFAULT_TOOLBAR };
    const input = this.renderRoot.querySelector<HTMLInputElement>('#doc-search');
    if (input) input.value = this.toolbar.q;
    this.items = [];
    this.loaded = false;
    this.phase = this.active || back ? 'loading' : 'idle';
    if (this.active || back) void this.load();
  }

  // ---------------------------------------------------------------- render

  private renderToolbar() {
    const t = this.toolbar;
    const shown = this.items.length;
    return html`<div class="toolbar" role="search" aria-label="Find documents">
      <div class="field search">
        <label class="field-label" for="doc-search">Search</label>
        <input
          id="doc-search"
          class="field-input"
          type="search"
          data-testid="doc-search"
          data-tutorial="documents-search"
          placeholder="Title, job, company or text"
          autocomplete="off"
          .value=${t.q}
          @input=${(e: Event) => this.onSearchInput((e.target as HTMLInputElement).value)}
          @keydown=${(e: KeyboardEvent) => this.onSearchKey(e)}
        />
      </div>
      <sl-select
        size="small"
        hoist
        label="Type"
        data-testid="doc-type"
        data-tutorial="documents-type"
        .value=${t.kind || ALL}
        @sl-change=${(e: Event) => {
          const v = (e.target as HTMLElement & { value: string }).value;
          this.setToolbar({ kind: isLibraryKind(v) ? v : '' }, true);
        }}
      >
        ${KIND_OPTIONS.map((o) => html`<sl-option value=${o.value || ALL}>${o.label}</sl-option>`)}
      </sl-select>
      <sl-select
        size="small"
        hoist
        label="Status"
        data-testid="doc-status"
        .value=${t.status || ALL}
        @sl-change=${(e: Event) => {
          const v = (e.target as HTMLElement & { value: string }).value;
          this.setToolbar({ status: STATUS_OPTIONS.some((o) => o.value && o.value === v) ? (v as LibraryStatus) : '' }, true);
        }}
      >
        ${STATUS_OPTIONS.map((o) => html`<sl-option value=${o.value || ALL}>${o.label}</sl-option>`)}
      </sl-select>
      <sl-select
        size="small"
        hoist
        label="Sort"
        data-testid="doc-sort"
        .value=${t.group ? 'job' : t.sort}
        ?disabled=${t.group}
        help-text=${t.group ? 'By job while grouped' : ''}
        @sl-change=${(e: Event) => {
          const v = (e.target as HTMLElement & { value: string }).value as LibrarySort;
          if (SORT_OPTIONS.some((o) => o.value === v) && v !== t.sort && !t.group) this.setToolbar({ sort: v });
        }}
      >
        ${SORT_OPTIONS.map((o) => html`<sl-option value=${o.value}>${o.label}</sl-option>`)}
      </sl-select>
      <button
        type="button"
        class="btn sm group"
        data-testid="doc-group"
        aria-pressed=${t.group ? 'true' : 'false'}
        @click=${() => this.setToolbar({ group: !t.group })}
      ><sl-icon name="collection" aria-hidden="true"></sl-icon>Group by job</button>
      <p class="result" role="status" data-testid="doc-result">${this.phase === 'ready' ? resultLine(shown, this.total) : ''}</p>
    </div>`;
  }

  private renderRow(it: LibraryItem, first: boolean) {
    const key = keyOf(it.kind, it.id);
    const t = relativeTime(it.updated_ms);
    const current = key === this.openKey;
    return html`<li class="row ${current ? 'current' : ''}" data-key=${key}>
      <div class="row-main">
        <button
          type="button"
          class="row-open"
          data-testid="doc-row-open"
          data-tutorial=${first ? 'documents-row-open' : nothing}
          aria-current=${current ? 'true' : nothing}
          @click=${() => void this.open(it.kind, it.id, { focus: true })}
        >${it.title}</button>
        <div class="row-meta">
          <hud-chip>${it.kind_label}</hud-chip>
          <span class="where">${[metaLine(it), it.counterpart].filter(Boolean).join(' · ')}</span>
        </div>
      </div>
      <div class="row-side">
        <sl-badge variant=${badgeVariant(it.status)} pill>${it.status_label}</sl-badge>
        <time datetime=${it.updated_at} title=${t.title}>${t.text}</time>
        <hud-copy-button
          size="sm"
          data-testid="doc-row-copy"
          data-tutorial=${first ? 'documents-row-copy' : nothing}
          item-title=${it.title}
          draft=${draftFor(it)}
          .getText=${() => this.textOf(it)}
        ></hud-copy-button>
      </div>
    </li>`;
  }

  private renderList() {
    if (this.phase === 'idle') return nothing;
    if (this.phase === 'loading') return html`<hud-state kind="loading" heading="Loading documents…"></hud-state>`;
    if (this.phase === 'error') return html`<hud-state kind="error" heading="Couldn't load your documents" message=${this.error} @hud-retry=${() => void this.load()}></hud-state>`;
    if (!this.items.length) {
      if (filtersActive(this.toolbar)) {
        return html`<hud-state compact message="No documents match these filters">
          <button slot="action" type="button" class="btn sm" data-testid="doc-clear" @click=${() => this.clearFilters()}>Clear filters</button>
        </hud-state>`;
      }
      return html`<hud-state
        kind="empty"
        heading="No documents yet"
        message="Cover letters, answers, interview prep, recommendation letters and outreach emails you create show up here, ready to copy."
      >
        <button slot="action" type="button" class="btn primary" data-testid="doc-go-missions" @click=${() => this.dispatchEvent(new CustomEvent('hud-documents-missions', { bubbles: true, composed: true }))}>
          <sl-icon name="arrow-left" aria-hidden="true"></sl-icon>Go to Missions
        </button>
      </hud-state>`;
    }
    let firstDone = false;
    const row = (it: LibraryItem) => {
      const first = !firstDone;
      firstDone = true;
      return this.renderRow(it, first);
    };
    const rows = this.toolbar.group
      ? groupByJob(this.items).map(
          (g) => html`<h3 class="group-head">${g.label}<sl-badge variant="neutral" pill aria-hidden="true">${g.items.length}</sl-badge><span class="vh">, ${g.items.length === 1 ? '1 document' : `${g.items.length} documents`}</span></h3>
            <ul class="rows" aria-busy=${this.listBusy ? 'true' : 'false'}>${repeat(g.items, (i) => keyOf(i.kind, i.id), row)}</ul>`,
        )
      : html`<ul class="rows" data-testid="doc-list" aria-label="Documents" aria-busy=${this.listBusy ? 'true' : 'false'}>${repeat(this.items, (i) => keyOf(i.kind, i.id), row)}</ul>`;
    const left = this.total - this.items.length;
    return html`${rows}
      ${this.nextOffset !== null && left > 0
        ? html`<div class="more"><hud-busy-button data-testid="doc-more" ?disabled=${this.listBusy} label="Show more (${left} left)" busy-label="Loading more…" .action=${this.moreAction}></hud-busy-button></div>`
        : nothing}`;
  }

  private renderPane(inModal: boolean) {
    const listed = !this.openKey || this.items.some((i) => keyOf(i.kind, i.id) === this.openKey);
    return html`${listed || this.phase !== 'ready'
        ? nothing
        : html`<p class="not-listed" data-testid="doc-not-listed" role="note">Not in the current list: your search or filters hide it.</p>`}<hud-document-pane
      data-testid="doc-pane"
      .item=${this.openItem}
      .doc=${this.doc}
      .phase=${this.panePhase}
      .error=${this.paneError}
      ?in-modal=${inModal}
      @hud-pane-refresh=${() => {
        this.closeItem();
        void this.load().then(() => this.renderRoot.querySelector<HTMLElement>('.row-open')?.focus());
      }}
      @hud-pane-retry=${() => {
        const [kind, id] = (this.openKey ?? '').split('/');
        if (kind && id && isLibraryKind(kind)) void this.open(kind, id);
      }}
    ></hud-document-pane>`;
  }

  override render() {
    // The reading pane takes its column only once an item is open (the list has the width until then).
    const wide = !this.narrow && !!this.openKey;
    const title = this.openItem?.title ?? 'Document';
    return html`<div class="layout ${wide ? 'has-pane' : ''}">
        <section class="panel list-col" aria-labelledby="docs-h">
          <h2 class="vh" id="docs-h">Documents</h2>
          ${this.renderToolbar()}${this.renderList()}
        </section>
        ${wide ? html`<section class="panel pane-col" aria-label="Reading pane">${this.renderPane(false)}</section>` : nothing}
      </div>
      ${this.narrow
        ? html`<hud-drawer data-testid="doc-drawer" label=${title} .anchor=${'doc'} ?modeless=${sandbox.active.get()} .open=${this.drawerOpen && !!this.openKey} @hud-drawer-close=${() => this.onDrawerClose()}>
            ${this.openKey ? this.renderPane(true) : nothing}
          </hud-drawer>`
        : nothing}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-documents': HudDocuments;
  }
}
