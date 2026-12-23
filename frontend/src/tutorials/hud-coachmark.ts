import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { controlStyles } from '../components/styles';
import { HUD_EVENTS, emit } from '../lib/events';
import { goTo } from '../lib/bridge';
import { deepActiveElement } from '../lib/keys';
import { styleProps } from '../lib/style-props';
import { parseRoute } from '../router';
import { stageById } from '../stages/registry';
import { FINISH_DEFAULT, type EngineView } from './engine';
import { intersects, placeCoach, placeFinished, softAvoidRects, viewport, type Placement, type Rect } from './placement';
import { outOfScroller, scrollIntoScroller } from './scroll';
import { toasts } from '../lib/toast';
import { progressStore } from './progress';
import { tutorialRunner } from './runner';
import { findTarget, selectorFor } from './targets';
import { INLINE_CHANGE, busyLine, dialogOpening, modalHost } from './modal-host';
import type { HudCoachInline } from './hud-coach-inline';
import type { Step } from './types';
import { SETTINGS_TABS } from '../stages/settings/tabs';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';

const PAD = 6;
const TICK_MS = 250;
const CARD_FALLBACK = { w: 360, h: 260 };

/**
 * The card's natural size as a card and as a sheet, never the size it has now (round 13 merge).
 * Placement picks the shape and `maxH` cuts a sheet; measuring the rendered card fed that choice
 * back in (a sheet is wider, so shorter, and a cut one shorter still) and the card flipped between
 * a sheet and a card every frame. Measured synchronously, so nothing is painted in between.
 */
function naturalSizes(card: HTMLElement): { w: number; h: number; sheet: { w: number; h: number } } {
  const wasSheet = card.classList.contains('sheet');
  const maxH = card.style.maxHeight;
  card.style.maxHeight = 'none';
  card.classList.remove('sheet');
  const plain = { w: card.offsetWidth, h: card.offsetHeight };
  card.classList.add('sheet');
  const sheet = { w: card.offsetWidth, h: card.offsetHeight };
  card.classList.toggle('sheet', wasSheet);
  card.style.maxHeight = maxH;
  return { ...plain, sheet };
}

/**
 * What covers a step's control, walking up from the element hit at its centre (through shadow
 * hosts): the Activity dock (T3: it docks over the bottom of every stage, so a build tutorial can
 * leave it over a later tutorial's control) or the toast stack (round 10, X2: a message from the
 * step before, bottom-right at 1024). Null when the hit is the control itself or anything else.
 */
export function coverFrom(at: Element | null, target: Element): Element | null {
  for (let n: Node | null = at; n; n = n.parentNode ?? (n instanceof ShadowRoot ? n.host : null)) {
    if (n === target) return null;
    if (n instanceof HTMLElement && (n.dataset.testid === 'activity' || n.localName === 'hud-toast-stack')) return n;
  }
  return null;
}

/** The element hit at the centre of `target`, through shadow roots; undefined when it cannot be told. */
function hitAt(target: HTMLElement): Element | null | undefined {
  const r = target.getBoundingClientRect();
  if (!r.width || !r.height || typeof document.elementFromPoint !== 'function') return undefined;
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  let at: Element | null = document.elementFromPoint(x, y);
  while (at?.shadowRoot) {
    const inner = at.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === at) break;
    at = inner;
  }
  return at;
}

/** Whether `node` is `target` or inside it (through shadow hosts), or `target` is inside `node`'s own shadow content. */
function within(node: Node | null, root: Node): boolean {
  for (let n: Node | null = node; n; n = n.parentNode ?? (n instanceof ShadowRoot ? n.host : null)) if (n === root) return true;
  return false;
}

/** What covers a step's control (see coverFrom). Tests replace it. */
export const coverCheck = {
  coveredBy(target: HTMLElement): Element | null {
    const at = hitAt(target);
    return at === undefined ? null : coverFrom(at, target);
  },
  /**
   * Whether something on screen sits on the control's centre (round 10, X2 follow-up): a sticky row
   * of the panel it scrolls in (the chat's provider row over Apply to this resume).
   */
  blocked(target: HTMLElement, self?: Element): boolean {
    // A visually hidden control (a file input behind its label) is never scrolled for.
    const r = target.getBoundingClientRect();
    if (r.width < 16 || r.height < 16) return false;
    const at = hitAt(target);
    // Only something of the control's own panel (the same shadow root: a sticky row over its list);
    // never the card itself, which sits centred before it is placed.
    return !!at && at.getRootNode() === target.getRootNode() && !within(at, target) && !within(target, at) && !(self && within(at, self));
  },
};

/** A `do` step whose `state` condition already holds (its control may be gone because it is done). */
function stateDone(step: Step): boolean {
  if (step.kind !== 'do' || step.until.kind !== 'state') return false;
  try {
    return step.until.test();
  } catch {
    return false;
  }
}

const isToastStack = (el: Element | null): boolean => el?.localName === 'hud-toast-stack';

/** Dismiss the toasts in `stack` whose box meets `target` (round 10, X2). */
function clearToastsOver(stack: Element, target: Element): void {
  const t = target.getBoundingClientRect();
  for (const el of stack.shadowRoot?.querySelectorAll<HTMLElement>('.toast[data-id]') ?? []) {
    const b = el.getBoundingClientRect();
    if (intersects({ left: t.left, top: t.top, right: t.right, bottom: t.bottom }, { left: b.left, top: b.top, right: b.right, bottom: b.bottom }) && el.dataset.id) toasts.dismiss(el.dataset.id);
  }
}

/** Every result box on screen (`[data-tutorial-result]`, through open shadow roots), with the ring's padding. */
function resultRects(vp: { w: number; h: number }): Rect[] {
  return boxesOnScreen(vp, (el) => el.hasAttribute('data-tutorial-result'));
}

/**
 * What the finished card also keeps clear of (round 12, merge step for G1): the context the last
 * step named (`clear`) and a tab strip (Settings), which the learner reads next.
 */
