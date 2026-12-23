import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { live } from 'lit/directives/live.js';
import { api, ApiError, type FilterOptions } from '../../api';
import { announce } from '../../lib/announce';
import { toasts } from '../../lib/toast';
import { emit, HUD_EVENTS } from '../../lib/events';
import {
  addChip,
  checkPrefs,
  CHIP_FIELDS,
  clonePrefs,
  errorSlot,
  inferredHint,
  type RegionsInUse,
  isDirty,
  prefsStateText,
  rebasePrefs,
  remoteMode,
  toggleIn,
  withPrefDefaults,
  WEIGHT_LABELS,
  withRemoteMode,
  type ChipName,
  type Prefs,
  type RemoteMode,
} from './prefs-model';
import './tab-learning';
import './hud-apply-answers';
import './hud-apply-fill-all';
import './hud-settings-apply-browser';
import '../../components/hud-state';
import '../../components/hud-error';
import '../../components/hud-chip';
import { onSandboxChange } from '../../lib/sandbox-events';
import { tutorialSignal } from '../../tutorials/signals';
import '../../components/hud-info-tip';

interface Usage {
  used: number;
  cap: number;
  connected: boolean;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** sl-select options cannot have an empty value: "Any" seniority is this sentinel (null in the draft). */
const ANY = 'any';
const CHIP_IDS: Readonly<Record<ChipName, { input: string; list: string; testList: string; label: string; hint?: string; placeholder: string; listLabel: string }>> = {
  locations: { input: 'prefs-location-input', list: 'prefs-locations', testList: 'prefs-locations', label: 'Locations', hint: 'prefs-location-hint', placeholder: 'e.g. Bengaluru', listLabel: 'Locations' },
  titles: { input: 'prefs-title-input', list: 'prefs-titles', testList: 'prefs-titles', label: 'Exclude titles with', hint: 'prefs-title-hint', placeholder: 'e.g. intern', listLabel: 'Excluded title words' },
  companies: { input: 'prefs-company-input', list: 'prefs-companies', testList: 'prefs-companies', label: 'Exclude companies', placeholder: 'e.g. Acme', listLabel: 'Excluded companies' },
  must: { input: 'prefs-must-input', list: 'prefs-must', testList: 'prefs-must', label: 'Must mention', hint: 'prefs-must-hint', placeholder: 'e.g. typescript', listLabel: 'Words a listing must mention' },
  exclude: { input: 'prefs-exclude-input', list: 'prefs-exclude', testList: 'prefs-exclude', label: 'Hide listings that mention', placeholder: 'e.g. php', listLabel: 'Words that hide a listing' },
};
/** The fallback option lists when GET /api/jobs/filter-options is not answered (same values). */
const POSTED: Readonly<Record<string, string>> = { any: 'Any time', '24h': 'Past 24 hours', '3d': 'Past 3 days', '7d': 'Past week', '30d': 'Past month' };
const MODES: Readonly<Record<string, string>> = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'On-site' };
const TYPES: Readonly<Record<string, string>> = { full_time: 'Full-time', contract: 'Contract', part_time: 'Part-time', internship: 'Internship' };
/** The control to mark and focus for each error slot. */
const SLOT_CONTROL: Readonly<Record<string, string>> = {
  remote: '#prefs-remote',
  locations: '#prefs-location-input',
  titles: '#prefs-title-input',
  companies: '#prefs-company-input',
  seniority: '#prefs-seniority-min',
  salary: '#prefs-salary-amount',
  weights: '#prefs-weights input',
  rerank: '#prefs-rerank-top-n',
  regions: '#prefs-regions',
  posted: '#prefs-posted',
  workmodes: '#prefs-workmode-remote',
  employment: '#prefs-employment-full_time',
  visa: '#prefs-visa',
  must: '#prefs-must-input',
  exclude: '#prefs-exclude-input',
  sources: '#prefs-sources',
};

/**
 * Settings → Preferences (Phase 2): hard filters, ranking weights and the optional Claude rerank,
 * as one form with a draft. Unsaved changes are flagged and kept across tabs; Save is the one
 * primary action, busy while saving and disabled until the next change. Errors sit at their field
 * (aria-invalid, focus); a failed save keeps every value and offers Retry. Learning sits below.
 */
/** An unsaved Preferences draft handed between the form and a host that unmounts it (Jobs). */
export interface PrefsDraft {
  draft: Prefs;
  /** The saved values the draft was made from: a later save elsewhere is rebased, not undone. */
  base: Prefs;
  salaryRaw: string;
}

const rawOf = (p: Prefs): string => (p.salary_floor ? String(p.salary_floor.amount) : '');
const samePrefs = (a: Prefs, b: Prefs): boolean => JSON.stringify(a) === JSON.stringify(b);
const REBASED = 'Preferences were saved elsewhere after you made these edits. Your edits are kept on top of the new values: review them, then Save or Discard.';

/** How the Claude ranking works and how its reasons are checked (the switch's info tip; what is sent stays visible). */
const RERANK_HOW =
  'Jobs waits up to 20 seconds for the ranking before it shows the results ("Show without Claude" skips it). Claude may move a listing up to 5 places and gives a reason for each. Every reason is checked for invented facts: it may only name skills and numbers from the listing or your profile, and a skill or number only the listing has must read as something the listing needs (“Needs Kubernetes”), never as yours. If any reason fails, the match-score order stays. Answers are reused for the same results, so repeat searches cost nothing.';

