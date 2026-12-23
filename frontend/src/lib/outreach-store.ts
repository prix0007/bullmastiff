import { ApiError, isAbort, NETWORK_MESSAGE, type Application } from '../api';
import { signal } from './signal';
import { setBadge } from './badges';
import { HUD_EVENTS } from './events';
import { outreachApi, type OutreachOverview } from './outreach-api';
import { onSandboxChange } from './sandbox-events';

export interface OutreachState {
  /** The last good GET /api/outreach (kept when a later refresh fails). */
  data: OutreachOverview | null;
  apps: Application[];
  error: ApiError | null;
  loading: boolean;
}

const EMPTY: OutreachState = { data: null, apps: [], error: null, loading: false };
const POLL_MS = 30_000;

/**
 * One store for the outreach overview, shared by Outreach, Inbox and the Gmail settings (wherever
 * they are mounted), so connecting Gmail in one place updates every view. It also publishes the
 * sidebar badges. Refreshes are de-duplicated; a background poll (30 s, as the old HUD) runs while
 * any view is subscribed and the page is visible.
 */
class OutreachStore {
  readonly state = signal<OutreachState>(EMPTY);
  private inflight: Promise<void> | null = null;
  private poll: ReturnType<typeof setInterval> | null = null;
  private users = 0;
  /** Bumped when a tutorial sandbox turns on or off: an answer from before is dropped. */
  private gen = 0;

  constructor() {
    // A tutorial's demo sandbox (design D28): show only demo data while it is on, and the real data
    // again as soon as it turns off. What was on screen is dropped first, so the two never mix.
    if (typeof window !== 'undefined') {
      onSandboxChange(() => {
        this.gen++;
        this.inflight = null;
        this.state.set({ ...EMPTY, loading: true });
        void this.refresh();
      });
    }
  }

  refresh(): Promise<void> {
    if (this.inflight) return this.inflight;
    const gen = this.gen;
    this.state.update((s) => ({ ...s, loading: true }));
    let run: Promise<void> | null = null;
    run = (async () => {
      try {
        const [data, apps] = await Promise.all([outreachApi.overview(), outreachApi.applications()]);
        if (gen !== this.gen) return;
        // In a tutorial the overview carries its demo applications: the real ones are never shown.
        this.state.set({ data, apps: data.demo_apps ?? apps, error: null, loading: false });
        setBadge('outreach', data.due_follow_ups.length);
        setBadge('inbox', data.unseen_replies);
      } catch (e) {
        if (gen !== this.gen) return;
        // A demo answer cancelled when the tutorial ended is not a failure (r12 a8-1).
        if (isAbort(e)) {
          this.state.update((s) => ({ ...s, loading: false }));
          return;
        }
        const error = e instanceof ApiError ? e : new ApiError({ status: 0, kind: 'network', message: NETWORK_MESSAGE });
        this.state.update((s) => ({ ...s, error, loading: false }));
      } finally {
        if (this.inflight === run) this.inflight = null;
      }
    })();
    this.inflight = run;
    return run;
  }

  /** Replace the overview's mail settings after a connect/disconnect/settings change. */
  patchSettings(settings: OutreachOverview['settings']): void {
    this.state.update((s) => (s.data ? { ...s, data: { ...s.data, settings } } : s));
  }

  /** A send or an inbox check can move a mission's status: tell the stages that show applications. */
  applicationsChanged(): void {
    window.dispatchEvent(new CustomEvent(HUD_EVENTS.appsChanged));
  }

  /** Views call this on connect; the poll runs while at least one is connected. */
  subscribe(): () => void {
    this.users++;
    if (!this.poll && typeof document !== 'undefined') {
      this.poll = setInterval(() => {
        if (document.visibilityState === 'visible') void this.refresh();
      }, POLL_MS);
    }
    return () => {
      this.users = Math.max(0, this.users - 1);
      if (!this.users && this.poll) {
        clearInterval(this.poll);
        this.poll = null;
      }
    };
  }

  /** Tests only. */
  reset(): void {
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
    this.users = 0;
    this.inflight = null;
    this.gen++;
    this.state.set(EMPTY);
  }
}

export const outreachStore = new OutreachStore();
