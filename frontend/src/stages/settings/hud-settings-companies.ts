import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { live } from 'lit/directives/live.js';
import { INTERVAL_CHOICES } from '../jobs/index-model';
import { api, isAbort } from '../../api';
import { toasts } from '../../lib/toast';
import { plural } from '../../lib/format';
import {
  categoryLabel,
  companyMatches,
  confirmText,
  groupCompanies,
  lastRunText,
  progressText,
  statusLine,
  type Candidate,
  type CompanyItem,
  type IndexRun,
  type RefreshProgress,
} from './companies-model';
import { echoInput } from './tab-kit';
import '../../components/hud-state';
import '../../components/hud-error';
import '../../components/hud-chip';
import '../../components/hud-info-tip';
import '@shoelace-style/shoelace/dist/components/switch/switch.js';
import '@shoelace-style/shoelace/dist/components/select/select.js';
import '@shoelace-style/shoelace/dist/components/option/option.js';
import '@shoelace-style/shoelace/dist/components/radio-group/radio-group.js';
import '@shoelace-style/shoelace/dist/components/radio-button/radio-button.js';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import type SlSwitch from '@shoelace-style/shoelace/dist/components/switch/switch.js';

/** The "all" option of a filter (sl-option values may not be empty). */
const ALL = 'all';
const SEARCH_DEBOUNCE_MS = 120;
/** How often a running refresh is polled. */
const POLL_MS = 800;

const ABOUT =
  'Each company’s whole board is read from its public job-board API (Greenhouse, Lever, Ashby, Workable or SmartRecruiters): only the board name is sent, never your search, place or profile. Its open roles join your Jobs results. The starter list was checked by hand; add any other company by name or careers link.';
const ABOUT_REFRESH =
  'Refresh asks every switched-on board once, one request per second per job site, and unchanged boards answer in a few bytes. A role missing from its board twice in a row is closed and leaves your results. A board that fails waits longer before the next try (up to a day).';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Settings → Job sources → Companies (job-index phase A): the company boards whose open roles join
 * Jobs, grouped by category with search, category and status filters; a switch per company (busy,
 * inline error with Retry), Remove with Undo, Retry for a failing board, Add company with a confirm
 * card, and Refresh companies with progress and Cancel.
 */
@customElement('hud-settings-companies')
export class HudSettingsCompanies extends LitElement {
  @property({ type: Boolean }) active = false;
  @state() private items: CompanyItem[] | null = null;
  @state() private categories: string[] = [];
  @state() private loadError = '';
  @state() private needle = '';
  @state() private cat = '';
  @state() private show = '';
  /** Company id -> what it is doing ("Saving…", "Checking the board…"). */
  @state() private busy = new Map<number, string>();
  @state() private errors = new Map<number, { heading: string; message: string; retry: () => void }>();
  @state() private restoring = false;
  @state() private addText = '';
  @state() private addError = '';
  @state() private finding = false;
  @state() private saving = false;
  @state() private candidate: Candidate | null = null;
  @state() private already: { id: number; removed: boolean; name: string } | null = null;
  @state() private progress: RefreshProgress | null = null;
  @state() private cancelling = false;
  @state() private lastRun: IndexRun | null = null;
  @state() private live = '';
  /** job-index phase B: the background refresh interval (hours), its save state and error. */
  @state() private interval: number | null = null;
  @state() private intervalBusy = false;
  @state() private intervalError = '';
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;