@customElement('hud-settings-preferences')
export class HudSettingsPreferences extends LitElement {
  @property({ type: Boolean }) active = false;
  /** Bumped by Settings on every visit of the stage, so a revisit reloads (unsaved values stay). */
  @property({ type: Number }) visit = 0;
  /**
   * Inline in the Jobs drawer (p4 T4a): no Learning panel and no toast (Jobs reports what the save
   * changed); a save also dispatches `hud-prefs-saved` on the element for its host.
   */
  @property({ type: Boolean }) embedded = false;
  @state() private saved: Prefs | null = null;
  @state() private draft: Prefs | null = null;
  @state() private defaults: Prefs | null = null;
  @state() private levels: string[] = [];
  @state() private currencies: string[] = [];
  @state() private savedFlag = false;
  @state() private loading = false;
  @state() private busy = false;
  @state() private usage: Usage | null = null;
  @state() private salaryRaw = '';
  @state() private fieldErrors: Record<string, string> = {};
  @state() private formError: { message: string; retry: () => void } | null = null;
  /** The draft was moved onto values saved elsewhere (Settings or the Jobs drawer) since it was made. */
  @state() private rebased = false;
  /** improve-job-search: the regions, sources and option lists, and the regions inferred from the locations. */
  @state() private options: FilterOptions | null = null;
  @state() private inferred: string[] = [];
  /** Where the regions in use come from (a profile place when nothing is saved, fix-d). */
  @state() private regionsInUse: RegionsInUse | null = null;
  private offSandbox: (() => void) | null = null;

  override createRenderRoot() {
    return this;
  }

  /** Whether the draft differs from the saved values (the Jobs drawer flags this when it closes). */
  get dirty(): boolean {
    return isDirty(this.draft, this.saved);
  }

  /**
   * The host renders Save, Discard and the state itself (the Jobs drawer's sticky footer): the form
   * then skips its own .prefs-bar. Drive the host's bar with `dirty`, `saving`, `stateText`, `save()`,
   * `discard()` and the `prefs-state` event (detail `{ dirty, saving, stateText }`, fired on change).
   */
  @property({ type: Boolean, attribute: 'external-bar' }) externalBar = false;

  /** A save is in flight. */
  get saving(): boolean {
    return this.busy;
  }

  /** The line beside Save: "Unsaved changes", "Saving…", "Saved"… */
  get stateText(): string {
    return prefsStateText({ loading: false, saving: this.busy, dirty: this.dirty, savedFlag: this.savedFlag });
  }

  private lastState = '';

  override updated(changed: PropertyValues<this>): void {
    super.updated(changed);
    const detail = { dirty: this.dirty, saving: this.busy, stateText: this.stateText };
    const key = JSON.stringify(detail);
    if (key === this.lastState) return;
    this.lastState = key;
    this.dispatchEvent(new CustomEvent('prefs-state', { detail, bubbles: true, composed: true }));
  }

  /**
   * An unsaved draft to show instead of the saved values on the first load (the Jobs drawer hands
   * back what it took on its last close). Ignored once the form has a draft of its own.
   */
  @property({ attribute: false }) restore: PrefsDraft | null = null;

  /**
   * The unsaved draft, for a host that is about to unmount the form: null when there is nothing
   * unsaved, undefined while the form has not loaded yet (the host then keeps what it had).
   */
  takeDraft(): PrefsDraft | null | undefined {
    if (!this.draft) return undefined;
    return this.dirty && this.saved ? { draft: clonePrefs(this.draft), base: clonePrefs(this.saved), salaryRaw: this.salaryRaw } : null;
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if ((changed.has('active') || changed.has('visit')) && this.active) void this.load();
  }

  /** The real unsaved draft held while a tutorial's demo sandbox is on; handed back when it turns off. */
  private realDraft: PrefsDraft | null = null;
  /** A forced reload asked for while a load was in flight (its answer may be from the other side). */
  private reloadPending = false;
  /** Bumped on every sandbox change: a load answer from an older generation is from the other side. */
  private sandboxGen = 0;

  /**
   * The tutorial sandbox turned on or off (design D28; T2a-18, C-series, merged at T3): what the form
   * holds belongs to the other side, so it is blanked at once (nothing of it can be seen or saved)
   * and reloaded, never saved across. A real unsaved draft is kept aside during the tutorial and put
   * back over the saved values after it. In the Jobs drawer the host does this (it closes the drawer
   * and unmounts the form). A load still in flight drops its answer and loads again.
   */
  private readonly onSandbox = (on: boolean): void => {
    if (this.embedded) return;
    this.sandboxGen++;
    if (on) {
      const mine = this.takeDraft();
      if (mine && !this.realDraft) this.realDraft = mine;
      this.restore = null;
    } else {
      this.restore = this.realDraft;
      this.realDraft = null;
    }
    const had = !!this.draft;
    this.draft = null;
    this.saved = null;
    this.formError = null;
    this.fieldErrors = {};
    this.rebased = false;
    if (this.loading) {
      this.reloadPending = true;
      return;
    }
    if (had || this.active) void this.load(true);
  };

  override connectedCallback(): void {
    super.connectedCallback();
    this.offSandbox = onSandboxChange(this.onSandbox);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offSandbox?.();
    this.offSandbox = null;
  }

