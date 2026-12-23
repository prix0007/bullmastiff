import { LitElement, html, nothing } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { api, isAbort, type Application, type Listing, type SavedSearch } from '../api';
import { announce } from '../lib/announce';
import { tutorialSignal } from '../tutorials/signals';
import { deepActiveElement } from '../lib/keys';
import { jobItems, resumeItems, savedSearchItems, searchJobs, staticItems } from './palette-actions';
import { GROUPS, GROUP_ICONS, arrange, isPaletteShortcut, paletteKey, pushRecent, resultsText, type Group, type PaletteItem } from './palette-model';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
// The result's kind as a tag (polish p0-11); registered here, the only user.
import '@shoelace-style/shoelace/dist/components/tag/tag.js';
import './palette.css';
import '../tutorials/hud-coach-inline';

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const SHORTCUT_LABEL = IS_MAC ? '⌘K' : 'Ctrl K';
const ANNOUNCE_MS = 250;

/** The last loaded data, kept in memory so a reopen shows it at once (refreshed on every open). */
let cache: { apps: Application[]; saved: Listing[]; searches: SavedSearch[] } | null = null;

/**
 * The command palette (p4 T4b): ⌘K or Ctrl+K from anywhere (also while typing in a field), or the
 * topbar "Search or jump…" button. A modal dialog with a labelled combobox driving a listbox
 * (`aria-activedescendant`): Go to, Actions, Resumes, Jobs, Saved searches and Settings, matched
 * locally on titles, recent picks first. Esc returns focus where it was. Actions press the
 * stages' own controls (palette-actions.ts), so confirms and guards still apply.
 */
@customElement('hud-palette')
export class HudPalette extends LitElement {
  /** Light DOM (like the shell): the focused trigger is `document.activeElement`, drawn with the shell's outline. */
  override createRenderRoot() {
    return this;
  }

  @property({ type: Boolean, reflect: true }) open = false;
  @state() private query = '';
  /** The active option by item id, so it stays on the same item when late results reorder the list; null = the first. */
  @state() private activeKey: string | null = null;
  @state() private loading = false;
  @state() private loadError = '';
  @state() private dynamic: PaletteItem[] = [];

  @query('dialog') private dialog!: HTMLDialogElement;
  @query('input') private input!: HTMLInputElement;

  private returnTo: Element | null = null;
  private loadCtrl: AbortController | null = null;
  private announceTimer: ReturnType<typeof setTimeout> | null = null;
  /** Drops the results count if it is still waiting behind a coach line (round 12, a1-5). */
  private cancelCount: () => void = () => undefined;

