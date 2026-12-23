import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { live } from 'lit/directives/live.js';
import { api, isAbort } from '../../api';
import { toasts } from '../../lib/toast';
import { plural } from '../../lib/format';
import { accessWords, categoryLabel, groupPortals, hostOf, portalMatches, portalStatus, type PortalItem } from './portals-model';
import '../../components/hud-state';
import '../../components/hud-error';
import '../../components/hud-chip';
import '@shoelace-style/shoelace/dist/components/switch/switch.js';
import '@shoelace-style/shoelace/dist/components/select/select.js';
import '@shoelace-style/shoelace/dist/components/option/option.js';
import '@shoelace-style/shoelace/dist/components/radio-group/radio-group.js';
import '@shoelace-style/shoelace/dist/components/radio-button/radio-button.js';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';
import type SlSwitch from '@shoelace-style/shoelace/dist/components/switch/switch.js';
import { echoInput } from './tab-kit';
import { onSandboxChange } from '../../lib/sandbox-events';
import { tutorialSignal } from '../../tutorials/signals';
import { serveGoto } from '../../lib/goto';
import '../../components/hud-info-tip';
import './hud-settings-companies';
import './hud-settings-aggregators';
import './hud-settings-hard-pages';

interface Watch {
  text?: string;
  boards?: unknown[];
  invalid?: string[];
}

const SEARCH_DEBOUNCE_MS = 120;

/** The "all" option of a filter (sl-option values may not be empty). */
const ALL = 'all';

/**
 * Settings → Job sources: the portal catalogue (search, category and on/off filters, a switch per
 * portal with busy, error and Retry, its access mode and last fetch), the company boards
 * (`hud-settings-companies`, job-index) and the company watchlist.
 */
@customElement('hud-settings-sources')
export class HudSettingsSources extends LitElement {
  @property({ type: Boolean }) active = false;
  @state() private items: PortalItem[] | null = null;
  @state() private categories: string[] = [];
  @state() private enabledCount = 0;
  @state() private loadError = '';
  @state() private needle = '';
  @state() private cat = '';
  @state() private show = '';
  @state() private busy = new Set<string>();
  @state() private errors = new Map<string, { message: string; want: boolean }>();
  @state() private live = '';
  @state() private watchNote = '';
  /** Lines of the saved watchlist the server did not understand (a warning, not an error). */
  @state() private watchBad: string[] = [];
  @state() private watchSaving = false;
  @state() private watchError = '';
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  /** The watchlist textarea holds typed text not saved yet: a reload must not overwrite it. */
  private watchDirty = false;
  private offSandbox: (() => void) | null = null;
  private keptWatch: string | null = null;

  override createRenderRoot() {
    return this;
  }

  private offGoto: (() => void) | null = null;
  /** The saved watchlist has been read once (Go to item waits for it). */
  private watchLoaded = false;

