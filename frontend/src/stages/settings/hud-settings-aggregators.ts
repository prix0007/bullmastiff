import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { ApiError, api, isAbort } from '../../api';
import { toasts } from '../../lib/toast';
import { plural } from '../../lib/format';
import '../../components/hud-info-tip';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

/** A provider of GET /api/aggregators (job-index phase E). Never carries a key. */
export interface AggregatorItem {
  id: string;
  label: string;
  signup_url: string;
  fields: Array<{ name: string; label: string }>;
  configured: boolean;
  /** off, ready, ok, error, key_rejected, rate_limited. */
  status: string;
  message: string | null;
  last_ok_ms: number | null;
  retry_at_ms: number | null;
  listings: number;
  used_today: number;
  daily_budget: number;
  attribution: { text: string; url: string } | null;
}

const ABOUT =
  'Adzuna and Jooble are job search engines with official APIs. Each needs a free key you create on their site. Keys are kept only in your system keychain, never in a file or the database. A search sends them only your search words and the place below, at most a few times per refresh. Their listings join your job index and age out after 21 days; a company board’s copy of the same role always wins. Careerjet is not offered: its API needs your IP address on every call.';

/** One line of a provider's state. */
export function aggregatorStatus(p: AggregatorItem): { text: string; tone: 'none' | 'ok' | 'warn' | 'fail' } {
  if (!p.configured) return { text: 'Off: add a key to use it', tone: 'none' };
  switch (p.status) {
    case 'ok':
      return { text: `On · ${plural(p.listings, 'open listing')} · ${p.used_today} of ${p.daily_budget} requests today`, tone: 'ok' };
    case 'key_rejected':
      return { text: p.message ?? `${p.label} rejected the key. Check it, or get a new one.`, tone: 'fail' };
    case 'rate_limited':
      return { text: p.message ?? `${p.label} asked to slow down; it tries again later.`, tone: 'warn' };
    case 'error':
      return { text: `Failing: ${p.message ?? 'no answer'}`, tone: 'fail' };
    default:
      return { text: 'Key saved in your system keychain · used on the next refresh', tone: 'ok' };
  }
}

const COUNTRY_NAMES: Readonly<Record<string, string>> = { in: 'India', gb: 'United Kingdom', us: 'United States', au: 'Australia', ca: 'Canada', de: 'Germany', fr: 'France', nl: 'Netherlands', sg: 'Singapore' };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Settings → Job sources → Aggregators (job-index phase E): per provider masked key fields, Save,
 * Remove (red), Test connection, a status line and the sign-up link; the place the searches name.
 * Rendered in light DOM like the other Settings sections.
 */
@customElement('hud-settings-aggregators')
export class HudSettingsAggregators extends LitElement {
  @property({ type: Boolean }) active = false;
  @state() private items: AggregatorItem[] | null = null;
  @state() private absent = false;
  @state() private loadError = '';
  @state() private location = '';
  @state() private country = 'in';
  @state() private countries: string[] = ['in'];
  @state() private placeBusy = false;
  @state() private placeError = '';
  /** Typed key fields per provider (cleared once saved; never read back from the server). */
  @state() private drafts = new Map<string, Record<string, string>>();
  @state() private busy = new Map<string, string>();
  @state() private errors = new Map<string, { field: string; message: string }>();
  @state() private results = new Map<string, string>();
  @state() private live = '';
  /** The provider whose Remove asks to confirm. */
  @state() private confirming: string | null = null;

