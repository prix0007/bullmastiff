import { HUD_EVENTS, emit } from '../lib/events';
import type { Signal } from './types';

/**
 * Tell a running tutorial that an action took effect (design D2). Call it after the outcome is on
 * screen (results rendered, panel expanded), never on the click itself. Free when no tutorial runs.
 */
export function tutorialSignal(name: Signal): void {
  emit(HUD_EVENTS.tutorialSignal, { name });
}