  /** Unsaved changes stay when the tab opens again; the usage is fetched fresh each time. */
  private async load(force = false): Promise<void> {
    if (this.loading) {
      if (force) this.reloadPending = true;
      return;
    }
    this.loading = true;
    const gen = this.sandboxGen;
    try {
      const r = (await api.preferences.get()) as unknown as {
        preferences: Prefs;
        saved: boolean;
        defaults?: Prefs;
        levels?: string[];
        currencies?: string[];
        rerank_usage?: Usage | null;
        work_regions_inferred?: string[];
        regions_in_use?: RegionsInUse;
      };
      // An answer from the other side of the sandbox never lands; the pending reload replaces it.
      if (gen !== this.sandboxGen) {
        this.reloadPending = true;
        return;
      }
      this.usage = r.rerank_usage ?? null;
      this.levels = r.levels ?? [];
      this.currencies = r.currencies ?? [];
      this.inferred = r.work_regions_inferred ?? [];
      this.regionsInUse = r.regions_in_use ?? null;
      if (!this.options) void this.loadOptions();
      const fresh = withPrefDefaults(r.preferences);
      // Unsaved changes stay; a draft without changes follows the server (a save made elsewhere).
      if (!this.draft || force || !isDirty(this.draft, this.saved)) {
        this.saved = fresh;
        this.savedFlag = !!r.saved;
        this.defaults = r.defaults ? withPrefDefaults(r.defaults) : null;
        this.draft = clonePrefs(fresh);
        this.salaryRaw = rawOf(fresh);
        this.formError = null;
        this.fieldErrors = {};
        this.rebased = false;
        const back = this.restore;
        this.restore = null;
        // A draft from before the new fields (or a host that kept one) reads with their defaults.
        if (back) this.keepDraft(withPrefDefaults(back.draft), back.base ? withPrefDefaults(back.base) : fresh, back.salaryRaw, fresh);
      } else if (this.saved && !samePrefs(fresh, this.saved)) {
        // A kept draft, and a save made elsewhere since (the Jobs drawer): rebase it, never undo that save.
        const base = this.saved;
        this.saved = fresh;
        this.savedFlag = !!r.saved;
        this.defaults = r.defaults ?? this.defaults;
        this.keepDraft(this.draft, base, this.salaryRaw, fresh);
      }
    } catch (e) {
      if (gen !== this.sandboxGen) {
        this.reloadPending = true;
        return;
      }
      this.formError = { message: `Couldn't load your preferences: ${e instanceof Error ? e.message : String(e)}`, retry: () => void this.load(true) };
    } finally {
      this.loading = false;
      if (this.reloadPending) {
        this.reloadPending = false;
        void this.load(true);
      }
    }
  }

  /**
   * Show `draft` (made from `base`) over the server's `fresh` values: as it is when `base` is still
   * what is saved, else rebased (only the fields the user changed are kept) with a notice.
   */
  private keepDraft(draft: Prefs, base: Prefs, salaryRaw: string, fresh: Prefs): void {
    const moved = !samePrefs(base, fresh);
    const next = moved ? rebasePrefs(draft, base, fresh) : clonePrefs(draft);
    if (!isDirty(next, fresh)) {
      this.draft = clonePrefs(fresh);
      this.salaryRaw = rawOf(fresh);
      this.rebased = false;
      return;
    }
    this.draft = next;
    // The typed amount stays when the draft changed the floor; else it follows the server.
    this.salaryRaw = moved && JSON.stringify(draft.salary_floor) === JSON.stringify(base.salary_floor) ? rawOf(fresh) : salaryRaw;
    this.rebased = moved;
    if (moved) announce(REBASED);
  }

  private async loadOptions(): Promise<void> {
    try {
      this.options = await api.jobs.filterOptions();
    } catch {
      /* the built-in lists are used */
    }
  }

  /** Focus "Where you can work" (the regions) or the Claude ranking switch, once loaded. */
  async focusField(field: 'regions' | 'rerank'): Promise<void> {
    for (let i = 0; i < 50 && !this.draft; i++) await new Promise((r) => setTimeout(r, 20));
    await this.updateComplete;
    const el = this.q<HTMLElement>(field === 'regions' ? '#prefs-regions' : '#prefs-rerank');
    el?.scrollIntoView({ block: 'center' });
    el?.focus();
  }

  /** The first control of the form (the checked "Remote or on-site" radio), once loaded. */
  async focusFirst(): Promise<void> {
    for (let i = 0; i < 50 && !this.draft; i++) await new Promise((r) => setTimeout(r, 20));
    await this.updateComplete;
    (this.q<HTMLElement>('#prefs-remote sl-radio[aria-checked="true"]') ?? this.q<HTMLElement>('#prefs-remote'))?.focus();
  }

  private set(next: Prefs): void {
    this.draft = next;
  }

  private q<T extends Element = HTMLElement>(sel: string): T | null {
    return this.querySelector<T>(sel);
  }

  private async markError(field: string, message: string): Promise<boolean> {
    const slot = errorSlot(field);
    if (!slot) return false;
    this.fieldErrors = { ...this.fieldErrors, [slot]: message };
    await this.updateComplete;
    const ctl = field.startsWith('weights.') ? this.q(`#prefs-weight-${field.slice(8)}`) : this.q(SLOT_CONTROL[slot] ?? '') ?? this.q('#prefs-remote');
    ctl?.focus();
    announce(message);
    return true;
  }

  private clearError(slot: string): void {
    if (!(slot in this.fieldErrors)) return;
    const next = { ...this.fieldErrors };
    delete next[slot];
    this.fieldErrors = next;
  }

  // ------------------------------------------------------------ chips
  private add(name: ChipName): void {
    const d = this.draft;
    const input = this.q<HTMLInputElement>(`#${CHIP_IDS[name].input}`);
    if (!d || !input) return;
    const f = CHIP_FIELDS[name];
    this.clearError(name);
    const r = addChip(d[f.key] ?? [], input.value, name);
    if (r.error) {
      void this.markError(f.key, r.error);
      return;
    }
    input.value = '';
    if (r.duplicate) announce(`${r.duplicate} is already in the list`);
    if (r.added) {
      this.set({ ...d, [f.key]: r.list });
      announce(`Added ${r.added}`);
      void this.updateComplete.then(() => tutorialSignal('settings:pref-added'));
    }
  }

