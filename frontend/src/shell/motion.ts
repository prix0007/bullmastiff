// Motion 11.18.2 (MIT, vendor/motion.LICENSE.md), the UMD build the old UI vendored (design.md D4,
// D10): imported as a module, it sets window.Motion. Every animation is skipped under
// prefers-reduced-motion, and <html data-motion="full|reduced"> says which applies.
import './vendor/motion.min.js';

interface MotionApi {
  animate: (target: Element | Element[], keyframes: Record<string, unknown>, opts?: Record<string, unknown>) => { finished?: Promise<unknown> } | undefined;
}

declare global {
  interface Window {
    Motion?: MotionApi;
  }
}

const EASE = [0.2, 0.8, 0.2, 1];

export function motionReduced(): boolean {
  return !window.Motion?.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function initMotion(): void {
  document.documentElement.dataset.motion = motionReduced() ? 'reduced' : 'full';
}

/** Animate with the HUD's easing; a no-op under reduced motion or without Motion. */
export function anim(target: Element | null | undefined, keyframes: Record<string, unknown>, opts: Record<string, unknown> = {}): void {
  if (!target || motionReduced()) return;
  try {
    window.Motion?.animate(target, keyframes, { duration: 0.24, ease: EASE, ...opts });
  } catch {
    // Decoration only: a failed animation never blocks the UI.
  }
}