  override connectedCallback(): void {
    super.connectedCallback();
    // Go to item (harden-assistant H5): a watchlist card selects its company's line.
    this.offGoto = serveGoto(this, ['watchlist'], () => this.watchLoaded, async (t) => {
      await this.updateComplete;
      const ta = this.querySelector<HTMLTextAreaElement>('#jobs-watchlist');
      if (!ta) return false;
      ta.scrollIntoView?.({ block: 'center' });
      ta.focus({ preventScroll: true });
      const want = (t.id ?? '').trim().toLowerCase();
      if (!want || want === 'watchlist') return true;
      let at = 0;
      for (const line of ta.value.split('\n')) {
        if (line.trim().toLowerCase() === want) {
          const start = at + (line.length - line.trimStart().length);
          ta.setSelectionRange(start, start + line.trim().length);
          return true;
        }
        at += line.length + 1;
      }
      return false;
    });
    // A tutorial's sandbox turned on or off (design D28): switches and watchlist text from the other
    // side are dropped, and the real catalogue and watchlist are loaded again.
    this.offSandbox = onSandboxChange((on) => {
      const ta0 = this.querySelector<HTMLTextAreaElement>('#jobs-watchlist');
      // Unsaved watchlist text is kept aside during the tutorial and put back after.
      if (on && this.watchDirty && ta0 && this.keptWatch === null) this.keptWatch = ta0.value;
      const back = on ? null : this.keptWatch;
      if (!on) this.keptWatch = null;
      this.errors = new Map();
      this.watchError = '';
      this.watchDirty = false;
      this.needle = '';
      this.cat = '';
      const search = this.querySelector<HTMLInputElement>('#portals-search');
      if (search) search.value = '';
      const ta = this.querySelector<HTMLTextAreaElement>('#jobs-watchlist');
      if (ta) {
        ta.value = back ?? '';
        this.watchDirty = back !== null;
        ta.blur();
      }
      if (this.active) {
        void this.load();
        void this.loadWatch();
      }
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offSandbox?.();
    this.offGoto?.();
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('active') && this.active) {
      void this.load();
      void this.loadWatch();
    }
  }

  private async load(): Promise<void> {
    try {
      const v = await api.portals.list();
      this.items = v.portals as unknown as PortalItem[];
      this.categories = (v.categories as string[]) ?? [];
      this.enabledCount = v.enabled_count;
      this.loadError = '';
    } catch (e) {
      // A demo answer cancelled when the tutorial ended is not a failure (r12 a8-1).
      if (isAbort(e)) return;
      this.loadError = e instanceof Error ? e.message : String(e);
    }
  }

  private async loadWatch(): Promise<void> {
    try {
      const w = (await api.jobs.watchlist()) as Watch;
      const ta = this.querySelector<HTMLTextAreaElement>('#jobs-watchlist');
      // Only fill the field while it holds no draft: reopening the tab must keep unsaved text.
      if (ta && !this.watchDirty && !ta.matches(':focus')) {
        ta.value = w.text ?? '';
      }
      this.watchNote = this.noteOf(w);
      this.watchBad = w.invalid ?? [];
    } catch {
      // The watchlist field still works; saving reports any problem.
    } finally {
      this.watchLoaded = true;
    }
  }

  private noteOf(w: Watch): string {
    return `${plural((w.boards ?? []).length, 'company', 'companies')} watched`;
  }

  private async saveWatch(): Promise<void> {
    if (this.watchSaving) return;
    this.watchSaving = true;
    this.watchError = '';
    try {
      const text = this.querySelector<HTMLTextAreaElement>('#jobs-watchlist')?.value ?? '';
      const w = (await api.jobs.saveWatchlist({ text })) as Watch;
      this.watchNote = this.noteOf(w);
      this.watchBad = w.invalid ?? [];
      // Text typed while the save was in flight stays a draft.
      if ((this.querySelector<HTMLTextAreaElement>('#jobs-watchlist')?.value ?? '') === text) this.watchDirty = false;
      toasts.show({ message: 'Watchlist saved', variant: 'ok', key: 'watchlist' });
      await this.updateComplete;
      tutorialSignal('settings:watchlist-saved');
    } catch (e) {
      this.watchError = e instanceof Error ? e.message : String(e);
    } finally {
      this.watchSaving = false;
    }
  }

  private async setPortal(id: string, on: boolean, focus: 'switch' | 'retry' = 'switch'): Promise<void> {
    const p = this.items?.find((x) => x.id === id);
    if (!p || this.busy.has(id)) return;
    this.busy = new Set([...this.busy, id]);
    const errors = new Map(this.errors);
    errors.delete(id);
    this.errors = errors;
    let failed = false;
    try {
      const r = await api.portals.setEnabled(id, { enabled: on });
      const fresh = r.portal as unknown as PortalItem;
      this.items = (this.items ?? []).map((x) => (x.id === id ? { ...x, ...fresh } : x));
      // A tutorial's demo answer has no count (nothing is stored): count what is on here.
      this.enabledCount = typeof r.enabled_count === 'number' ? r.enabled_count : this.items.filter((x) => x.enabled).length;
      this.say(`${p.name} is ${on ? 'on' : 'off'}${p.access === 'feed' ? (on ? ': searched from now on' : ': no longer searched') : ''}.`);
    } catch (e) {
      failed = true;
      const msg = e instanceof Error ? e.message : String(e);
      this.errors = new Map(this.errors).set(id, { message: msg, want: on });
      this.say(`${p.name} was not saved: ${msg}`);
    } finally {
      const b = new Set(this.busy);
      b.delete(id);
      this.busy = b;
    }
    await this.updateComplete;
    const row = this.querySelector(`[data-testid="portal-row"][data-portal-id="${CSS.escape(id)}"]`);
    if (failed) {
      // Retry is inside the row's hud-error (audit round 5, T2).
      row?.querySelector<HTMLElement & { focusRetry: () => void }>('[data-testid="portal-error"]')?.focusRetry();
      return;
    }
    const target = row?.querySelector<SlSwitch>('sl-switch[data-testid="portal-switch"]');
    if (focus === 'retry' || this.matches(':focus-within')) target?.focus();
    tutorialSignal('settings:portal-switched');
  }

  private say(text: string): void {
    this.live = '';
    setTimeout(() => (this.live = text), 30);
  }

  private onSearch(e: Event): void {
    const v = (e.target as HTMLInputElement).value;
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => (this.needle = v), SEARCH_DEBOUNCE_MS);
  }

