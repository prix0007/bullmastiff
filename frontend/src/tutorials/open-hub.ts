import { announce } from '../lib/announce';
import { HUD_EVENTS, emit } from '../lib/events';

/** Announce and open the hub from anywhere (Help → Tutorials, the finished card's More tutorials). */
export function openTutorialsHub(): void {
  announce('Tutorials', { from: 'chrome' });
  emit(HUD_EVENTS.tutorialsOpen);
}

let loading: Promise<unknown> | null = null;

/** The hub is hidden until asked for, so it is not in the startup file. A failed load is tried again. */
export function loadTutorialsHub(): void {
  loading ??= import('./hud-tutorials-hub').catch(() => {
    loading = null;
  });
}
