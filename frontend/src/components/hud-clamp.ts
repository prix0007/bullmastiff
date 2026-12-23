import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';

/** How long the size must settle before a re-measure (a drag-resize fires many observations). */
const SETTLE_MS = 80;

/**
 * Text clipped to N lines that never hides its value (no-hidden-text D1). Use it for every
 * ellipsis or line clamp, so the tooltip and the toggle behave the same in every stage:
 *
 *   <hud-clamp text=${job.title}></hud-clamp>            one line, ellipsis
 *   <hud-clamp lines="3">${summary}</hud-clamp>          three lines, then "Show more"
 *
 * - `lines=1` (the default): one line with an ellipsis. Only when the text really is cut: the host
 *   gets a `title` with the full text (hover), the text becomes a keyboard stop (`tabindex=0`) and an
 *   `sl-tooltip` shows the full text on focus. `in-modal` drops the `sl-tooltip` (a shown tooltip
 *   eats the dialog's Esc, ui-components D6) and keeps the title and the tab stop.
 * - `lines>1`: a line clamp. Only when the text really is cut: a small "Show more" / "Show less"
 *   button (`aria-expanded`, `aria-controls` the text) under it.
 * - The full text always stays in the DOM, so a screen reader reads all of it.
 * - A `ResizeObserver` (debounced) re-measures when the box changes size, and a `MutationObserver`
 *   when slotted text changes. A box with no size (a hidden stage) is not measured.
 * - The host is `display: block; min-width: 0`, so it shrinks inside flex and grid cells.
 * - The line count is a custom property set through the CSSOM (strict CSP, frontend spec).
 */
@customElement('hud-clamp')
export class HudClamp extends LitElement {
  static override styles = css`
    :host {
      display: block;
      min-width: 0;
      max-width: 100%;
    }
    :host([hidden]) {
      display: none;
    }
    .text {
      display: block;
      min-width: 0;
    }
    .one {
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }
    .multi {
      display: -webkit-box;
      overflow: hidden;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: var(--hud-clamp-lines, 2);
      line-clamp: var(--hud-clamp-lines, 2);
      overflow-wrap: anywhere;
    }
    :host([expanded]) .multi {
      display: block;
      overflow: visible;
      -webkit-line-clamp: unset;
      line-clamp: none;
    }
    .text:focus-visible,
    .more:focus-visible {
      outline: var(--focus-outline);
      outline-offset: var(--focus-outline-offset);
      border-radius: var(--radius-sm);
    }
    .more {
      display: inline-flex;
      align-items: center;
      min-height: var(--target-min);
      padding: 0;
      border: 0;
      background: none;
      color: var(--info);
      font: inherit;
      font-size: var(--fs-xs);
      font-weight: var(--fw-strong);
      cursor: pointer;
    }
    .more:hover {
      text-decoration: underline;
    }
  `;

  /** The text. Empty: the slotted text is shown instead. */
  @property() text = '';
  /** How many lines to show: 1 is an ellipsis, more is a clamp with "Show more". */
  @property({ type: Number }) lines = 1;
  /** Inside a modal: no `sl-tooltip` (the title and the tab stop stay). */
  @property({ type: Boolean, reflect: true, attribute: 'in-modal' }) inModal = false;
  /** Output: the text is cut right now. Set by the component; do not set it. */
  @property({ type: Boolean, reflect: true }) clipped = false;
  /** A clamp (`lines>1`) the user opened with "Show more". */
  @property({ type: Boolean, reflect: true }) expanded = false;

  /** The full text, as the tooltip and the title give it. */
  @state() private full = '';

  private sizes: ResizeObserver | null = null;
  private edits: MutationObserver | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The title this element set (so it only removes its own), and the caller's title it replaced. */
  private ownTitle: string | null = null;
  private callerTitle: string | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    if (typeof ResizeObserver !== 'undefined') {
      this.sizes = new ResizeObserver(() => this.schedule());
      this.sizes.observe(this);
    }
    if (typeof MutationObserver !== 'undefined') {
      this.edits = new MutationObserver(() => this.schedule());
      this.edits.observe(this, { childList: true, characterData: true, subtree: true });
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.sizes?.disconnect();
    this.edits?.disconnect();
    this.sizes = this.edits = null;
    clearTimeout(this.timer);
  }

  /** Re-measure once the size has settled. */
  private schedule = (): void => {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.measure(), SETTLE_MS);
  };

  private fullText(): string {
    return (this.text || this.textContent || '').replace(/\s+/g, ' ').trim();
  }

  /** Check now whether the text is cut, and show or drop the ways to read it. */
  measure(): void {
    clearTimeout(this.timer);
    this.full = this.fullText();
    const t = this.renderRoot?.querySelector<HTMLElement>('.text');
    // Opened by the user: everything shows; keep "Show less" until they close it again.
    if (!t || this.expanded) return;
    // No box (a hidden stage, display: none): nothing to measure, keep what we had.
    if (!t.clientWidth && !t.clientHeight) return;
    this.clipped = this.lines > 1 ? t.scrollHeight > t.clientHeight + 1 : t.scrollWidth > t.clientWidth + 1;
    this.syncTitle();
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('text') || !this.hasUpdated) this.full = this.fullText();
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has('lines')) this.style.setProperty('--hud-clamp-lines', String(Math.max(1, Math.floor(this.lines) || 1)));
    if (changed.has('text') || changed.has('lines') || changed.has('expanded')) this.schedule();
    this.syncTitle();
  }

  /** One line, cut: the full text as the host's title (hover). Otherwise give back the caller's. */
  private syncTitle(): void {
    if (this.clipped && this.lines <= 1 && this.full) {
      if (this.ownTitle === null) this.callerTitle = this.getAttribute('title');
      if (this.getAttribute('title') !== this.full) this.setAttribute('title', this.full);
      this.ownTitle = this.full;
    } else if (this.ownTitle !== null) {
      if (this.getAttribute('title') === this.ownTitle) {
        if (this.callerTitle === null) this.removeAttribute('title');
        else this.setAttribute('title', this.callerTitle);
      }
      this.ownTitle = this.callerTitle = null;
    }
  }

  private toggle = (): void => {
    this.expanded = !this.expanded;
  };

  override render() {
    const multi = this.lines > 1;
    const stop = !multi && this.clipped;
    const body = html`<span class="text ${multi ? 'multi' : 'one'}" part="text" id="clamp-text" tabindex=${stop ? '0' : nothing}
      >${this.text ? this.text : html`<slot @slotchange=${this.schedule}></slot>`}</span
    >`;
    if (!multi) {
      return stop && !this.inModal ? html`<sl-tooltip content=${this.full} trigger="focus" placement="top" hoist>${body}</sl-tooltip>` : body;
    }
    const toggle = this.clipped || this.expanded;
    return html`${body}${toggle
      ? html`<button type="button" class="more" part="toggle" aria-controls="clamp-text" aria-expanded=${this.expanded ? 'true' : 'false'} @click=${this.toggle}>
          ${this.expanded ? 'Show less' : 'Show more'}
        </button>`
      : nothing}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-clamp': HudClamp;
  }
}
