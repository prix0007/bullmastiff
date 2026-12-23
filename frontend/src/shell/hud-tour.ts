import { LitElement, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { styleProps } from '../lib/style-props';
import { parseRoute } from '../router';
import { announce } from '../lib/announce';
import { tourOpen } from '../lib/tour-state';
import { markTourDone } from '../lib/account';
import { emit, HUD_EVENTS } from '../lib/events';
import { anim } from './motion';
import { dockBottom, isNarrow, placeCard, TOUR_STEPS, type Rect, type ShowKind } from './tour-steps';
import { TutorialEngine } from '../tutorials/engine';
import { progressStore } from '../tutorials/progress';
import { welcome } from '../tutorials/catalogue/core/welcome';

const PAD = 6;

/** querySelector through open shadow roots (stage elements render in their own roots). */
export function deepFind(selector: string, root: Document | ShadowRoot = document): HTMLElement | null {
  const hit = root.querySelector<HTMLElement>(selector);
  if (hit) return hit;
  for (const el of root.querySelectorAll('*')) {
    if (el.shadowRoot) {
      const inner = deepFind(selector, el.shadowRoot);
      if (inner) return inner;
    }
  }
  return null;
}

const visible = (el: HTMLElement | null): el is HTMLElement => !!el && el.getClientRects().length > 0;

/** The card's edge margin (px), as in placeCard: the card never leaves the viewport (round 13, b1-1). */
const EDGE = 16;

/** What a learner hears after "Show me": the thing is open behind the tour, and how to reach it (b1-5). */
const SHOWN: Record<Exclude<ShowKind, 'connections'>, string> = {
  'paste-jd': 'The job description box is open behind the tour. Press Esc to close the tour and type in it, or → to keep touring.',
  'open-chat': 'The chat is open behind the tour. Press Esc to close the tour and use it, or → to keep touring.',
};

/**
 * The guided tour: a modal card that walks the stages, spotlighting each part. ← and → move, Esc
 * ends it (remembered, like Skip and the last step), Tab stays inside the card, "Show me" opens the
 * real thing. Replay from the title bar (Tour), Help, the Tutorials hub or Settings → Account.
 *
 * add-feature-tutorials: it is the catalogue's "Welcome tour" (tutorials/catalogue/core/welcome).
 * Its steps, step index and progress run on the tutorial engine; this element keeps the modal
 * presentation and its E2E contract. Ending it in any way marks it done (and `tour_done`).
 */
/** This tab had the tour open (desktop-first-run D8): a reload resumes it; nothing else starts it. */
const TOUR_OPEN_KEY = 'bm.tour.open';

function rememberTourOpen(open: boolean): void {
  try {
    if (open) sessionStorage.setItem(TOUR_OPEN_KEY, '1');
    else sessionStorage.removeItem(TOUR_OPEN_KEY);
  } catch {
    // Storage blocked: a reload simply doesn't resume the tour.
  }
}

/** The tour was open in this tab when it reloaded. */
export function tourWasOpen(): boolean {
  try {
    return sessionStorage.getItem(TOUR_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

@customElement('hud-tour')
export class HudTour extends LitElement {
  @state() private i = 0;
  @state() private open = false;
  @state() private spot: Rect | null = null;
  @state() private pos: { x: number; y: number } | null = null;
  /** The step's `missing` line, while its first target is not on the page (round 12, a1-2). */
  @state() private missing = '';

  private readonly onKey = (e: KeyboardEvent) => this.key(e);
  /** aria-modal: focus that leaves the card while the tour is open comes back to it (b1-5). */
  private readonly onFocusIn = (e: FocusEvent) => this.trapFocus(e);
  /** Where focus goes when the tour ends: the Help button when started from the Help menu (b1-6). */
  private opener: HTMLElement | null = null;
  /** What "Show me" opened on this step: Esc then lands in it (b1-5). */
  private shown: Exclude<ShowKind, 'connections'> | null = null;
  private lastInCard: HTMLElement | null = null;
  /** The card grows when a step's note appears after the first measure: place it again (b1-1). */
  private readonly sizeObs = new ResizeObserver(() => this.onMove());
  private observed: HTMLElement | null = null;
  /** The engine walks the Welcome tour's steps; the tour announces itself, so the engine is quiet. */
  private readonly engine = new TutorialEngine(
    {
      announce: () => undefined,
      save: (id, entry) => progressStore.set(id, entry),
      sandbox: () => undefined,
      watch: () => () => undefined,
    },
    { announce: false },
  );
  private readonly onMove = () => requestAnimationFrame(() => this.place());

  override createRenderRoot() {
    return this;
  }

  get isOpen(): boolean {
    return this.open;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener('keydown', this.onKey, true);
    document.addEventListener('focusin', this.onFocusIn, true);
    window.addEventListener('resize', this.onMove);
    window.addEventListener('scroll', this.onMove, true);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    document.removeEventListener('keydown', this.onKey, true);
    document.removeEventListener('focusin', this.onFocusIn, true);
    window.removeEventListener('resize', this.onMove);
    this.unobserve();
    window.removeEventListener('scroll', this.onMove, true);
  }

  start(): void {
    // Started from the Help menu (its item has focus now, the menu is closing): Esc returns to Help.
    const a = document.activeElement;
    this.opener = a instanceof HTMLElement && a.closest('#help-menu-list, [data-testid="help-menu"]') ? document.querySelector<HTMLElement>('[data-testid="help-menu"]') : null;
    this.shown = null;
    this.lastInCard = null;
    this.open = true;
    tourOpen.set(true);
    rememberTourOpen(true);
    void this.engine.start(welcome).then(() => this.sync());
    this.i = 0;
    void this.showStep('Guided tour started. ');
  }

  /** Take the step index from the engine. */
  private sync(): void {
    const v = this.engine.view.get();
    if (v.kind === 'step') this.i = v.index;
  }

  /** End the tour (Esc, Skip, Finish): remembered, so it does not open again on the next visit. */
  end(next: 'start-button' | 'first-build' | 'none' = 'start-button'): void {
    if (!this.open) return;
    this.open = false;
    tourOpen.set(false);
    rememberTourOpen(false);
    this.spot = null;
    this.unobserve();
    this.engine.complete();
    this.engine.dismiss();
    void markTourDone();
    // Esc or Skip after "Show me": into the thing it opened (as announced). Else back to Help when
    // the tour came from there; otherwise the shell's default (the title-bar Tour button).
    const shown = next === 'start-button' ? this.shown : null;
    const opener = next === 'start-button' && !shown && this.opener?.isConnected && visible(this.opener) ? this.opener : null;
    this.shown = null;
    this.opener = null;
    this.dispatchEvent(new CustomEvent('hud-tour-end', { detail: { next: shown || opener ? 'none' : next }, bubbles: true }));
    if (shown) void openCommand(shown, true);
    else opener?.focus();
  }

  private unobserve(): void {
    this.sizeObs.disconnect();
    this.observed = null;
  }

  override updated(): void {
    const card = this.open ? this.querySelector<HTMLElement>('[data-testid="tour-card"]') : null;
    if (card && card !== this.observed) {
      this.sizeObs.disconnect();
      this.sizeObs.observe(card);
      this.observed = card;
    }
  }

  private trapFocus(e: FocusEvent): void {
    if (!this.open) return;
    const card = this.querySelector<HTMLElement>('[data-testid="tour-card"]');
    if (!card) return;
    const t = e.composedPath()[0];
    if (t instanceof HTMLElement && card.contains(t)) {
      this.lastInCard = t;
      return;
    }
    const back = this.lastInCard && card.contains(this.lastInCard) && visible(this.lastInCard) ? this.lastInCard : card;
    back.focus();
  }

  private go(delta: number): void {
    const n = this.i + delta;
    if (n < 0 || n >= TOUR_STEPS.length) return;
    this.i = n;
    this.shown = null;
    void (delta > 0 ? this.engine.ack() : this.engine.back()).then(() => this.sync());
    void this.showStep();
  }

  /** "Step n of N: title", the card's name and what a screen reader hears on each step (round 12, a1-3). */
  private stepName(): string {
    return `Step ${this.i + 1} of ${TOUR_STEPS.length}: ${TOUR_STEPS[this.i]?.title ?? ''}`;
  }

  private async showStep(lead = ''): Promise<void> {
    const step = TOUR_STEPS[this.i];
    if (!step) return;
    announce(`${lead}${this.stepName()}`, { from: 'chrome' });
    this.missing = '';
    if (parseRoute(location.hash).stage !== step.stage) location.hash = `#${step.stage}`;
    await this.updateComplete;
    // Measure after the stage switch has laid out.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        this.reveal();
        this.place();
        const card = this.querySelector<HTMLElement>('[data-testid="tour-card"]');
        anim(card, { opacity: [0, 1] }, { duration: 0.2 });
        card?.focus();
      }),
    );
  }

  /** A target below (or above) the fold is scrolled to the middle first, so it is spotlit in view (b1-4). */
  private reveal(): void {
    const step = TOUR_STEPS[this.i];
    const el = (step?.target ?? []).map((s) => deepFind(s)).find(visible);
    if (!el) return;
    const r = el.getBoundingClientRect();
    // Round 14 (c1-5): at phone width the card docks at the bottom, so the target goes to the top.
    const card = this.querySelector<HTMLElement>('[data-testid="tour-card"]');
    const size = { w: card?.offsetWidth ?? 380, h: card?.offsetHeight ?? 240 };
    const vp = { w: window.innerWidth, h: window.innerHeight };
    if (isNarrow(size, vp)) {
      if (r.top < 0 || r.bottom > vp.h - size.h - 2 * EDGE) el.scrollIntoView({ block: 'start', inline: 'nearest' });
    } else if (r.top < 0 || r.bottom > window.innerHeight) el.scrollIntoView({ block: 'center', inline: 'nearest' });
  }

  private targetRect(): Rect | null {
    const step = TOUR_STEPS[this.i];
    const els = (step?.target ?? []).map((s) => deepFind(s)).filter(visible);
    // The first selector that resolves is the target; later ones are fallbacks, except a group
    // (several nav items) which is spotlit as one.
    const group = step?.target && step.target.every((s) => s.startsWith('[data-testid="nav-'));
    const used = group ? els : els.slice(0, 1);
    if (!used.length) return null;
    const rects = used.map((n) => n.getBoundingClientRect());
    return {
      left: Math.min(...rects.map((r) => r.left)),
      top: Math.max(8, Math.min(...rects.map((r) => r.top))),
      right: Math.max(...rects.map((r) => r.right)),
      bottom: Math.min(window.innerHeight - 8, Math.max(...rects.map((r) => r.bottom))),
    };
  }

  private place(): void {
    if (!this.open) return;
    const step = TOUR_STEPS[this.i];
    const first = step?.target?.[0];
    this.missing = step?.missing && first && !visible(deepFind(first)) ? step.missing : '';
    const r = this.targetRect();
    if (!r) {
      this.spot = null;
      this.pos = null;
      return;
    }
    this.spot = { left: r.left - PAD, top: r.top - PAD, right: r.right + PAD, bottom: r.bottom + PAD };
    const card = this.querySelector<HTMLElement>('[data-testid="tour-card"]');
    const w = card?.offsetWidth ?? 380;
    // The card scrolls inside itself past the viewport's height (b1-1), so it is placed at most that tall.
    const h = Math.min(card?.offsetHeight ?? 240, window.innerHeight - 2 * EDGE);
    // Placed clear of the spotlight and of the step's `clear` parts (audit round 5, T10).
    let avoid = this.spot;
    for (const sel of TOUR_STEPS[this.i]?.clear ?? []) {
      const el = deepFind(sel);
      if (!visible(el)) continue;
      const c = el.getBoundingClientRect();
      avoid = { left: Math.min(avoid.left, c.left), top: Math.min(avoid.top, c.top), right: Math.max(avoid.right, c.right), bottom: Math.max(avoid.bottom, c.bottom + PAD) };
    }
    const vp = { w: window.innerWidth, h: window.innerHeight };
    const p = placeCard(avoid, { w, h }, vp);
    // Whatever the side, the whole card stays on screen (b1-1).
    const pos = {
      x: Math.max(EDGE, Math.min(p.x, vp.w - w - EDGE)),
      y: Math.max(EDGE, Math.min(p.y, vp.h - h - EDGE)),
    };
    const s = this.spot;
    const onIt = pos.x < s.right && s.left < pos.x + w && pos.y < s.bottom && s.top < pos.y + h;
    // Round 14 (c1-5): a phone-width card on its target docks at the bottom; the ring keeps above it.
    const dock = onIt && isNarrow({ w }, vp) ? dockBottom(s, { w, h }, vp) : null;
    if (dock) this.spot = dock.spot;
    this.pos = dock?.pos ?? pos;
  }

  private async show(kind: ShowKind): Promise<void> {
    if (kind === 'connections') {
      this.end('none');
      location.hash = '#settings-connections';
      return;
    }
    await openCommand(kind);
    // aria-modal: the thing opens behind the tour and focus stays on Show me; Esc lands in it (b1-5).
    this.shown = kind;
    this.querySelector<HTMLElement>('[data-testid="tour-show"]')?.focus();
    announce(SHOWN[kind], { from: 'chrome' });
    requestAnimationFrame(() => this.place());
  }

  private finish(): void {
    this.end('first-build');
  }

  private key(e: KeyboardEvent): void {
    if (!this.open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.end();
      return;
    }
    const t = e.composedPath()[0];
    const inField = t instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName);
    if (!inField && e.key === 'ArrowRight') {
      e.preventDefault();
      this.go(1);
    } else if (!inField && e.key === 'ArrowLeft') {
      e.preventDefault();
      this.go(-1);
    } else if (e.key === 'Tab') {
      const card = this.querySelector<HTMLElement>('[data-testid="tour-card"]');
      const f = [...(card?.querySelectorAll<HTMLButtonElement>('button') ?? [])].filter((b) => !b.hidden && !b.disabled);
      const first = f[0];
      const last = f[f.length - 1];
      if (!first || !last) return;
      const a = document.activeElement;
      if (e.shiftKey && (a === first || a === card)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && a === last) {
        e.preventDefault();
        first.focus();
      } else if (!card?.contains(a)) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  override render() {
    if (!this.open) return html`<div data-testid="tour" hidden></div>`;
    const step = TOUR_STEPS[this.i];
    if (!step) return nothing;
    const n = TOUR_STEPS.length;
    const s = this.spot;
    const placed = s && this.pos;
    return html`<div class="tour ${s ? 'spotlit' : ''}" data-testid="tour">
      <div class="backdrop"></div>
      ${s
        ? html`<div class="spot" data-testid="tour-spot" style=${styleProps({ left: `${s.left}px`, top: `${s.top}px`, width: `${s.right - s.left}px`, height: `${s.bottom - s.top}px` })}></div>`
        : nothing}
      <div
        class="card ${placed ? 'placed' : ''}"
        data-testid="tour-card"
        role="dialog"
        aria-modal="true"
        aria-label="Guided tour, ${this.stepName().replace(/^S/, 's')}"
        aria-describedby=${this.missing ? 'tour-body tour-missing' : 'tour-body'}
        tabindex="-1"
        style=${styleProps(placed && this.pos ? { left: `${this.pos.x}px`, top: `${this.pos.y}px` } : {})}
      >
        <div class="top"><span>Guided tour</span><span data-testid="tour-progress">Step ${this.i + 1} of ${n}</span></div>
        <div class="bar" data-testid="tour-bar" role="progressbar" aria-label="Tour progress" aria-valuemin="0" aria-valuenow=${this.i} aria-valuemax=${n} aria-valuetext="Step ${this.i + 1} of ${n}">
          <!-- Like the coach card (G9): the bar fills by the steps done, (n-1)/m. -->
          <span style=${styleProps({ width: `${(this.i / n) * 100}%` })}></span>
        </div>
        <h2 id="tour-title">${step.title}</h2>
        <p id="tour-body">${step.body}</p>
        ${this.missing ? html`<p class="missing" id="tour-missing" data-testid="tour-missing">${this.missing}</p>` : nothing}
        ${step.show
          ? html`<button type="button" class="link" data-testid="tour-show" @click=${() => step.show && void this.show(step.show.kind)}>
              ${step.show.label}<sl-icon name="arrow-right" aria-hidden="true"></sl-icon>
            </button>`
          : nothing}
        <div class="actions ${step.final ? 'final' : ''}">
          <button type="button" class="btn sm ghost t-skip" data-testid="tour-skip" @click=${() => this.end()}>Skip tour</button>
          <button type="button" class="btn sm t-back" data-testid="tour-back" ?disabled=${this.i === 0} @click=${() => this.go(-1)}>
            <sl-icon name="arrow-left" aria-hidden="true"></sl-icon>Back
          </button>
          <button type="button" class="btn sm primary t-next" data-testid="tour-next" ?hidden=${!!step.final} @click=${() => this.go(1)}>
            Next<sl-icon name="arrow-right" aria-hidden="true"></sl-icon>
          </button>
          <button type="button" class="btn sm primary t-finish" data-testid="tour-finish" ?hidden=${!step.final} @click=${() => this.finish()}>
            Build my first resume<sl-icon name="arrow-right" aria-hidden="true"></sl-icon>
          </button>
        </div>
        <div class="keys"><kbd>←</kbd> <kbd>→</kbd> to move · <kbd>Esc</kbd> to close</div>
      </div>
    </div>`;
  }
}

/**
 * Open the Resumes command bar on "Paste JD" (or the chat). The stage handles `hud-command`; until
 * it does (the Resumes port, T2b), the tour clicks its `jd-toggle` and focuses `jd-input` itself.
 */
export async function openCommand(kind: ShowKind, focus = false): Promise<void> {
  if (!location.hash.startsWith('#resumes')) location.hash = '#resumes';
  await new Promise((r) => requestAnimationFrame(() => r(null)));
  const handled = !emit(HUD_EVENTS.command, { action: kind, focus }, true);
  if (handled || kind !== 'paste-jd') return;
  for (let tries = 0; tries < 20; tries++) {
    const input = deepFind('[data-testid="jd-input"]');
    if (visible(input)) {
      if (focus) input.focus();
      return;
    }
    const toggle = deepFind('[data-testid="jd-toggle"]');
    if (visible(toggle) && toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
    await new Promise((r) => setTimeout(r, 50));
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-tour': HudTour;
  }
}
