import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, query, state } from 'lit/decorators.js';
import { controlStyles } from './styles';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';

const TABBABLE = 'button, a[href], input:not([type="hidden"]), select, textarea, [tabindex]:not([tabindex="-1"])';

let seq = 0;

/**
 * A modal side panel (p4 T4a): the notifications panel and the inline Preferences in Jobs.
 *
 * A native `<dialog>` opened with `showModal()`, so the rest of the page is inert, it sits in the
 * top layer (no z-index fight) and it needs no inline style (strict CSP). The host owns `open`
 * and where focus goes: Escape, the Close button and a click on the backdrop (pressed and released
 * there) only dispatch `hud-drawer-close`. Tab and Shift+Tab wrap between Close and the slotted controls.
 *
 * It never leaves the page inert: removed while open, it closes its native dialog; open but no
 * longer rendered (its host stage hidden), it closes it too and asks the host to close with reason
 * "hidden" (T4a review).
 *
 * Footer (polish p7-9): controls in `slot="footer"` sit in a sticky footer under the scrolling body
 * (a divider above, right-aligned, the primary last). Without them there is no footer.
 *
 * Not `sl-drawer`: the E2E contract reads visibility and roles from the slotted content, and the
 * Jobs "Save this search" dialog already uses a native dialog (design.md D12, D15).
 */
@customElement('hud-drawer')
export class HudDrawer extends LitElement {
  static override styles = [
    controlStyles,
    css`
      :host {
        display: contents;
      }
      dialog {
        box-sizing: border-box;
        width: min(560px, 100vw);
        max-width: 100vw;
        height: 100dvh;
        max-height: 100dvh;
        margin: 0 0 0 auto;
        padding: 0;
        border: 0;
        border-left: var(--border);
        background: var(--panel);
        color: var(--text);
        box-shadow: var(--elev-3);
      }
      dialog[open],
      dialog:popover-open {
        display: flex;
        flex-direction: column;
        animation: slide-in var(--dur) var(--ease);
      }
      /* Modeless (a tutorial step inside the panel): a top-layer popover docked on the right, with
         no backdrop and nothing inert, so the coach card beside it stays usable (T2b, design D39). */
      dialog[popover] {
        position: fixed;
        inset: 0 0 0 auto;
      }
      /* No backdrop when modeless: nothing beside the panel is dimmed or blocked. */
      dialog[popover]::backdrop {
        display: none;
      }
      dialog::backdrop {
        background: rgb(var(--shadow-rgb) / 0.5);
      }
      @keyframes slide-in {
        from {
          transform: translateX(var(--sp-8));
          opacity: 0;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        dialog[open] {
          animation: none;
        }
      }
      /* The Close icon is decoration: hits land on the button (a tutorial step points at it). */
      header sl-icon {
        pointer-events: none;
      }
      header {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        padding: var(--sp-3) var(--sp-4);
        border-bottom: var(--border);
      }
      /* The panel heading style, like dialogs and panels (audit round 5, T9). */
      /* no-hidden-text (kit): a long unbroken name (a 60-character mission) wraps, and Close keeps
         its size and place. */
      h2 {
        flex: 1 1 auto;
        min-width: 0;
        overflow-wrap: anywhere;
        margin: 0;
        font-size: var(--fs-sm);
        font-weight: var(--fw-strong);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
      }
      .close {
        flex: none;
      }
      .body {
        flex: 1;
        overflow: auto;
        padding: var(--sp-4);
        overscroll-behavior: contain;
      }
      /* p7-9: the optional footer, outside the scrolling body so it always shows. */
      .foot {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        align-items: center;
        gap: var(--sp-2);
        padding: var(--sp-3) var(--sp-4) calc(var(--sp-3) + env(safe-area-inset-bottom));
        border-top: var(--border);
        background: var(--panel);
      }
    `,
  ];

