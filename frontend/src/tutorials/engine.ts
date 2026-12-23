import { signal, type Signal as Observable } from '../lib/signal';
import { isShown, type ProgressEntry, type ShownStep, type Step, type TutorialDef, type Until } from './types';


/** The finished card's text when a tutorial has no finish message of its own (T3-5). */
export const FINISH_DEFAULT = 'The demo data stays on screen until you press Done; nothing from the tutorial is kept.';

/**
 * The tutorial state machine (design: Architecture, D2, D12, D15). UI-free: the host decides how to
 * announce, save, switch the sandbox and wait for a condition, so the coach mark and the Welcome
 * tour (hud-tour) drive the same engine, and the tests drive it with a fake host.
 *
 * Lifecycle of a shown step: setup (idempotent) → view → wait for its condition (or Next on a
 * point step, or Show me) → "Done." → next step. `sandbox` and `checkpoint` steps run without a
 * card. Progress is saved on every step change; Exit keeps it, so Resume continues there.
 */
export interface EngineHost {
  /** `final`: the finished line, which a later demo outcome must not replace (round 11, Y3). */
  announce(message: string, final?: boolean): void;
  /** Save (or with null, forget) this tutorial's progress. */
  save(id: string, entry: ProgressEntry | null): void;
  sandbox(on: boolean): void | Promise<void>;
  /** Arm `until` for `target`; call `done` once when met; return the disposer. */
  watch(until: Until, target: string | undefined, done: () => void): () => void;
  /**
   * Round 13 (b8-1): watch a hands-on step for the learner's action itself (a press that starts
   * work, a field edited and left), which comes before its condition (a save, a demo reply); call
   * `done` once when seen; return the disposer. Optional: without it the card says "Done, moving
   * on…" only once the condition is met.
   */
  acted?(step: ShownStep, done: () => void): () => void;
}

/**
 * How long "Done, moving on…" may wait for the step's condition after the action was seen. Past it
 * the action evidently did not count (a field error, a refused save): the card shows the step again.
 */
export const ACTED_TIMEOUT_MS = 8000;

/** Conditions met only after the app has done something (a save, a reply): the action comes first. */
const LATE: ReadonlySet<Until['kind']> = new Set(['signal', 'state', 'appears']);

export type EngineView =
  | { kind: 'idle' }
  | {
      kind: 'step';
      def: TutorialDef;
      /** Raw index into `def.steps`. */
      index: number;
      step: ShownStep;
      /** 1-based among the shown steps, and how many there are. */
      number: number;
      total: number;
      /** A setup or Show me failed: said on the card, the step stays (Skip moves on). */
      error: string | null;
      /**
       * Round 12 (a8-4): the step was done and the next one is getting ready (its setup, a demo
       * reply). The card says "Done, moving on…" at once, so the learner sees the action counted.
       */
      advancing?: boolean;
    }
  | { kind: 'finished'; def: TutorialDef };

export function interactiveCount(def: TutorialDef): number {
  return def.steps.filter(isShown).length;
}

