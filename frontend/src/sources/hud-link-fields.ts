import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { FieldError } from '../api';
import {
  KIND_LABELS,
  KIND_PLACEHOLDERS,
  LINK_KINDS,
  MAX_OTHER,
  cloneDraft,
  emptyDraft,
  validateLink,
  validateLinks,
  validateOther,
  withScheme,
  type FieldErrors,
  type KnownKind,
  type LinkError,
  type LinksDraft,
} from './links-model';
import { adoptSourcesStyles } from './styles';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '../components/hud-chip';

let seq = 0;

/** Keep the group's limit error (`links.other`) only while more than 10 rows are filled. */
function withGroupError(errors: FieldErrors, d: LinksDraft): FieldErrors {
  const out = { ...errors };
  const limit = validateLinks(d)['links.other'];
  if (limit) out['links.other'] = limit;
  else delete out['links.other'];
  return out;
}

/**
 * The user's links (D6, D16): LinkedIn, GitHub, X, a portfolio, and up to 10 labelled other links.
 * Used in wizard step 2 and in Settings → Profile → Your links and resume, with the same test ids.
 *
 * - A link is only ever an input value or text: never an anchor, an image or a frame (D17), so
 *   nothing previews, prefetches or loads a favicon.
 * - Errors sit under their field (`aria-invalid`, `aria-describedby`) and clear as the user types.
 *   A link field is also checked on blur, after `https://` is put in front of a value with none.
 * - Fires `hud-links-change` { value } (bubbling, composed) on every edit.
 */
