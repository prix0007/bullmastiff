import { HUD_EVENTS } from './events';

/**
 * Run `fn(on)` whenever a tutorial's demo sandbox turns on or off (`hud-tutorial-sandbox`, design
 * D28). Stages and stores use it to drop demo items and reload their real data. Returns the disposer.
 */
export function onSandboxChange(fn: (on: boolean) => void): () => void {
  const handler = (e: Event) => fn((e as CustomEvent<{ on: boolean }>).detail?.on === true);
  window.addEventListener(HUD_EVENTS.sandbox, handler);
  return () => window.removeEventListener(HUD_EVENTS.sandbox, handler);
}

let on = false;
if (typeof window !== 'undefined') onSandboxChange((v) => (on = v));

/** Whether a tutorial's demo sandbox is on (round 11, Y3: a demo outcome is not announced as real). */
export function inSandbox(): boolean {
  return on;
}

/**
 * Round 11 (Y1): keep a piece of app chrome as the learner had it. When the sandbox turns on the
 * value is remembered (`get`); when it turns off it is put back (`set`), whatever the tutorial did
 * to it meanwhile (the shell's Activity dock, opened by a build tutorial). Returns the disposer.
 */
export function holdAcrossSandbox<T>(get: () => T, set: (v: T) => void): () => void {
  let held: { v: T } | null = null;
  return onSandboxChange((now) => {
    if (now) held = { v: get() };
    else if (held) {
      const { v } = held;
      held = null;
      set(v);
    }
  });
}
