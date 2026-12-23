import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { live } from 'lit/directives/live.js';
import { api, isAbort, type BuildOptions, type PagesOption, type ResumeDefaultsDoc } from '../../api';
import { toasts } from '../../lib/toast';
import { canTurnOff, cleanOptions, optionsLabel, SECTION_KEYS, SECTION_LABELS, sameOptions, withSection, type SectionKey } from '../../lib/build-options';
import { tutorialSignal } from '../../tutorials/signals';
import '../../components/hud-error';
import '@shoelace-style/shoelace/dist/components/radio-group/radio-group.js';
import '@shoelace-style/shoelace/dist/components/radio-button/radio-button.js';
import '@shoelace-style/shoelace/dist/components/select/select.js';
import '@shoelace-style/shoelace/dist/components/option/option.js';
import '@shoelace-style/shoelace/dist/components/switch/switch.js';
import '@shoelace-style/shoelace/dist/components/checkbox/checkbox.js';
import '../../components/hud-info-tip';

/** sl-select values cannot be empty or hold spaces: "automatic" and the profile's lines by index. */
const AUTO = 'auto';
const short = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * Settings → Resume defaults (add-resume-build-options): the page limit, the headline and summary
 * (automatic or a fixed one from the profile), the sections to print and the contact links, used by
 * every resume that has no options of its own. One form with a draft: Save is the primary action,
 * busy while saving; Reset to defaults (warning) asks once. A save marks the resumes built before
 * as stale, and says so with a way to rebuild them.
 */
@customElement('hud-settings-resume-defaults')
export class HudSettingsResumeDefaults extends LitElement {
  @property({ type: Boolean }) active = false;
  @state() private doc: ResumeDefaultsDoc | null = null;
  @state() private draft: BuildOptions = {};
  @state() private loading = false;
  @state() private loadError = '';
  @state() private saving = false;
  @state() private saveError = '';
  @state() private confirmReset = false;
  @state() private note = '';
  /** What failed last, so Retry repeats it (a save or a reset). */
  @state() private lastOp: 'save' | 'reset' = 'save';

