import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { live } from 'lit/directives/live.js';
import { api, ApiError, type ApplyDefaults, type EeoKey } from '../../api';
import { announce } from '../../lib/announce';
import { onSandboxChange } from '../../lib/sandbox-events';
import {
  boolToRadio,
  checkDefaults,
  cloneDefaults,
  defaultsDirty,
  EEO_KEYS,
  EEO_LABELS,
  eeoFromSelect,
  eeoToSelect,
  fieldErrors,
  MAX_LABEL,
  MAX_TEXT,
  radioToBool,
  textOrNull,
} from './apply-defaults-model';
import '../../components/hud-busy-button';
import '../../components/hud-error';
import '../../components/hud-state';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/radio-group/radio-group.js';
import '@shoelace-style/shoelace/dist/components/radio/radio.js';
import '@shoelace-style/shoelace/dist/components/select/select.js';
import '@shoelace-style/shoelace/dist/components/option/option.js';
import '../../components/hud-info-tip';

const HELP = 'Used only by Auto-apply, and only for these questions. Never guessed.';

/**
 * Settings → Preferences → "Application answers" (add-auto-apply D14, D18.6): the application
 * defaults Auto-apply fills into eligibility, notice period, salary and (only when you choose)
 * self-identification questions. One panel, Save its one primary, errors at their field, Retry on a
 * failure. Light DOM: styled by the Settings stage like the Preferences form around it.
 */
@customElement('hud-apply-answers')
export class HudApplyAnswers extends LitElement {
  @property({ type: Boolean }) active = false;
  @state() private saved: ApplyDefaults | null = null;
  @state() private draft: ApplyDefaults | null = null;
  /** The typed exact labels, kept while "Use this answer" is not chosen (so switching back restores it). */
  @state() private labels: Record<EeoKey, string> = { gender: '', race: '', hispanic_latino: '', veteran: '', disability: '' };
  @state() private loadError = '';
  @state() private loading = false;
  @state() private errors: Record<string, string> = {};
  @state() private saveError: string | null = null;
  @state() private justSaved = false;
  private offSandbox: (() => void) | null = null;
  private gen = 0;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    // A tutorial's sandbox turned on or off: what is shown belongs to the other side; reload.
    this.offSandbox = onSandboxChange(() => {
      this.gen++;
      this.saved = null;
      this.draft = null;
      this.errors = {};
      this.saveError = null;
      if (this.active) void this.load();
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offSandbox?.();
    this.offSandbox = null;
  }

  override willUpdate(changed: PropertyValues<this>): void {
    // Unsaved changes stay when the tab opens again.
    if (changed.has('active') && this.active && (!this.draft || !defaultsDirty(this.draft, this.saved))) void this.load();
  }

  private async load(): Promise<void> {
    const gen = ++this.gen;
    this.loading = true;
    this.loadError = '';
    try {
      const d = await api.apply.defaults();
      if (gen !== this.gen) return;
      this.saved = d;
      this.draft = cloneDefaults(d);
      const labels = { ...this.labels };
      for (const k of EEO_KEYS) {
        const c = d.eeo[k];
        if (c && typeof c === 'object') labels[k] = c.label;
      }
      this.labels = labels;
      this.errors = {};
    } catch (e) {
      if (gen !== this.gen) return;
      this.loadError = e instanceof Error ? e.message : String(e);
    } finally {
      if (gen === this.gen) this.loading = false;
    }
  }

  private edit(fn: (d: ApplyDefaults) => void, clear?: string): void {
    if (!this.draft) return;
    const next = cloneDefaults(this.draft);
    fn(next);
    this.draft = next;
    this.justSaved = false;
    if (clear && clear in this.errors) {
      const e = { ...this.errors };
      delete e[clear];
      this.errors = e;
    }
  }

  private readonly saveAction = async (signal: AbortSignal): Promise<ApplyDefaults | null> => {
    const d = this.draft;
    if (!d) return null;
    this.saveError = null;
    const local = checkDefaults(d);
    if (Object.keys(local).length) {
      this.errors = local;
      await this.focusFirstError();
      return null;
    }
    try {
      return await api.apply.saveDefaults(d, { signal });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'invalid_defaults') {
        const errs = fieldErrors(e.body);
        if (Object.keys(errs).length) {
          this.errors = errs;
          await this.focusFirstError();
          return null;
        }
      }
      throw e;
    }
  };