/** The 1-based number of the shown step at or after raw index `index`. */
export function stepNumber(def: TutorialDef, index: number): number {
  let n = 0;
  for (let i = 0; i < def.steps.length; i++) {
    const s = def.steps[i];
    if (s && isShown(s)) n++;
    if (i >= index && s && isShown(s)) return n;
  }
  return n;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class TutorialEngine {
  readonly view: Observable<EngineView> = signal<EngineView>({ kind: 'idle' });
  private def: TutorialDef | null = null;
  private index = -1;
  private disarm: (() => void) | null = null;
  private sandboxOn = false;
  /** The shown steps visited before this one (Back returns along the path a checkpoint took). */
  private trail: number[] = [];
  /** Bumped on every transition: a late setup or condition of an earlier step is ignored. */
  private epoch = 0;
  /** Disposes the action watch of the step shown (host.acted) and its timeout. */
  private disarmActed: (() => void) | null = null;
  /** "Done, moving on…" was said for this step: the next step's line does not say "Done." again. */
  private saidDone = false;

  constructor(private readonly host: EngineHost, private readonly opts: { announce?: boolean } = {}) {}

  get current(): TutorialDef | null {
    return this.def;
  }

  /** Start at step 1, or resume at raw index `at` (earlier setups and sandbox steps run first). */
  async start(def: TutorialDef, at = 0): Promise<void> {
    this.stopWatching();
    const epoch = ++this.epoch;
    this.def = def;
    this.trail = [];
    this.saidDone = false;
    const target = Math.max(0, Math.min(at, def.steps.length - 1));
    // Restore what the earlier steps set up (idempotent setups; the sandbox as those steps left it).
    for (let i = 0; i < target; i++) {
      const s = def.steps[i];
      if (!s) continue;
      if (s.kind === 'sandbox') await this.setSandbox(s.on);
      else if (isShown(s) && s.setup) {
        try {
          await s.setup();
        } catch {
          // A restore that fails is retried by the step's own setup when shown.
        }
      }
      if (epoch !== this.epoch) return;
    }
    await this.enter(target, at > 0 ? 'resumed' : 'started', epoch);
  }

  /** Next on a point step. A do or show-me step never advances on Next alone (design D2). */
  async ack(): Promise<void> {
    const v = this.view.get();
    if (v.kind !== 'step' || v.step.kind !== 'point') return;
    await this.advance(true);
  }

  /** Show me: perform the step through the stage's own control; the step then advances as usual. */
  async showMe(): Promise<void> {
    const v = this.view.get();
    if (v.kind !== 'step') return;
    if (v.step.kind === 'point') return this.ack();
    const run = v.step.kind === 'do' ? v.step.showMe : v.step.run;
    if (!run) return;
    const epoch = this.epoch;
    try {
      await run();
    } catch (e) {
      if (epoch === this.epoch) this.fail(`Show me didn't work: ${message(e)}. Try it yourself, or Skip step.`);
      return;
    }
    // Round 13 (b8-1): the action is done; its result (a save, a demo reply) is on its way.
    if (v.step.kind === 'do' && LATE.has(v.step.until.kind)) this.acting(epoch);
  }

  async skip(): Promise<void> {
    if (this.view.get().kind !== 'step') return;
    await this.advance(false);
  }

  /** The previous shown step, with its setup run again. */
  async back(): Promise<void> {
    const def = this.def;
    if (!def || this.view.get().kind !== 'step') return;
    const prev = this.trail.pop();
    if (prev !== undefined) {
      this.stopWatching();
      await this.enter(prev, 'back', ++this.epoch);
      return;
    }
    for (let i = this.index - 1; i >= 0; i--) {
      const s = def.steps[i];
      if (s && isShown(s)) {
        this.stopWatching();
        await this.enter(i, 'back', ++this.epoch);
        return;
      }
    }
  }

  /** Close: the progress stays (Resume continues here), the sandbox is cleaned up. */
  exit(): void {
    const def = this.def;
    const v = this.view.get();
    this.stopWatching();
    this.epoch++;
    if (def && v.kind === 'step') {
      this.host.save(def.id, { status: 'in_progress', step: this.index, updated_ms: Date.now() });
      this.say(`Tutorial closed. Your progress is saved: step ${v.number} of ${v.total}.`);
    }
    void this.setSandbox(false);
    this.def = null;
    this.index = -1;
    this.view.set({ kind: 'idle' });
  }

  /** Mark it done now (the Welcome tour's Skip, Esc and last step), cleaning up as on finishing. */
  complete(): void {
    const def = this.def;
    if (!def) return;
    this.finish(def, false);
  }

  /** Back to step 1: the sandbox is reset and the saved progress is step 1. */
  async restart(): Promise<void> {
    const def = this.def;
    if (!def) return;
    this.stopWatching();
    this.epoch++;
    await this.setSandbox(false);
    this.say(`Restarting ${def.title}.`);
    await this.start(def, 0);
  }

  /** Close the finished card: the demo the learner was looking at goes now (T3). */
  dismiss(): void {
    if (this.view.get().kind === 'finished') {
      this.def = null;
      this.view.set({ kind: 'idle' });
      void this.setSandbox(false);
    }
  }

  // ---------------------------------------------------------------- internals

  private say(m: string, final = false): void {
    if (this.opts.announce !== false) this.host.announce(m, final);
  }

  private async setSandbox(on: boolean): Promise<void> {
    if (on === this.sandboxOn) return;
    this.sandboxOn = on;
    await this.host.sandbox(on);
  }

  private stopWatching(): void {
    this.disarm?.();
    this.disarm = null;
    this.disarmActed?.();
    this.disarmActed = null;
  }

  /**
   * Round 13 (a8-4, b8-1): the learner's action was seen; its condition comes later (a demo reply
   * takes 1.5-2 s). The card says "Done, moving on…" now, and so does the live region, once.
   */
  private acting(epoch: number): void {
    if (epoch !== this.epoch) return;
    const v = this.view.get();
    if (v.kind !== 'step' || v.advancing || v.error) return;
    this.view.set({ ...v, advancing: true });
    this.saidDone = true;
    this.say(v.number >= v.total ? 'Done, finishing…' : 'Done, moving on…');
    this.disarmActed?.();
    const t = setTimeout(() => {
      this.disarmActed = null;
      if (epoch !== this.epoch) return;
      const now = this.view.get();
      if (now.kind === 'step' && now.advancing) this.view.set({ ...now, advancing: false });
      this.saidDone = false;
      // Watch again: the learner may try once more.
      this.armActed(now, epoch);
    }, ACTED_TIMEOUT_MS);
    this.disarmActed = () => clearTimeout(t);
  }

  private armActed(v: EngineView, epoch: number): void {
    if (v.kind !== 'step' || !this.host.acted) return;
    const s = v.step;
    if (s.kind !== 'do' || !s.target || !LATE.has(s.until.kind)) return;
    this.disarmActed = this.host.acted(s, () => this.acting(epoch));
  }

  private fail(error: string): void {
    const v = this.view.get();
    if (v.kind === 'step') this.view.set({ ...v, error, advancing: false });
    this.host.announce(error);
  }

  private async advance(done: boolean): Promise<void> {
    this.stopWatching();
    const v = this.view.get();
    if (!done) this.saidDone = false;
    if (done && v.kind === 'step' && !v.advancing) this.view.set({ ...v, advancing: true });
    if (this.index >= 0) this.trail.push(this.index);
    await this.enter(this.index + 1, done ? 'done' : 'next', ++this.epoch);
  }

  /** Show step `i` (running sandbox and checkpoint steps on the way), or finish past the end. */
  private async enter(i: number, how: 'started' | 'resumed' | 'done' | 'next' | 'back', epoch: number): Promise<void> {
    const def = this.def;
    if (!def) return;
    let at = i;
    for (let guard = 0; guard < 200; guard++) {
      const s: Step | undefined = def.steps[at];
      if (!s) return this.finish(def, true);
      if (s.kind === 'sandbox') {
        await this.setSandbox(s.on);
        if (epoch !== this.epoch) return;
        at++;
        continue;
      }
      if (s.kind === 'checkpoint') {
        let ok = false;
        try {
          ok = await s.test();
        } catch {
          ok = false;
        }
        if (epoch !== this.epoch) return;
        const jump = ok ? s.whenTrue : s.whenFalse;
        const to = jump ? def.steps.findIndex((x) => x.id === jump) : -1;
        at = to >= 0 ? to : at + 1;
        continue;
      }
      return this.show(def, at, s, how, epoch);
    }
  }

  private async show(def: TutorialDef, at: number, s: ShownStep, how: 'started' | 'resumed' | 'done' | 'next' | 'back', epoch: number): Promise<void> {
    this.index = at;
    const number = stepNumber(def, at);
    const total = interactiveCount(def);
    let error: string | null = null;
    if (s.setup) {
      try {
        await s.setup();
      } catch (e) {
        error = `This step couldn't get ready: ${message(e)}. Try again with Back, or Skip step.`;
      }
      if (epoch !== this.epoch) return;
    }
    this.view.set({ kind: 'step', def, index: at, step: s, number, total, error });
    this.host.save(def.id, { status: 'in_progress', step: at, updated_ms: Date.now() });
    const line = `Step ${number} of ${total}: ${s.instruction}.`;
    const saidDone = this.saidDone;
    this.saidDone = false;
    if (how === 'started') this.say(`Tutorial ${def.title} started. ${line}`);
    else if (how === 'resumed') this.say(`Tutorial ${def.title} resumed. ${line}`);
    else if (how === 'done' && !saidDone) this.say(`Done. ${line}`);
    else this.say(line);
    if (error) this.host.announce(error);
    if (s.kind === 'do') {
      this.disarm = this.host.watch(s.until, s.target, () => this.met(epoch));
      this.armActed(this.view.get(), epoch);
    }
    else if (s.kind === 'show-me') {
      if (s.until) this.disarm = this.host.watch(s.until, s.target, () => this.met(epoch));
      try {
        await s.run();
      } catch (e) {
        if (epoch === this.epoch) this.fail(`The demonstration didn't run: ${message(e)}. Skip step to go on.`);
        return;
      }
      if (epoch === this.epoch && !s.until) await this.advance(true);
    }
  }

  private met(epoch: number): void {
    if (epoch !== this.epoch) return;
    void this.advance(true);
  }

  private finish(def: TutorialDef, announce: boolean): void {
    this.stopWatching();
    this.epoch++;
    this.host.save(def.id, { status: 'done', step: Math.max(0, def.steps.length - 1), updated_ms: Date.now() });
    // The sandbox stays on behind the finished card, so the demo result is still there to look at;
    // Done (dismiss), Exit or starting another tutorial turns it off (T3, T2b D43).
    // Round 10 (X5): the message (what to do for real next) is said too, not only the heading.
    this.saidDone = false;
    if (announce) this.say(`Tutorial finished. ${def.finish?.message ?? FINISH_DEFAULT}`, true);
    this.index = -1;
    this.view.set({ kind: 'finished', def });
  }
}