  private row(p: PortalItem, group: string) {
    const metaId = `portal-meta-${p.id}`;
    const [mode, how] = accessWords(p);
    const host = hostOf(p.url);
    const busy = this.busy.has(p.id);
    const err = this.errors.get(p.id);
    const status = portalStatus(p);
    const others = p.categories
      .filter((c) => c !== group)
      .map(categoryLabel)
      .filter((c) => c !== p.region);
    // Polish G7 (p6-12): the name (on its switch) leads; access is a toned chip, the rest is muted.
    return html`<div class="portal-row ${p.enabled ? 'on' : ''}" data-testid="portal-row" data-portal-id=${p.id} aria-busy=${busy ? 'true' : 'false'}>
      <sl-switch
        class="portal-switch"
        data-testid="portal-switch"
        data-tutorial="sources-switch"
        .checked=${live(!!p.enabled)}
        ?disabled=${busy}
        @sl-change=${(e: Event) => void this.setPortal(p.id, (e.target as SlSwitch).checked)}
        ><span class="portal-name">${p.name}</span><span class="sr-only">, ${mode}: ${how}</span></sl-switch
      >
      <div class="portal-access" data-testid="portal-access" data-tutorial="sources-access" id=${metaId}>
        <hud-chip tone=${p.access === 'feed' ? 'ok' : 'neutral'}>${mode}</hud-chip><span>${how}</span>
        ${p.no_automation
          ? html`<sl-tooltip content="Its terms forbid scraping or automated access, so it is never fetched"
              ><hud-chip tone="warn" tabindex="0" aria-label="Never fetched: its terms forbid scraping or automated access">never fetched (its terms)</hud-chip></sl-tooltip
            >`
          : nothing}
      </div>
      <div class="portal-meta">
        <span>${p.region}</span>
        <a href=${p.url} target="_blank" rel="noopener noreferrer" aria-label="Open ${p.name} (${host}) in a new tab"
          ><span>${host}</span> <sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon
        ></a>
      </div>
      ${others.length ? html`<div class="portal-note">also ${others.join(', ')}</div>` : nothing}
      ${status
        ? status.full
          ? html`<sl-tooltip content=${status.full}><div class="portal-status ${status.tone}" data-testid="portal-status" tabindex="0">${status.text}</div></sl-tooltip>`
          : html`<div class="portal-status ${status.tone}" data-testid="portal-status">${status.text}</div>`
        : nothing}
      ${p.note ? html`<div class="portal-note">${p.note}</div>` : nothing} ${p.access === 'feed' && p.terms ? html`<div class="portal-note">${p.terms}</div>` : nothing}
      ${busy ? html`<div class="portal-note" role="status"><span class="spin" aria-hidden="true"></span> Saving…</div>` : nothing}
      ${err
        ? html`<hud-error variant="banner" no-dismiss data-testid="portal-error" retry-testid="portal-retry" heading="Not saved" message=${err.message} @hud-retry=${() => void this.setPortal(p.id, err.want, 'retry')}></hud-error>`
        : nothing}
    </div>`;
  }

  private renderList() {
    if (!this.items) {
      return this.loadError
        ? html`<hud-error variant="block" heading="Couldn't load the job portals" message=${this.loadError} data-testid="portals-load-error" @hud-retry=${() => void this.load()}></hud-error>`
        : html`<hud-state kind="loading" heading="Loading the job portals…"></hud-state>`;
    }
    const shown = this.items.filter((p) => portalMatches(p, this.needle, this.cat, this.show));
    if (!shown.length) {
      return html`<div class="empty">
        <p>No portal matches. Clear the search or pick another category.</p>
        <button
          type="button"
          class="btn sm"
          @click=${() => {
            this.needle = '';
            this.cat = '';
            this.show = '';
            const s = this.querySelector<HTMLInputElement>('#portals-search');
            if (s) s.value = '';
          }}
        >
          Clear filters
        </button>
      </div>`;
    }
    return groupPortals(shown, this.categories, this.cat).map(
      ([c, ps], i) => html`<section class="portal-group" aria-labelledby="pg-${c}" ?data-tutorial-result=${i === 0}>
        <h3 id="pg-${c}">${categoryLabel(c)} <span class="tag">${ps.filter((p) => p.enabled).length} of ${ps.length} on</span></h3>
        <div class="portal-grid">${ps.map((p) => this.row(p, c))}</div>
      </section>`,
    );
  }

