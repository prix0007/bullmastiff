/**
 * The three layout breakpoints (polish D15), in px. CSS custom properties cannot be used in @media,
 * so tokens.css documents them as --bp-sm/--bp-md/--bp-lg and code uses these numbers:
 * `@media (max-width: 599px)` = below sm, `(max-width: 959px)` = below md, `(max-width: 1279px)` = below lg.
 * The token lint (scripts/token-lint.ts) flags any other breakpoint that is not grandfathered.
 */
export const BREAKPOINTS = { sm: 600, md: 960, lg: 1280 } as const;

/** `matchMedia` query for "narrower than this breakpoint". */
export const below = (bp: keyof typeof BREAKPOINTS): string => `(max-width: ${BREAKPOINTS[bp] - 1}px)`;
