import { ApiError } from '../../api';

/**
 * Rebuild all stale (add-resume-rebuild): rebuilds the stale resumes one at a time through the
 * build queue. Only one of its own builds is in flight at once, so it never pushes the queue past
 * its limit; a resume that is building already, or a full queue (409, 429), is tried again after a
 * short wait. Cancel stops queuing; the build in progress finishes (builds cannot be stopped).
 */

export interface RebuildAllState {
  running: boolean;
  total: number;
  /** 1-based index of the resume building now (0 before the first). */
  current: number;
  done: number;
  failed: Array<{ id: string; error: string }>;
  cancelled: boolean;
  /** Cancel was pressed; the build in progress is finishing. */
  cancelling: boolean;
}

export interface RebuildAllDeps {
  rebuild: (id: string) => Promise<{ run_id: string }>;
  /** Wait for a run to finish: its final status and error. */
  wait: (runId: string) => Promise<{ status: string; error?: string | null }>;
  /** Called on every change (the stage re-renders). */
  onChange?: (s: RebuildAllState) => void;
  /** Wait before trying a busy resume again (ms). */
  retryMs?: number;
  /** How many times a busy resume is tried before it counts as failed. */
  maxTries?: number;
}

const idle = (): RebuildAllState => ({ running: false, total: 0, current: 0, done: 0, failed: [], cancelled: false, cancelling: false });

const busy = (e: unknown) => e instanceof ApiError && (e.status === 409 || e.status === 429);

/** The progress line: "Rebuilding 2 of 5", then what happened. */
export function rebuildAllText(s: RebuildAllState): string {
  if (s.running) return s.cancelling ? 'Cancelling after this build…' : `Rebuilding ${Math.max(1, s.current)} of ${s.total}`;
  if (!s.total) return '';
  if (s.cancelled) return `Stopped: rebuilt ${s.done} of ${s.total}`;
  return `Rebuilt ${s.done} of ${s.total}${s.failed.length ? ` · ${s.failed.length} failed` : ''}`;
}

export class RebuildAll {
  state: RebuildAllState = idle();
  private stop = false;

  constructor(private readonly deps: RebuildAllDeps) {}

  private set(patch: Partial<RebuildAllState>): void {
    this.state = { ...this.state, ...patch };
    this.deps.onChange?.(this.state);
  }

  cancel(): void {
    if (!this.state.running) return;
    this.stop = true;
    this.set({ cancelling: true });
  }

  /** Rebuild `ids` one after another; resolves with the final state. */
  async start(ids: readonly string[]): Promise<RebuildAllState> {
    if (this.state.running) return this.state;
    this.stop = false;
    this.state = { ...idle(), running: true, total: ids.length };
    this.deps.onChange?.(this.state);
    const retryMs = this.deps.retryMs ?? 1500;
    const maxTries = this.deps.maxTries ?? 40;
    for (let i = 0; i < ids.length; i++) {
      if (this.stop) break;
      const id = ids[i]!;
      this.set({ current: i + 1 });
      let run: { run_id: string } | null = null;
      let error = '';
      for (let t = 0; t < maxTries && !this.stop; t++) {
        try {
          run = await this.deps.rebuild(id);
          break;
        } catch (e) {
          if (busy(e) && t < maxTries - 1) {
            await new Promise((r) => setTimeout(r, retryMs));
            continue;
          }
          error = e instanceof Error ? e.message : String(e);
          break;
        }
      }
      if (!run) {
        if (!this.stop || error) this.set({ failed: [...this.state.failed, { id, error: error || 'this resume stayed busy; try it on its own' }] });
        continue;
      }
      const r = await this.deps.wait(run.run_id).catch((e: unknown) => ({ status: 'failed', error: e instanceof Error ? e.message : String(e) }));
      if (r.status === 'gone') break; // the stage went away: stop quietly
      if (r.status === 'done') this.set({ done: this.state.done + 1 });
      else this.set({ failed: [...this.state.failed, { id, error: r.error || 'the build failed' }] });
    }
    this.set({ running: false, cancelling: false, cancelled: this.stop });
    return this.state;
  }
}