  override createRenderRoot() {
    return this;
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('active') && this.active && !this.doc && !this.loading) void this.load();
  }

  private async load(): Promise<void> {
    this.loading = true;
    this.loadError = '';
    try {
      const d = await api.resumeDefaults.get();
      this.doc = d;
      this.draft = { ...d.options };
    } catch (e) {
      if (!isAbort(e)) this.loadError = e instanceof Error ? e.message : String(e);
    } finally {
      this.loading = false;
    }
  }

  private get dirty(): boolean {
    return !!this.doc && !sameOptions(this.draft, this.doc.options);
  }

  private set<K extends keyof BuildOptions>(k: K, v: BuildOptions[K] | undefined): void {
    const next = { ...this.draft };
    if (v === undefined) delete next[k];
    else next[k] = v;
    this.draft = next;
    this.note = '';
    this.saveError = '';
    void this.updateComplete.then(() => tutorialSignal('settings:resume-defaults-changed'));
  }

  private afterSave(stale: number, what: string): void {
    const msg = stale
      ? `${what} · ${stale} resume${stale === 1 ? '' : 's'} built before ${stale === 1 ? 'is' : 'are'} out of date`
      : what;
    // The note below is the polite live region: no second announcement.
    this.note = msg;
    toasts.show({
      message: msg,
      variant: 'ok',
      key: 'resume-defaults',
      ...(stale ? { action: { label: 'Rebuild in Resumes', run: () => (location.hash = '#resumes') } } : {}),
    });
  }

  private async save(): Promise<void> {
    if (this.saving || !this.dirty) return;
    this.saving = true;
    this.saveError = '';
    this.lastOp = 'save';
    try {
      const r = await api.resumeDefaults.save(cleanOptions(this.draft));
      if (this.doc) this.doc = { ...this.doc, options: r.options, stale: r.stale };
      this.draft = { ...r.options };
      this.afterSave(r.stale, 'Resume defaults saved');
      void this.updateComplete.then(() => tutorialSignal('settings:resume-defaults-saved'));
    } catch (e) {
      this.saveError = e instanceof Error ? e.message : String(e);
    } finally {
      this.saving = false;
    }
  }

  private async reset(): Promise<void> {
    if (this.saving) return;
    this.saving = true;
    this.saveError = '';
    this.lastOp = 'reset';
    try {
      const r = await api.resumeDefaults.reset();
      if (this.doc) this.doc = { ...this.doc, options: r.options, stale: r.stale };
      this.draft = {};
      this.confirmReset = false;
      this.afterSave(r.stale, 'Resume defaults reset: everything is automatic again');
      // Reset is now disabled (nothing to reset): focus the section's heading instead of losing it.
      await this.updateComplete;
      this.querySelector<HTMLElement>('#h-rd')?.focus();
    } catch (e) {
      this.saveError = e instanceof Error ? e.message : String(e);
    } finally {
      this.saving = false;
    }
  }

  private renderSections(d: ResumeDefaultsDoc) {
    const has = d.profile.sections;
    const keys = SECTION_KEYS.filter((k) => has[k]);
    return html`<fieldset class="rd-group" data-testid="rd-sections">
      <legend class="field-label">Sections to include</legend>
      <p class="hint">
        Only the sections your profile has.<hud-info-tip
          label="About sections"
          text="Only the sections your profile has. A resume keeps at least one of Experience, Projects, Skills or Education."
        ></hud-info-tip>
      </p>
      ${keys.map((k: SectionKey) => {
        const on = this.draft.sections?.[k] !== false;
        const locked = on && !canTurnOff(this.draft.sections, k, has);
        return html`<sl-switch
          data-testid="rd-section-${k}"
          .checked=${live(on)}
          ?disabled=${locked || this.saving}
          @sl-change=${(e: Event) => this.set('sections', withSection(this.draft.sections, k, (e.currentTarget as HTMLInputElement).checked))}
          >${SECTION_LABELS[k]}${locked ? html`<span slot="help-text">The last content section stays on: a resume needs content.</span>` : nothing}</sl-switch
        >`;
      })}
    </fieldset>`;
  }

  private renderLinks(d: ResumeDefaultsDoc) {
    if (!d.profile.links.length) return nothing;
    const hidden = new Set(this.draft.hidden_links ?? []);
    return html`<fieldset class="rd-group" data-testid="rd-links">
      <legend class="field-label">Contact links on the resume</legend>
      ${d.profile.links.map(
        (l) => html`<sl-checkbox
          data-testid="rd-link"
          data-label=${l.label}
          .checked=${live(!hidden.has(l.label))}
          ?disabled=${this.saving}
          @sl-change=${(e: Event) => {
            const show = (e.currentTarget as HTMLInputElement).checked;
            const next = new Set(hidden);
            if (show) next.delete(l.label);
            else next.add(l.label);
            this.set('hidden_links', next.size ? [...next] : undefined);
          }}
          >${l.label}</sl-checkbox
        >`,
      )}
    </fieldset>`;
  }

  override render() {
    if (!this.active) return nothing;
    const d = this.doc;
    if (!d && this.loadError) {
      return html`<section class="panel" aria-labelledby="h-rd" data-testid="rd-panel">
        <h2 id="h-rd">Resume defaults</h2>
        <hud-error variant="block" data-testid="rd-load-error" heading="Couldn't load your resume defaults" message=${this.loadError} @hud-retry=${() => void this.load()}></hud-error>
      </section>`;
    }
    if (!d) {
      return html`<section class="panel" aria-labelledby="h-rd" data-testid="rd-panel" aria-busy="true">
        <h2 id="h-rd">Resume defaults</h2>
        <p class="hint" role="status"><span class="spin" aria-hidden="true"></span>Loading your resume defaults…</p>
      </section>`;
    }
    const pages = this.draft.pages ?? AUTO;
    const hIndex = this.draft.headline ? d.profile.headlines.indexOf(this.draft.headline) : -1;
    const sIndex = this.draft.summary ? d.profile.summaries.indexOf(this.draft.summary) : -1;
    return html`<section class="panel resume-defaults" aria-labelledby="h-rd" data-testid="rd-panel">
      <h2 id="h-rd" tabindex="-1">Resume defaults</h2>
      <p class="hint" data-testid="rd-help">
        <strong>What this changes:</strong> every resume without its own options.<hud-info-tip
          label="About Resume defaults"
          text="What this changes: how every resume without its own options is built: a new resume, Rebuild, Rebuild all and batches. Resumes built before are marked “Profile changed” so you can rebuild them. A page limit only leaves out whole lower-relevance bullets and projects; nothing is shortened or made up."
        ></hud-info-tip>
      </p>
      <sl-radio-group
        size="small"
        label="Page limit"
        name="rd-pages"
        data-testid="rd-pages"
        data-tutorial="rd-pages"
        .value=${live(String(pages))}
        @sl-change=${(e: Event) => {
          const v = (e.target as HTMLElement & { value: string }).value;
          this.set('pages', v === AUTO ? undefined : v === 'fit' ? 'fit' : (Number(v) as PagesOption));
        }}
      >
        <sl-radio-button value=${AUTO}>Profile's (${d.profile.page_default} ${d.profile.page_default === 1 ? 'page' : 'pages'})</sl-radio-button>
        <sl-radio-button value="1">1 page</sl-radio-button>
        <sl-radio-button value="2">2 pages</sl-radio-button>
        <sl-radio-button value="fit">Fit content</sl-radio-button>
      </sl-radio-group>
      <div class="rd-row">
        <sl-select
          size="small"
          hoist
          label="Headline"
          data-testid="rd-headline"
          .value=${live(hIndex >= 0 ? `h${hIndex}` : AUTO)}
          @sl-change=${(e: Event) => {
            const v = (e.target as HTMLElement & { value: string }).value;
            this.set('headline', v === AUTO ? undefined : d.profile.headlines[Number(v.slice(1))]);
          }}
        >
          <sl-option value=${AUTO}>Pick automatically for each job</sl-option>
          ${d.profile.headlines.map((h, i) => html`<sl-option value="h${i}">${short(h)}</sl-option>`)}
        </sl-select>
        <sl-select
          size="small"
          hoist
          label="Summary"
          data-testid="rd-summary"
          .value=${live(sIndex >= 0 ? `s${sIndex}` : AUTO)}
          @sl-change=${(e: Event) => {
            const v = (e.target as HTMLElement & { value: string }).value;
            this.set('summary', v === AUTO ? undefined : d.profile.summaries[Number(v.slice(1))]);
          }}
        >
          <sl-option value=${AUTO}>Pick automatically for each job</sl-option>
          ${d.profile.summaries.map((s, i) => html`<sl-option value="s${i}" title=${s}>${short(s)}</sl-option>`)}
        </sl-select>
      </div>
      ${this.renderSections(d)} ${this.renderLinks(d)}
      ${this.saveError
        ? html`<hud-error variant="banner" data-testid="rd-error" heading=${this.lastOp === 'reset' ? "Couldn't reset your resume defaults" : "Couldn't save your resume defaults"} message=${this.saveError} @hud-retry=${() => void (this.lastOp === 'reset' ? this.reset() : this.save())} @hud-dismiss=${() => (this.saveError = '')}></hud-error>`
        : nothing}
      <div class="actions">
        <button type="button" class="btn primary" data-testid="rd-save" data-tutorial="rd-save" ?disabled=${!this.dirty || this.saving} aria-busy=${this.saving ? 'true' : 'false'} @click=${() => void this.save()}>
          ${this.saving ? html`<span class="spin" aria-hidden="true"></span>Saving…` : 'Save defaults'}
        </button>
        ${this.confirmReset
          ? html`<span class="rd-confirm" role="group" aria-label="Reset to defaults?">
              <span class="note">Make every option automatic again?</span>
              <button type="button" class="btn sm warning solid" data-testid="rd-reset-confirm" ?disabled=${this.saving} @click=${() => void this.reset()}><sl-icon name="arrow-counterclockwise" aria-hidden="true"></sl-icon>Reset</button>
              <button
                type="button"
                class="btn sm ghost"
                data-testid="rd-reset-keep"
                @click=${async () => {
                  this.confirmReset = false;
                  await this.updateComplete;
                  this.querySelector<HTMLElement>('[data-testid="rd-reset"]')?.focus();
                }}
              >
                Keep
              </button>
            </span>`
          : html`<button
              type="button"
              class="btn sm warning"
              data-testid="rd-reset"
              ?disabled=${this.saving || (!d.options || !Object.keys(d.options).length)}
              @click=${async () => {
                this.confirmReset = true;
                await this.updateComplete;
                this.querySelector<HTMLElement>('[data-testid="rd-reset-keep"]')?.focus();
              }}
            >
              <sl-icon name="arrow-counterclockwise" aria-hidden="true"></sl-icon>Reset to defaults
            </button>`}
        <span class="note" data-testid="rd-state">${this.dirty ? 'Unsaved changes' : optionsLabel(d.options) === 'Uses your defaults' ? 'Everything is automatic' : 'Saved'}</span>
      </div>
      <p class="note" data-testid="rd-note" role="status">${this.note}</p>
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-settings-resume-defaults': HudSettingsResumeDefaults;
  }
}
