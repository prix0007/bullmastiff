import { signal } from './signal';
import { onSandboxChange } from './sandbox-events';

export type ToastVariant = 'info' | 'ok' | 'error';

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface ToastOptions {
  message: string;
  variant?: ToastVariant;
  /** A toast with the same key replaces the earlier one (e.g. progress of one search). */
  key?: string;
  action?: ToastAction;
  timeoutMs?: number;
}

export interface Toast extends Required<Pick<ToastOptions, 'message' | 'variant'>> {
  id: string;
  key: string | null;
  action: ToastAction | null;
  /** Shown while a tutorial's sandbox was on: it speaks of demo items and goes with them (round 10, X4). */
  demo: boolean;
}

/**
 * Every toast times out (audit R1): errors too, and toasts with an action get 20 s. A plain success
 * ("Sent") leaves after 4 s, so it does not cover the content it just added (audit round 5, T12).
 */
export const TOAST_TIMEOUTS = { info: 6_000, ok: 4_000, error: 12_000, action: 20_000 } as const;

let seq = 0;
const timers = new Map<string, ReturnType<typeof setTimeout>>();
let demoOn = false;

class ToastStore {
  readonly items = signal<readonly Toast[]>([]);

  list(): readonly Toast[] {
    return this.items.get();
  }

  show(opts: ToastOptions): string {
    const variant = opts.variant ?? 'info';
    const key = opts.key ?? null;
    if (key) this.dismiss(key);
    const id = `t${++seq}`;
    const toast: Toast = { id, key, message: opts.message, variant, action: opts.action ?? null, demo: demoOn };
    this.items.update((xs) => [...xs, toast]);
    const ms = opts.timeoutMs ?? (opts.action ? TOAST_TIMEOUTS.action : TOAST_TIMEOUTS[variant]);
    timers.set(id, setTimeout(() => this.dismiss(id), ms));
    return id;
  }

  /** Dismiss by id or key. */
  dismiss(idOrKey: string): void {
    const gone = this.list().filter((t) => t.id === idOrKey || t.key === idOrKey);
    if (!gone.length) return;
    for (const t of gone) {
      const timer = timers.get(t.id);
      if (timer) clearTimeout(timer);
      timers.delete(t.id);
    }
    this.items.update((xs) => xs.filter((t) => !gone.includes(t)));
  }

  /**
   * Run `fn` once no toast with `key` and an action is shown: at once, or when it is dismissed or
   * times out. A toast replaced by another with the same key and an action (a failed Undo offering
   * Retry) keeps it waiting. After the wizard's Finish the Welcome tour (a modal) waits for the
   * "Saved to your profile" toast, so its Undo stays reachable by mouse and keyboard.
   */
  afterActionToast(key: string, fn: () => void): void {
    const shown = () => this.list().some((t) => t.key === key && t.action);
    if (!shown()) return fn();
    let done = false;
    const off = this.items.subscribe(() => {
      // show() dismisses the old toast before it adds the new one: look once both have happened.
      queueMicrotask(() => {
        if (done || shown()) return;
        done = true;
        off();
        fn();
      });
    });
  }

  clear(): void {
    for (const t of timers.values()) clearTimeout(t);
    timers.clear();
    this.items.set([]);
  }
}

export const toasts = new ToastStore();

// Round 10 (X4): a toast made during a tutorial names demo jobs and builds ("Building Demo Co…",
// "Queued 1 build" with Open Resumes); when the sandbox turns off the demo is gone, so they go too.
onSandboxChange((on) => {
  demoOn = on;
  if (!on) for (const t of toasts.list()) if (t.demo) toasts.dismiss(t.id);
});