  override createRenderRoot() {
    return this;
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('active') && this.active) void this.load();
  }

  private async load(): Promise<void> {
    try {
      const v = await api.aggregators.list();
      this.items = v.providers as unknown as AggregatorItem[];
      this.location = v.config.location;
      this.country = v.config.country;
      this.countries = v.countries;
      this.loadError = '';
    } catch (e) {
      if (isAbort(e)) return;
      if (e instanceof ApiError && e.status === 404) this.absent = true;
      else this.loadError = errText(e);
    }
  }

  private set<K, V>(m: Map<K, V>, k: K, v: V | undefined): Map<K, V> {
    const n = new Map(m);
    if (v === undefined) n.delete(k);
    else n.set(k, v);
    return n;
  }

  private replace(p: AggregatorItem): void {
    this.items = (this.items ?? []).map((x) => (x.id === p.id ? p : x));
  }

  private draftOf(p: AggregatorItem): Record<string, string> {
    return this.drafts.get(p.id) ?? {};
  }

  private filled(p: AggregatorItem): boolean {
    const d = this.draftOf(p);
    return p.fields.every((f) => (d[f.name] ?? '').trim().length > 0);
  }

  private async save(p: AggregatorItem): Promise<void> {
    if (!this.filled(p) || this.busy.has(p.id)) return;
    this.busy = this.set(this.busy, p.id, 'Saving…');
    this.errors = this.set(this.errors, p.id, undefined);
    try {
      const body = Object.fromEntries(p.fields.map((f) => [f.name, (this.draftOf(p)[f.name] ?? '').trim()]));
      const r = await api.aggregators.saveKey(p.id, body);
      this.drafts = this.set(this.drafts, p.id, undefined);
      this.replace(r.provider as unknown as AggregatorItem);
      this.say(`${p.label} key saved in your system keychain.`);
    } catch (e) {
      const field = e instanceof ApiError && e.field ? e.field : p.fields[0]?.name ?? 'key';
      this.errors = this.set(this.errors, p.id, { field, message: errText(e) });
    } finally {
      this.busy = this.set(this.busy, p.id, undefined);
    }
  }

  private async test(p: AggregatorItem): Promise<void> {
    if (this.busy.has(p.id)) return;
    this.busy = this.set(this.busy, p.id, 'Testing…');
    this.results = this.set(this.results, p.id, undefined);
    this.errors = this.set(this.errors, p.id, undefined);
    try {
      const r = await api.aggregators.test(p.id);
      this.replace(r.provider as unknown as AggregatorItem);
      const text = `Works: found ${plural(r.listings, 'listing')} for “${r.query}”.`;
      this.results = this.set(this.results, p.id, text);
      this.say(text);
    } catch (e) {
      this.errors = this.set(this.errors, p.id, { field: '', message: errText(e) });
      void this.load();
    } finally {
      this.busy = this.set(this.busy, p.id, undefined);
    }
  }

  private async removeKey(p: AggregatorItem): Promise<void> {
    if (this.busy.has(p.id)) return;
    this.busy = this.set(this.busy, p.id, 'Removing…');
    try {
      const r = await api.aggregators.removeKey(p.id);
      this.confirming = null;
      this.replace(r.provider as unknown as AggregatorItem);
      this.results = this.set(this.results, p.id, undefined);
      this.say(`${p.label} is off: its key is removed from your system keychain${r.closed ? ` and ${plural(r.closed, 'listing')} left your results` : ''}.`);
    } catch (e) {
      toasts.show({ message: `Couldn't remove the ${p.label} key: ${errText(e)}`, variant: 'error', key: `agg-remove-${p.id}`, action: { label: 'Retry', run: () => void this.removeKey(p) } });
    } finally {
      this.busy = this.set(this.busy, p.id, undefined);
    }
  }

  private async savePlace(e: Event): Promise<void> {
    e.preventDefault();
    this.placeBusy = true;
    this.placeError = '';
    try {
      const r = await api.aggregators.setConfig({ location: this.location.trim(), country: this.country });
      this.location = r.config.location;
      this.say(r.config.location ? `Aggregator searches now name ${r.config.location}.` : 'Aggregator searches name no place.');
    } catch (err) {
      this.placeError = errText(err);
    } finally {
      this.placeBusy = false;
    }
  }

  private say(text: string): void {
    this.live = text;
  }

  private renderProvider(p: AggregatorItem) {
    const st = aggregatorStatus(p);
    const busy = this.busy.get(p.id);
    const err = this.errors.get(p.id);
    const result = this.results.get(p.id);
    const draft = this.draftOf(p);
    return html`<div class="agg-card" data-testid="agg-${p.id}" role="group" aria-labelledby="agg-h-${p.id}">
      <div class="agg-head">
        <h3 id="agg-h-${p.id}">${p.label}</h3>
        <a class="agg-signup" data-testid="agg-signup" href=${p.signup_url} target="_blank" rel="noopener noreferrer">Get a key<sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon></a>
      </div>
      <p class="agg-status tone-${st.tone}" data-testid="agg-status">${st.text}</p>
      <form class="agg-fields" @submit=${(e: Event) => {
        e.preventDefault();
        void this.save(p);
      }}>
        ${p.fields.map((f) => {
          const id = `agg-${p.id}-${f.name}`;
          const invalid = !!err && err.field === f.name;
          return html`<div class="field">
            <label class="field-label" for=${id}>${f.label}</label>
            <input
              id=${id}
              class="field-input"
              type="password"
              autocomplete="off"
              spellcheck="false"
              maxlength="200"
              placeholder=${p.configured ? 'Saved · paste to replace' : 'Paste it here'}
              aria-invalid=${invalid ? 'true' : 'false'}
              aria-describedby=${invalid ? `${id}-err` : p.fields.length > 1 ? `agg-${p.id}-need` : nothing}
              .value=${draft[f.name] ?? ''}
              @input=${(e: Event) => (this.drafts = this.set(this.drafts, p.id, { ...this.draftOf(p), [f.name]: (e.target as HTMLInputElement).value }))}
            />
          </div>`;
        })}
        ${p.fields.length > 1 ? html`<p class="hint" id="agg-${p.id}-need">Both fields are needed.</p>` : nothing}
        <div class="agg-actions">
          <button type="submit" class="btn success" data-testid="agg-save" ?disabled=${!this.filled(p) || !!busy} aria-busy=${busy === 'Saving…' ? 'true' : 'false'}>
            ${busy === 'Saving…' ? html`<span class="spin" aria-hidden="true"></span>Saving…` : html`<sl-icon name="key" aria-hidden="true"></sl-icon>Save`}
          </button>
          ${p.configured
            ? html`<button type="button" class="btn info" data-testid="agg-test" ?disabled=${!!busy} aria-busy=${busy === 'Testing…' ? 'true' : 'false'} @click=${() => void this.test(p)}>
                  ${busy === 'Testing…' ? html`<span class="spin" aria-hidden="true"></span>Testing…` : html`<sl-icon name="plug" aria-hidden="true"></sl-icon>Test connection`}
                </button>
                ${this.confirming === p.id
                  ? html`<span class="agg-confirm" role="group" aria-label="Remove the ${p.label} key?">
                      <span>Remove the key and its listings?</span>
                      <button type="button" class="btn danger solid" data-testid="agg-remove-confirm" ?disabled=${!!busy} aria-busy=${busy === 'Removing…' ? 'true' : 'false'} @click=${() => void this.removeKey(p)}>
                        ${busy === 'Removing…' ? html`<span class="spin" aria-hidden="true"></span>Removing…` : 'Remove'}
                      </button>
                      <button type="button" class="btn ghost" data-testid="agg-remove-cancel" @click=${() => (this.confirming = null)}>Cancel</button>
                    </span>`
                  : html`<button type="button" class="btn danger" data-testid="agg-remove" ?disabled=${!!busy} @click=${() => (this.confirming = p.id)}>
                      <sl-icon name="trash3" aria-hidden="true"></sl-icon>Remove
                    </button>`}`
            : nothing}
        </div>
      </form>
      ${err
        ? html`<p class="field-error" data-testid="agg-error" id=${err.field ? `agg-${p.id}-${err.field}-err` : nothing} role="alert"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>${err.message}</p>`
        : nothing}
      ${result ? html`<p class="agg-result" data-testid="agg-result" role="status"><sl-icon name="check-circle" aria-hidden="true"></sl-icon>${result}</p>` : nothing}
      ${p.attribution ? html`<p class="hint">Listings show “<a class="agg-attr" href=${p.attribution.url} target="_blank" rel="noopener noreferrer">${p.attribution.text}</a>”.</p>` : nothing}
    </div>`;
  }

  override render() {
    if (this.absent) return nothing;
    return html`<section class="panel" data-testid="aggregators-panel" aria-labelledby="h-aggregators">
      <h2 id="h-aggregators">Aggregators</h2>
      <p class="hint">Optional job search engines, with your own free key.<hud-info-tip label="About aggregators" text=${ABOUT}></hud-info-tip></p>
      ${this.loadError
        ? html`<p class="field-error" data-testid="aggregators-load-error" role="alert">Couldn't load the aggregators: ${this.loadError} <button type="button" class="btn sm" @click=${() => void this.load()}>Retry</button></p>`
        : nothing}
      ${this.items === null && !this.loadError ? html`<p class="hint" aria-busy="true"><span class="spin" aria-hidden="true"></span>Loading…</p>` : nothing}
      ${this.items
        ? html`<form class="agg-place" @submit=${(e: Event) => void this.savePlace(e)}>
              <div class="field">
                <label class="field-label" for="agg-location">Place they search</label>
                <input id="agg-location" class="field-input" data-testid="agg-location" maxlength="80" placeholder="e.g. Bengaluru" .value=${this.location} @input=${(e: Event) => (this.location = (e.target as HTMLInputElement).value)} />
              </div>
              <div class="field">
                <label class="field-label" for="agg-country">Country</label>
                <select id="agg-country" class="field-input" data-testid="agg-country" .value=${this.country} @change=${(e: Event) => (this.country = (e.target as HTMLSelectElement).value)}>
                  ${this.countries.map((c) => html`<option value=${c} ?selected=${c === this.country}>${COUNTRY_NAMES[c] ?? c.toUpperCase()}</option>`)}
                </select>
              </div>
              <button type="submit" class="btn success sm" data-testid="agg-place-save" ?disabled=${this.placeBusy} aria-busy=${this.placeBusy ? 'true' : 'false'}>${this.placeBusy ? 'Saving…' : 'Save place'}</button>
              ${this.placeError ? html`<span class="field-error" role="alert">${this.placeError}</span>` : nothing}
            </form>
            <div class="agg-list">${this.items.map((p) => this.renderProvider(p))}</div>`
        : nothing}
      <div class="sr-only" role="status" aria-live="polite">${this.live}</div>
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-settings-aggregators': HudSettingsAggregators;
  }
}