  override createRenderRoot() {
    return this;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.stopPoll();
    if (this.searchTimer) clearTimeout(this.searchTimer);
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('active') && this.active) void this.load();
  }

  private async loadInterval(): Promise<void> {
    try {
      this.interval = (await api.jobsIndex.settings()).interval_hours;
    } catch {
      // No index settings on this server: the interval stays hidden.
      this.interval = null;
    }
  }

  private async saveInterval(hours: number): Promise<void> {
    if (!Number.isInteger(hours) || hours === this.interval) return;
    const before = this.interval;
    this.interval = hours;
    this.intervalBusy = true;
    this.intervalError = '';
    try {
      await api.jobsIndex.saveSettings({ interval_hours: hours });
      this.say(`The index refreshes every ${hours} h.`);
    } catch (e) {
      this.interval = before;
      this.intervalError = errText(e);
    } finally {
      this.intervalBusy = false;
    }
  }

  private async load(): Promise<void> {
    void this.loadInterval();
    try {
      const v = await api.companies.list();
      this.items = v.companies as unknown as CompanyItem[];
      this.categories = v.categories ?? [];
      this.lastRun = (v.last_run as unknown as IndexRun | null) ?? this.lastRun;
      this.loadError = '';
      if (v.refresh && !this.pollTimer) {
        this.progress = v.refresh as unknown as RefreshProgress;
        this.schedulePoll();
      }
    } catch (e) {
      if (isAbort(e)) return;
      this.loadError = errText(e);
    }
  }

  private say(text: string): void {
    this.live = '';
    setTimeout(() => (this.live = text), 30);
  }

  private replace(c: CompanyItem): void {
    this.items = (this.items ?? []).map((x) => (x.id === c.id ? c : x));
  }

  private setBusy(id: number, on: boolean, label = 'Saving…'): void {
    const b = new Map(this.busy);
    if (on) b.set(id, label);
    else b.delete(id);
    this.busy = b;
  }

  private setError(id: number, err: { heading: string; message: string; retry: () => void } | null): void {
    const m = new Map(this.errors);
    if (err) m.set(id, err);
    else m.delete(id);
    this.errors = m;
  }

  private row(id: number): HTMLElement | null {
    return this.querySelector<HTMLElement>(`[data-testid="company-row"][data-company-id="${id}"]`);
  }

  // ---------------------------------------------------------------- row actions

  private async setEnabled(c: CompanyItem, on: boolean): Promise<void> {
    if (this.busy.has(c.id)) return;
    this.setBusy(c.id, true);
    this.setError(c.id, null);
    let failed = false;
    try {
      const r = await api.companies.setEnabled(c.id, { enabled: on });
      this.replace(r.company as unknown as CompanyItem);
      this.say(`${c.name} ${on ? 'is on: fetched on the next refresh' : 'is paused: its roles leave your results'}.`);
    } catch (e) {
      failed = true;
      this.setError(c.id, { heading: 'Not saved', message: errText(e), retry: () => void this.setEnabled(c, on) });
      this.say(`${c.name} was not saved: ${errText(e)}`);
    } finally {
      this.setBusy(c.id, false);
    }
    await this.updateComplete;
    const row = this.row(c.id);
    if (failed) row?.querySelector<HTMLElement & { focusRetry?: () => void }>('[data-testid="company-error"]')?.focusRetry?.();
  }

  private async removeCompany(c: CompanyItem): Promise<void> {
    if (this.busy.has(c.id)) return;
    this.setBusy(c.id, true);
    this.setError(c.id, null);
    try {
      const r = await api.companies.remove(c.id);
      this.items = (this.items ?? []).filter((x) => x.id !== c.id);
      const undo = (r.undo ?? { id: c.id }) as Record<string, unknown>;
      toasts.show({ message: `Removed ${c.name}`, variant: 'info', key: `company-removed-${c.id}`, action: { label: 'Undo', run: () => void this.restore(c, undo) } });
      this.say(`Removed ${c.name}. Undo is on the message at the bottom.`);
      await this.updateComplete;
      this.querySelector<HTMLElement>('#company-add')?.focus();
    } catch (e) {
      this.setError(c.id, { heading: 'Not removed', message: errText(e), retry: () => void this.removeCompany(c) });
    } finally {
      this.setBusy(c.id, false);
    }
  }

  private async restore(c: Pick<CompanyItem, 'id' | 'name'>, undo: Record<string, unknown> = {}): Promise<void> {
    if (this.restoring) return;
    this.restoring = true;
    try {
      await api.companies.restore(c.id, undo);
      toasts.show({ message: `${c.name} is back`, variant: 'ok', key: `company-removed-${c.id}` });
      this.say(`${c.name} is back in your list.`);
      await this.load();
    } catch (e) {
      toasts.show({ message: `${c.name} was not restored: ${errText(e)}`, variant: 'error', key: `company-removed-${c.id}`, action: { label: 'Retry', run: () => void this.restore(c, undo) } });
    } finally {
      this.restoring = false;
    }
  }

  private async retry(c: CompanyItem): Promise<void> {
    if (this.busy.has(c.id)) return;
    this.setBusy(c.id, true, 'Checking the board…');
    this.setError(c.id, null);
    let failed = false;
    try {
      const r = await api.companies.retry(c.id);
      const fresh = r.company as unknown as CompanyItem;
      this.replace(fresh);
      this.say(`${c.name}: ${statusLine(fresh).text}`);
    } catch (e) {
      failed = true;
      this.setError(c.id, { heading: "The board didn't answer", message: errText(e), retry: () => void this.retry(c) });
    } finally {
      this.setBusy(c.id, false);
    }
    await this.updateComplete;
    const row = this.row(c.id);
    if (failed) row?.querySelector<HTMLElement & { focusRetry?: () => void }>('[data-testid="company-error"]')?.focusRetry?.();
    else row?.querySelector<HTMLElement>('[data-testid="company-retry"], [data-testid="company-remove"]')?.focus();
  }

  private async restoreSeed(): Promise<void> {
    try {
      const r = await api.companies.restoreSeed();
      toasts.show({ message: `${plural(r.restored, 'starter company', 'starter companies')} back`, variant: 'ok', key: 'companies-seed' });
      await this.load();
    } catch (e) {
      toasts.show({ message: `The starter list was not restored: ${errText(e)}`, variant: 'error', key: 'companies-seed' });
    }
  }

  // ---------------------------------------------------------------- Add company

  private async find(e?: Event): Promise<void> {
    e?.preventDefault();
    if (this.finding || this.saving) return;
    const input = this.addText.trim();
    this.candidate = null;
    this.already = null;
    if (!input) {
      this.addError = 'Type a company name, its careers link or ats:slug.';
      this.querySelector<HTMLInputElement>('#company-add')?.focus();
      return;
    }
    this.addError = '';
    this.finding = true;
    try {
      const r = await api.companies.resolve({ input });
      this.candidate = r.candidate as unknown as Candidate;
      this.already = (r.already as unknown as { id: number; removed: boolean; name: string } | null) ?? null;
      await this.updateComplete;
      const card = this.querySelector<HTMLElement>('[data-testid="company-confirm"]');
      (card?.querySelector<HTMLElement>('[data-testid="company-confirm-add"], [data-testid="company-confirm-restore"]') ?? card)?.focus();
    } catch (err) {
      this.addError = errText(err);
      await this.updateComplete;
      this.querySelector<HTMLInputElement>('#company-add')?.focus();
    } finally {
      this.finding = false;
    }
  }

  private cancelAdd(): void {
    this.candidate = null;
    this.already = null;
    void this.updateComplete.then(() => this.querySelector<HTMLInputElement>('#company-add')?.focus());
  }

  private async confirmAdd(): Promise<void> {
    const c = this.candidate;
    if (!c || this.saving) return;
    this.saving = true;
    try {
      await api.companies.add({ ats: c.ats, slug: c.slug, name: c.name });
      toasts.show({ message: `Added ${c.name}: fetched on the next refresh`, variant: 'ok', key: 'company-added' });
      this.say(`Added ${c.name}.`);
      this.candidate = null;
      this.already = null;
      this.addText = '';
      const input = this.querySelector<HTMLInputElement>('#company-add');
      if (input) input.value = '';
      await this.load();
      await this.updateComplete;
      input?.focus();
    } catch (err) {
      this.addError = errText(err);
    } finally {
      this.saving = false;
    }
  }

  // ---------------------------------------------------------------- refresh

  private stopPoll(): void {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  private schedulePoll(ms = POLL_MS): void {
    this.stopPoll();
    this.pollTimer = setTimeout(() => void this.poll(), ms);
  }

  private async poll(): Promise<void> {
    this.pollTimer = null;
    try {
      const s = await api.jobsIndex.status();
      if (s.running && s.progress) {
        this.progress = s.progress as unknown as RefreshProgress;
        this.cancelling = s.cancelling;
        this.schedulePoll();
        return;
      }
      this.progress = null;
      this.cancelling = false;
      this.lastRun = (s.last_run as unknown as IndexRun | null) ?? this.lastRun;
      if (this.lastRun) this.say(lastRunText(this.lastRun));
      await this.load();
    } catch (e) {
      if (isAbort(e)) return;
      // A missed poll is retried; the refresh goes on on the server.
      this.schedulePoll(POLL_MS * 3);
    }
  }

  private async refresh(): Promise<void> {
    if (this.progress) return;
    try {
      const r = await api.jobsIndex.refresh();
      this.progress = (r.progress as unknown as RefreshProgress) ?? { total: 0, done: 0, started_ms: Date.now(), new: 0, closed: 0, errors: 0 };
      this.say(r.joined ? 'A refresh is already running: showing it.' : 'Refreshing your companies.');
      this.schedulePoll(150);
    } catch (e) {
      toasts.show({ message: `Refresh didn't start: ${errText(e)}`, variant: 'error', key: 'companies-refresh' });
    }
  }

  private async cancel(): Promise<void> {
    this.cancelling = true;
    try {
      await api.jobsIndex.cancel();
      this.say('Stopping after the boards in flight. Everything fetched so far is kept.');
    } catch (e) {
      this.cancelling = false;
      toasts.show({ message: `Couldn't cancel: ${errText(e)}`, variant: 'error', key: 'companies-refresh' });
    }
  }

  // ---------------------------------------------------------------- render

  private onSearch(e: Event): void {
    const v = (e.target as HTMLInputElement).value;
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => (this.needle = v), SEARCH_DEBOUNCE_MS);
  }

  private clearFilters(): void {
    this.needle = '';
    this.cat = '';
    this.show = '';
    const s = this.querySelector<HTMLInputElement>('#companies-search');
    if (s) s.value = '';
  }

  private renderRow(c: CompanyItem) {
    const busyLabel = this.busy.get(c.id);
    const busy = busyLabel !== undefined;
    const err = this.errors.get(c.id);
    const st = statusLine(c);
    const failing = c.status === 'failing' || c.status === 'gone';
    const statusEl = html`<div class="portal-status ${st.tone}" data-testid="company-status" tabindex=${st.full ? '0' : nothing}>${st.text}</div>`;
    return html`<div class="portal-row company-row ${c.enabled ? 'on' : ''}" data-testid="company-row" data-slug=${c.slug} data-company-id=${String(c.id)} aria-busy=${busy ? 'true' : 'false'}>
      <sl-switch class="portal-switch" data-testid="company-switch" .checked=${live(!!c.enabled)} ?disabled=${busy} @sl-change=${(e: Event) => void this.setEnabled(c, (e.target as SlSwitch).checked)}
        ><span class="portal-name">${c.name}</span><span class="sr-only">, ${c.enabled ? 'fetched' : 'paused'}</span></sl-switch
      >
      <div class="portal-access">
        <hud-chip tone="neutral">${c.ats_label || c.ats}</hud-chip>
        ${c.watched ? html`<hud-chip tone="info">watched</hud-chip>` : nothing}
      </div>
      <div class="portal-meta">
        ${c.region ? html`<span>${c.region}</span>` : nothing}
        ${c.board_url
          ? html`<a href=${c.board_url} target="_blank" rel="noopener noreferrer" aria-label="Open the ${c.name} job board in a new tab"><span>Board</span> <sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon></a>`
          : nothing}
      </div>
      ${st.full ? html`<sl-tooltip content=${st.full}>${statusEl}</sl-tooltip>` : statusEl}
      ${busy ? html`<div class="portal-note" role="status"><span class="spin" aria-hidden="true"></span> ${busyLabel}</div>` : nothing}
      ${err
        ? html`<hud-error variant="banner" no-dismiss data-testid="company-error" retry-testid="company-error-retry" heading=${err.heading} message=${err.message} @hud-retry=${() => err.retry()}></hud-error>`
        : nothing}
      <div class="company-actions">
        ${failing
          ? html`<button type="button" class="btn sm" data-testid="company-retry" aria-label="Retry ${c.name}" ?disabled=${busy} @click=${() => void this.retry(c)}>
              <sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry
            </button>`
          : nothing}
        <button type="button" class="btn sm ghost danger" data-testid="company-remove" aria-label="Remove ${c.name}" ?disabled=${busy} @click=${() => void this.removeCompany(c)}>
          <sl-icon name="trash3" aria-hidden="true"></sl-icon>Remove
        </button>
      </div>
    </div>`;
  }

  private renderList() {
    if (!this.items) {
      return this.loadError
        ? html`<hud-error variant="block" heading="Couldn't load your companies" message=${this.loadError} data-testid="companies-load-error" @hud-retry=${() => void this.load()}></hud-error>`
        : html`<hud-state kind="loading" heading="Loading your companies…"></hud-state>`;
    }
    if (!this.items.length) {
      return html`<div class="empty" data-testid="companies-empty">
        <p>No companies yet: add one or restore the starter list.</p>
        <button type="button" class="btn" data-testid="companies-restore-seed" @click=${() => void this.restoreSeed()}>Restore the starter list</button>
      </div>`;
    }
    const shown = this.items.filter((c) => companyMatches(c, this.needle, this.cat, this.show));
    if (!shown.length) {
      return html`<div class="empty">
        <p>No company matches. Clear the search or pick another filter.</p>
        <button type="button" class="btn sm" @click=${() => this.clearFilters()}>Clear filters</button>
      </div>`;
    }
    return groupCompanies(shown, this.categories).map(
      ([cat, xs]) => html`<section class="portal-group" data-testid="company-group" aria-labelledby="cg-${cat}">
        <h3 id="cg-${cat}">${categoryLabel(cat)} <span class="tag">${xs.filter((c) => c.enabled).length} of ${xs.length} on</span></h3>
        <div class="portal-grid">${xs.map((c) => this.renderRow(c))}</div>
      </section>`,
    );
  }

  private renderAdd() {
    const c = this.candidate;
    const errId = this.addError ? ' company-add-error' : '';
    return html`<form class="company-add" data-testid="company-add-form" novalidate @submit=${(e: Event) => void this.find(e)}>
        <label class="field-label" for="company-add">Add a company</label>
        <div class="company-add-row">
          <input
            id="company-add"
            class="field-input"
            data-testid="company-add"
            type="text"
            maxlength="300"
            autocomplete="off"
            placeholder="Name, careers link or ats:slug"
            aria-invalid=${this.addError ? 'true' : 'false'}
            aria-describedby="company-add-hint${errId}"
            @input=${(e: Event) => {
              this.addText = (e.target as HTMLInputElement).value;
              if (this.addError) this.addError = '';
            }}
          />
          <button type="submit" class="btn primary" data-testid="company-find" aria-busy=${this.finding ? 'true' : 'false'} ?disabled=${this.finding || this.saving}>
            ${this.finding ? html`<span class="spin" aria-hidden="true"></span>Looking…` : 'Find'}
          </button>
        </div>
        <p class="hint" id="company-add-hint">
          Found boards are shown before anything is saved.<hud-info-tip
            label="About adding a company"
            text="Paste a careers or job link from Greenhouse, Lever, Ashby, Workable or SmartRecruiters, type greenhouse:acme, or just the name: the starter list is checked first, then a few likely board names on each site (at most 8 requests). LinkedIn, Naukri, Indeed, Glassdoor and Wellfound can't be added: their terms forbid automated access."
          ></hud-info-tip>
        </p>
        ${this.addError ? html`<p class="field-error" id="company-add-error" data-testid="company-add-error" role="alert">${this.addError}</p>` : nothing}
      </form>
      ${c
        ? html`<div class="company-confirm" data-testid="company-confirm" role="group" aria-labelledby="company-confirm-text" tabindex="-1">
            <p id="company-confirm-text">
              <b>${confirmText(c)}</b>
              ${c.board_url ? html` <a href=${c.board_url} target="_blank" rel="noopener noreferrer" aria-label="Open the ${c.name} job board in a new tab">Board <sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon></a>` : nothing}
            </p>
            ${this.already && !this.already.removed
              ? html`<p class="note">${this.already.name} is already in your list.</p>
                  <div class="actions"><button type="button" class="btn" data-testid="company-confirm-cancel" @click=${() => this.cancelAdd()}>OK</button></div>`
              : html`<div class="actions">
                  ${this.already?.removed
                    ? html`<button type="button" class="btn primary" data-testid="company-confirm-restore" aria-busy=${this.restoring ? 'true' : 'false'} ?disabled=${this.restoring} @click=${() => void this.restore({ id: this.already!.id, name: this.already!.name }).then(() => this.cancelAdd())}>Restore</button>`
                    : html`<button type="button" class="btn primary" data-testid="company-confirm-add" aria-busy=${this.saving ? 'true' : 'false'} ?disabled=${this.saving} @click=${() => void this.confirmAdd()}>
                        ${this.saving ? html`<span class="spin" aria-hidden="true"></span>Adding…` : 'Add'}
                      </button>`}
                  <button type="button" class="btn ghost" data-testid="company-confirm-cancel" @click=${() => this.cancelAdd()}>Cancel</button>
                </div>`}
          </div>`
        : nothing}`;
  }

  private renderRefresh() {
    const p = this.progress;
    return html`<div class="companies-refresh">
      <button type="button" class="btn" data-testid="companies-refresh" ?disabled=${!!p} aria-describedby=${p ? 'companies-progress' : 'companies-last-run'} @click=${() => void this.refresh()}>
        <sl-icon name="arrow-repeat" aria-hidden="true"></sl-icon>Refresh companies
      </button>
      ${p
        ? html`<span class="note" id="companies-progress" data-testid="companies-progress" role="status"><span class="spin" aria-hidden="true"></span>${progressText(p)}${p.new ? ` · ${p.new} new` : ''}</span>
            <button type="button" class="btn sm ghost" data-testid="companies-cancel" ?disabled=${this.cancelling} @click=${() => void this.cancel()}>${this.cancelling ? 'Stopping…' : 'Cancel'}</button>`
        : html`<span class="note" id="companies-last-run" data-testid="companies-last-run">${lastRunText(this.lastRun)}</span>`}
      <hud-info-tip label="About refreshing companies" text=${ABOUT_REFRESH}></hud-info-tip>
      ${this.interval === null
        ? nothing
        : html`<span class="interval">
            <sl-select
              size="small"
              hoist
              label="Refresh every"
              data-testid="index-interval"
              .value=${String(this.interval)}
              ?disabled=${this.intervalBusy}
              aria-busy=${this.intervalBusy ? 'true' : 'false'}
              @sl-change=${(e: Event) => void this.saveInterval(Number((e.target as HTMLElement & { value: string }).value))}
            >
              ${INTERVAL_CHOICES.map((h) => html`<sl-option value=${String(h)}>${h} h</sl-option>`)}
            </sl-select>
            ${this.intervalBusy ? html`<span class="spin" aria-hidden="true"></span>` : nothing}
            ${this.intervalError
              ? html`<span class="field-error" data-testid="index-interval-error" role="alert"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>Not saved: ${this.intervalError}</span>`
              : nothing}
          </span>`}
    </div>`;
  }

  override render() {
    const items = this.items ?? [];
    const on = items.filter((c) => c.enabled).length;
    return html`<section class="panel" data-testid="companies-panel" aria-labelledby="h-companies">
      <h2 id="h-companies">Companies <span class="tag" data-testid="companies-count">${this.items ? `${on} of ${items.length} on` : ''}</span></h2>
      <p class="hint" data-testid="companies-hint">Whole job boards from companies’ own career sites.<hud-info-tip label="About company boards" text=${ABOUT}></hud-info-tip></p>
      ${this.renderAdd()} ${this.renderRefresh()}
      <div class="portals-bar">
        <div class="field portals-find">
          <label class="field-label" for="companies-search">Find a company</label>
          <input id="companies-search" class="field-input" data-testid="companies-search" type="search" maxlength="60" placeholder="Name, site or region" aria-controls="companies-list" @input=${this.onSearch} />
        </div>
        <sl-select
          class="portals-cat"
          data-testid="companies-category"
          label="Category"
          hoist
          aria-controls="companies-list"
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
          data-testid="companies-status"
          label="Show"
          name="companies-status"
          aria-controls="companies-list"
          .value=${this.show || ALL}
          @sl-change=${(e: Event) => {
            const v = echoInput(e);
            this.show = v === ALL ? '' : v;
          }}
        >
          <sl-radio-button value=${ALL}>All</sl-radio-button>
          <sl-radio-button value="on">On</sl-radio-button>
          <sl-radio-button value="paused">Paused</sl-radio-button>
          <sl-radio-button value="failing">Failing</sl-radio-button>
        </sl-radio-group>
      </div>
      <div class="sr-only" data-testid="companies-live" role="status" aria-live="polite">${this.live}</div>
      <div id="companies-list" data-testid="companies-list" aria-busy=${this.items ? 'false' : 'true'}>${this.renderList()}</div>
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-settings-companies': HudSettingsCompanies;
  }
}
