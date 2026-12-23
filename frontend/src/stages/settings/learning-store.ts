import { api, isAbort } from '../../api';
import { announce } from '../../lib/announce';
import { signal } from '../../lib/signal';
import type { LearningStatus } from './learning-model';
import { onSandboxChange } from '../../lib/sandbox-events';
import { tutorialSignal } from '../../tutorials/signals';

export interface LearningError {
  message: string;
  retry: () => void;
}

const TICK_MS = 500;

/**
 * Learning from feedback (Phase 3 T2), as one store: the panel shows in Settings → Learning and
 * under Preferences, and a retrain keeps running (with its elapsed time) while you switch tabs.
 * `focus` asks the visible panel to move focus after an action (Retry after a failure, the Retrain
 * button after Cancel).
 */
class LearningStore {
  readonly status = signal<LearningStatus | null>(null);
  readonly loadError = signal('');
  /** The first status request is running (the panel shows a spinner and disables its controls). */
  readonly loading = signal(false);
  readonly error = signal<LearningError | null>(null);
  readonly note = signal('');
  readonly live = signal('');
  readonly retraining = signal(false);
  readonly elapsedMs = signal(0);
  /** The switch value being saved (shown while the request runs), else null. */
  readonly saving = signal<boolean | null>(null);
  readonly focus = signal<'retry' | 'retrain' | null>(null);

  /** Ask the visible panel to move focus; a request no panel takes at once is dropped (no later focus theft). */
  private requestFocus(target: 'retry' | 'retrain'): void {
    this.focus.set(target);
    setTimeout(() => {
      if (this.focus.get() === target) this.focus.set(null);
    }, 250);
  }

  private ctrl: AbortController | null = null;
  private inFlight = false;
  /** Bumped when a tutorial sandbox turns on or off: a status answered from before is dropped. */
  private gen = 0;

  constructor() {
    // A tutorial's sandbox (design D28): stop waiting for any retrain, forget its notes, and show
    // the demo status (on) or the real one again (off), if a panel has loaded it.
    if (typeof window !== 'undefined') {
      onSandboxChange(() => {
        this.gen++;
        this.ctrl?.abort();
        this.ctrl = null;
        this.retraining.set(false);
        this.error.set(null);
        this.note.set('');
        // A load still on its way belongs to the other side: it is dropped, so load again (T3).
        const wasLoading = this.inFlight;
        this.inFlight = false;
        this.loading.set(false);
        if (this.status.get() !== null || this.loadError.get() || wasLoading) {
          this.status.set(null);
          void this.load();
        }
      });
    }
  }

  private say(text: string): void {
    this.live.set('');
    setTimeout(() => this.live.set(text), 30);
    announce(text);
  }

  async load(): Promise<void> {
    if (this.inFlight) return;
    const gen = this.gen;
    this.inFlight = true;
    this.loading.set(true);
    try {
      const st = (await api.learning.status()) as LearningStatus;
      if (gen !== this.gen) return;
      this.status.set(st);
      this.loadError.set('');
    } catch (e) {
      if (gen !== this.gen) return;
      this.loadError.set(e instanceof Error ? e.message : String(e));
    } finally {
      if (gen === this.gen) {
        this.inFlight = false;
        this.loading.set(false);
      }
    }
  }

  async setUseLearned(want: boolean): Promise<void> {
    if (this.saving.get() !== null) return;
    this.saving.set(want);
    this.error.set(null);
    try {
      const st = (await api.learning.settings({ use_learned: want })) as LearningStatus;
      this.status.set(st);
      this.say(
        want
          ? st.in_use === 'learned'
            ? 'Learned ranking on: it ranks your next searches.'
            : 'Learned ranking on: it will rank your searches once a retrain passes the check.'
          : 'Learned ranking off: Your weights will rank your next searches.',
      );
      tutorialSignal('settings:learning-switched');
    } catch (e) {
      this.error.set({ message: `Couldn't ${want ? 'turn on' : 'turn off'} learned ranking: ${e instanceof Error ? e.message : String(e)}`, retry: () => void this.setUseLearned(want) });
      this.requestFocus('retry');
    } finally {
      this.saving.set(null);
    }
  }

  async retrain(): Promise<void> {
    if (this.ctrl) return;
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    const t0 = Date.now();
    this.elapsedMs.set(0);
    this.retraining.set(true);
    this.error.set(null);
    this.note.set('');
    announce('Retraining from your feedback…');
    const timer = setInterval(() => this.elapsedMs.set(Date.now() - t0), TICK_MS);
    try {
      const st = (await api.learning.retrain({ signal: ctrl.signal })) as LearningStatus;
      if (ctrl.signal.aborted) return;
      this.status.set(st);
      this.say(st.decision?.reason ?? 'Retrained.');
      tutorialSignal('settings:retrained');
    } catch (e) {
      if (ctrl.signal.aborted || isAbort(e)) return;
      this.error.set({ message: `Retrain failed: ${e instanceof Error ? e.message : String(e)}. Your current ranking stays.`, retry: () => void this.retrain() });
      this.requestFocus('retry');
    } finally {
      clearInterval(timer);
      if (this.ctrl === ctrl) this.ctrl = null;
      this.retraining.set(false);
    }
  }

  /** Stop waiting. The ranking in use does not change; the server may still finish the retrain. */
  cancel(): void {
    if (!this.ctrl) return;
    this.ctrl.abort();
    this.ctrl = null;
    this.retraining.set(false);
    this.note.set('Retrain cancelled. The ranking in use did not change; the server may still finish it, and the panel shows the result next time it opens.');
    announce('Retrain cancelled');
    this.requestFocus('retrain');
    tutorialSignal('settings:retrain-cancelled');
  }
}

export const learning = new LearningStore();