  /** Capture phase on the document: it works while typing and before any field handles the key. */
  private readonly onShortcut = (e: KeyboardEvent) => {
    if (!isPaletteShortcut(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (this.open) this.close();
    else this.show();
  };

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener('keydown', this.onShortcut, true);
    if (cache) this.dynamic = this.toItems(cache);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener('keydown', this.onShortcut, true);
    this.loadCtrl?.abort();
    if (this.announceTimer) clearTimeout(this.announceTimer);
  }

  private toItems(d: NonNullable<typeof cache>): PaletteItem[] {
    return [...resumeItems(d.apps), ...jobItems(d.saved), ...savedSearchItems(d.searches)];
  }

  private get results(): PaletteItem[] {
    return arrange([...staticItems(), ...this.dynamic], this.query, (q) => searchJobs(q));
  }

  /** Open the palette; focus returns to the element focused now when it closes. */
  show(): void {
    if (this.open) return;
    const from = deepActiveElement();
    this.returnTo = from && from !== document.body ? from : null;
    this.query = '';
    this.activeKey = null;
    this.open = true;
    void this.updateComplete.then(() => {
      // Closed again before the first render finished (a fast Esc): stay closed.
      if (!this.open) return;
      if (!this.dialog.open) this.dialog.showModal();
      this.input.value = '';
      this.input.focus();
      tutorialSignal('palette:opened');
    });
    void this.load();
  }

  close(restoreFocus = true): void {
    if (!this.open) return;
    this.open = false;
    this.loadCtrl?.abort();
    if (this.dialog?.open) this.dialog.close();
    // A count for a list that is gone must not be read over what comes next.
    if (this.announceTimer) clearTimeout(this.announceTimer);
    this.announceTimer = null;
    this.cancelCount();
    const back = this.returnTo;
    this.returnTo = null;
    if (restoreFocus) {
      if (back instanceof HTMLElement && back.isConnected) back.focus();
      else focusStage();
    }
    tutorialSignal('palette:closed');
  }

  private async load(): Promise<void> {
    this.loadCtrl?.abort();
    const ctrl = new AbortController();
    this.loadCtrl = ctrl;
    this.loading = true;
    this.loadError = '';
    const o = { signal: ctrl.signal };
    try {
      const [apps, saved, searches] = await Promise.all([
        api.applications.list(o),
        api.jobs.shortlist(o).then((r) => r.items ?? []),
        api.savedSearches.list(o).then((r) => r.items ?? []),
      ]);
      cache = { apps, saved, searches };
      this.dynamic = this.toItems(cache);
    } catch (e) {
      if (isAbort(e)) return;
      this.loadError = e instanceof Error ? e.message : String(e);
    } finally {
      if (this.loadCtrl === ctrl) this.loading = false;
    }
  }

  private onInput(e: Event): void {
    this.query = (e.target as HTMLInputElement).value;
    this.activeKey = null;
    if (this.announceTimer) clearTimeout(this.announceTimer);
    this.announceTimer = setTimeout(() => {
      const n = this.results.filter((r) => r.id !== 'search-jobs').length;
      this.cancelCount = announce(resultsText(n));
    }, ANNOUNCE_MS);
  }

  private onKey(e: KeyboardEvent): void {
    const list = this.results;
    const effect = paletteKey(e.key, this.activeIndex(list), list.length);
    switch (effect.kind) {
      case 'none':
        return;
      case 'move':
        e.preventDefault();
        this.activeKey = list[effect.active]?.id ?? null;
        void this.updateComplete.then(() => this.renderRoot.querySelector(`#pal-opt-${effect.active}`)?.scrollIntoView({ block: 'nearest' }));
        return;
      case 'run':
        e.preventDefault();
        this.runItem(list[effect.index]);
        return;
      case 'close':
        // Ours: the shell's Esc (Activity dock) must not see it.
        e.preventDefault();
        e.stopPropagation();
        this.close();
        return;
    }
  }

  private runItem(item: PaletteItem | undefined): void {
    if (!item) return;
    if (item.id !== 'search-jobs') pushRecent(item.id);
    this.close();
    void Promise.resolve(item.run()).then(
      () => tutorialSignal('palette:ran'),
      () => announce(`Couldn't run ${item.title}`),
    );
  }

  private activeIndex(list: readonly PaletteItem[]): number {
    if (!list.length) return -1;
    const i = this.activeKey === null ? -1 : list.findIndex((it) => it.id === this.activeKey);
    return i < 0 ? 0 : i;
  }

  private renderOption(item: PaletteItem, i: number, active: number) {
    return html`<div
      role="option"
      id="pal-opt-${i}"
      aria-selected=${i === active ? 'true' : 'false'}
      data-id=${item.id}
      @mousemove=${() => {
        if (this.activeKey !== item.id) this.activeKey = item.id;
      }}
      title=${item.hint ? `${item.title}: ${item.hint}` : item.title}
      @click=${() => this.runItem(item)}
    >
      <sl-icon class="kind" name=${GROUP_ICONS[item.group]} aria-hidden="true"></sl-icon>
      <span class="text"><span class="title">${item.title}</span>${item.hint ? html`<span class="hint">${item.hint}</span>` : nothing}</span>
      ${item.recent ? html`<sl-tag size="small" class="tag">Recent</sl-tag>` : this.query.trim() ? html`<sl-tag size="small" class="tag">${item.group}</sl-tag>` : nothing}
    </div>`;
  }

  private renderList(list: PaletteItem[]) {
    const active = this.activeIndex(list);
    if (this.query.trim()) {
      const hits = list.filter((r) => r.id !== 'search-jobs').length;
      return html`${hits ? nothing : html`<div class="none" role="presentation">No results for '${this.query.trim()}'.</div>`}${list.map((it, i) => this.renderOption(it, i, active))}`;
    }
    // No query: one group per heading; recent picks first under "Recent".
    const sections: Array<{ label: string; items: Array<[PaletteItem, number]> }> = [];
    const recent = list.flatMap((it, i): Array<[PaletteItem, number]> => (it.recent ? [[it, i]] : []));
    if (recent.length) sections.push({ label: 'Recent', items: recent });
    for (const g of GROUPS as readonly Group[]) {
      const items = list.flatMap((it, i): Array<[PaletteItem, number]> => (!it.recent && it.group === g ? [[it, i]] : []));
      if (items.length) sections.push({ label: g, items });
    }
    return sections.map(
      (s) => html`<div class="group" role="group" aria-label=${s.label}>
        <div class="gh" aria-hidden="true">${s.label}</div>
        ${s.items.map(([it, i]) => this.renderOption(it, i, active))}
      </div>`,
    );
  }

  override render() {
    const list = this.open ? this.results : [];
    const activeIndex = this.activeIndex(list);
    const activeId = activeIndex >= 0 ? `pal-opt-${activeIndex}` : '';
    return html`
      <sl-tooltip content="Go to a stage, run an action, open a resume or a job (${SHORTCUT_LABEL})"
        ><button
        type="button"
        class="btn ghost sm trigger"
        data-testid="palette-open"
        data-tutorial="palette-open"
        aria-haspopup="dialog"
        aria-label="Search or jump (${SHORTCUT_LABEL})"
        aria-keyshortcuts="Meta+K Control+K"
        @click=${() => this.show()}
      >
        <sl-icon name="search" aria-hidden="true"></sl-icon><span class="label">Search or jump</span><kbd>${SHORTCUT_LABEL}</kbd>
      </button></sl-tooltip
      >
      <dialog
        aria-label="Search or jump"
        aria-modal="true"
        data-testid="palette"
        @cancel=${(e: Event) => {
          e.preventDefault();
          this.close();
        }}
        @click=${(e: Event) => {
          // A click on the backdrop (the dialog box itself, outside its content) closes it.
          if (e.target === this.dialog) this.close();
        }}
      >
        ${this.open
          ? html`<div class="head">
                <label for="pal-input">Search or jump to a stage, action, resume or job</label>
                <input
                  id="pal-input"
                  data-testid="palette-input"
                  data-tutorial="palette-input"
                  role="combobox"
                  aria-label="Search or jump"
                  aria-expanded="true"
                  aria-controls="pal-list"
                  aria-autocomplete="list"
                  aria-activedescendant=${activeId || nothing}
                  autocomplete="off"
                  spellcheck="false"
                  maxlength="200"
                  placeholder="Type to search: inbox, rust, preferences…"
                  .value=${this.query}
                  @input=${(e: Event) => this.onInput(e)}
                  @keydown=${(e: KeyboardEvent) => this.onKey(e)}
                />
              </div>
              <hud-coach-inline></hud-coach-inline>
              <div class="list" role="listbox" id="pal-list" aria-label="Results">${this.renderList(list)}</div>
              ${this.loading
                ? html`<p class="status" role="status"><span>Loading your resumes, jobs and saved searches…</span></p>`
                : this.loadError
                  ? html`<p class="status err" role="alert">
                      <span>Couldn't load your resumes and jobs: ${this.loadError}</span>
                      <button type="button" class="btn sm" @click=${() => void this.load()}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button>
                    </p>`
                  : nothing}
              <div class="foot" aria-hidden="true">
                <span><kbd>↑</kbd> <kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span>
              </div>`
          : nothing}
      </dialog>
    `;
  }
}

/**
 * Opened from nowhere (the page body): focus goes to the shown stage's heading, else #main, so it is
 * not dropped on body (round 12, a9-4).
 */
function focusStage(): void {
  const main = document.getElementById('main');
  if (!main) return;
  const shown = (el: Element) => el instanceof HTMLElement && el.getClientRects().length > 0;
  for (const stage of main.querySelectorAll<HTMLElement>('[data-testid^="view-"]')) {
    if (!shown(stage)) continue;
    const h1 = (stage.shadowRoot ?? stage).querySelector<HTMLElement>('h1');
    if (h1 && shown(h1)) {
      if (!h1.hasAttribute('tabindex')) h1.tabIndex = -1;
      h1.focus();
      if (deepActiveElement() === h1) return;
    }
  }
  main.focus();
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-palette': HudPalette;
  }
}
