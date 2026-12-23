import { api, ApiError } from '../api';
import { signal } from '../lib/signal';
import type { ProgressDoc, ProgressEntry, TutorialStatus } from './types';

/**
 * Tutorial progress (design D11): one document in the store (`GET/PUT /api/tutorials/progress`,
 * the `tutorials` settings key). Changes show at once and are saved after a 300 ms pause, retried
 * once; when that fails too the coach mark and the hub say "Progress not saved" with Retry. The
 * tutorial itself never stops because a save failed.
 */
export const SAVE_DEBOUNCE_MS = 300;
const RETRY_MS = 1_000;
const NOT_SAVED = 'Progress not saved';

export interface ProgressState {
  doc: ProgressDoc;
  loaded: boolean;
  loading: boolean;
  loadError: string | null;
  saveError: string | null;
}

const empty = (): ProgressDoc => ({ v: 1, progress: {}, nudges: [] });
const initial = (): ProgressState => ({ doc: empty(), loaded: false, loading: false, loadError: null, saveError: null });

const state = signal<ProgressState>(initial());
let timer: ReturnType<typeof setTimeout> | null = null;
/** Bumped by every change, so an older save that lands late is not taken for the latest. */
let dirty = 0;

function schedule(): void {
  dirty++;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void save(true);
  }, SAVE_DEBOUNCE_MS);
}

async function save(retry: boolean): Promise<boolean> {
  const at = dirty;
  try {
    await api.tutorials.saveProgress(state.get().doc);
    if (at === dirty || state.get().saveError) state.update((s) => ({ ...s, saveError: null }));
    return true;
  } catch {
    if (retry) {
      await new Promise((r) => setTimeout(r, RETRY_MS));
      return save(false);
    }
    state.update((s) => ({ ...s, saveError: NOT_SAVED }));
    return false;
  }
}

function update(fn: (doc: ProgressDoc) => ProgressDoc): void {
  state.update((s) => ({ ...s, doc: fn(s.doc) }));
  schedule();
}

export const progressStore = {
  state,

  async load(): Promise<void> {
    state.update((s) => ({ ...s, loading: true }));
    try {
      const doc = await api.tutorials.progress();
      // Changes made while loading (a step saved before the first load answered) win.
      state.update((s) => ({
        ...s,
        doc: s.loaded ? s.doc : { v: 1, progress: { ...(doc.progress ?? {}), ...s.doc.progress }, nudges: [...new Set([...(doc.nudges ?? []), ...s.doc.nudges])] },
        loaded: true,
        loading: false,
        loadError: null,
      }));
    } catch (e) {
      state.update((s) => ({ ...s, loading: false, loadError: e instanceof ApiError || e instanceof Error ? e.message : String(e) }));
    }
  },

  entry(id: string): ProgressEntry | undefined {
    return state.get().doc.progress[id];
  },

  statusOf(id: string): TutorialStatus {
    const s = state.get();
    const e = s.doc.progress[id];
    if (e) return e.status;
    return s.loaded ? 'new' : 'unknown';
  },

  /** Save one tutorial's progress, or forget it (null: Start again from the hub). */
  set(id: string, entry: ProgressEntry | null): void {
    update((doc) => {
      const progress = { ...doc.progress };
      if (entry) progress[id] = { status: entry.status, step: entry.step, ...(entry.updated_ms ? { updated_ms: entry.updated_ms } : {}) };
      else delete progress[id];
      return { ...doc, progress };
    });
  },

  nudgeDismissed(area: string): boolean {
    return state.get().doc.nudges.includes(area);
  },

  /** Remembered at once (not debounced): a reload right after must not bring the nudge back. */
  dismissNudge(area: string): void {
    if (this.nudgeDismissed(area)) return;
    update((doc) => ({ ...doc, nudges: [...doc.nudges, area] }));
    void this.retry();
  },

  /** The page is going away: send a pending change now, in a request that outlives the page. */
  flushOnExit(): void {
    if (!timer) return;
    clearTimeout(timer);
    timer = null;
    void api.tutorials.saveProgress(state.get().doc, { keepalive: true }).catch(() => undefined);
  },

  /** Save the current document now (Retry after "Progress not saved"). */
  async retry(): Promise<void> {
    if (timer) clearTimeout(timer);
    timer = null;
    await save(true);
  },

  /** Tests and delete-everything: back to the unloaded state, nothing pending. */
  reset(): void {
    if (timer) clearTimeout(timer);
    timer = null;
    dirty = 0;
    state.set(initial());
  },
};