  /** The drawer's name: its heading and its accessible name. */
  @property() label = '';
  @property({ type: Boolean, reflect: true }) open = false;
  /**
   * Opens without making the page inert (a popover, not a modal). Only while a tutorial walks the
   * panel: its coach card sits beside the panel and must stay reachable (design D39).
   */
  @property({ type: Boolean }) modeless = false;
  /**
   * `data-tutorial` anchors for a tutorial step: `<anchor>-panel` on the panel and `<anchor>-close`
   * on its Close button.
   */
  @property({ attribute: false }) anchor = '';

  /** Whether anything is in `slot="footer"`. */
  @state() private hasFooter = false;

  @query('dialog') private dialog!: HTMLDialogElement;
  @query('[data-testid="drawer-close"]') private closeBtn!: HTMLButtonElement;

  private readonly hid = `drawer-h-${++seq}`;
  /** Whether the current press started on the backdrop (the dialog element itself). */
  private pressOnBackdrop = false;
  /** On the host: keydown from slotted controls and (retargeted) from Close both reach it. */
  private readonly keys = (e: KeyboardEvent) => this.onKey(e);
  /** Watches whether the dialog is still rendered (a hidden ancestor collapses it to no box). */
  private sizes: ResizeObserver | null = null;
  /** The next native `close` event is ours (removed or hidden), not the browser's: no Escape. */
  private quietClose = false;

  override connectedCallback(): void {
    super.connectedCallback();
    this.addEventListener('keydown', this.keys);
    if (this.hasUpdated) this.watchRendered();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.removeEventListener('keydown', this.keys);
    this.sizes?.disconnect();
    this.sizes = null;
    if (this.dialog?.open) {
      this.quietClose = true;
      this.dialog.close();
    }
  }

  protected override firstUpdated(): void {
    this.watchRendered();
  }

  private watchRendered(): void {
    if (this.sizes || typeof ResizeObserver === 'undefined' || !this.dialog) return;
    this.sizes = new ResizeObserver(() => this.checkRendered());
    this.sizes.observe(this.dialog);
  }

  /** Open, but no longer rendered (the stage it sits in was hidden): close, so nothing stays inert. */
  private checkRendered(): void {
    const popped = this.dialog?.matches?.(':popover-open') === true;
    if (!this.open || !(this.dialog?.open || popped) || this.dialog.getClientRects().length > 0) return;
    this.quietClose = true;
    if (popped) this.dialog.hidePopover();
    else this.dialog.close();
    this.requestClose('hidden');
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (!changed.has('open') || !this.dialog) return;
    const popped = () => this.dialog.matches?.(':popover-open') === true;
    if (this.open && !this.dialog.open && !popped()) {
      this.quietClose = false;
      if (this.modeless && typeof this.dialog.showPopover === 'function') this.dialog.showPopover();
      else if (this.modeless) this.dialog.show();
      else this.dialog.showModal();
    } else if (!this.open && popped()) this.dialog.hidePopover();
    else if (!this.open && this.dialog.open) this.dialog.close();
  }

  private requestClose(reason: 'escape' | 'close' | 'backdrop' | 'hidden'): void {
    this.dispatchEvent(new CustomEvent('hud-drawer-close', { detail: { reason }, bubbles: true, composed: true }));
  }

