import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { live } from 'lit/directives/live.js';
import '../../components/hud-info-tip';
import { api, type ActiveFilter, type FilterOptions, type JobPreferences, type SearchFilters } from '../../api';
import { controlStyles } from '../../components/styles';
import { formStyles } from '../../components/form-styles';
import { BusyController, busyButton } from '../../components/busy-controller';
import { announce } from '../../lib/announce';
import '../../components/hud-chip';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import {
  chipsFrom,
  clearAll,
  controlFor,
  EMPLOYMENT_LABEL,
  filterField,
  isActive,
  KIND_LABEL,
  mergeQuick,
  MORE_FIELDS,
  POSTED_LABEL,
  removeChip,
  removedNote,
  WORK_MODE_LABEL,
  type FilterChip,
} from './filter-model';

/** What a change says: the filters for this search, and what caused it. */
export interface FiltersChange {
  filters: SearchFilters;
  cause: 'set' | 'remove' | 'clear';
  kind?: string;
  origin?: string;
}

const ANY = 'any';
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The Jobs filter bar (improve-job-search D8, hud spec "Jobs filter bar and chips"): the quick
 * filters (date posted, work mode, salary minimum and "Only with salary"), "More filters"
 * (employment type, seniority range, visa sponsorship, keywords, sources, "Save as my preferences"),
 * and the active filters as removable chips with their hidden counts and Clear all.
 *
 * It holds no search state: each change fires one `filters-change` with the quick filters this
 * search should use, and Jobs re-filters (debounced, abortable, busy and with Retry). Each control
 * shows the value the search uses: the quick filter, else the saved preference.
 */
@customElement('hud-jobs-filters')
export class HudJobsFilters extends LitElement {
  static override styles = [
    controlStyles,
    formStyles,
    css`
      :host {
        display: block;
        margin-bottom: var(--sp-3);
      }
      .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      .bar,
      .more {
        display: flex;
        flex-wrap: wrap;
        align-items: end;
        gap: var(--sp-2) var(--sp-3);
      }
      .more {
        margin-top: var(--sp-3);
        padding: var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .ctl {
        display: grid;
        gap: var(--sp-1);
        min-width: 0;
      }
      /* A hand-made label (Salary at least, Must mention) is the sl-select label's twin, so the
         labels of a filter row share one top and one size. */
      .ctl > .field-label {
        line-height: var(--lh);
      }
      .ctl.posted sl-select {
        width: 11rem;
      }
      .ctl.multi sl-select {
        width: 13rem;
      }
      .ctl.level sl-select {
        width: 8rem;
      }
      .joined {
        display: flex;
        gap: var(--sp-1);
      }
      .joined input {
        width: 9rem;
        min-height: var(--ctl-sm, var(--target-min));
        padding: 0 var(--sp-2);
        border: 1px solid var(--line-2);
        border-radius: var(--radius);
        background: var(--panel-2);
        color: var(--text);
        font: var(--fs-sm) / var(--lh-tight) var(--font);
      }
      .joined input:focus-visible,
      .kw input:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .joined sl-select {
        width: 6rem;
      }
      /* Layout only: the currency's label is read, not shown (the pair sits under "Salary at least"). */
      .joined sl-select::part(form-control-label) {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      /* A switch has no label above it: it sits on the controls' line (the row aligns at the end). */
      .switch-tip {
        display: inline-flex;
        align-items: center;
        align-self: end;
      }
      .switch {
        display: flex;
        align-items: center;
        align-self: end;
        min-height: var(--ctl-sm);
      }
      .kw {
        display: grid;
        gap: var(--sp-1);
      }
      .kw input {
        width: 12rem;
        min-height: var(--target-min);
        padding: 0 var(--sp-2);
        border: 1px solid var(--line-2);
        border-radius: var(--radius);
        background: var(--panel);
        color: var(--text);
        font: var(--fs-sm) / var(--lh-tight) var(--font);
      }
      .kw ul {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-1);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .more-btn sl-badge {
        margin-inline-start: var(--sp-1);
      }
      .more-btn[aria-expanded='true'] .chev {
        transform: rotate(180deg);
      }
      .save-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        flex-basis: 100%;
      }
      .saved-note {
        color: var(--ok);
        font-size: var(--fs-sm);
      }
      .chips {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-2);
        margin: var(--sp-3) 0 0;
        padding: 0;
        list-style: none;
      }
      .chips hud-chip::part(chip) {
        padding-inline-end: 0;
        white-space: normal;
      }
      .chip-x {
        min-width: var(--target-min);
        min-height: var(--target-min);
        padding: 0;
      }
      .chips .origin {
        color: var(--muted);
      }
      .note {
        flex-basis: 100%;
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .link-btn {
        padding: 0;
        border: 0;
        background: none;
        color: var(--accent);
        font: inherit;
        text-decoration: underline;
        text-underline-offset: 2px;
        cursor: pointer;
      }
      .link-btn:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .field-error {
        flex-basis: 100%;
      }
      .busy-line {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        margin: var(--sp-2) 0 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      @media (max-width: 599px) {
        .bar > *,
        .more > * {
          flex: 1 1 100%;
        }
        .ctl.posted sl-select,
        .ctl.multi sl-select,
        .kw input {
          width: 100%;
        }
        .ctl.level sl-select {
          width: 100%;
        }
        .joined input {
          flex: 1 1 auto;
          width: auto;
        }
      }
    `,
  ];