@customElement('hud-link-fields')
export class HudLinkFields extends LitElement {
  @property({ attribute: false }) value: LinksDraft = emptyDraft();
  /** Stored URLs that fail the common rules (`valid: false`): marked "Needs https" until changed. */
  @property({ attribute: false }) needsHttps: ReadonlySet<string> = new Set();
  /** Put the tutorial anchors on the fields (Settings: `sources-portfolio`). */
  @property({ type: Boolean }) anchors = false;
  @property({ type: Boolean }) disabled = false;
  @state() private errors: FieldErrors = {};
  private readonly uid = `lf${++seq}`;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    adoptSourcesStyles(this);
  }

  override willUpdate(changed: PropertyValues<this>): void {
    // A new value from outside (a reload, a sandbox switch): the old errors described other text.
    if (changed.has('value') && changed.get('value') !== undefined && !this.ownChange) this.errors = {};
    this.ownChange = false;
  }
  private ownChange = false;

  /** Check every field, show every error, and return them (field path → error). */
  validate(): FieldErrors {
    this.errors = validateLinks(this.value);
    return this.errors;
  }

  /**
   * Show the server's `errors[]` for links (400 invalid_input). Other fields are ignored. The server
   * numbers other rows among the rows sent, and empty rows are not sent (`toLinksInput`), so its
   * `links.other.N.*` is mapped back to the N-th non-empty row on screen.
   */
  setErrors(list: readonly FieldError[]): void {
    const sent = this.value.other.flatMap((r, i) => (r.label.trim() || r.url.trim() ? [i] : []));
    const next: FieldErrors = {};
    for (const e of list) {
      if (!e.field.startsWith('links.')) continue;
      const m = /^links\.other\.(\d+)\.(label|url)$/.exec(e.field);
      const field = m ? `links.other.${sent[Number(m[1])] ?? Number(m[1])}.${m[2]}` : e.field;
      next[field] = { code: e.code, message: e.message };
    }
    this.errors = next;
  }

  clearErrors(): void {
    this.errors = {};
  }

  /** Focus the first field with an error (in screen order). Returns whether one was found. */
  focusFirstError(): boolean {
    const order = [...LINK_KINDS.map((k) => `links.${k}`), ...this.value.other.flatMap((_r, i) => [`links.other.${i}.label`, `links.other.${i}.url`]), 'links.other'];
    const first = order.find((f) => this.errors[f]);
    if (!first) return false;
    if (first === 'links.other') {
      // The whole group is over the limit: Remove on the last row is the way out.
      const last = this.value.other.length - 1;
      const target = this.querySelector<HTMLButtonElement>(`[data-testid="src-other-remove-${last}"]`) ?? this.querySelector<HTMLButtonElement>('[data-testid="src-other-add"]');
      target?.focus();
      return !!target && document.activeElement === target;
    }
    this.querySelector<HTMLInputElement>(`#${this.idFor(first)}`)?.focus();
    return true;
  }

  private idFor(field: string): string {
    return `${this.uid}-${field.replace(/^links\./, '').replace(/\./g, '-')}`;
  }

  private commit(next: LinksDraft, clear: string[]): void {
    this.ownChange = true;
    this.value = next;
    if (clear.some((f) => this.errors[f]) || this.errors['links.other']) {
      const e = { ...this.errors };
      for (const f of clear) delete e[f];
      this.errors = withGroupError(e, next);
    }
    this.dispatchEvent(new CustomEvent('hud-links-change', { detail: { value: next }, bubbles: true, composed: true }));
  }

  private setKind(kind: KnownKind, v: string): void {
    this.commit({ ...cloneDraft(this.value), [kind]: v }, [`links.${kind}`]);
  }

  private blurKind(kind: KnownKind, input: HTMLInputElement): void {
    const fixed = withScheme(input.value);
    if (fixed !== input.value) {
      input.value = fixed;
      this.setKind(kind, fixed);
    }
    const e = validateLink(kind, fixed);
    this.setError(`links.${kind}`, e);
  }

  private setError(field: string, e: LinkError | null | undefined): void {
    const next = { ...this.errors };
    if (e) next[field] = e;
    else delete next[field];
    this.errors = next;
  }

  private setOther(i: number, key: 'label' | 'url', v: string): void {
    const next = cloneDraft(this.value);
    const row = next.other[i];
    if (!row) return;
    row[key] = v;
    this.commit(next, [`links.other.${i}.${key}`]);
  }

  private blurOtherUrl(i: number, input: HTMLInputElement): void {
    const fixed = withScheme(input.value);
    if (fixed !== input.value) {
      input.value = fixed;
      this.setOther(i, 'url', fixed);
    }
    const row = this.value.other[i];
    if (row) this.setError(`links.other.${i}.url`, validateOther(row).url);
  }

  private addRow(): void {
    if (this.value.other.length >= MAX_OTHER) return;
    const next = cloneDraft(this.value);
    next.other.push({ label: '', url: '' });
    this.commit(next, []);
    const i = next.other.length - 1;
    void this.updateComplete.then(() => this.querySelector<HTMLInputElement>(`#${this.idFor(`links.other.${i}.label`)}`)?.focus());
  }

  private removeRow(i: number): void {
    const next = cloneDraft(this.value);
    next.other.splice(i, 1);
    // Errors of later rows move up with them; the group's limit error goes with the removed row.
    const errs: FieldErrors = {};
    for (const [f, e] of Object.entries(this.errors)) {
      const m = /^links\.other\.(\d+)\.(label|url)$/.exec(f);
      if (!m) errs[f] = e;
      else if (Number(m[1]) < i) errs[f] = e;
      else if (Number(m[1]) > i) errs[`links.other.${Number(m[1]) - 1}.${m[2]}`] = e;
    }
    this.errors = this.errors['links.other'] ? withGroupError(errs, next) : errs;
    this.commit(next, []);
    void this.updateComplete.then(() => {
      const focus = next.other.length ? `#${this.idFor(`links.other.${Math.min(i, next.other.length - 1)}.url`)}` : '[data-testid="src-other-add"]';
      this.querySelector<HTMLElement>(focus)?.focus();
    });
  }

  private input(field: string, opts: { label: string; value: string; testid: string; type: 'url' | 'text'; placeholder?: string; anchor?: string; max?: number; onInput: (v: string) => void; onBlur?: (el: HTMLInputElement) => void; hint?: unknown }) {
    const id = this.idFor(field);
    const err = this.errors[field];
    return html`<div class="field src-field">
      <label class="field-label" for=${id}>${opts.label}</label>
      <input
        id=${id}
        data-testid=${opts.testid}
        data-tutorial=${opts.anchor ?? nothing}
        type=${opts.type}
        inputmode=${opts.type === 'url' ? 'url' : nothing}
        autocomplete=${opts.type === 'url' ? 'url' : 'off'}
        spellcheck="false"
        maxlength=${opts.max ?? 2048}
        placeholder=${opts.placeholder ?? nothing}
        .value=${opts.value}
        ?disabled=${this.disabled}
        aria-invalid=${err ? 'true' : 'false'}
        aria-describedby=${err ? `${id}-error` : nothing}
        @input=${(e: Event) => opts.onInput((e.target as HTMLInputElement).value)}
        @blur=${(e: Event) => opts.onBlur?.(e.target as HTMLInputElement)}
      />
      ${opts.hint ?? nothing} ${err ? html`<div class="field-error" id="${id}-error">${err.message}</div>` : nothing}
    </div>`;
  }

  override render() {
    const d = this.value;
    const full = d.other.length >= MAX_OTHER;
    const groupErr = this.errors['links.other'];
    const groupErrId = `${this.uid}-other-error`;
    return html`<div class="src-links">
      <div class="src-known">
        ${LINK_KINDS.map((k) =>
          this.input(`links.${k}`, {
            label: KIND_LABELS[k],
            value: d[k],
            testid: `src-${k}`,
            type: 'url',
            placeholder: KIND_PLACEHOLDERS[k],
            anchor: this.anchors ? `sources-${k}` : undefined,
            onInput: (v) => this.setKind(k, v),
            onBlur: (el) => this.blurKind(k, el),
            hint: this.needsHttps.has(d[k]) ? html`<hud-chip tone="warn" class="src-needs" data-testid="src-needs-https">Needs https</hud-chip>` : nothing,
          }),
        )}
      </div>
      <fieldset class="src-other" aria-describedby=${groupErr ? groupErrId : nothing}>
        <legend>Other links <span class="src-count">(${d.other.length} of ${MAX_OTHER})</span></legend>
        ${d.other.map(
          (row, i) => html`<div class="src-other-row" data-testid="src-other-row">
            ${this.input(`links.other.${i}.label`, { label: `Label ${i + 1}`, value: row.label, testid: `src-other-label-${i}`, type: 'text', placeholder: 'Blog', max: 40, onInput: (v) => this.setOther(i, 'label', v) })}
            ${this.input(`links.other.${i}.url`, {
              label: `Link ${i + 1}`,
              value: row.url,
              testid: `src-other-url-${i}`,
              type: 'url',
              placeholder: 'https://',
              onInput: (v) => this.setOther(i, 'url', v),
              onBlur: (el) => this.blurOtherUrl(i, el),
              hint: this.needsHttps.has(row.url) ? html`<hud-chip tone="warn" class="src-needs" data-testid="src-needs-https">Needs https</hud-chip>` : nothing,
            })}
            <button type="button" class="btn sm ghost danger src-remove" data-testid="src-other-remove-${i}" aria-label="Remove link ${i + 1}${row.label ? ` (${row.label})` : ''}" ?disabled=${this.disabled} @click=${() => this.removeRow(i)}>
              <sl-icon name="trash3" aria-hidden="true"></sl-icon>Remove
            </button>
          </div>`,
        )}
        <button type="button" class="btn sm" data-testid="src-other-add" aria-describedby=${full ? (groupErr ? groupErrId : `${this.uid}-full`) : nothing} ?disabled=${full || this.disabled} @click=${() => this.addRow()}>
          <sl-icon name="plus-lg" aria-hidden="true"></sl-icon>Add another link
        </button>
        ${full && !groupErr ? html`<p class="src-hint" id="${this.uid}-full">You can add up to ${MAX_OTHER} other links.</p>` : nothing}
        ${groupErr ? html`<div class="field-error" role="alert" id=${groupErrId} data-testid="src-other-error">${groupErr.message}</div>` : nothing}
      </fieldset>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-link-fields': HudLinkFields;
  }
}
