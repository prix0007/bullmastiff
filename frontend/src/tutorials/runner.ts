import { announce } from '../lib/announce';
import { HUD_EVENTS, emit } from '../lib/events';
import { goTo } from '../lib/bridge';
import { deepActiveElement } from '../lib/keys';
import { parseRoute } from '../router';
import { stageTag } from '../stages/types';
import { tutorialById } from './catalogue';
import { watchUntil } from './conditions';
import { TutorialEngine, type EngineView } from './engine';
import { busyLine, closeOverlays } from './modal-host';
import { assistantOpen, assistantSide, closeAssistant } from '../lib/assistant-context';
import { progressStore } from './progress';
import { sandbox } from './sandbox';
import { selectorFor } from './targets';
import { isShown, type ShownStep, type TutorialDef } from './types';

/**
 * The one running coach-mark tutorial (design: Architecture). It owns the engine and connects it
 * to the app: announcements (#sr-status), progress (the store), the demo sandbox and the real
 * DOM conditions. The coach mark (hud-coachmark) renders `view`; the Welcome tour is handed to
 * hud-tour, which runs the same engine with its own modal card.
 */
export interface StartOptions {
  /** Focus returns here when the tutorial ends (the hub's opener, Learn this, the nudge). */
  trigger?: HTMLElement | null;
}

class TutorialRunner {
  private readonly engine = new TutorialEngine({
    // The coach's own lines: said as they are and kept until read (round 11, Y3).
    announce: (m, final) => announce(m, { from: 'tutorial', final }),
    save: (id, entry) => progressStore.set(id, entry),
    sandbox: (on) => (on ? sandbox.start() : sandbox.stop()),
    watch: (until, target, done) => watchUntil(until, target, done),
    acted: (step, done) => watchAction(step, done),
  });
  private trigger: HTMLElement | null = null;
  /**
   * remove-ask-claude-entry-points: a tutorial that ends with the assistant open as the phone's modal
   * drawer would leave the finished card (and its Done) behind the drawer, so the drawer closes then.
   * The side panel (1024 px and wider) is not modal and stays open beside the result.
   */
  constructor() {
    let finished: TutorialDef | null = null;
    this.engine.view.subscribe((v) => {
      if (v.kind === 'finished') {
        finished = v.def;
        if (assistantOpen.get() && !assistantSide.get()) closeAssistant();
      } else if (v.kind === 'idle' && finished) {
        // An assistant tutorial leaves the side panel open behind its finished card; Done closes it,
        // so the next page is not laid out beside a demo thread.
        if (finished.steps.some((s) => 'target' in s && String(s.target ?? '').startsWith('assistant-')) && assistantOpen.get()) closeAssistant();
        finished = null;
      } else finished = null;
    });
  }
  /** A tutorial is getting ready (its first setups may change stage) before its first step shows. */
  private starting = false;

  /** What the coach mark shows. */
  get view() {
    return this.engine.view;
  }

  get running(): boolean {
    return this.engine.view.get().kind !== 'idle';
  }

  /**
   * Round 14 (c1-6): the tutorial drives the stage now, also while it is starting (its first
   * setup's goTo comes before step 1 shows). The shell then neither moves focus nor says
   * "Jobs stage" over the coach's line.
   */
  get navigating(): boolean {
    return this.starting || this.running;
  }

  /** Start a tutorial by id, or resume it at its saved step when it is in progress. */
  async start(id: string, opts: StartOptions = {}): Promise<void> {
    const def = tutorialById(id);
    if (!def) {
      announce('That tutorial is not available yet.', { from: 'chrome' });
      return;
    }
    if (def.presentation === 'tour') {
      if (this.running) this.exit();
      emit(HUD_EVENTS.tourStart);
      return;
    }
    const saved = progressStore.entry(id);
    const at = saved?.status === 'in_progress' ? saved.step : 0;
    await this.startDef(def, opts, at);
  }

  /** Start a definition (also used by tests): at a raw step index when resuming. */
  async startDef(def: TutorialDef, opts: StartOptions = {}, at = 0): Promise<void> {
    if (this.running) this.engine.exit();
    this.trigger = opts.trigger ?? null;
    // Round 13 (b7-1): a drawer or dialog left open (the bell) would cover the first step; the
    // first step's setup opens again what it needs.
    const first = def.steps.slice(at).find(isShown);
    closeOverlays(first?.target ? selectorFor(first.target) : null);
    this.starting = true;
    try {
      if (def.entry && !def.steps.some((s) => 'setup' in s && s.setup)) goTo(def.entry.stage, def.entry.sub);
      await this.engine.start(def, at);
    } finally {
      this.starting = false;
    }
  }

  ack(): Promise<void> {
    return this.engine.ack();
  }

  showMe(): Promise<void> {
    return this.engine.showMe();
  }

  back(): Promise<void> {
    return this.engine.back();
  }

  skip(): Promise<void> {
    return this.engine.skip();
  }

  restart(): Promise<void> {
    return this.engine.restart();
  }

  /** Close (Exit, Esc): progress kept, sandbox cleaned up, focus back to what started it. */
  exit(): void {
    if (!this.running) return;
    const finished = this.engine.view.get().kind === 'finished';
    if (finished) this.engine.dismiss();
    else this.engine.exit();
    this.returnFocus();
  }