  private onSaved(e: CustomEvent<ApplyDefaults | null>): void {
    if (!e.detail) return;
    this.saved = e.detail;
    this.draft = cloneDefaults(e.detail);
    this.errors = {};
    this.saveError = null;
    this.justSaved = true;
    announce('Application answers saved.');
  }

  private onSaveFailed(e: CustomEvent<unknown>): void {
    const err = e.detail;
    this.saveError = err instanceof Error && err.message ? err.message : 'Not saved.';
  }

  private async retrySave(): Promise<void> {
    await this.updateComplete;
    void this.querySelector<HTMLElement & { run?: () => Promise<void> }>('[data-testid="apply-answers-save"]')?.run?.();
  }

  private async focusFirstError(): Promise<void> {
    await this.updateComplete;
    const first = Object.keys(this.errors)[0];
    if (!first) return;
    const id = first === 'notice_period' ? 'apply-notice' : first === 'salary_expectation' ? 'apply-salary' : first.startsWith('eeo.') ? `apply-eeo-${first.slice(4)}-label` : '';
    if (first.startsWith('eeo.')) {
      const det = this.querySelector<HTMLDetailsElement>('[data-testid="apply-answers-eeo"]');
      if (det) det.open = true;
      await this.updateComplete;
    }
    (id ? this.querySelector<HTMLElement>(`#${id}`) : null)?.focus();
  }

  // ------------------------------------------------------------ render

  private yesNo(id: string, label: string, value: boolean | null, set: (v: boolean | null) => void) {
    return html`<sl-radio-group
      id=${id}
      data-testid=${id}
      label=${label}
      name=${id}
      .value=${live(boolToRadio(value))}
      @sl-change=${(e: Event) => set(radioToBool((e.target as HTMLElement & { value: string }).value))}
    >
      <sl-radio value="yes">Yes</sl-radio>
      <sl-radio value="no">No</sl-radio>
      <sl-radio value="unset">Not set</sl-radio>
    </sl-radio-group>`;
  }

