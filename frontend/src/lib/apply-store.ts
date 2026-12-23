import { api, isAbort, ApiError, type ApplyEvent, type ApplySnapshot } from '../api';
import { signal } from './signal';
import { inSandbox, onSandboxChange } from './sandbox-events';
import { HUD_EVENTS } from './events';

/**
 * The auto-apply session this tab follows (add-auto-apply, design D23, D27). One session at a time
 * (D5), shared by the Resumes stage's card, its Apply menus and the Activity dock.
 *
 * - `init()` recovers a session after a reload (`GET /api/apply/current`), once.
 * - `track(snap)` follows a session: the event stream (`EventSource`), refetching the snapshot on the
 *   events that change what the card shows (review, handoff, site_errors, done, snapshot) and patching
 *   the step on state and progress events. After two stream errors in a row it polls the snapshot
 *   every second instead.
 * - In a tutorial's sandbox it never opens an `EventSource`: it polls the mocked snapshot. The real
 *   session is kept aside and comes back when the sandbox turns off.
 */
export const POLL_MS = 1000;

export const applySession = signal<ApplySnapshot | null>(null);

export const TERMINAL_STATES: ReadonlySet<string> = new Set(['submitted', 'failed', 'cancelled']);
const REFETCH = new Set<ApplyEvent['type']>(['review', 'handoff', 'site_errors', 'done', 'snapshot']);

/** Whether the session still needs following: running, or waiting for "Mark as Applied" (D20). */
export function isLive(s: ApplySnapshot | null | undefined): boolean {
  return !!s && (!TERMINAL_STATES.has(s.state) || !!s.result?.needs_mark_applied);
}

let es: EventSource | null = null;
let poll: ReturnType<typeof setTimeout> | null = null;
let errors = 0;
let lastSeq = 0;
let inflight: Promise<ApplySnapshot | null> | null = null;
let refetchWanted = false;
let initDone: Promise<void> | null = null;
/** The real session while a tutorial's sandbox is on. */
let realAside: { snap: ApplySnapshot | null } | null = null;
/** Bumped when a tutorial's sandbox turns on or off: an answer from the other side is not used. */
let gen = 0;
const finishedFns = new Set<(s: ApplySnapshot) => void>();
const openRequest = signal(0);

function stopFollowing(): void {
  if (es) {
    es.close();
    es = null;
  }
  if (poll) clearTimeout(poll);
  poll = null;
  errors = 0;
}

function finished(s: ApplySnapshot): void {
  stopFollowing();
  for (const fn of [...finishedFns]) fn(s);
}

/** A newer snapshot of the session we follow (a stale or foreign one is ignored). */
function accept(next: ApplySnapshot): void {
  const cur = applySession.get();
  if (cur && cur.session_id !== next.session_id) return;
  // An answer that started before a newer one landed (a slow refetch after the submit's 202).
  if (cur && (next.event_seq ?? 0) < (cur.event_seq ?? 0)) return;
  const wasLive = isLive(cur);
  lastSeq = Math.max(lastSeq, next.event_seq ?? 0);
  applySession.set(next);
  if (wasLive && !isLive(next)) finished(next);
  // The end (even one that waits for "Mark as Applied"): nothing more will happen on the stream.
  else if (TERMINAL_STATES.has(next.state)) stopFollowing();
}

function schedulePoll(): void {
  if (poll) clearTimeout(poll);
  poll = setTimeout(() => {
    poll = null;
    const cur = applySession.get();
    if (!cur || !isLive(cur)) return;
    void refresh().finally(() => {
      if (isLive(applySession.get()) && !es) schedulePoll();
    });
  }, POLL_MS);
}

function onEvent(raw: MessageEvent): void {
  errors = 0;
  let e: ApplyEvent;
  try {
    e = JSON.parse(String(raw.data)) as ApplyEvent;
  } catch {
    return;
  }
  const cur = applySession.get();
  if (!cur || e.session_id !== cur.session_id || e.seq <= lastSeq) return;
  const gap = e.seq > lastSeq + 1;
  lastSeq = e.seq;
  // The review rev travels only with the fields it describes: an event that moves it, a dropped
  // event (a gap), or a type that changes what the card shows all fetch the whole snapshot.
  if (REFETCH.has(e.type) || gap || e.review_rev !== cur.review_rev || TERMINAL_STATES.has(e.state)) {
    void refresh();
    return;
  }
  // state and progress: no values travel in events; patch the step they carry.
  applySession.set({ ...cur, state: e.state, step: e.step, progress: e.progress });
}