  /**
   * Back to what started the tutorial (round 12, a1-4; round 13, b1-7). Each step of the chain is
   * checked: focus really landed (not on the page body). The trigger (gone, hidden in a closed
   * drawer or inert: next), then the current stage's heading, then #main (made focusable). A
   * moment later, focus lost again (the stage re-rendered its real data after the sandbox stopped)
   * is put back the same way.
   */
  private returnFocus(): void {
    const t = this.trigger;
    this.trigger = null;
    landFocus(t);
    const again = () => {
      if (!this.running && lostFocus()) landFocus(t);
    };
    requestAnimationFrame(again);
    setTimeout(again, 400);
  }
}

/** Whether focus is nowhere useful: the page body, or nothing. */
function lostFocus(): boolean {
  const at = deepActiveElement();
  return !at || at === document.body || at === document.documentElement;
}

/** Whether focus is on `el` or inside it (its shadow root included). */
function focusIn(el: HTMLElement): boolean {
  const at = deepActiveElement();
  if (!at || lostFocus()) return false;
  for (let n: Node | null = at; n; n = n.parentNode ?? (n instanceof ShadowRoot ? n.host : null)) if (n === el) return true;
  return false;
}

function landFocus(trigger: HTMLElement | null): void {
  if (trigger?.isConnected && trigger !== document.body) {
    trigger.focus();
    if (focusIn(trigger)) return;
  }
  const main = document.getElementById('main');
  const stage = main?.querySelector<HTMLElement & { focusHeading?: () => void }>(stageTag(parseRoute(location.hash).stage));
  // Round 14 (c1-7): the heading itself. A stage's focusHeading() may land in a form for a deep
  // link (#settings-connections-gmail focuses the Gmail address), which is not where a tutorial ends.
  const h1 = stage?.shadowRoot?.querySelector<HTMLElement>('h1');
  if (stage && h1 && h1.getClientRects().length) {
    if (!h1.hasAttribute('tabindex')) h1.tabIndex = -1;
    h1.focus();
    if (focusIn(stage)) return;
  }
  if (stage?.focusHeading) {
    stage.focusHeading();
    if (focusIn(stage)) return;
  }
  if (!main) return;
  if (!main.hasAttribute('tabindex')) main.tabIndex = -1;
  main.focus();
}

/** Text fields: the action is an edit then leaving the field (or Enter), as `change` is. */
const TEXT_TYPES = new Set(['text', 'number', 'email', 'search', 'url', 'tel', 'password', '']);
const isTextField = (el: Element): boolean =>
  el.localName === 'textarea' || (el instanceof HTMLInputElement && TEXT_TYPES.has(el.type)) || (el instanceof HTMLElement && el.isContentEditable);

/** Whether a pressed control now shows the app at work: gone, disabled, busy or loading, or a named busy part. */
function working(el: HTMLElement): boolean {
  if (!el.isConnected) return true;
  if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-busy') === 'true' || el.hasAttribute('loading')) return true;
  return busyLine() !== null;
}

/**
 * Round 13 (a8-4, b8-1): the learner's own action on a hands-on step whose condition comes later (a
 * save, a demo reply: 1.5-2.3 s), so the card can say "Done, moving on…" at once.
 *
 * - A press on the control counts when the app starts work on it (the control goes busy or
 *   disabled, or goes away). A first press that only arms a confirm ("Disconnect?") does not.
 * - A text field counts when it was edited and left (or Enter pressed), or something was pasted.
 * - Any other field (a select, a checkbox) counts on its first input.
 */
function watchAction(step: ShownStep, done: () => void): () => void {
  if (!step.target) return () => undefined;
  const sel = selectorFor(step.target);
  const offs: Array<() => void> = [];
  let fired = false;
  let edited: HTMLElement | null = null;
  const fire = () => {
    if (fired) return;
    fired = true;
    off();
    done();
  };
  const off = () => {
    for (const f of offs.splice(0)) f();
  };
  const hit = (e: Event): HTMLElement | null => {
    for (const n of e.composedPath()) if (n instanceof HTMLElement && n.matches(sel)) return n;
    return null;
  };
  const field = (el: HTMLElement): HTMLElement => {
    if (isTextField(el)) return el;
    return el.querySelector<HTMLElement>('input, textarea, select') ?? el;
  };
  const listen = (type: string, fn: (e: Event) => void) => {
    document.addEventListener(type, fn, true);
    offs.push(() => document.removeEventListener(type, fn, true));
  };
  listen('click', (e) => {
    const el = hit(e);
    if (!el || isTextField(field(el))) return;
    const pressed = (e.composedPath()[0] as HTMLElement | undefined) ?? el;
    for (const ms of [60, 300]) {
      const t = setTimeout(() => {
        // Gone, with focus now in a text field: the press opened an editor in its place (Edit on
        // "Change a word and save"). That starts the action; the save is the action (round 13 merge).
        const at = deepActiveElement();
        if (!el.isConnected && at && isTextField(at)) return;
        if (working(pressed instanceof HTMLElement && el.contains(pressed) ? pressed : el) || working(el)) fire();
      }, ms);
      offs.push(() => clearTimeout(t));
    }
  });
  listen('input', (e) => {
    const el = hit(e);
    if (!el) return;
    const f = (e.composedPath()[0] as HTMLElement | undefined) ?? el;
    if (isTextField(f)) edited = f;
    else fire();
  });
  listen('paste', (e) => {
    if (hit(e)) fire();
  });
  listen('focusout', (e) => {
    if (edited && hit(e)) fire();
  });
  listen('keydown', (e) => {
    if (edited && (e as KeyboardEvent).key === 'Enter' && edited.localName !== 'textarea' && hit(e)) fire();
  });
  return off;
}

export const tutorialRunner = new TutorialRunner();
export type { EngineView };