  /** The quick filters this search uses (Jobs owns them). */
  @property({ attribute: false }) filters: SearchFilters = {};
  /** The server's `active_filters` for the results on screen. */
  @property({ attribute: false }) active: ActiveFilter[] = [];
  /** The saved preferences (the values a control shows when it has no quick filter). */
  @property({ attribute: false }) prefs: JobPreferences | null = null;
  @property({ attribute: false }) options: FilterOptions | null = null;
  /** A refilter is running: the bar is marked busy. */
  @property({ type: Boolean }) busy = false;
  /** A 400 that names a filter (`filters.<name>`): shown at that control. */
  @property({ attribute: false }) error: { field: string; message: string } | null = null;
  /** A region code's label ("IN" -> "India"). */
  @property({ attribute: false }) regionLabel: (code: string) => string = (c) => c;

  @state() private moreOpen = false;
  /** Kinds removed here, hidden until the next `active` arrives (the chip goes at once). */
  @state() private gone = new Set<string>();
  @state() private note: { text: string; prefs: boolean } | null = null;
  @state() private savedNote = '';
  @state() private salaryError = '';

  private readonly saving = new BusyController(this, 'Save as my preferences');

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('active')) this.gone = new Set();
    if (changed.has('error') && this.error) {
      const f = filterField(this.error.field) ?? this.error.field;
      if (MORE_FIELDS.has(f.split('.')[0] ?? '')) this.moreOpen = true;
    }
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has('error') && this.error) void this.focusControl(controlFor(filterField(this.error.field) ?? this.error.field));
  }

  /** Focus the control with this test id (its inner field for a composite one). */
  async focusControl(testid: string): Promise<void> {
    await this.updateComplete;
    const el = this.renderRoot.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
    (el?.matches('div') ? el.querySelector<HTMLElement>('input, sl-select') : el)?.focus();
  }

  /** The first filter control (Clear all and "no chip left" move focus here). */
  focusFirst(): Promise<void> {
    return this.focusControl('jobs-filter-posted');
  }

  // ------------------------------------------------------------ values shown
  private val<K extends keyof SearchFilters>(k: K): SearchFilters[K] {
    if (this.filters[k] !== undefined) return this.filters[k];
    return (this.prefs as Partial<Record<K, SearchFilters[K]>> | null)?.[k];
  }

  private list(k: 'work_modes' | 'employment_types' | 'sources' | 'must_have_keywords' | 'exclude_keywords'): string[] {
    return ((this.val(k) as string[] | undefined) ?? []).slice();
  }

  // ------------------------------------------------------------ changes
  private emit(detail: FiltersChange): void {
    this.savedNote = '';
    this.dispatchEvent(new CustomEvent<FiltersChange>('filters-change', { detail, bubbles: true, composed: true }));
  }

  private set(patch: SearchFilters, kind: string): void {
    this.note = null;
    this.emit({ filters: { ...this.filters, ...patch }, cause: 'set', kind });
  }

  private async removeAt(c: FilterChip, index: number): Promise<void> {
    this.gone = new Set(this.gone).add(c.kind);
    this.note = { text: removedNote(c.kind, c.origin), prefs: c.origin === 'preferences' };
    this.emit({ filters: removeChip(this.filters, c.kind), cause: 'remove', kind: c.kind, origin: c.origin });
    announce(this.note.text);
    await this.updateComplete;
    // Focus stays in the row: the chip now in this place, else the previous one, else the bar.
    const btns = [...this.renderRoot.querySelectorAll<HTMLButtonElement>('[data-testid="jobs-chip-remove"]')];
    const next = btns[index] ?? btns[index - 1];
    if (next) next.focus();
    else await this.focusFirst();
  }

  private async clear(): Promise<void> {
    this.gone = new Set(this.chips().map((c) => c.kind));
    this.note = null;
    this.emit({ filters: clearAll(this.filters, this.active), cause: 'clear' });
    announce('Every filter is off for this search');
    await this.focusFirst();
  }

  private salary(): void {
    const amount = this.renderRoot.querySelector<HTMLInputElement>('[data-testid="jobs-filter-salary"]');
    const currency = this.renderRoot.querySelector<HTMLElement & { value: string }>('[data-testid="jobs-filter-salary-currency"]')?.value || this.options?.currencies[0] || 'USD';
    const raw = (amount?.value ?? '').trim();
    if (raw && !(/^\d+$/.test(raw) && Number(raw) >= 1 && Number(raw) <= 1e9)) {
      this.salaryError = 'Enter a yearly amount in whole units, or leave it empty.';
      return;
    }
    this.salaryError = '';
    const cur = this.val('salary_floor');
    const next = raw ? { amount: Number(raw), currency } : null;
    if (JSON.stringify(next) === JSON.stringify(cur ?? null)) return;
    this.set({ salary_floor: next }, 'salary');
  }

  private keyword(k: 'must_have_keywords' | 'exclude_keywords', input: HTMLInputElement): void {
    const v = input.value.replace(/,/g, ' ').split(/\s+/).filter(Boolean).join(' ').slice(0, 40);
    if (!v) return;
    const list = this.list(k);
    input.value = '';
    if (list.some((x) => x.toLowerCase() === v.toLowerCase())) {
      announce(`${v} is already in the list`);
      return;
    }
    this.set({ [k]: [...list, v] }, k === 'must_have_keywords' ? 'must_have' : 'excluded_keyword');
    announce(`Added ${v}`);
  }

  private async saveAsPrefs(): Promise<void> {
    const prefs = this.prefs;
    if (!prefs) return;
    const merged = mergeQuick(prefs, this.filters);
    const r = await this.saving.run((signal) => api.preferences.save(merged as unknown as Record<string, unknown>, { signal }));
    if (!r) return;
    this.savedNote = 'Saved as your preferences';
    announce(this.savedNote);
    this.dispatchEvent(new CustomEvent('prefs-saved', { detail: { preferences: r.preferences }, bubbles: true, composed: true }));
  }

  // ------------------------------------------------------------ render
  private chips(): FilterChip[] {
    return chipsFrom(this.active, this.prefs, this.filters, this.regionLabel).filter((c) => !this.gone.has(c.kind) && !(this.filters && removedHere(this.filters, c.kind)));
  }

  private err(field: string) {
    const e = this.error;
    if (!e || (filterField(e.field) ?? e.field).split('.')[0] !== field) return nothing;
    return html`<p class="field-error" role="alert" data-testid="jobs-filter-error" id="jobs-filter-error"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>${e.message}</p>`;
  }

  /** The error's id for the control it names (so the message is read with the control). */
  private describedBy(field: string): string | typeof nothing {
    return this.invalid(field) === 'true' ? 'jobs-filter-error' : nothing;
  }

  private invalid(...fields: string[]): 'true' | 'false' {
    const e = this.error;
    return e && fields.includes((filterField(e.field) ?? e.field).split('.')[0] ?? '') ? 'true' : 'false';
  }

  private kwField(k: 'must_have_keywords' | 'exclude_keywords', testid: string, label: string, placeholder: string) {
    const items = this.list(k);
    const id = `${testid}-input`;
    return html`<div class="kw ctl" data-testid=${testid}>
      <label class="field-label" for=${id}>${label}</label>
      <ul aria-label=${label} ?hidden=${!items.length}>
        ${items.map(
          (v) => html`<li><hud-chip
              >${v}<button
                type="button"
                class="btn ghost sm icon-only chip-x"
                aria-label="Remove ${v}"
                @click=${() => this.set({ [k]: items.filter((x) => x !== v) }, k === 'must_have_keywords' ? 'must_have' : 'excluded_keyword')}
              ><sl-icon name="x-lg" aria-hidden="true"></sl-icon></button></hud-chip
            ></li>`,
        )}
      </ul>
      <input
        id=${id}
        maxlength="40"
        placeholder=${placeholder}
        aria-invalid=${this.invalid(k)}
        aria-describedby=${this.invalid(k) === 'true' ? `${id}-help jobs-filter-error` : `${id}-help`}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            this.keyword(k, e.target as HTMLInputElement);
          }
        }}
        @blur=${(e: FocusEvent) => this.keyword(k, e.target as HTMLInputElement)}
      />
      <span class="sr" id="${id}-help">Enter adds a word.</span>
      ${this.err(k)}
    </div>`;
  }

  private renderMore() {
    const o = this.options;
    const levels = o?.levels ?? [];
    const level = (k: 'seniority_min' | 'seniority_max') => (this.val(k) as string | null | undefined) ?? ANY;
    return html`<div class="more" id="jobs-filters-more-panel" ?hidden=${!this.moreOpen}>
      <div class="ctl multi">
        <sl-select label="Employment type" size="small" hoist multiple max-options-visible="2" placeholder="Any type" data-testid="jobs-filter-employment" aria-invalid=${this.invalid('employment_types')} aria-describedby=${this.describedBy('employment_types')}
          .value=${live(this.list('employment_types'))}
          @sl-change=${(e: Event) => this.set({ employment_types: [...((e.target as HTMLElement & { value: string[] }).value ?? [])] }, 'employment_type')}>
          ${(o?.employment_types ?? Object.keys(EMPLOYMENT_LABEL)).map((t) => html`<sl-option value=${t}>${EMPLOYMENT_LABEL[t] ?? t}</sl-option>`)}
        </sl-select>
        ${this.err('employment_types')}
      </div>
      ${(['seniority_min', 'seniority_max'] as const).map(
        (k) => html`<div class="ctl level">
          <sl-select label=${k === 'seniority_min' ? 'Seniority from' : 'Seniority to'} size="small" hoist data-testid=${k === 'seniority_min' ? 'jobs-filter-seniority-min' : 'jobs-filter-seniority-max'} aria-invalid=${this.invalid(k)} aria-describedby=${this.describedBy(k)}
            .value=${live(level(k))}
            @sl-change=${(e: Event) => {
              const v = (e.target as HTMLElement & { value: string }).value;
              this.set({ [k]: v && v !== ANY ? v : null }, 'seniority');
            }}>
            <sl-option value=${ANY}>Any</sl-option>
            ${levels.map((l) => html`<sl-option value=${l}>${cap(l)}</sl-option>`)}
          </sl-select>
          ${this.err(k)}
        </div>`,
      )}
      <span class="switch-tip"><sl-switch class="switch" size="small" data-testid="jobs-filter-visa" aria-invalid=${this.invalid('visa_sponsorship')} aria-describedby=${this.describedBy('visa_sponsorship')} .checked=${live(!!this.val('visa_sponsorship'))} @sl-change=${(e: Event) => this.set({ visa_sponsorship: (e.target as HTMLInputElement).checked }, 'visa')}>I need visa sponsorship</sl-switch><hud-info-tip
        label="About visa sponsorship"
        text="Only for jobs that need you to move: on site elsewhere, or remote only in other countries. Such a job is hidden when it says it doesn't sponsor; one that doesn't mention it stays, with a note, ranked a little lower."
      ></hud-info-tip></span>
      ${this.err('visa_sponsorship')}
      ${this.kwField('must_have_keywords', 'jobs-filter-must', 'Must mention', 'e.g. typescript')} ${this.kwField('exclude_keywords', 'jobs-filter-exclude', 'Exclude listings that mention', 'e.g. php')}
      <div class="ctl multi">
        <sl-select label="Sources" size="small" hoist multiple max-options-visible="1" placeholder="Every source" data-testid="jobs-filter-sources" aria-invalid=${this.invalid('sources')} aria-describedby=${this.describedBy('sources')}
          .value=${live(this.list('sources'))}
          @sl-change=${(e: Event) => this.set({ sources: [...((e.target as HTMLElement & { value: string[] }).value ?? [])] }, 'source')}>
          ${(o?.sources ?? []).map((s) => html`<sl-option value=${s.id}>${s.label}</sl-option>`)}
        </sl-select>
        ${this.err('sources')}
      </div>
      <div class="save-row">
        ${busyButton(this.saving, {
          testid: 'jobs-filter-save-prefs',
          label: 'Save as my preferences',
          busyLabel: 'Saving…',
          size: 'sm',
          icon: 'bookmark',
          disabled: !this.prefs,
          title: this.prefs ? undefined : 'Your preferences are still loading',
          onRun: () => this.saveAsPrefs(),
        })}
        ${this.savedNote ? html`<span class="saved-note"><sl-icon name="check2" aria-hidden="true"></sl-icon> ${this.savedNote}</span>` : nothing}
      </div>
    </div>`;
  }

  private renderChips() {
    const chips = this.chips();
    if (!chips.length && !this.note) return html`<div class="chips" data-testid="jobs-chips" hidden></div>`;
    return html`<div class="chips" data-testid="jobs-chips" role="group" aria-label="Active filters">
      ${chips.map(
        (c, i) => html`<span data-testid="jobs-chip-${c.kind}" data-origin=${c.origin}
          ><hud-chip tone=${c.hidden ? 'warn' : 'neutral'}
            >${c.text}${c.origin === 'preferences' ? html`<span class="sr"> (your preferences)</span>` : nothing}${c.removable
              ? html`<button type="button" class="btn ghost sm icon-only chip-x" data-testid="jobs-chip-remove" data-tutorial="jobs-chip-remove-${c.kind}" aria-label="Remove filter ${c.label}" title="Remove for this search" @click=${() => void this.removeAt(c, i)}>
                  <sl-icon name="x-lg" aria-hidden="true"></sl-icon>
                </button>`
              : nothing}</hud-chip
          ></span>`,
      )}
      ${chips.some((c) => c.removable) ? html`<button type="button" class="btn ghost sm" data-testid="jobs-chips-clear" data-tutorial="jobs-chips-clear" @click=${() => void this.clear()}>Clear all</button>` : nothing}
      ${this.note
        ? html`<p class="note" data-testid="jobs-chips-note">
            ${this.note.text.replace(/ · Edit preferences to remove it for good$/, '')}${this.note.prefs
              ? html` · <button type="button" class="link-btn" aria-haspopup="dialog" @click=${(e: Event) => (e.currentTarget as HTMLElement).dispatchEvent(new CustomEvent('edit-prefs', { bubbles: true, composed: true }))}>Edit preferences</button> to remove it for good`
              : nothing}
          </p>`
        : nothing}
    </div>`;
  }

  override render() {
    const o = this.options;
    const floor = this.val('salary_floor');
    const moreCount = ['employment_type', 'seniority', 'visa', 'must_have', 'excluded_keyword', 'source'].filter((k) => this.active.some((a) => a.kind === k) || isActive(this.filters, k)).length;
    return html`<section class="filters" data-testid="jobs-filters" data-tutorial="jobs-filters" aria-label="Filters" aria-busy=${this.busy ? 'true' : 'false'}>
      <div class="bar" role="group" aria-label="Quick filters">
        <div class="ctl posted">
          <sl-select label="Posted" size="small" hoist data-testid="jobs-filter-posted" data-tutorial="jobs-filter-posted" aria-invalid=${this.invalid('posted_within')} aria-describedby=${this.describedBy('posted_within')}
            .value=${live(String(this.val('posted_within') ?? 'any'))}
            @sl-change=${(e: Event) => this.set({ posted_within: (e.target as HTMLElement & { value: string }).value }, 'posted')}>
            ${(o?.posted_within ?? Object.keys(POSTED_LABEL)).map((p) => html`<sl-option value=${p}>${POSTED_LABEL[p] ?? p}</sl-option>`)}
          </sl-select>
          ${this.err('posted_within')}
        </div>
        <div class="ctl multi">
          <sl-select label="Work mode" size="small" hoist multiple max-options-visible="2" placeholder="Any work mode" data-testid="jobs-filter-workmode" aria-invalid=${this.invalid('work_modes')} aria-describedby=${this.describedBy('work_modes')}
            .value=${live(this.list('work_modes'))}
            @sl-change=${(e: Event) => this.set({ work_modes: [...((e.target as HTMLElement & { value: string[] }).value ?? [])] }, 'work_mode')}>
            ${(o?.work_modes ?? Object.keys(WORK_MODE_LABEL)).map((m) => html`<sl-option value=${m}>${WORK_MODE_LABEL[m] ?? m}</sl-option>`)}
          </sl-select>
          ${this.err('work_modes')}
        </div>
        <div class="ctl">
          <label class="field-label" for="jf-salary">Salary at least <span class="sr">(per year)</span></label>
          <div class="joined">
            <input
              id="jf-salary"
              data-testid="jobs-filter-salary"
              type="number"
              inputmode="numeric"
              min="1"
              step="1000"
              placeholder="Per year"
              aria-invalid=${this.salaryError ? 'true' : this.invalid('salary_floor')}
              aria-describedby=${this.salaryError ? 'jf-salary-error' : nothing}
              .value=${live(floor ? String(floor.amount) : '')}
              @change=${() => this.salary()}
              @keydown=${(e: KeyboardEvent) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  this.salary();
                }
              }}
            />
            <sl-select size="small" hoist label="Currency" data-testid="jobs-filter-salary-currency" .value=${live(floor?.currency ?? o?.currencies[0] ?? 'USD')} @sl-change=${() => this.salary()}>
              ${(o?.currencies ?? ['USD']).map((c) => html`<sl-option value=${c}>${c}</sl-option>`)}
            </sl-select>
          </div>
          ${this.salaryError ? html`<p class="field-error" role="alert" id="jf-salary-error">${this.salaryError}</p>` : this.err('salary_floor')}
        </div>
        <sl-switch class="switch" size="small" data-testid="jobs-filter-salary-required" .checked=${live(!!this.val('salary_required'))} @sl-change=${(e: Event) => this.set({ salary_required: (e.target as HTMLInputElement).checked }, 'salary_missing')}>Only with salary</sl-switch>
        <button
          type="button"
          class="btn sm more-btn"
          data-testid="jobs-filters-more"
          data-tutorial="jobs-filters-more"
          aria-expanded=${this.moreOpen ? 'true' : 'false'}
          aria-controls="jobs-filters-more-panel"
          @click=${() => (this.moreOpen = !this.moreOpen)}
        >
          More filters${moreCount ? html`<sl-badge variant="neutral" pill>${moreCount}</sl-badge>` : nothing}<sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon>
        </button>
      </div>
      ${this.busy ? html`<p class="busy-line" data-testid="jobs-filters-busy"><span class="spin" aria-hidden="true"></span>Updating results…</p>` : nothing}
      ${this.renderMore()} ${this.renderChips()}
    </section>`;
  }
}

/** A quick override that turns `kind` off: its chip is gone at once (before the refilter answers). */
function removedHere(quick: SearchFilters, kind: string): boolean {
  const off = { posted: 'posted_within', salary: 'salary_floor', salary_missing: 'salary_required', work_mode: 'work_modes', employment_type: 'employment_types', visa: 'visa_sponsorship', must_have: 'must_have_keywords', excluded_keyword: 'exclude_keywords', source: 'sources', eligibility: 'hide_ineligible' }[kind] as keyof SearchFilters | undefined;
  if (kind === 'seniority') return quick.seniority_min === null && quick.seniority_max === null;
  if (!off || quick[off] === undefined) return false;
  return !isActive(quick, kind);
}

/** Each kind's name, for hosts that announce a change. */
export const filterName = (kind: string): string => KIND_LABEL[kind] ?? kind;

declare global {
  interface HTMLElementTagNameMap {
    'hud-jobs-filters': HudJobsFilters;
  }
}
