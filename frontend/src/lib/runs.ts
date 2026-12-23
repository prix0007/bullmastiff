import { api, type Run, type RunRequest } from '../api';
import { announce } from './announce';
import { inSandbox } from './sandbox-events';
import { emit, HUD_EVENTS } from './events';
import { signal } from './signal';
import { toasts } from './toast';

const POLL_MS = 600;
/** After a failed poll, retry on this backoff (2 s doubling to 30 s) until the server answers. */
const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 30_000;

export const isActiveRun = (r: Pick<Run, 'status'>): boolean => r.status === 'queued' || r.status === 'running';

/**
 * Called once per batch of runs that went queued/running -> done/failed while this tab watched.
 * Return true when the stage showed the outcome itself (an inline error, its own toast and
 * announcement); the store then stays silent. Otherwise the store announces it and shows a toast.
 */
export type FinishedHandler = (finished: Run[], runs: Run[]) => boolean | void;

/**
 * Build runs, polled by one loop for the whole tab (design.md D4; one store since the p4 T3 merge,
 * D14): every 600 ms while a run is queued or running, then it stops until something starts another.
 *
 * - `runs`: the server's run list. `session`: runs started or seen running in this tab, kept listed
 *   in Activity after they end, so a failure stays visible. `follow`: the run whose log is shown.
 * - `enqueue` starts a build; `track` watches one started elsewhere (batch, rebuild after an edit).
 * - A failed poll marks the store offline and schedules its own retry with backoff, so the topbar
 *   comes back online and a build that ended meanwhile still gets its outcome and `hud-run-finished`.
 */
class RunsStore {
  readonly runs = signal<readonly Run[]>([]);
  readonly session = signal<ReadonlySet<string>>(new Set());
  readonly follow = signal<string | null>(null);
  /** False after a poll could not reach the server. */
  readonly online = signal(true);

  private polling: Promise<void> | null = null;
  private again = false;
  private wake: (() => void) | null = null;
  private readonly seen = new Map<string, string>();
  private readonly handlers = new Set<FinishedHandler>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryMs = RETRY_FIRST_MS;

  onFinished(fn: FinishedHandler): () => void {
    this.handlers.add(fn);
    return () => this.handlers.delete(fn);
  }

  /** Start a build; it is followed (its log shown) unless `quiet`. */
  async enqueue(body: RunRequest, opts: { quiet?: boolean; signal?: AbortSignal } = {}): Promise<string> {
    const o = opts.signal ? { signal: opts.signal } : undefined;
    const { run_id } = await api.runs.start(body, o);
    this.track(run_id, !opts.quiet);
    return run_id;
  }

  /** Watch a run started elsewhere; `follow` shows its log (always, or only when nothing is followed). */
  track(runId: string, follow: boolean | 'if-none' = true): void {
    this.remember(runId);
    this.seen.set(runId, 'queued');
    if (follow === true || (follow === 'if-none' && !this.follow.get())) this.follow.set(runId);
    void this.poll();
  }

  /** A build was queued from this tab (`hud-run-started`): list it, follow it if nothing is followed. */
  started(runId: string): void {
    this.track(runId, 'if-none');
  }

  get(id: string | null): Run | undefined {
    return id ? this.runs.get().find((r) => r.id === id) : undefined;
  }

  private remember(id: string): void {
    if (this.session.get().has(id)) return;
    this.session.set(new Set([...this.session.get(), id]));
  }

  /** Poll until nothing is active. Safe to call often: one loop at a time. */
  poll(): Promise<void> {
    if (this.polling) {
      this.again = true;
      this.wake?.();
      return this.polling;
    }
    this.polling = this.loop().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  private async loop(): Promise<void> {
    for (;;) {
      let runs: Run[];
      try {
        runs = await api.runs.list();
        this.online.set(true);
        this.retryMs = RETRY_FIRST_MS;
      } catch {
        this.online.set(false);
        this.again = false;
        this.scheduleRetry();
        return;
      }
      this.runs.set(runs);
      const finished: Run[] = [];
      for (const r of runs) {
        const prev = this.seen.get(r.id);
        if (isActiveRun(r)) this.remember(r.id);
        if (prev && prev !== r.status && !isActiveRun(r)) finished.push(r);
        this.seen.set(r.id, r.status);
      }
      if (finished.length) this.finished(finished, runs);
      if (!runs.some(isActiveRun) && !this.again) return;
      this.again = false;
      await new Promise<void>((res) => {
        const t = setTimeout(res, POLL_MS);
        this.wake = () => {
          clearTimeout(t);
          res();
        };
      });
      this.wake = null;
    }
  }

  private scheduleRetry(): void {
    if (this.retryTimer) return;
    const wait = this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.poll();
    }, wait);
  }

  /** Runs ended: stages hear it first; if none showed the outcome, the store says so in a toast. */
  private finished(done: Run[], runs: Run[]): void {
    let handledByStage = false;
    for (const fn of [...this.handlers]) if (fn(done, runs) === true) handledByStage = true;
    for (const r of done) {
      const handled = !emit(HUD_EVENTS.runFinished, { run: r }, true) || handledByStage;
      if (handled) continue;
      if (r.status === 'done') {
        // Round 11 (Y3): a demo build is not announced; the tutorial's own card says what happened.
        if (!inSandbox()) announce(`Build complete: ${r.job}`);
        toasts.show({ message: `Build complete: ${r.job}`, variant: 'ok', key: `run-${r.id}` });
      } else {
        announce(`Build failed: ${r.job}`);
        toasts.show({
          message: `${r.job}: ${r.error || 'the build failed'}`,
          variant: 'error',
          key: `run-${r.id}`,
          action: { label: 'Show log', run: () => emit(HUD_EVENTS.activityOpen, { runId: r.id }) },
        });
      }
    }
    emit(HUD_EVENTS.refresh);
  }
}

export const runs = new RunsStore();
