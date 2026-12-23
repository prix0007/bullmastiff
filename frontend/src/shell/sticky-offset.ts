/**
 * The sandbox banner is sticky at the top of #main (round 12, G7). A stage's own sticky bar (the
 * Preferences Save bar) would stick at the same place, under it. hud-app publishes the banner's
 * height on #main as `--tut-sticky-top`, which inherits into the stages' shadow roots, and those bars
 * stick at `top: var(--tut-sticky-top, 0)` (round 12, merge step).
 */
export function syncStickyTop(main: HTMLElement, banner: HTMLElement | null): void {
  if (banner) main.style.setProperty('--tut-sticky-top', `${banner.offsetHeight}px`);
  else main.style.removeProperty('--tut-sticky-top');
}
