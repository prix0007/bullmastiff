import { signal } from './signal';

/**
 * Whether the Welcome tour is open (round 11, Y9). hud-tour sets it; the area nudge hides while it
 * is true, so the tour's card is the only thing asking for attention.
 */
export const tourOpen = signal(false);