export function finishedContextRects(vp: { w: number; h: number }, clear: readonly string[]): Rect[] {
  const matches = (el: Element, sel: string) => {
    try {
      return el.matches(sel);
    } catch {
      return false;
    }
  };
  // Bare anchor names ('privacy-export') mean [data-tutorial="…"], as for a step's own `clear`.
  const sels = clear.map(selectorFor);
  return boxesOnScreen(vp, (el) => el.getAttribute('role') === 'tablist' || sels.some((sel) => matches(el, sel)));
}

function boxesOnScreen(vp: { w: number; h: number }, match: (el: Element) => boolean): Rect[] {
  const out: Rect[] = [];
  const walk = (root: Document | ShadowRoot) => {
    for (const el of root.querySelectorAll('*')) {
      if (match(el) && el.getClientRects().length) {
        const r = el.getBoundingClientRect();
        if (r.width && r.height && r.right > 0 && r.bottom > 0 && r.left < vp.w && r.top < vp.h) out.push({ left: r.left - PAD, top: r.top - PAD, right: r.right + PAD, bottom: r.bottom + PAD });
      }
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
  return out;
}

/** Whether a panel shows the running step itself (a visible hud-coach-inline with its note). */
function inlineCoachShown(root: Document | ShadowRoot = document): boolean {
  return shownInlineCoach(root) !== null;
}

/** The visible hud-coach-inline showing the step, or null. */
function shownInlineCoach(root: Document | ShadowRoot = document): HudCoachInline | null {
  for (const el of root.querySelectorAll('*')) {
    if (el.localName === 'hud-coach-inline' && el.getClientRects().length && el.shadowRoot?.querySelector('[data-testid="coach-inline"]')) return el as HudCoachInline;
    const inner = el.shadowRoot ? shownInlineCoach(el.shadowRoot) : null;
    if (inner) return inner;
  }
  return null;
}

/** The visible name of a sub-route (a Settings tab: "Account"), or the sub itself. */
function subLabel(stage: string, sub: string): string {
  if (stage === 'settings') return SETTINGS_TABS.find((t) => t.id === sub)?.label ?? sub;
  return sub;
}

/** The sub-route the page is on: a Settings tab defaults to Account (#settings). */
function hereSub(stage: string, rest: readonly string[]): string | undefined {
  if (stage === 'settings') return rest[0] && SETTINGS_TABS.some((t) => t.id === rest[0]) ? rest[0] : 'account';
  return rest[0];
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The coach mark (design D3-D6): a non-modal labelled dialog beside the real control, with a
 * spotlight ring and a dimmed backdrop that never takes a click (the page stays usable).
 *
 * - "Step n of m" and a progress bar; the instruction is the heading and gets focus at each step.
 * - Show me (the primary action on a hands-on step), Next (only on a read step), Back, Skip step,
 *   Restart, Exit; Esc on the card exits and keeps the progress.
 * - "Go to control" and Alt+T move focus between the card and the control. Tab stays in the card
 *   while focus is in it; from the control the page tabs normally.
 * - The card never covers its control (placement.ts); when the control is on another stage it says
 *   where to go and offers Take me there; when it is not there yet it says so and offers Skip step.
 * - Reduced motion: no transitions, no smooth scrolling.
 */
@customElement('hud-coachmark')
export class HudCoachmark extends LitElement {
  static override styles = [
    controlStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: var(--z-skip);
        pointer-events: none;
      }
      :host([hidden]) {
        display: none;
      }
      .backdrop {
        position: fixed;
        inset: 0;
        pointer-events: none;
        background: rgb(var(--shadow-rgb) / 0.35);
      }
      .backdrop.spotlit {
        background: transparent;
      }
      .spot {
        position: fixed;
        border: 2px solid var(--accent);
        border-radius: var(--radius-lg);
        box-shadow: 0 0 0 9999px rgb(var(--shadow-rgb) / 0.35);
        pointer-events: none;
        transition: left var(--dur) var(--ease), top var(--dur) var(--ease), width var(--dur) var(--ease), height var(--dur) var(--ease);
      }
      /* Round 14 (c4-2): while its control moves (a scroll, a layout shift) the ring follows it frame by frame. */
      .spot.follow {
        transition: none;
      }
      .card {
        position: fixed;
        pointer-events: auto;
        box-sizing: border-box;
        width: min(360px, calc(100vw - var(--sp-8)));
        display: grid;
        /* A long title must not widen the column past the card (T3: the bar ran out at 1024). */
        grid-template-columns: minmax(0, 1fr);
        gap: var(--sp-2);
        padding: var(--sp-4);
        border: var(--border);
        border-top: 3px solid var(--accent);
        border-radius: var(--radius-lg);
        background: var(--panel);
        color: var(--text);
        box-shadow: var(--elev-3);
        transition: left var(--dur) var(--ease), top var(--dur) var(--ease);
      }
      .card.sheet {
        width: min(560px, calc(100vw - var(--sp-8)));
      }
      .top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--sp-2);
        color: var(--muted);
        font-size: var(--fs-xs);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
      }
      /* The header's x keeps its 28 px target but adds no height to the one-line header. */
      .top [data-testid='coach-exit'] {
        margin-block: calc(-1 * var(--sp-2));
      }
      .top .end {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        flex: none;
      }
      /* Round 10 (X8): the tutorial's name has a line of its own, so it wraps instead of being cut at 360px. */
      .name {
        margin: 0;
        color: var(--text);
        font-size: var(--fs-sm);
        font-weight: var(--fw-strong);
        overflow-wrap: anywhere;
      }
      .bar {
        height: var(--sp-1);
        border-radius: var(--radius);
        background: var(--line-2);
        overflow: hidden;
      }
      .bar > span {
        display: block;
        height: 100%;
        background: var(--accent);
      }
      /* p8-12: finished, the bar is full and green. */
      .bar.ok > span {
        background: var(--ok);
      }
      /* The finished card's full bar is its top edge (in place of the accent border), so the card stays
         as short as before it had a bar: it must fit between a tab strip and a list (jobs-portals at 1024). */
      .bar.ok {
        position: absolute;
        top: -3px;
        left: -1px;
        right: -1px;
        height: 3px;
        border-radius: var(--radius-lg) var(--radius-lg) 0 0;
      }
      h2 sl-icon.ok {
        color: var(--ok);
        vertical-align: -0.125em;
      }
      h2 {
        margin: 0;
        font-size: var(--fs-lg);
        line-height: var(--lh-tight);
      }
      h2:focus {
        outline: none;
      }
      h2:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      p {
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .note {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-2) var(--sp-3);
        border-left: 3px solid var(--warn);
        background: var(--panel-2);
        font-size: var(--fs-sm);
      }
      .note.err {
        border-left-color: var(--bad);
      }
      .note.busy {
        border-left-color: var(--accent);
      }
      .note .line {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
      }
      .note .row {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-2);
      }
      /*
       * p8-5: the card's footer, as the tour's: quiet actions on the left (Skip step, Restart), a
       * gap, then Back and the primary last on the right. One row at every width.
       */
      .actions {
        display: flex;
        align-items: center;
        gap: var(--sp-1);
        padding-top: var(--sp-2);
        border-top: var(--border);
      }
      .actions .gap {
        flex: 1;
      }
      /* The finished card has no step footer above it to set apart: no divider, so it stays as short
         as before (it must fit between a tab strip and a list, jobs-portals at 1024). */
      .actions.done {
        padding-top: 0;
        border-top: 0;
      }
      .actions .primary,
      .actions .lead {
        margin-inline-start: var(--sp-1);
      }
      .minor {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: var(--sp-2);
      }
      .keys {
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      /* The shared kbd look (polish D12, base.css), which does not cross the shadow root. */
      kbd {
        display: inline-block;
        min-width: 1.6em;
        padding: 0 var(--sp-1);
        border: 1px solid var(--line-2);
        border-bottom-width: 2px;
        border-radius: var(--radius-sm);
        background: var(--panel-2);
        color: var(--muted);
        font: var(--fs-xs) / var(--lh) var(--font);
        text-align: center;
        white-space: nowrap;
      }
      @media (prefers-reduced-motion: reduce) {
        .spot,
        .card {
          transition: none;
        }
      }
    `,
  ];

  @state() private spot: Rect | null = null;
  @state() private place: Placement | null = null;
  /** The step is on another stage, or (round 12, a8-2) on another tab of this one (`sub`). */
  @state() private away: { stage: string; label: string; sub?: string } | null = null;
  @state() private missing = false;
  /** What the app says it is doing while the control is not there yet (data-tutorial-busy). */
  @state() private busy: string | null = null;
  /** A panel shows the step itself (hud-coach-inline): the floating card is not shown (round 12). */
  @state() private inlineShown = false;
  /** The Activity dock or the toast stack over the step's control (the card offers to close it). */
  @state() private covered: Element | null = null;
  /** Round 14 (c4-2): the control is moving; the ring is re-measured every frame until it has been still for 2. */
  @state() private following = false;
  private followRaf = 0;
  private followKey = '';
  private stillFrames = 0;
  /** The last step control's ring: the finished card is placed clear of it (round 10, X5). */
  private lastSpot: Rect | null = null;
  /** The last step's `clear` context: the finished card keeps clear of it too (round 12). */
  private lastClear: readonly string[] = [];
  /** The control marked `data-tutorial-spot` (round 11, Y6: a panel in the top layer rings it itself). */
  private spotEl: HTMLElement | null = null;
  /** The target of the step shown before this one (round 11, Y4: a stage may hand focus back to it). */
  private shownTarget: string | null = null;
  /** The step whose control was scrolled clear of what sat on it (once per step). */
  private scrolledFor = '';
  /** The step whose covering toasts were dismissed on their own (once per step, round 10 X2). */
  private toastsClearedFor = '';

  private offView: (() => void) | null = null;
  private offProgress: (() => void) | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  /** The step (tutorial id + raw index) whose focus and scroll were done, so a re-render does not redo them. */
  private shownKey = '';
  private readonly onMove = () => this.refresh();
  /** Where the coach mark lives when no modal dialog is open (it moves into an open one, T3). */
  private home: Element | null = null;
  private moving = false;
  private readonly onKey = (e: KeyboardEvent) => this.globalKey(e);
  /** The last control in the card that had focus (given back after a dialog takes it, round 10). */
  private lastFocus: HTMLElement | null = null;
  private readonly onFocusIn = (e: FocusEvent) => {
    const t = e.composedPath()[0];
    if (t instanceof HTMLElement && this.shadowRoot?.contains(t)) this.lastFocus = t;
  };

  private get view(): EngineView {
    return tutorialRunner.view.get();
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (!this.moving) this.home = this.parentElement;
    this.offView = tutorialRunner.view.subscribe(() => {
      this.requestUpdate();
      this.refresh();
    });
    this.offProgress = progressStore.state.subscribe(() => this.requestUpdate());
    window.addEventListener('resize', this.onMove);
    window.addEventListener('scroll', this.onMove, true);
    window.addEventListener('hashchange', this.onMove);
    window.addEventListener(INLINE_CHANGE, this.onMove);
    window.addEventListener(INLINE_CHANGE, this.onClosed);
    document.addEventListener('close', this.onClosed, true);
    document.addEventListener('sl-after-hide', this.onClosed, true);
    document.addEventListener('sl-after-show', this.onMove, true);
    document.addEventListener('keydown', this.onKey);
    this.addEventListener('focusin', this.onFocusIn);
    this.ticker = setInterval(() => {
      if (this.view.kind !== 'idle') this.refresh();
    }, TICK_MS);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offView?.();
    this.offProgress?.();
    window.removeEventListener('resize', this.onMove);
    window.removeEventListener('scroll', this.onMove, true);
    window.removeEventListener('hashchange', this.onMove);
    window.removeEventListener(INLINE_CHANGE, this.onMove);
    window.removeEventListener(INLINE_CHANGE, this.onClosed);
    document.removeEventListener('close', this.onClosed, true);
    document.removeEventListener('sl-after-hide', this.onClosed, true);
    document.removeEventListener('sl-after-show', this.onMove, true);
    document.removeEventListener('keydown', this.onKey);
    this.removeEventListener('focusin', this.onFocusIn);
    if (this.ticker) clearInterval(this.ticker);
    cancelAnimationFrame(this.followRaf);
    this.followRaf = 0;
    this.block(null);
  }

  /**
   * Live where the learner can press the card (modal-host.ts): inside an open modal dialog while
   * one is open (the page behind it is inert), back home otherwise.
   */
  private adopt(): void {
    const host = this.view.kind === 'idle' ? null : modalHost();
    const want = host ?? this.home;
    if (!want || this.parentElement === want) return;
    // A dialog still opening is entered on its sl-after-show (final-lows 5): its animating panel
    // would offset the card's fixed position.
    if (host && dialogOpening(host)) return;
    // Moving the card drops its focus; when it leaves a closing dialog, that dialog also hands focus
    // back to its own opener a moment later. The tutorial drove that dialog, so focus comes back to
    // the card (its next step, or the finished card), as at every step start (D5).
    const v = this.view;
    const leaving = this.parentElement !== this.home && v.kind !== 'idle' && !(v.kind === 'step' && v.step.focus === 'target');
    const from = this.parentElement;
    // Moving drops focus: what had it in the card (Done, reached by Tab while the dialog closed).
    let had: HTMLElement | null = null;
    try {
      had = (this.shadowRoot?.activeElement as HTMLElement | null) ?? null;
    } catch {
      had = null;
    }
    const lastBefore = this.lastFocus;
    this.moving = true;
    try {
      want.append(this);
    } finally {
      this.moving = false;
    }
    // Only on the way out: a dialog that just opened keeps its own first focus.
    if (leaving && !host) {
      const back = () => {
        if (this.view.kind === 'idle' || this.hasFocusInside()) return;
        // The card control the learner had reached (Done after a Tab), else the heading.
        const mine = (x: HTMLElement | null) => (x?.isConnected && this.shadowRoot?.contains(x) ? x : null);
        // A control reached after the move (a Tab) wins over what had focus when the card moved.
        const last = (this.lastFocus !== lastBefore ? mine(this.lastFocus) : null) ?? mine(had) ?? mine(this.lastFocus);
        (last ?? this.renderRoot.querySelector<HTMLElement>('[data-testid="coach-title"]'))?.focus();
      };
      setTimeout(back, 350);
      // A Shoelace dialog hands focus to its opener only after its hide animation (sl-after-hide,
      // then a timer), which can be later than 350 ms (round 10: the keyboard run, Privacy & data).
      if (from?.localName === 'sl-dialog') from.addEventListener('sl-after-hide', () => setTimeout(back, 0), { once: true });
    }
  }

  /** Whether focus is on something in the card (false when it cannot be told). */
  private hasFocusInside(): boolean {
    try {
      return !!this.shadowRoot?.activeElement;
    } catch {
      return false;
    }
  }

  /** Find the target again and place the spotlight and the card (the stage may have re-rendered). */
  refresh(): void {
    this.adopt();
    const v = this.view;
    // Round 12 (a2-2, a3-2, a5-1, a7-1): one step UI at a time. While a drawer, dialog or panel shows
    // the step itself, the floating card is not rendered (no second dialog with its own Show me).
    const inline = v.kind === 'step' && inlineCoachShown();
    if (inline !== this.inlineShown) this.inlineShown = inline;
    if (v.kind !== 'step') {
      this.markSpot(null);
      this.block(null);
    }
    if (v.kind === 'finished') {
      this.spot = null;
      this.away = null;
      this.missing = false;
      this.covered = null;
      this.placeFinished();
      return;
    }
    if (v.kind !== 'step') {
      this.lastSpot = null;
      this.lastClear = [];
      this.spot = null;
      this.place = null;
      this.away = null;
      this.missing = false;
      this.busy = null;
      this.covered = null;
      return;
    }
    const target = v.step.target ? findTarget(v.step.target) : null;
    const want = v.step.stage ?? v.def.entry.stage;
    const route = parseRoute(location.hash);
    const here = route.stage;
    // The tab the step is on (a Settings tab): only for steps on the tutorial's own entry stage.
    const wantSub = want === v.def.entry.stage ? v.def.entry.sub : undefined;
    this.markSpot(target);
    this.block(v.advancing ? target : null);
    if (v.advancing) this.keepFocus();
    // Integration (round13-g2 b4-1): a control that went because its step is done (a `state`
    // condition that holds; the poll has not seen it yet) is not waited for: the step moves on.
    if (!target && (v.advancing || stateDone(v.step))) {
      // Round 13 (from G2): the next step's setup is running (it may change stage or remove the
      // control). The card stays where it was, docked, not "away" and never centred.
      this.spot = null;
      this.covered = null;
      this.away = null;
      this.missing = false;
      this.busy = null;
      if (!this.place) this.place = placeFinished(null, CARD_FALLBACK, viewport(), resultRects(viewport()));
      return;
    }
    if (!target) {
      this.covered = null;
      this.spot = null;
      this.missing = !!v.step.target;
      const away =
        !v.step.target
          ? null
          : want !== here
            ? { stage: want, label: stageById(want)?.label ?? want }
            : wantSub && hereSub(here, route.rest) !== wantSub
              ? { stage: want, sub: wantSub, label: subLabel(want, wantSub) }
              : null;
      if (away?.stage !== this.away?.stage || away?.sub !== this.away?.sub) this.away = away;
      const busy = this.missing && !away ? busyLine() : null;
      if (busy !== this.busy) this.busy = busy;
      if (away) {
        this.place = null;
        return;
      }
      // Round 12 (a4-3, a3-3, a5-1): waiting for the control, the card stays docked where it was,
      // else in a clear corner; it is never centred over the page the learner is watching.
      // The waiting note makes the card taller: re-dock it when it no longer fits on screen.
      const card = this.renderRoot.querySelector<HTMLElement>('[data-testid="coach"]');
      const size = card && card.offsetWidth ? { w: card.offsetWidth, h: card.offsetHeight } : CARD_FALLBACK;
      const vp = viewport();
      const p = this.place;
      if (!p || p.x < 0 || p.y < 0 || p.x + size.w > vp.w || p.y + size.h > vp.h) {
        const next = placeFinished(null, size, vp, resultRects(vp));
        if (!p || p.x !== next.x || p.y !== next.y || p.side !== next.side) this.place = next;
      }
      return;
    }
    this.missing = false;
    this.away = null;
    this.busy = null;
    let cover = coverCheck.coveredBy(target);
    if (isToastStack(cover) && cover && this.toastsClearedFor !== this.keyOf(v)) {
      // A message left from the step before sits on the control: clear it once, on its own (X2).
      this.toastsClearedFor = this.keyOf(v);
      clearToastsOver(cover, target);
      cover = null;
    }
    if (cover !== this.covered) this.covered = cover;
    // Off screen inside its own scroller (it rendered after the step was shown: the auto-apply card's
    // rows below the fold of the drawer body) counts too.
    const box = target.getBoundingClientRect();
    const offScreen = box.height > 0 && (box.bottom <= 0 || box.top >= window.innerHeight || outOfScroller(target));
    if (!cover && this.place && this.scrolledFor !== this.keyOf(v) && (offScreen || coverCheck.blocked(target, this))) {
      // Something of its own panel is on the control (a sticky header over a scrolled list): bring
      // it to the middle of its scroller, once per step, so it can be clicked (round 10).
      this.scrolledFor = this.keyOf(v);
      scrollIntoScroller(target, reducedMotion() ? 'auto' : 'smooth');
    }
    const r = target.getBoundingClientRect();
    const spot = { left: r.left - PAD, top: r.top - PAD, right: r.right + PAD, bottom: r.bottom + PAD };
    const card = this.renderRoot.querySelector<HTMLElement>('[data-testid="coach"]');
    const size = card && card.offsetWidth ? naturalSizes(card) : CARD_FALLBACK;
    const vp = viewport();
    const avoid = (v.step.clear ?? []).flatMap((sel) => {
      const el = findTarget(sel);
      if (!el) return [];
      const c = el.getBoundingClientRect();
      return [{ left: c.left - PAD, top: c.top - PAD, right: c.right + PAD, bottom: c.bottom + PAD }];
    });
    const p = placeCoach(spot, size, vp, avoid);
    if (p.scroll && this.shownKey === this.keyOf(v)) {
      // A sheet would sit over the control: scroll the control's own scroller (the HUD scrolls
      // #main, not the window) so it is clear (round 13, from G1).
      scrollTargetBy(target, p.scroll, reducedMotion() ? 'auto' : 'smooth');
    }
    this.lastSpot = spot;
    this.lastClear = v.step.clear ?? [];
    if (!sameRect(spot, this.spot)) this.spot = spot;
    if (!this.followRaf) this.followRaf = requestAnimationFrame(this.followFrame);
    if (!this.place || this.place.x !== p.x || this.place.y !== p.y || this.place.side !== p.side) this.place = p;
  }

  /**
   * The finished card (round 10 X5, round 11 Y2): beside where the last step's control was, but
   * never on a result the tutorial pointed to (`[data-tutorial-result]`); else a clear corner,
   * bottom-left first (placement.ts placeFinished).
   */
  private placeFinished(): void {
    const card = this.renderRoot.querySelector<HTMLElement>('[data-testid="coach"]');
    const size = card && card.offsetWidth ? { w: card.offsetWidth, h: card.offsetHeight } : CARD_FALLBACK;
    const vp = viewport();
    // p8-7: the sandbox banner and the tab strips stay clear of the finished card too (jobs-portals at 1024: the Settings tabs).
    const p = placeFinished(this.lastSpot, size, vp, [...resultRects(vp), ...finishedContextRects(vp, this.lastClear), ...softAvoidRects(vp)]);
    if (!this.place || this.place.x !== p.x || this.place.y !== p.y || this.place.side !== p.side) this.place = p;
  }

  /**
   * Round 14 (c4-2, c1-1): the ring is measured every frame while a step shows it. When its control
   * moves (a scroll, a layout shift above it) the ring follows it at once, without its transition,
   * and the card is placed again once the control has been still for 2 frames. Before, the ring was
   * re-measured on a 250 ms tick and then eased there, so it trailed its control by about a second.
   */
  private readonly followFrame = (): void => {
    this.followRaf = 0;
    const v = this.view;
    if (v.kind !== 'step' || !this.spot) {
      this.following = false;
      this.followKey = '';
      return;
    }
    const target = v.step.target ? findTarget(v.step.target) : null;
    const r = target?.getBoundingClientRect();
    const key = r ? `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}` : '';
    if (r && key !== this.followKey) {
      if (this.followKey) this.following = true;
      this.stillFrames = 0;
      const spot = { left: r.left - PAD, top: r.top - PAD, right: r.right + PAD, bottom: r.bottom + PAD };
      if (!sameRect(spot, this.spot)) this.spot = spot;
    } else if (this.following && ++this.stillFrames >= 2) {
      this.following = false;
      this.refresh();
    }
    this.followKey = key;
    this.followRaf = requestAnimationFrame(this.followFrame);
  };

  /**
   * Round 14 (c1-3): a dialog, drawer or palette closed during a tutorial and gave focus back to
   * nothing (its opener was the coach card, hidden while the panel showed the step): focus goes to
   * the step again, the card's heading or the panel's note.
   */
  private readonly onClosed = (): void => {
    for (const ms of [0, 150, 450]) setTimeout(() => this.rescueFocus(), ms);
  };

  private rescueFocus(): void {
    const v = this.view;
    if (v.kind === 'idle') return;
    const at = deepActiveElement();
    if (at && at !== document.body && at !== document.documentElement) return;
    const inline = v.kind === 'step' ? shownInlineCoach() : null;
    if (inline) {
      inline.focusTitle();
      return;
    }
    if (!this.hidden) this.renderRoot.querySelector<HTMLElement>('[data-testid="coach-title"]')?.focus({ preventScroll: true });
  }

  private keyOf(v: EngineView): string {
    return v.kind === 'step' ? `${v.def.id}:${v.index}` : v.kind;
  }

  protected override updated(_changed: PropertyValues<this>): void {
    const v = this.view;
    const key = this.keyOf(v);
    if (key === this.shownKey) return;
    this.shownKey = key;
    const before = this.shownTarget;
    this.shownTarget = v.kind === 'step' ? (v.step.target ?? null) : null;
    if (v.kind === 'idle') return;
    if (v.kind === 'step') {
      const target = v.step.target ? findTarget(v.step.target) : null;
      if (target) {
        const r = target.getBoundingClientRect();
        // Only the control's own scroller moves: never the window, so the top bar stays (round 12).
        if (r.top < 0 || r.bottom > window.innerHeight) scrollIntoScroller(target, reducedMotion() ? 'auto' : 'smooth');
      }
      if (v.step.focus === 'target') return;
    }
    this.focusStep();
    if (v.kind === 'step' && before && before !== v.step.target) this.guardFocus(key, before);
    requestAnimationFrame(() => this.refresh());
  }

  /**
   * Focus the step: the card's heading, or the step note of a panel that shows the step beside its
   * controls (hud-coach-inline: the generator panel, round 11 Y6), which focuses itself.
   */
  private focusStep(): void {
    if (this.view.kind === 'step' && inlineCoachShown()) return;
    this.renderRoot.querySelector<HTMLElement>('[data-testid="coach-title"]')?.focus({ preventScroll: true });
  }

  /**
   * Round 11 (Y4): a stage that finishes its own work after the step moved on may give focus back to
   * the last step's control (Saved searches did). For a moment after a step change, focus found on
   * that control is taken back to the step, so keyboard and screen-reader users stay with it.
   */
  private guardFocus(key: string, before: string): void {
    const check = () => {
      if (this.keyOf(this.view) !== key) return;
      const prev = findTarget(before, { visibleOnly: false });
      const at = deepActiveElement();
      if (prev && at && within(at, prev)) this.focusStep();
    };
    requestAnimationFrame(check);
    for (const ms of [100, 300, 700, 1200]) setTimeout(check, ms);
  }

  /** Mark the step's control (`data-tutorial-spot`), and only it (round 11, Y6). */
  /**
   * Round 13 (from G2): while the step is advancing, its control takes no press (a second Retrain by
   * hand would start the long demo job again): aria-disabled, and clicks and Enter/Space stopped.
   */
  private blocked: HTMLElement | null = null;
  private readonly stopPress = (e: Event) => {
    const b = this.blocked;
    if (!b || !e.composedPath().includes(b)) return;
    if (e instanceof KeyboardEvent && e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  private block(el: HTMLElement | null): void {
    if (el === this.blocked) return;
    if (this.blocked) {
      this.blocked.removeAttribute('aria-disabled');
      document.removeEventListener('click', this.stopPress, true);
      document.removeEventListener('keydown', this.stopPress, true);
    }
    this.blocked = el;
    if (el) {
      el.setAttribute('aria-disabled', 'true');
      document.addEventListener('click', this.stopPress, true);
      document.addEventListener('keydown', this.stopPress, true);
    }
  }

  /** Round 13 (from G2): focus that dropped to the body (or sat on the disabled Show me) goes to the card's heading. */
  private keepFocus(): void {
    if (this.inlineShown) return;
    const at = deepActiveElement();
    const mine = this.shadowRoot?.activeElement as HTMLElement | null;
    const onPrimary = !!mine && (mine.dataset.testid === 'coach-show' || mine.dataset.testid === 'coach-next');
    if (onPrimary || !at || at === document.body) this.renderRoot.querySelector<HTMLElement>('[data-testid="coach-title"]')?.focus({ preventScroll: true });
  }

  private markSpot(el: HTMLElement | null): void {
    if (el === this.spotEl) return;
    this.spotEl?.removeAttribute('data-tutorial-spot');
    this.spotEl = el;
    el?.setAttribute('data-tutorial-spot', '');
  }

  // ---------------------------------------------------------------- keyboard
  private globalKey(e: KeyboardEvent): void {
    if (this.view.kind === 'idle') return;
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyT') {
      if (this.toggleFocus()) e.preventDefault();
    }
  }

  /**
   * Alt+T / Go to control: from the card to the control, and from anywhere back to the card. While a
   * panel shows the step (hud-coach-inline; the card is hidden and inert), between that note and
   * the control (review, round 13). Whether it did anything.
   */
  private toggleFocus(): boolean {
    const v = this.view;
    const target = v.kind === 'step' && v.step.target ? findTarget(v.step.target, { visibleOnly: false }) : null;
    const inline = v.kind === 'step' ? shownInlineCoach() : null;
    const at = deepActiveElement();
    const inCard = inline ? !!at && inline.shadowRoot?.contains(at) === true : this.contains(at) || this.shadowRoot?.activeElement != null;
    if (inCard && target) {
      const focusable = target.matches('button, a[href], input, select, textarea, [tabindex]') ? target : target.querySelector<HTMLElement>('button, a[href], input, select, textarea, [tabindex]');
      (focusable ?? target).focus();
      return true;
    }
    if (inline) return inline.focusTitle();
    const title = this.renderRoot.querySelector<HTMLElement>('[data-testid="coach-title"]');
    if (!title || this.hidden) return false;
    title.focus({ preventScroll: true });
    return true;
  }

  private cardKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      tutorialRunner.exit();
      return;
    }
    if (e.key !== 'Tab') return;
    // Tab moves inside the card itself (D21), so a focus trap around it (a Shoelace dialog the card
    // sits in, T3) never takes focus out of the card.
    const card = this.renderRoot.querySelector<HTMLElement>('[data-testid="coach"]');
    const stops = [...(card?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? [])].filter((b) => !b.closest('[hidden]'));
    if (!stops.length) return;
    const at = this.shadowRoot?.activeElement as HTMLElement | null;
    const i = at ? stops.indexOf(at) : -1;
    let next: HTMLElement | undefined;
    if (i >= 0) next = stops[(i + (e.shiftKey ? -1 : 1) + stops.length) % stops.length];
    else if (at) {
      // From the heading (not a stop): the first stop after it, or the last one before it.
      const after = stops.filter((b) => at.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      const before = stops.filter((b) => at.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING);
      // Forward from the heading goes straight to the primary (Show me / Next), which sits last in
      // the footer (p8-5), so the action is one Tab away as before.
      // The card's one main action: Next (primary) or Show me (`lead`, in the info blue since button-intents).
      const primary = stops.find((b) => b.classList.contains('primary') || b.classList.contains('lead'));
      next = e.shiftKey ? (before.at(-1) ?? stops.at(-1)) : (primary ?? after[0] ?? stops[0]);
    } else next = stops[0];
    if (!next) return;
    e.preventDefault();
    e.stopPropagation();
    next.focus();
  }

  // ---------------------------------------------------------------- render
  protected override willUpdate(): void {
    const inline = this.view.kind === 'step' && this.inlineShown;
    this.hidden = this.view.kind === 'idle' || inline;
    this.inert = inline;
  }

  override render() {
    const v = this.view;
    if (v.kind === 'idle') return nothing;
    if (v.kind === 'finished') return this.renderFinished(v.def.title, v.def.finish?.message);
    const s = this.spot;
    const p = this.place;
    const progress = progressStore.state.get();
    const sheet = p?.side === 'sheet-bottom' || p?.side === 'sheet-top';
    // Round 13 (b4-4): the last step done, the finished card is on its way: not "Step 4 of 4".
    const finishing = !!v.advancing && v.number >= v.total;
    const pos: Record<string, string> = p ? { left: `${p.x}px`, top: `${p.y}px`, transform: 'none' } : { left: '50%', top: '50%', transform: 'translate(-50%, -50%)' };
    // Round 13 (b1-2, from G1): a sheet that would lie on the control is cut to the free band.
    const maxH = p?.maxH;
    if (maxH) Object.assign(pos, { 'max-height': `${maxH}px`, 'overflow-y': 'auto' });
    const primary =
      v.step.kind === 'point'
        ? html`<button type="button" class="btn sm primary" data-testid="coach-next" ?disabled=${!!v.advancing} @click=${() => void tutorialRunner.ack()}>Next<sl-icon name="arrow-right" aria-hidden="true"></sl-icon></button>`
        : html`<sl-tooltip hoist trigger="hover" content="Do this step for me"
            ><button type="button" class="btn sm info solid lead" data-testid="coach-show" ?disabled=${!!v.advancing} @click=${() => void tutorialRunner.showMe()}>
              <sl-icon name="play-fill" aria-hidden="true"></sl-icon>Show me
            </button></sl-tooltip
          >`;
    return html`<div class="backdrop ${s ? 'spotlit' : ''}" data-testid="coach-backdrop" style=${styleProps({ 'pointer-events': 'none' })}></div>
      ${s
        ? html`<div class="spot ${this.following ? 'follow' : ''}" data-testid="coach-spot" style=${styleProps({ left: `${s.left}px`, top: `${s.top}px`, width: `${s.right - s.left}px`, height: `${s.bottom - s.top}px` })}></div>`
        : nothing}
      <div
        class="card ${sheet ? 'sheet' : ''}"
        data-testid="coach"
        data-side=${p?.side ?? 'centre'}
        data-target-selector=${v.step.target ? selectorFor(v.step.target) : nothing}
        role="dialog"
        aria-modal="false"
        aria-label="Tutorial: ${v.def.title}"
        aria-describedby="coach-detail"
        aria-busy=${(this.missing && !this.away) || v.advancing ? 'true' : 'false'}
        style=${styleProps(pos)}
        @keydown=${(e: KeyboardEvent) => this.cardKey(e)}
      >
        <div class="top">
          <span>Tutorial</span><span class="end"><span data-testid="coach-progress" ?hidden=${finishing}>Step ${v.number} of ${v.total}</span>${finishing ? html`<span data-testid="coach-finishing">Finishing…</span>` : nothing}
            ${this.exitButton()}</span>
        </div>
        <p class="name" data-testid="coach-name">${v.def.title}</p>
        <div class="bar" data-testid="coach-bar" role="progressbar" aria-label="Tutorial progress" aria-valuemin="0" aria-valuenow=${v.number - 1} aria-valuemax=${v.total} aria-valuetext="Step ${v.number} of ${v.total}">
          <span style=${styleProps({ width: `${Math.round(((v.number - 1) / v.total) * 100)}%` })}></span>
        </div>
        <h2 data-testid="coach-title" tabindex="-1">${v.step.instruction}</h2>
        <p id="coach-detail">${v.step.detail ?? ''}</p>
        ${v.advancing
          ? html`<div class="note busy" data-testid="coach-advancing"><span class="line"><span class="spin" aria-hidden="true"></span>${finishing ? 'Done, finishing…' : 'Done, moving on…'}</span></div>`
          : this.away
            ? html`<div class="note" data-testid="coach-away" role="status">
                <span>${this.away.sub ? `This step is on ${this.away.label}.` : `Go back to ${this.away.label} to continue.`}</span>
                <div class="row"><button type="button" class="btn sm" data-testid="coach-take-me" @click=${() => this.away && goTo(this.away.stage, this.away.sub)}>Take me there</button></div>
              </div>`
            : this.missing
              ? html`<div class="note busy" data-testid="coach-waiting" role="status">
                  <span class="line"><span class="spin" aria-hidden="true"></span>${this.busy ? `${this.busy} The step goes on when it is ready.` : 'Waiting for this control to appear…'}</span>
                  <span>If it does not, use Show me or Skip step.</span>
                </div>`
              : nothing}
        ${this.covered
          ? html`<div class="note" data-testid="coach-covered" role="status">
              <span>${isToastStack(this.covered) ? 'A message covers this control.' : 'Activity covers this control.'}</span>
              <div class="row"><button type="button" class="btn sm" data-testid="coach-uncover" @click=${() => this.uncover()}>${isToastStack(this.covered) ? 'Dismiss message' : 'Close Activity'}</button></div>
            </div>`
          : nothing}
        ${v.error ? html`<div class="note err" data-testid="coach-error" role="alert">${v.error}</div>` : nothing}
        ${progress.saveError
          ? html`<div class="note err" data-testid="coach-save-error" role="alert">
              <span>${progress.saveError}. The tutorial goes on; your step is kept until it saves.</span>
              <div class="row"><button type="button" class="btn sm" data-testid="coach-save-retry" @click=${() => void progressStore.retry()}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button></div>
            </div>`
          : nothing}
        <div class="minor">
          ${this.spot
            ? html`<sl-tooltip hoist trigger="hover" content="Alt+T moves between this card and the control"
                ><button type="button" class="btn sm" data-testid="coach-goto" @click=${() => this.toggleFocus()}>Go to control</button></sl-tooltip
              >`
            : nothing}
          <span class="keys"><kbd>Alt</kbd>+<kbd>T</kbd> control · <kbd>Esc</kbd> exit</span>
        </div>
        <div class="actions">
          <button type="button" class="btn sm ghost" data-testid="coach-skip" @click=${() => void tutorialRunner.skip()}>Skip step</button>
          <sl-tooltip hoist trigger="hover" content="Restart from step 1"
            ><button type="button" class="btn sm ghost icon-only" data-testid="coach-restart" aria-label="Restart" @click=${() => void tutorialRunner.restart()}>
              <sl-icon name="arrow-counterclockwise" aria-hidden="true"></sl-icon></button
          ></sl-tooltip>
          <span class="gap"></span>
          <sl-tooltip hoist trigger="hover" content="Back"
            ><button type="button" class="btn sm ghost icon-only" data-testid="coach-back" aria-label="Back" ?disabled=${v.number <= 1} @click=${() => void tutorialRunner.back()}>
              <sl-icon name="arrow-left" aria-hidden="true"></sl-icon></button
          ></sl-tooltip>
          ${primary}
        </div>
      </div>`;
  }

  /** The header's x (step and finished cards alike, p8-12): exits and keeps the progress. */
  private exitButton() {
    return html`<sl-tooltip hoist trigger="hover" content="Exit tutorial (Esc). Your progress is kept."
      ><button type="button" class="btn sm ghost icon-only" data-testid="coach-exit" aria-label="Exit tutorial (progress is kept)" @click=${() => tutorialRunner.exit()}>
        <sl-icon name="x-lg" aria-hidden="true"></sl-icon></button
    ></sl-tooltip>`;
  }

  /** Close the Activity dock that covers the control (the app closes it on its own event), or dismiss the messages over it. */
  private uncover(): void {
    const v = this.view;
    const target = v.kind === 'step' && v.step.target ? findTarget(v.step.target) : null;
    if (isToastStack(this.covered)) {
      if (this.covered && target) clearToastsOver(this.covered, target);
    } else this.covered?.dispatchEvent(new CustomEvent('hud-close', { bubbles: true }));
    this.covered = null;
    requestAnimationFrame(() => this.refresh());
  }

  private renderFinished(title: string, message?: string) {
    const p = this.place;
    const sheet = p?.side === 'sheet-bottom' || p?.side === 'sheet-top';
    return html`<div class="backdrop" data-testid="coach-backdrop" style=${styleProps({ 'pointer-events': 'none' })}></div>
      <div
        class="card ${sheet ? 'sheet' : ''}"
        data-testid="coach"
        data-side=${p?.side ?? 'corner'}
        role="dialog"
        aria-modal="false"
        aria-label="Tutorial: ${title}"
        aria-describedby="coach-finish"
        style=${styleProps(p ? { left: `${p.x}px`, top: `${p.y}px`, transform: 'none' } : { left: 'var(--sp-2)', bottom: 'var(--sp-2)', transform: 'none' })}
        @keydown=${(e: KeyboardEvent) => this.cardKey(e)}
      >
        <div class="top"><span>Tutorial</span><span class="end"><span data-testid="coach-progress">Finished</span>${this.exitButton()}</span></div>
        <p class="name" data-testid="coach-name">${title}</p>
        <div class="bar ok" data-testid="coach-bar" role="progressbar" aria-label="Tutorial progress" aria-valuemin="0" aria-valuenow="1" aria-valuemax="1" aria-valuetext="Finished">
          <span style=${styleProps({ width: '100%' })}></span>
        </div>
        <h2 data-testid="coach-title" tabindex="-1"><sl-icon class="ok" name="check-circle" aria-hidden="true"></sl-icon> Tutorial finished</h2>
        <p id="coach-finish">${message ?? FINISH_DEFAULT}</p>
        <div class="actions done">
          <button type="button" class="btn sm primary" data-testid="coach-done" @click=${() => tutorialRunner.exit()}>Done</button>
          <button
            type="button"
            class="btn sm"
            data-testid="coach-more"
            @click=${() => {
              tutorialRunner.exit();
              emit(HUD_EVENTS.tutorialsOpen);
            }}
          >More tutorials</button>
        </div>
      </div>`;
  }
}

/**
 * Scroll `target`'s outermost scrolling ancestor below the page (the stage pane, #main) by `top`;
 * the window only when there is none (round 13, from G1: the HUD's window does not scroll).
 */
export function scrollTargetBy(target: Element, top: number, behavior: ScrollBehavior): void {
  let scroller: HTMLElement | null = null;
  for (let el: Element | null = target.parentElement ?? (target.getRootNode() as ShadowRoot).host ?? null; el; el = el.parentElement ?? ((el.getRootNode() as ShadowRoot).host ?? null)) {
    if (el === document.body || el === document.documentElement) break;
    if (!(el instanceof HTMLElement)) continue;
    const y = getComputedStyle(el).overflowY;
    if ((y === 'auto' || y === 'scroll' || y === 'overlay') && el.scrollHeight > el.clientHeight) scroller = el;
  }
  if (scroller) scroller.scrollBy({ top, behavior });
  else window.scrollBy({ top, behavior });
}

function sameRect(a: Rect, b: Rect | null): boolean {
  return !!b && Math.abs(a.left - b.left) < 1 && Math.abs(a.top - b.top) < 1 && Math.abs(a.right - b.right) < 1 && Math.abs(a.bottom - b.bottom) < 1;
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-coachmark': HudCoachmark;
  }
}