  /** The focusable slotted controls in document order, including those inside a slotted host's shadow root. */
  private slotted(): HTMLElement[] {
    const all: HTMLElement[] = [];
    const walk = (root: ParentNode) => {
      for (const el of root.querySelectorAll<HTMLElement>('*')) {
        if (el.matches(TABBABLE)) all.push(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(this);
    // Only with a layout (a browser): skip controls that take no space (hidden ancestors anywhere).
    const layout = this.dialog?.getClientRects().length > 0;
    return all.filter((el) => {
      if ((el as HTMLButtonElement).disabled || el.closest('[hidden]') || el.tabIndex < 0) return false;
      if (layout && !el.getClientRects().length) return false;
      if (el instanceof HTMLInputElement && el.type === 'radio' && el.name) {
        // A radio group is one Tab stop: its checked radio, or the first one when none is.
        const group = [...(el.getRootNode() as ParentNode).querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${CSS.escape(el.name)}"]`)];
        return group.some((r) => r.checked) ? el.checked : group[0] === el;
      }
      return true;
    });
  }

  /** Whether `el` is in this drawer: its shadow root, its light DOM or a shadow root below it. */
  private holds(el: Element | null): boolean {
    for (let n: Node | null = el; n; n = n.parentNode ?? (n as ShadowRoot).host ?? null) if (n === this) return true;
    return false;
  }

  /** The focused element, followed into shadow roots. */
  private focused(): Element | null {
    const root = this.getRootNode() as Document | ShadowRoot;
    let a: Element | null = root.activeElement;
    if (a === this) return this.shadowRoot?.activeElement ?? a;
    while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
    return a;
  }

  private onKey(e: KeyboardEvent): void {
    // A modal dialog gets Escape as \`cancel\`; a modeless one only as a key.
    if (e.key === 'Escape' && this.modeless && this.open) {
      e.preventDefault();
      this.requestClose('escape');
      return;
    }
    if (e.key !== 'Tab') return;
    const stops: HTMLElement[] = [this.closeBtn, ...this.slotted()];
    const first = stops[0];
    const last = stops[stops.length - 1];
    if (!first || !last) return;
    const at = this.focused();
    const inside = (el: HTMLElement | undefined) => !!el && !!at && el === at;
    if (e.shiftKey && inside(first)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && inside(last)) {
      e.preventDefault();
      first.focus();
    } else if (!stops.some((s) => inside(s)) && !this.holds(at)) {
      // Focus somewhere else (the dialog itself): start at the edge Tab moves to.
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  }

  override render() {
    return html`<dialog
      part="dialog"
      popover=${this.modeless ? 'manual' : nothing}
      data-tutorial=${this.anchor ? `${this.anchor}-panel` : nothing}
      aria-labelledby=${this.hid}
      @cancel=${(e: Event) => {
        e.preventDefault();
        this.requestClose('escape');
      }}
      @close=${() => {
        // The browser may close a modal on its own (a repeated Escape): tell the host.
        if (this.quietClose) this.quietClose = false;
        else if (this.open) this.requestClose('escape');
      }}
      @mousedown=${(e: MouseEvent) => {
        this.pressOnBackdrop = e.target === this.dialog;
      }}
      @click=${(e: MouseEvent) => {
        // Only a press AND release on the backdrop: a text selection or slider drag that starts in
        // a control and ends over the backdrop makes the browser click the dialog (the common
        // ancestor), which must not close it (T4a review).
        const backdrop = this.pressOnBackdrop && e.target === this.dialog;
        this.pressOnBackdrop = false;
        if (backdrop) this.requestClose('backdrop');
      }}
    >
      <header>
        <h2 id=${this.hid} part="title">${this.label}</h2>
        <!-- A plain title, not sl-tooltip: inside a modal a shown sl-tooltip eats the next Esc (D6). -->
        <button type="button" class="btn ghost sm icon-only close" data-testid="drawer-close" data-tutorial=${this.anchor ? `${this.anchor}-close` : nothing} aria-label="Close ${this.label}" title="Close (Esc)" @click=${() => this.requestClose('close')}>
          <sl-icon name="x-lg" aria-hidden="true"></sl-icon>
        </button>
      </header>
      <div class="body"><slot></slot></div>
      <footer class="foot" ?hidden=${!this.hasFooter}>
        <slot name="footer" @slotchange=${(e: Event) => (this.hasFooter = (e.target as HTMLSlotElement).assignedElements().length > 0)}></slot>
      </footer>
    </dialog>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-drawer': HudDrawer;
  }
}