  override render() {
    return html`<section class="panel" data-testid="portals-panel" aria-labelledby="h-portals">
        <h2 id="h-portals">Job portals <span class="tag" data-testid="portals-count">${this.items ? `${this.enabledCount} of ${this.items.length} on` : ''}</span></h2>
        <p class="hint">
          <b>Feeds</b> get your search words only; nothing else leaves this computer.<hud-info-tip
            label="About feeds and search links"
            text="Switched-on feeds are searched with your search words only (nothing else leaves this computer), politely: cached for 10 minutes and rate-limited. Search links appear under Jobs → “Also search on…” and open the portal in a new tab with your query filled in. Sites whose terms forbid automated access are only ever links."
          ></hud-info-tip>
        </p>
        <div class="portals-bar">
          <div class="field portals-find">
            <label class="field-label" for="portals-search">Find a portal</label>
            <input id="portals-search" class="field-input" data-testid="portals-search" data-tutorial="sources-search" type="search" maxlength="60" placeholder="Name, region or category" aria-controls="portals-list" @input=${this.onSearch} />
          </div>
          <sl-select
            class="portals-cat"
            id="portals-category"
            data-testid="portals-category"
            label="Category"
            hoist
            aria-controls="portals-list"
            .value=${this.cat || ALL}
            @sl-change=${(e: Event) => {
              const v = echoInput(e);
              this.cat = v === ALL ? '' : v;
            }}
          >
            <sl-option value=${ALL}>All categories</sl-option>
            ${this.categories.map((c) => html`<sl-option value=${c}>${categoryLabel(c)}</sl-option>`)}
          </sl-select>
          <sl-radio-group
            class="portals-show"
            id="portals-show"
            data-testid="portals-show"
            label="Show"
            name="portals-show"
            aria-controls="portals-list"
            .value=${this.show || ALL}
            @sl-change=${(e: Event) => {
              const v = echoInput(e);
              this.show = v === ALL ? '' : v;
            }}
          >
            <sl-radio-button value=${ALL} data-testid="portals-show-all">All</sl-radio-button>
            <sl-radio-button value="on" data-testid="portals-show-on">On</sl-radio-button>
            <sl-radio-button value="off" data-testid="portals-show-off">Off</sl-radio-button>
          </sl-radio-group>
        </div>
        <div class="sr-only" data-testid="portals-live" role="status" aria-live="polite">${this.live}</div>
        <div id="portals-list" data-testid="portals-list" aria-busy=${this.items ? 'false' : 'true'}>${this.renderList()}</div>
      </section>
      <hud-settings-companies .active=${this.active}></hud-settings-companies>
      <hud-settings-aggregators .active=${this.active}></hud-settings-aggregators>
      <hud-settings-hard-pages .active=${this.active}></hud-settings-hard-pages>
      <section class="panel" aria-labelledby="h-watch">
        <h2 id="h-watch">Company watchlist</h2>
        <p class="hint" id="jobs-watchlist-hint">
          One per line: <code>greenhouse:company</code>, <code>lever:company</code>, <code>ashby:company</code> or a board link.<hud-info-tip
            label="About watchlist lines"
            text="One per line: greenhouse:company, lever:company, ashby:company, or a board link (boards.greenhouse.io/…, jobs.lever.co/…, jobs.ashbyhq.com/…, EU boards too)."
          ></hud-info-tip>
        </p>
        <div class="field">
          <label class="field-label" for="jobs-watchlist">Companies to watch</label>
          <textarea id="jobs-watchlist" class="field-input" data-size="md" data-testid="jobs-watchlist" data-tutorial="sources-watchlist" @input=${() => (this.watchDirty = true)} aria-describedby="jobs-watchlist-hint jobs-watchlist-note${this.watchBad.length ? ' jobs-watchlist-bad' : ''}" placeholder=${'greenhouse:stripe\nlever:netflix\nashby:ramp'}></textarea>
        </div>
        ${this.watchBad.length
          ? html`<p class="tone-warn" id="jobs-watchlist-bad" data-testid="jobs-watchlist-bad" role="status">
              <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon><span>${plural(this.watchBad.length, 'line')} not understood: ${this.watchBad.slice(0, 3).join('; ')}${this.watchBad.length > 3 ? '…' : ''}. Each line needs a board and a company, or a board link.</span>
            </p>`
          : nothing}
        ${this.watchError
          ? html`<hud-error variant="banner" heading="Watchlist not saved" message=${this.watchError} @hud-retry=${() => void this.saveWatch()} @hud-dismiss=${() => (this.watchError = '')}></hud-error>`
          : nothing}
        <div class="actions">
          <button type="button" class="btn primary" data-testid="jobs-watchlist-save" data-tutorial="sources-watchlist-save" aria-busy=${this.watchSaving ? 'true' : 'false'} ?disabled=${this.watchSaving} @click=${() => void this.saveWatch()}>
            ${this.watchSaving ? html`<span class="spin" aria-hidden="true"></span>Saving…` : 'Save watchlist'}
          </button>
          <span class="note" id="jobs-watchlist-note" role="status">${this.watchNote}</span>
        </div>
      </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-settings-sources': HudSettingsSources;
  }
}