function connect(s: ApplySnapshot): void {
  stopFollowing();
  if (!isLive(s) || TERMINAL_STATES.has(s.state)) return;
  if (inSandbox() || typeof EventSource === 'undefined') {
    schedulePoll();
    return;
  }
  const source = new EventSource(api.apply.eventsUrl(s.session_id));
  es = source;
  source.addEventListener('apply', (e) => onEvent(e as MessageEvent));
  source.addEventListener('error', () => {
    if (es !== source) return;
    errors += 1;
    if (errors >= 2) {
      source.close();
      es = null;
      errors = 0;
      schedulePoll();
    }
  });
}

/** Fetch the followed session's snapshot (one request at a time; a second call waits for it). */
function refresh(): Promise<ApplySnapshot | null> {
  const cur = applySession.get();
  if (!cur) return Promise.resolve(null);
  if (inflight) {
    refetchWanted = true;
    return inflight;
  }
  const sid = cur.session_id;
  const mine = gen;
  inflight = (async () => {
    try {
      const next = await api.apply.session(sid);
      if (mine !== gen) return applySession.get();
      accept(next);
      return next;
    } catch (e) {
      if (isAbort(e)) return applySession.get();
      // The session ended long ago (D26: readable for 10 minutes): stop following it.
      if (e instanceof ApiError && e.code === 'no_session') stopFollowing();
      return applySession.get();
    } finally {
      inflight = null;
      if (refetchWanted) {
        refetchWanted = false;
        void refresh();
      }
    }
  })();
  return inflight;
}

onSandboxChange((on) => {
  gen++;
  if (on) {
    if (!realAside) realAside = { snap: applySession.get() };
    stopFollowing();
    lastSeq = 0;
    applySession.set(null);
  } else {
    stopFollowing();
    const back = realAside?.snap ?? null;
    realAside = null;
    lastSeq = back?.event_seq ?? 0;
    applySession.set(back);
    if (back) {
      connect(back);
      // It may have moved on meanwhile (an ended one is not followed by the stream).
      void refresh();
    }
  }
});

// Delete everything cancelled the session on the server and removed its records (D22).
if (typeof window !== 'undefined')
  window.addEventListener(HUD_EVENTS.dataDeleted, () => {
    stopFollowing();
    lastSeq = 0;
    applySession.set(null);
  });

export const applyStore = {
  session: applySession,
  /** Bumped to ask the Resumes stage to open the card (the Activity row). */
  openRequest,

  /** Recover the session after a reload, once per page (D26 #4). */
  init(): Promise<void> {
    if (initDone) return initDone;
    initDone = (async () => {
      try {
        const mine = gen;
        const { session } = await api.apply.current();
        if (mine !== gen || inSandbox()) {
          // Asked before a tutorial's sandbox turned on: it is the real session, kept aside.
          if (session && realAside && !realAside.snap) realAside.snap = session;
          return;
        }
        if (session && !applySession.get()) applyStore.track(session);
      } catch {
        // Nothing to recover, or the server is away: the stage's own loads show that.
        initDone = null;
      }
    })();
    return initDone;
  },

  /** Follow `snap` from now on (a start, a reopen, an answer from the card's own requests). */
  track(snap: ApplySnapshot): void {
    const cur = applySession.get();
    const same = cur?.session_id === snap.session_id;
    if (!same) lastSeq = 0;
    if (same) accept(snap);
    else {
      lastSeq = snap.event_seq ?? 0;
      applySession.set(snap);
    }
    if (!same || (!es && !poll)) connect(snap);
    if (!isLive(snap)) stopFollowing();
  },

  /** Apply a snapshot a request answered with (overrides, submit, cancel, mark-applied). */
  apply(snap: ApplySnapshot): void {
    accept(snap);
  },

  refresh,

  /** An event newer than the shown snapshot arrived and its refetch hasn't landed yet. */
  stale(): boolean {
    return !!inflight;
  },

  /** Wait for a refetch in flight, if any. */
  async settled(): Promise<void> {
    while (inflight) await inflight;
  },

  /** Run `fn` when a followed session ends (the stage reloads the missions doc, D1). */
  onFinished(fn: (s: ApplySnapshot) => void): () => void {
    finishedFns.add(fn);
    return () => finishedFns.delete(fn);
  },

  requestOpen(): void {
    openRequest.set(openRequest.get() + 1);
  },

  /** Stop following and forget the session (Delete everything; the card's Done on a finished one). */
  clear(): void {
    stopFollowing();
    lastSeq = 0;
    applySession.set(null);
  },

  /** Tests only. */
  reset(): void {
    stopFollowing();
    lastSeq = 0;
    inflight = null;
    refetchWanted = false;
    initDone = null;
    realAside = null;
    gen++;
    applySession.set(null);
  },
};