  private text(id: string, key: 'notice_period' | 'salary_expectation', label: string, help: string, placeholder: string) {
    const d = this.draft!;
    const err = this.errors[key];
    const described = err ? `${id}-help ${id}-error` : `${id}-help`;
    return html`<div class="field">
      <label class="field-label" for=${id}>${label} <span class="opt">(optional)</span></label>
      <input
        id=${id}
        class="field-input"
        data-testid=${id}
        maxlength=${MAX_TEXT}
        autocomplete="off"
        placeholder=${placeholder}
        aria-invalid=${err ? 'true' : 'false'}
        aria-describedby=${described}
        .value=${live(d[key] ?? '')}
        @input=${(e: Event) => {
          const v = (e.target as HTMLInputElement).value;
          this.edit((x) => (x[key] = textOrNull(v)), key);
        }}
      />
      <p class="field-help" id="${id}-help">${help}</p>
      ${err ? html`<p class="field-error" id="${id}-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${err}</p>` : nothing}
    </div>`;
  }

  private eeo(k: EeoKey) {
    const d = this.draft!;
    const sel = eeoToSelect(d.eeo[k]);
    const id = `apply-eeo-${k}`;
    const errKey = `eeo.${k}`;
    const err = this.errors[errKey];
    return html`<div class="field">
      <sl-select
        id=${id}
        data-testid=${id}
        hoist
        label=${EEO_LABELS[k]}
        .value=${live(sel)}
        placeholder="Not set"
        @sl-change=${(e: Event) => {
          const v = (e.target as HTMLElement & { value: string }).value;
          this.edit((x) => (x.eeo[k] = eeoFromSelect(v, this.labels[k])), errKey);
        }}
      >
        <sl-option value="">Not set</sl-option>
        <sl-option value="decline">Decline to self-identify</sl-option>
        <sl-option value="label">Use this answer</sl-option>
      </sl-select>
      ${sel === 'label'
        ? html`<label class="field-label" for="${id}-label">The answer, exactly as the form shows it</label>
            <input
              id="${id}-label"
              class="field-input"
              data-testid="${id}-label"
              maxlength=${MAX_LABEL}
              autocomplete="off"
              aria-invalid=${err ? 'true' : 'false'}
              aria-describedby=${err ? `${id}-error` : nothing}
              .value=${live(this.labels[k])}
              @input=${(e: Event) => {
                const v = (e.target as HTMLInputElement).value;
                this.labels = { ...this.labels, [k]: v };
                this.edit((x) => (x.eeo[k] = { label: v }), errKey);
              }}
            />
            ${err ? html`<p class="field-error" id="${id}-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${err}</p>` : nothing}`
        : nothing}
    </div>`;
  }

  override render() {
    if (!this.active) return nothing;
    const head = html`<h2 id="h-apply-answers">Application answers</h2>`;
    if (!this.draft) {
      return html`<section class="panel" aria-labelledby="h-apply-answers" data-testid="apply-answers" aria-busy=${this.loading ? 'true' : 'false'}>
        ${head}
        ${this.loadError && !this.loading
          ? html`<hud-error variant="block" data-testid="apply-answers-load-error" heading="Couldn't load your application answers" message=${this.loadError} @hud-retry=${() => void this.load()}></hud-error>`
          : html`<hud-state kind="loading" heading="Loading your application answers…"></hud-state>`}
      </section>`;
    }
    const d = this.draft;
    const dirty = defaultsDirty(d, this.saved);
    const eeoSet = EEO_KEYS.filter((k) => d.eeo[k] !== null).length;
    return html`<section class="panel" aria-labelledby="h-apply-answers" data-testid="apply-answers">
      ${head}
      <p class="hint" id="apply-answers-help">${HELP}</p>
      <div class="apply-answers-fields">
      ${this.yesNo('apply-work-authorized', 'Authorised to work where the job is', d.work_authorized, (v) => this.edit((x) => (x.work_authorized = v)))}
      ${this.yesNo('apply-needs-sponsorship', 'Need visa sponsorship', d.needs_sponsorship, (v) => this.edit((x) => (x.needs_sponsorship = v)))}
      ${this.text('apply-notice', 'notice_period', 'Notice period', 'One line, for example "4 weeks".', '4 weeks')}
      ${this.text('apply-salary', 'salary_expectation', 'Salary expectation', 'One line, for example "EUR 70,000 per year".', 'EUR 70,000 per year')}
      <details class="disclosure" data-testid="apply-answers-eeo" ?open=${eeoSet > 0 || EEO_KEYS.some((k) => `eeo.${k}` in this.errors)}>
        <summary>Voluntary self-identification${eeoSet ? ` (${eeoSet} set)` : ''}</summary>
        <p class="hint">
          Left for you on every form unless you choose here.<hud-info-tip
            label="About self-identification"
            text="Left for you on every form unless you choose here. Bullmastiff never infers these from your profile or name."
          ></hud-info-tip>
        </p>
        ${EEO_KEYS.map((k) => this.eeo(k))}
      </details>
      </div>
      ${this.saveError
        ? html`<hud-error variant="banner" no-dismiss data-testid="apply-answers-error" heading="Application answers not saved" message=${this.saveError} @hud-retry=${() => void this.retrySave()}></hud-error>`
        : nothing}
      <div class="actions">
        <hud-busy-button
          data-testid="apply-answers-save"
          variant="primary"
          label="Save application answers"
          busy-label="Saving…"
          no-inline-error
          ?disabled=${!dirty}
          .action=${this.saveAction}
          @hud-done=${(e: CustomEvent<ApplyDefaults | null>) => this.onSaved(e)}
          @hud-error=${(e: CustomEvent<unknown>) => this.onSaveFailed(e)}
        ></hud-busy-button>
        <span class="note ${this.justSaved && !dirty ? 'ok' : ''}" role="status" data-testid="apply-answers-state">${dirty ? 'Unsaved changes' : this.justSaved ? 'Saved' : ''}</span>
      </div>
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-apply-answers': HudApplyAnswers;
  }
}