  private async removeChip(name: ChipName, i: number): Promise<void> {
    const d = this.draft;
    if (!d) return;
    const f = CHIP_FIELDS[name];
    const list = [...(d[f.key] ?? [])];
    const [gone] = list.splice(i, 1);
    this.set({ ...d, [f.key]: list });
    announce(`Removed ${gone}`);
    await this.updateComplete;
    // Focus stays in the list: the chip now in this place, else the previous one, else the field.
    const btns = this.querySelectorAll<HTMLButtonElement>(`#${CHIP_IDS[name].list} button`);
    (btns[i] ?? btns[i - 1] ?? this.q<HTMLInputElement>(`#${CHIP_IDS[name].input}`))?.focus();
  }

  private chipKey(e: KeyboardEvent, name: ChipName): void {
    const d = this.draft;
    if (!d) return;
    const f = CHIP_FIELDS[name];
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      this.add(name);
    } else if (e.key === 'Backspace' && !(e.target as HTMLInputElement).value && (d[f.key] ?? []).length) {
      e.preventDefault();
      const list = [...(d[f.key] ?? [])];
      const gone = list.pop();
      this.set({ ...d, [f.key]: list });
      announce(`Removed ${gone}`);
    }
  }

  // ------------------------------------------------------------ save
  /** Save the draft (validates first). Public for a host that renders its own bar (externalBar). */
  async save(e?: Event): Promise<void> {
    e?.preventDefault();
    const d = this.draft;
    if (!d || this.busy) return;
    this.fieldErrors = {};
    this.formError = null;
    const problem = checkPrefs(d, this.levels, this.salaryRaw);
    if (problem) {
      await this.markError(problem[0], problem[1]);
      return;
    }
    this.busy = true;
    try {
      const r = await api.preferences.save(d);
      this.saved = withPrefDefaults(r.preferences as unknown as Prefs);
      this.draft = clonePrefs(this.saved);
      this.savedFlag = true;
      this.rebased = false;
      if (!this.embedded) toasts.show({ message: 'Preferences saved', variant: 'ok', key: 'prefs' });
      announce('Preferences saved');
      emit(HUD_EVENTS.preferencesSaved);
      this.dispatchEvent(new CustomEvent('hud-prefs-saved', { detail: { preferences: this.saved }, bubbles: true, composed: true }));
      void this.load();
      void this.updateComplete.then(() => tutorialSignal('settings:prefs-saved'));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!(err instanceof ApiError && err.field && (await this.markError(err.field, msg)))) announce(`Preferences not saved: ${msg}`);
      this.formError = { message: `Not saved: ${msg}. Your changes are still here.`, retry: () => void this.save() };
    } finally {
      this.busy = false;
    }
  }

  /** Drop every unsaved change. Public for a host that renders its own bar (externalBar). */
  discard(): void {
    if (!this.saved) return;
    this.draft = clonePrefs(this.saved);
    this.salaryRaw = rawOf(this.saved);
    this.fieldErrors = {};
    this.formError = null;
    this.rebased = false;
    announce('Changes discarded');
    void this.updateComplete.then(() => tutorialSignal('settings:prefs-discarded'));
  }

  private syncSalary(): void {
    const d = this.draft;
    if (!d) return;
    const raw = this.salaryRaw.trim();
    const n = Number(raw);
    const currency = (this.q<HTMLElement & { value: string }>('#prefs-salary-currency')?.value || this.currencies[0]) ?? '';
    this.set({ ...d, salary_floor: raw ? { amount: Number.isFinite(n) ? n : raw, currency } : null });
  }

  private setSeniority(): void {
    const d = this.draft;
    if (!d) return;
    const level = (id: string): string | null => {
      const v = this.q<HTMLElement & { value: string }>(id)?.value;
      return v && v !== ANY ? v : null;
    };
    const next = { ...d, seniority_min: level('#prefs-seniority-min'), seniority_max: level('#prefs-seniority-max') };
    this.set(next);
    // A shown range error clears as soon as the range is valid again.
    if (this.fieldErrors.seniority && !(checkPrefs(next, this.levels, this.salaryRaw)?.[0] ?? '').startsWith('seniority')) this.clearError('seniority');
  }

  private setRerank(key: 'top_n' | 'daily_cap', raw: string): void {
    const d = this.draft;
    if (!d) return;
    const rr = d.rerank ?? { enabled: false, top_n: 20, daily_cap: 20 };
    this.set({ ...d, rerank: { ...rr, [key]: /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : raw } });
    this.clearError('rerank');
  }

  // ------------------------------------------------------------ render
  private err(slot: string) {
    const m = this.fieldErrors[slot];
    return m ? html`<div class="field-error" id="prefs-${slot}-error">${m}</div>` : nothing;
  }

  private chips(name: ChipName) {
    const d = this.draft;
    if (!d) return nothing;
    const ids = CHIP_IDS[name];
    const f = CHIP_FIELDS[name];
    const items = d[f.key] ?? [];
    const invalid = !!this.fieldErrors[name];
    return html`<div class="pref-group">
      <label class="group-label" for=${ids.input}>${ids.label}</label>
      ${name === 'locations'
        ? html`<p class="hint" id="prefs-location-hint">
            Where you can work on site; empty means anywhere.<hud-info-tip
              ?in-modal=${this.embedded}
              label="About locations"
              text="Cities or regions you can work on site. Empty means anywhere. Enter or comma adds one; Backspace in the empty field removes the last."
            ></hud-info-tip>
          </p>`
        : name === 'titles'
          ? html`<p class="hint" id="prefs-title-hint">Whole words or phrases: "intern" hides "Frontend Intern", not "Internal Tools Engineer".</p>`
          : name === 'must'
            ? html`<p class="hint" id="prefs-must-hint">
                A listing must name each of these.<hud-info-tip
                  ?in-modal=${this.embedded}
                  label="About must-have words"
                  text="A listing must name each of these in its title, tags or description (whole words; &quot;api&quot; also matches &quot;apis&quot;)."
                ></hud-info-tip>
              </p>`
            : nothing}
      <ul class="pchips" id=${ids.list} data-testid=${ids.testList} aria-label=${ids.listLabel} ?hidden=${!items.length}>
        ${items.map(
          (v, i) => html`<li class="pchip">
            <hud-chip
              ><span class="pchip-label" data-testid="pref-chip" title=${v}>${v}</span
              ><button type="button" class="btn ghost sm icon-only" aria-label="Remove ${f.what} ${v}" title="Remove ${v}" @click=${() => void this.removeChip(name, i)}>
                <sl-icon name="x-lg" aria-hidden="true"></sl-icon></button
            ></hud-chip>
          </li>`,
        )}
      </ul>
      <div class="chip-add">
        <input
          id=${ids.input}
          data-testid=${ids.input}
          data-tutorial=${name === 'titles' ? 'prefs-title' : nothing}
          maxlength=${f.maxLen}
          placeholder=${ids.placeholder}
          aria-invalid=${invalid ? 'true' : 'false'}
          aria-describedby=${[ids.hint, invalid ? `prefs-${name}-error` : ''].filter(Boolean).join(' ') || nothing}
          @keydown=${(e: KeyboardEvent) => this.chipKey(e, name)}
          @blur=${(e: FocusEvent) => {
            if ((e.target as HTMLInputElement).value.trim()) this.add(name);
          }}
        />
        <button
          type="button"
          class="btn"
          @click=${() => {
            this.add(name);
            this.q<HTMLInputElement>(`#${ids.input}`)?.focus();
          }}
        >
          <sl-icon name="plus-lg" aria-hidden="true"></sl-icon>Add
        </button>
      </div>
      ${this.err(name)}
    </div>`;
  }

  private filters(d: Prefs) {
    const mode = remoteMode(d);
    const sen = this.fieldErrors.seniority;
    return html`<section class="panel" aria-labelledby="h-prefs-filters">
      <h2 id="h-prefs-filters">Hard filters</h2>
      <p class="hint">
        Jobs hides listings that break one of these, and says why.<hud-info-tip
          ?in-modal=${this.embedded}
          label="About hard filters"
          text="Jobs hides listings that break one of these, and tells you why (you can still show them). A listing that doesn't state its salary, location or level is never hidden for it."
        ></hud-info-tip>
      </p>
      <div class="pref-group">
        <sl-radio-group
          id="prefs-remote"
          name="prefs-remote"
          data-tutorial="prefs-remote"
          .value=${live(mode)}
          aria-invalid=${this.fieldErrors.remote ? 'true' : 'false'}
          @sl-change=${(e: Event) => {
            this.set(withRemoteMode(d, (e.currentTarget as HTMLElement & { value: RemoteMode }).value));
          }}
        >
          <span slot="label" class="group-label">Remote or on-site</span>
          <sl-radio value="remote_ok" data-testid="prefs-remote-ok">In my locations, or remote</sl-radio>
          <sl-radio value="remote_only" data-testid="prefs-remote-only">Remote only</sl-radio>
          <sl-radio value="onsite" data-testid="prefs-onsite">On-site in my locations only</sl-radio>
        </sl-radio-group>
        ${this.err('remote')}
      </div>
      ${this.chips('locations')}
      <fieldset class="pref-group" aria-describedby="prefs-seniority-hint">
        <legend class="group-label">Seniority</legend>
        <p class="hint" id="prefs-seniority-hint">Read from the job title (intern, junior, senior, staff, lead, principal…).</p>
        <div class="pref-pair">
          ${(['min', 'max'] as const).map(
            (k) => html`<sl-select
              hoist
              id="prefs-seniority-${k}"
              data-testid="prefs-seniority-${k}"
              data-tutorial=${k === 'min' ? 'prefs-seniority' : nothing}
              aria-invalid=${sen && k === 'min' ? 'true' : 'false'}
              .value=${live((k === 'min' ? d.seniority_min : d.seniority_max) ?? ANY)}
              @sl-change=${() => this.setSeniority()}
            >
              <span slot="label" class="sub-label">${k === 'min' ? 'From' : 'To'}</span>
              <sl-option value=${ANY}>Any</sl-option>
              ${this.levels.map((l) => html`<sl-option value=${l}>${cap(l)}</sl-option>`)}
            </sl-select>`,
          )}
        </div>
        ${this.err('seniority')}
      </fieldset>
      ${this.regions(d)} ${this.listingFilters(d)} ${this.chips('titles')} ${this.chips('companies')} ${this.chips('must')} ${this.chips('exclude')} ${this.sources(d)}
      <fieldset class="pref-group" aria-describedby="prefs-salary-hint">
        <legend class="group-label">Salary floor <span class="legend-note">(per year, optional)</span></legend>
        <p class="hint" id="prefs-salary-hint">
          Hides only a listing stating a lower yearly maximum (same currency).<hud-info-tip
            ?in-modal=${this.embedded}
            label="About the salary floor"
            text="Hides a listing only when it states a yearly maximum below this, in the same currency. No salary, or another currency: kept."
          ></hud-info-tip>
        </p>
        <div class="joined">
          <div class="amount">
            <label class="sub-label" for="prefs-salary-amount">Amount</label>
            <input
              id="prefs-salary-amount"
              data-testid="prefs-salary-amount"
              data-tutorial="prefs-salary"
              type="number"
              inputmode="numeric"
              min="1"
              step="1000"
              placeholder="No floor"
              aria-invalid=${this.fieldErrors.salary ? 'true' : 'false'}
              aria-describedby=${this.fieldErrors.salary ? 'prefs-salary-error' : nothing}
              .value=${live(this.salaryRaw)}
              @input=${(e: Event) => {
                this.salaryRaw = (e.target as HTMLInputElement).value;
                this.clearError('salary');
                this.syncSalary();
              }}
            />
          </div>
          <sl-select
            hoist
            id="prefs-salary-currency"
            data-testid="prefs-salary-currency"
            .value=${live(d.salary_floor?.currency ?? this.currencies[0] ?? '')}
            @sl-change=${() => this.syncSalary()}
          >
            <span slot="label" class="sub-label">Currency</span>
            ${this.currencies.map((c) => html`<sl-option value=${c}>${c}</sl-option>`)}
          </sl-select>
        </div>
        <sl-switch
          id="prefs-salary-required"
          data-testid="prefs-salary-required"
          .checked=${live(!!d.salary_required)}
          @sl-change=${(e: Event) => this.set({ ...d, salary_required: (e.currentTarget as HTMLInputElement).checked })}
          >Only listings that state a salary</sl-switch
        >
        ${this.err('salary')}
      </fieldset>
    </section>`;
  }

  private regionLabel(code: string): string {
    return this.options?.regions.find((r) => r.code === code)?.label ?? code;
  }

  /** "Where you can work" (D3, D5): the regions the user can be hired in, and the eligibility switch. */
  private regions(d: Prefs) {
    const chosen = d.work_regions ?? [];
    const bad = !!this.fieldErrors.regions;
    const hint = chosen.length ? '' : inferredHint(this.inferred, (c) => this.regionLabel(c), this.regionsInUse);
    const opts = this.options?.regions ?? [];
    return html`<div class="pref-group">
      <sl-select
        hoist
        multiple
        clearable
        max-options-visible="4"
        id="prefs-regions"
        data-testid="prefs-regions"
        data-tutorial="prefs-regions"
        placeholder="Pick countries or regions"
        aria-invalid=${bad ? 'true' : 'false'}
        aria-describedby=${bad ? 'prefs-regions-hint prefs-regions-error' : 'prefs-regions-hint'}
        .value=${live([...chosen])}
        @sl-change=${(e: Event) => {
          this.clearError('regions');
          this.set({ ...d, work_regions: [...((e.currentTarget as HTMLElement & { value: string[] }).value ?? [])] });
        }}
      >
        <span slot="label" class="group-label">Where you can work</span>
        ${opts.map((r) => html`<sl-option value=${r.code}>${r.label}${r.kind === 'group' ? ' (region)' : ''}</sl-option>`)}
      </sl-select>
      <p class="hint" id="prefs-regions-hint" data-testid="prefs-regions-hint">
        ${hint ||
        html`Countries or regions you can be hired in.<hud-info-tip
            ?in-modal=${this.embedded}
            label="About regions"
            text="Countries or regions you can be hired in. A listing that clearly hires only elsewhere (&quot;US only&quot;) is hidden, with its reason; an unclear one gets a &quot;Check eligibility&quot; note."
          ></hud-info-tip>`}
      </p>
      ${this.err('regions')}
      <sl-switch
        id="prefs-hide-ineligible"
        data-testid="prefs-hide-ineligible"
        .checked=${live(d.hide_ineligible !== false)}
        @sl-change=${(e: Event) => this.set({ ...d, hide_ineligible: (e.currentTarget as HTMLInputElement).checked })}
        >Hide jobs I can't apply to</sl-switch
      >
    </div>`;
  }

  /** Date posted, work modes, employment types and visa sponsorship (D5, D7). */
  private listingFilters(d: Prefs) {
    const o = this.options;
    const modes = o?.work_modes ?? Object.keys(MODES);
    const types = o?.employment_types ?? Object.keys(TYPES);
    const checks = (key: 'work_modes' | 'employment_types', all: readonly string[], labels: Readonly<Record<string, string>>, testid: string, legend: string, help: string, slot: string) => {
      const list = (d[key] as string[] | undefined) ?? [];
      return html`<fieldset class="pref-group" aria-describedby="prefs-${slot}-hint">
        <legend class="group-label">${legend}</legend>
        <p class="hint" id="prefs-${slot}-hint">${help}</p>
        <div class="checks">
          ${all.map(
            (v) => html`<label class="check-row"><input
                type="checkbox"
                class="check"
                id="${testid}-${v}"
                data-testid="${testid}-${v}"
                aria-invalid=${this.fieldErrors[slot] ? 'true' : 'false'}
                aria-describedby=${this.fieldErrors[slot] ? `prefs-${slot}-error` : nothing}
                .checked=${live(list.includes(v))}
                @change=${(e: Event) => this.set({ ...d, [key]: toggleIn(list, v, (e.target as HTMLInputElement).checked, all) })}
              />${labels[v] ?? v}</label>`,
          )}
        </div>
        ${this.err(slot)}
      </fieldset>`;
    };
    return html`<div class="pref-group">
        <sl-select
          hoist
          id="prefs-posted"
          data-testid="prefs-posted"
          aria-invalid=${this.fieldErrors.posted ? 'true' : 'false'}
          aria-describedby=${this.fieldErrors.posted ? 'prefs-posted-error' : nothing}
          .value=${live(d.posted_within ?? 'any')}
          @sl-change=${(e: Event) => this.set({ ...d, posted_within: (e.currentTarget as HTMLElement & { value: string }).value })}
        >
          <span slot="label" class="group-label">Date posted</span>
          ${(o?.posted_within ?? Object.keys(POSTED)).map((p) => html`<sl-option value=${p}>${POSTED[p] ?? p}</sl-option>`)}
        </sl-select>
        ${this.err('posted')}
      </div>
      ${checks('work_modes', modes, MODES, 'prefs-workmode', 'Work mode', 'None ticked means any. A listing that does not say how it works is never hidden for it.', 'workmodes')}
      ${checks('employment_types', types, TYPES, 'prefs-employment', 'Employment type', 'None ticked means any. A listing that does not say is never hidden for it.', 'employment')}
      <div class="pref-group">
        <sl-switch
          id="prefs-visa"
          data-testid="prefs-visa"
          aria-invalid=${this.fieldErrors.visa ? 'true' : 'false'}
          aria-describedby=${this.fieldErrors.visa ? 'prefs-visa-error' : nothing}
          .checked=${live(!!d.visa_sponsorship)}
          @sl-change=${(e: Event) => this.set({ ...d, visa_sponsorship: (e.currentTarget as HTMLInputElement).checked })}
          >I need visa sponsorship
          <div slot="help-text" class="hint">
            Only for jobs that need you to move.<hud-info-tip
              ?in-modal=${this.embedded}
              label="About visa sponsorship"
              text="Jobs in the places you can work, and remote jobs open to you, are never hidden for this. A job that needs you to move (on site elsewhere, or remote only in other countries) is hidden only when it says it doesn't sponsor; one that doesn't mention it stays, with a note, ranked a little lower."
            ></hud-info-tip>
          </div></sl-switch
        >
        ${this.err('visa')}
      </div>`;
  }

  /** Which job sources a search uses (D5): none picked means every switched-on source. */
  private sources(d: Prefs) {
    const chosen = d.sources ?? [];
    const opts = this.options?.sources ?? [];
    return html`<div class="pref-group">
      <sl-select
        hoist
        multiple
        clearable
        max-options-visible="3"
        id="prefs-sources"
        data-testid="prefs-sources"
        placeholder="Every source you switched on"
        aria-invalid=${this.fieldErrors.sources ? 'true' : 'false'}
        aria-describedby=${this.fieldErrors.sources ? 'prefs-sources-error' : nothing}
        .value=${live([...chosen])}
        @sl-change=${(e: Event) => this.set({ ...d, sources: [...((e.currentTarget as HTMLElement & { value: string[] }).value ?? [])] })}
      >
        <span slot="label" class="group-label">Sources</span>
        ${opts.map((x) => html`<sl-option value=${x.id}>${x.label}</sl-option>`)}
      </sl-select>
      ${this.err('sources')}
    </div>`;
  }

  private weights(d: Prefs) {
    return html`<section class="panel" aria-labelledby="h-prefs-weights">
      <h2 id="h-prefs-weights">Ranking weights</h2>
      <p class="hint" id="prefs-weights-hint">
        How much each signal counts (0 = ignore, 1 = most).<hud-info-tip
          ?in-modal=${this.embedded}
          label="About ranking weights"
          text="How much each signal counts when ranking (0 = ignore, 1 = most). Jobs uses them for the match score."
        ></hud-info-tip>
      </p>
      <div class="weights" id="prefs-weights" role="group" aria-labelledby="h-prefs-weights" aria-describedby=${this.fieldErrors.weights ? 'prefs-weights-hint prefs-weights-error' : 'prefs-weights-hint'}>
        ${Object.entries(WEIGHT_LABELS).map(([k, label], i) => {
          const v = Number(d.weights[k] ?? 0);
          return html`<div class="weight">
            <label for="prefs-weight-${k}">${label}</label>
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              id="prefs-weight-${k}"
              data-testid="prefs-weight-${k}"
              data-tutorial=${i === 0 ? 'prefs-weight' : nothing}
              .value=${live(String(v))}
              aria-valuetext=${v.toFixed(2)}
              @input=${(e: Event) => this.set({ ...d, weights: { ...d.weights, [k]: Number((e.target as HTMLInputElement).value) } })}
            />
            <output id="prefs-weight-${k}-value" data-testid="prefs-weight-${k}-value" for="prefs-weight-${k}">${v.toFixed(2)}</output>
          </div>`;
        })}
      </div>
      ${this.err('weights')}
      <div class="actions">
        <button
          type="button"
          class="btn"
          data-testid="prefs-weights-reset"
          ?disabled=${!this.defaults}
          @click=${() => {
            if (!this.draft || !this.defaults) return;
            this.set({ ...this.draft, weights: clonePrefs(this.defaults.weights) });
            announce('Weights reset to defaults');
          }}
        >
          <sl-icon name="arrow-counterclockwise" aria-hidden="true"></sl-icon>Reset weights to defaults
        </button>
      </div>
    </section>`;
  }

  private rerank(d: Prefs) {
    const rr = d.rerank ?? { enabled: false, top_n: 20, daily_cap: 20 };
    const u = this.usage;
    const bad = !!this.fieldErrors.rerank;
    const num = (key: 'top_n' | 'daily_cap', id: string, label: string, min: number, max: number, unit: string, help: string, tutorial?: string) =>
      html`<div>
        <label class="sub-label" for=${id}>${label}</label>
        <div class="with-unit">
          <input
            id=${id}
            data-testid=${id}
            data-tutorial=${tutorial ?? nothing}
            type="number"
            inputmode="numeric"
            min=${min}
            max=${max}
            step="1"
            aria-invalid=${bad && key === 'top_n' ? 'true' : 'false'}
            aria-describedby=${bad ? `${id}-help prefs-rerank-error` : `${id}-help`}
            .value=${live(String(rr[key]))}
            @input=${(e: Event) => this.setRerank(key, (e.target as HTMLInputElement).value)}
          />
          <span class="unit" aria-hidden="true">${unit}</span>
        </div>
        <p class="field-help" id="${id}-help">${help}</p>
      </div>`;
    return html`<section class="panel" aria-labelledby="h-prefs-rerank" data-testid="prefs-rerank-panel">
      <h2 id="h-prefs-rerank">Claude ranking (optional)</h2>
      <div class="pref-group">
        <sl-switch
          id="prefs-rerank"
          data-testid="prefs-rerank"
          .checked=${live(!!rr.enabled)}
          @sl-change=${(e: Event) => {
            const on = (e.currentTarget as HTMLInputElement).checked;
            this.set({ ...d, rerank: { ...rr, enabled: on } });
            announce(on ? 'Claude ranking on; save to apply' : 'Claude ranking off; save to apply');
          }}
          >Rank results with Claude before showing them
          <div slot="help-text" class="hint" id="prefs-rerank-what">
            <p>
              <strong>What is sent</strong>, only while this is on and only to the Claude you connected in Settings → Connections: the top results' title, company, location and up to 1,200 characters
              of each description, plus a summary of your profile (headlines, summary, skills, role titles). Nothing else: never your name, employers, contacts, links, email or tracker data.
            </p>
            <p>
              Claude may move a listing up to 5 places, with a checked reason.<hud-info-tip
                ?in-modal=${this.embedded}
                label="How the ranking works"
                text=${RERANK_HOW}
              ></hud-info-tip>
            </p>
          </div>
        </sl-switch>
      </div>
      <div class="pref-group">
        <div class="pref-pair rerank-pair">
          ${num('top_n', 'prefs-rerank-top-n', 'Rerank the top', 2, 50, 'results', 'From 2–50 of the best matches.')}
          ${num('daily_cap', 'prefs-rerank-cap', 'Daily limit', 1, 500, 'requests a day', 'From 1–500 requests; resets at 00:00 UTC.', 'prefs-rerank-cap')}
        </div>
        ${this.err('rerank')}
        <p class="hint usage" id="prefs-rerank-usage" data-testid="prefs-rerank-usage" aria-live="polite">
          ${u
            ? html`Today: ${u.used} of ${u.cap} rerank requests used (resets at 00:00 UTC; saved answers are free).
              ${u.connected ? 'Claude is connected.' : html`Claude isn’t connected yet: <a href="#settings-connections">connect it in Settings → Connections</a>.`}`
            : nothing}
        </p>
      </div>
    </section>`;
  }

  override render() {
    const d = this.draft;
    if (!d) {
      return this.formError
        ? html`<hud-error variant="block" heading="Couldn't load your preferences" message=${this.formError.message} @hud-retry=${() => void this.load(true)}></hud-error>`
        : html`<hud-state kind="loading" heading="Loading your preferences…"></hud-state>`;
    }
    const dirty = isDirty(d, this.saved);
    return html`<form class="prefs" novalidate autocomplete="off" data-testid="prefs-form" @submit=${(e: Event) => void this.save(e)}>
        ${this.externalBar
          ? nothing
          : html`<div class="prefs-bar">
          <button type="submit" class="btn primary" data-testid="prefs-save" data-tutorial="prefs-save" aria-busy=${this.busy ? 'true' : 'false'} ?disabled=${!dirty || this.busy || this.loading}>
            ${this.busy ? html`<span class="spin" aria-hidden="true"></span>Saving…` : html`<span class="bar-long">Save preferences</span><span class="bar-short">Save</span>`}
          </button>
          <button type="button" class="btn ghost" data-testid="prefs-discard" data-tutorial="prefs-discard" ?disabled=${!dirty || this.busy} @click=${() => this.discard()}>
            <span class="bar-long">Discard changes</span><span class="bar-short">Discard</span>
          </button>
          <span class="prefs-state ${dirty ? 'dirty' : ''}" data-testid="prefs-state" role="status">${this.stateText}</span>
        </div>`}
        ${this.rebased && dirty
          ? html`<div class="alert info" data-testid="prefs-rebased">
              <sl-icon name="info-circle" aria-hidden="true"></sl-icon><span>${REBASED}</span>
            </div>`
          : nothing}
        ${this.formError
          ? html`<hud-error variant="banner" no-dismiss data-testid="prefs-error" heading=${this.formError.message} @hud-retry=${() => this.formError?.retry()}></hud-error>`
          : nothing}
        <div class="two">
          <div class="col">${this.filters(d)}</div>
          <div class="col">${this.weights(d)} ${this.rerank(d)}</div>
        </div>
      </form>
      ${this.embedded ? nothing : html`<hud-apply-answers .active=${this.active}></hud-apply-answers><hud-apply-fill-all .active=${this.active}></hud-apply-fill-all><hud-settings-apply-browser .active=${this.active}></hud-settings-apply-browser>`}
      ${this.embedded ? nothing : html`<hud-settings-learning .active=${this.active}></hud-settings-learning>`}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-settings-preferences': HudSettingsPreferences;
  }
}
