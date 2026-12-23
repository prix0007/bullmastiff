import { inSandbox, onSandboxChange } from './sandbox-events';

/**
 * Screen-reader announcements through the one light-DOM live region (#sr-status, in index.html).
 * New text is set at once; the same text again is cleared first so it is read again.
 *
 * Round 11 (Y3, Y8), who speaks:
 * - `app` (the default): a stage's outcome. While a tutorial's sandbox is on it is a demo outcome,
 *   so it is said as "Demo: …" (it never reads as a real one under the "nothing is saved" banner).
 * - `chrome`: the shell itself (a stage's name, the hub, the tour, Learn this): said as it is.
 * - `tutorial`: the coach's own lines ("Step 2 of 5: …", "Tutorial finished. …"). Said as they are,
 *   and kept for HOLD_MS: a message from anyone else in that time waits until the line has been
 *   read (a polite region drops text that is replaced before it is read).
 * - `final` (with `tutorial`): the finished line. A message from the same moment (within HOLD_MS)
 *   is dropped, not said after it; until the next tutorial line or the sandbox turns off, a demo
 *   outcome (`app` while the sandbox is on) is not said at all. The finished card is the last word
 *   on the tutorial, and its message says what to do for real next.
 * - `optional` (round 12, merge step for G1, a3-5): a hint that is also shown on screen (the area
 *   nudge's tip). It is not said while the finished line is still the last thing said, even after
 *   the sandbox turns off, so "Tutorial finished…" stays the last live text.
 */
export interface AnnounceOptions {
  from?: 'app' | 'chrome' | 'tutorial';
  final?: boolean;
  optional?: boolean;
}

const REPEAT_DELAY_MS = 60;
export const HOLD_MS = 1500;
let pending: ReturnType<typeof setTimeout> | null = null;
let heldUntil = 0;
let finalSaid = false;
/** The finished line is the last thing said (any other message clears it; the sandbox does not). */
let finalLast = false;
// The demo is gone when the sandbox turns off: a later outcome is real and is said again.
if (typeof window !== 'undefined') onSandboxChange((on) => {
  if (!on) finalSaid = false;
});
let waiting: { message: string; demo: boolean; timer: ReturnType<typeof setTimeout> } | null = null;

function write(message: string): void {
  const region = document.getElementById('sr-status');
  if (!region) return;
  if (pending) {
    clearTimeout(pending);
    pending = null;
  }
  if (region.textContent === message) {
    region.textContent = '';
    pending = setTimeout(() => {
      region.textContent = message;
      pending = null;
    }, REPEAT_DELAY_MS);
    return;
  }
  region.textContent = message;
}

const NOOP = (): void => undefined;

/**
 * Say `message`. Returns a cancel: until the message has been said (it may wait behind a coach
 * line), calling it drops the message, so a sender whose news went stale (the palette's "6 results"
 * after it closed; round 12, a1-5) is never read over the next step.
 */
export function announce(message: string, opts: AnnounceOptions = {}): () => void {
  const from = opts.from ?? 'app';
  const demo = from === 'app' && inSandbox();
  const text = demo ? `Demo: ${message}` : message;
  if (from === 'tutorial') {
    finalSaid = !!opts.final;
    finalLast = finalSaid;
    // The coach's next line replaces at once; a message that was waiting for the last one comes after it.
    write(text);
    heldUntil = Date.now() + HOLD_MS;
    if (waiting && finalSaid) {
      clearTimeout(waiting.timer);
      waiting = null;
    }
    if (waiting) {
      clearTimeout(waiting.timer);
      waiting.timer = setTimeout(flush, HOLD_MS);
    }
    return NOOP;
  }
  if (demo && finalSaid) return NOOP;
  if (opts.optional && finalLast) return NOOP;
  const left = heldUntil - Date.now();
  // The finished line is the last word on the tutorial: what its last action set off in the same
  // moment is dropped, not said after it (the finished card already describes the outcome).
  if (finalSaid && left > 0) return NOOP;
  if (left <= 0) {
    finalLast = false;
    write(text);
    return NOOP;
  }
  // Only the latest waits: a polite region would read only the last of several anyway.
  if (waiting) clearTimeout(waiting.timer);
  const mine = { message: text, demo, timer: setTimeout(flush, left) };
  waiting = mine;
  return () => {
    if (waiting !== mine) return;
    clearTimeout(mine.timer);
    waiting = null;
  };
}

/** Test-only: forget the hold and any waiting message. */
export function resetAnnouncements(): void {
  heldUntil = 0;
  finalSaid = false;
  finalLast = false;
  if (waiting) clearTimeout(waiting.timer);
  waiting = null;
}

function flush(): void {
  const w = waiting;
  waiting = null;
  if (!w) return;
  finalLast = false;
  write(w.message);
}
