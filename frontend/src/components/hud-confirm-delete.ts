import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { announce } from '../lib/announce';
import { controlStyles, type ButtonSize } from './styles';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';

export const DISARM_AFTER_MS = 8_000;

/**
 * How a Delete looks at rest (polish G5, p4-3): `rest` (a muted ghost, red on hover and focus) for
 * row deletes, `outline` (the red danger outline) for the Delete of an open editor. Armed is always
 * the filled red "Delete?".
 */
export type ConfirmDeleteVariant = 'rest' | 'outline';

/**
 * The one two-step delete (audit R5), laid out as the app-wide confirm (polish p7-1): the first
 * activation arms it and shows, right-aligned, the question ("Delete?"), a ghost Cancel, then the
 * action last, filled red (the same button, now named "Confirm: delete <item>", announced; focus
 * stays on it). It disarms after 8 s, on Cancel, on Escape or when focus leaves it. Only the second
 * activation of the action fires `hud-confirm`; every arm and disarm fires `armed-change`. Icon-only
 * at rest, its name is also an sl-tooltip (polish D6), not a title.
 */
@customElement('hud-confirm-delete')
export class HudConfirmDelete extends LitElement {
  static override shadowRootOptions = { ...LitElement.shadowRootOptions, delegatesFocus: true };
  static override styles = [
    controlStyles,
    css`
      :host {
        display: inline-flex;
      }
      .wrap {
        display: inline-flex;
        align-items: center;
        justify-content: flex-end;
        flex-wrap: wrap;
        gap: var(--sp-2);
        min-width: 0;
      }
      .q {
        color: var(--text);
        font-size: var(--fs-sm);
        font-weight: var(--fw-strong);
        white-space: nowrap;
      }
      .q.long {
        white-space: normal;
        max-width: 28ch;
        text-align: end;
      }
    `,
  ];

  /** What gets deleted, e.g. the mission name: part of both accessible names. */
  @property() item = '';
  @property() label = 'Delete';
  /** The tooltip of the icon-only Delete, when it says more than "<label> <item>" (e.g. what is kept). */
  @property() hint = '';
  /** The armed question when "Delete?" says too little (profile-entry-add-delete: "Delete this role and its 4 bullets?"). */
  @property() question = '';
  @property({ reflect: true }) size: ButtonSize = 'md';
  @property({ type: Boolean, reflect: true }) disabled = false;
  @property({ reflect: true }) variant: ConfirmDeleteVariant = 'rest';
  /** Only the trash icon at rest (the label stays the accessible name); "Delete?" when armed. */
  @property({ type: Boolean, reflect: true, attribute: 'icon-only' }) iconOnly = false;
  @state() private armed = false;

  private timer: ReturnType<typeof setTimeout> | null = null;

  disarm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.armed = false;
  }

  private onClick(): void {
    if (this.disabled) return;
    if (!this.armed) {
      this.armed = true;
      announce(this.question ? `${this.question} Press again to delete ${this.item}` : `Press again to delete ${this.item}`);
      this.timer = setTimeout(() => this.disarm(), DISARM_AFTER_MS);
      return;
    }
    this.disarm();
    this.dispatchEvent(new CustomEvent('hud-confirm', { detail: { item: this.item }, bubbles: true, composed: true }));
  }

  private cancel(): void {
    this.disarm();
    announce('Delete cancelled');
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('button[part="button"]')?.focus());
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape' && this.armed) {
      e.stopPropagation();
      this.cancel();
    }
  }

  /** Focus left the whole control (not just moved to Cancel): disarm. */
  private onFocusOut(e: FocusEvent): void {
    const to = e.relatedTarget as Node | null;
    if (to && this.renderRoot.contains(to)) return;
    this.disarm();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.disarm();
  }

  /** `armed-change` (detail `{ armed }`) after every arm and disarm, so a host can mirror the state. */
  protected override updated(changed: PropertyValues<this>): void {
    super.updated(changed);
    const key = 'armed' as keyof HudConfirmDelete;
    if (!changed.has(key) || changed.get(key) === undefined) return;
    this.dispatchEvent(new CustomEvent('armed-change', { detail: { armed: this.armed }, bubbles: true, composed: true }));
  }

  override render() {
    const name = this.armed ? `Confirm: delete ${this.item}` : `${this.label} ${this.item}`.trim();
    const look = this.armed ? 'danger solid armed' : this.variant === 'outline' ? 'danger' : 'ghost danger';
    const iconOnly = this.iconOnly && !this.armed;
    // One stable action button (the tooltip is only disabled; the question and Cancel are added in
    // front of it), so arming never re-creates the focused button.
    return html`<span class="wrap" @keydown=${this.onKey} @focusout=${this.onFocusOut}>
      ${this.armed
        ? html`<span class="q ${this.question ? 'long' : ''}" aria-hidden="true">${this.question || `${this.label}?`}</span
            ><button type="button" class="btn ghost ${this.size} cancel" aria-label="Cancel: keep ${this.item}" @click=${() => this.cancel()}>Cancel</button>`
        : nothing}
      <sl-tooltip trigger="hover" content=${this.hint || `${this.label} ${this.item}`.trim()} ?disabled=${!iconOnly}>
        <button type="button" part="button" class="btn ${this.size} ${look} ${iconOnly ? 'icon-only' : ''}" aria-label=${name} ?disabled=${this.disabled} @click=${this.onClick}>
          <sl-icon name="trash3" aria-hidden="true"></sl-icon>${iconOnly ? nothing : this.label}
        </button>
      </sl-tooltip>
    </span>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-confirm-delete': HudConfirmDelete;
  }
}
