/**
 * Token lint (audit R11): spacing on the 4px scale, colours only from tokens.css, and at most one
 * primary action per panel template. Polish G0 adds: no reference to an undefined --sp-* / --fs-*
 * token (it silently falls back to 0), and no ad-hoc @media breakpoint (D15).
 * Run by Vitest (test/lint.test.ts) over every file in src/.
 */
import { BREAKPOINTS } from '../src/design/breakpoints';

export interface Problem {
  file: string;
  rule: 'spacing' | 'colour' | 'primaries' | 'token-ref' | 'breakpoint';
  value: string;
}

export const SPACING_SCALE_PX: readonly number[] = [0, 4, 8, 12, 16, 24, 32, 48];

const SPACING_PROP = /(?:^|[\s;{])((?:gap|row-gap|column-gap|padding|margin|inset)(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?)\s*:\s*([^;}]+)/g;

/** Off-scale px values in gap/padding/margin declarations (CSS files and css`` in TS alike). */
export function lintSpacing(file: string, text: string): Problem[] {
  const out: Problem[] = [];
  for (const m of text.matchAll(SPACING_PROP)) {
    const value = m[2] ?? '';
    // calc() of tokens is fine; px literals inside it are still checked.
    for (const px of value.matchAll(/(-?\d*\.?\d+)px\b/g)) {
      const n = Math.abs(Number(px[1]));
      if (!SPACING_SCALE_PX.includes(n)) out.push({ file, rule: 'spacing', value: `${px[1]}px` });
    }
  }
  return out;
}

const RAW_COLOUR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(\s*(?!var\()[^)]*\)/g;

/** Raw hex/rgb/hsl colours anywhere but the token file. */
export function lintColors(file: string, text: string): Problem[] {
  if (/(?:^|\/)design\/tokens\.css$/.test(file)) return [];
  const out: Problem[] = [];
  // Ignore HTML entities and URL fragments like href="#main" (a # followed by hex-only letters).
  for (const m of text.matchAll(RAW_COLOUR)) {
    const v = m[0];
    const before = text.slice(Math.max(0, m.index - 2), m.index);
    if (v.startsWith('#') && (/["'=]$/.test(before) || /&$/.test(before))) continue;
    out.push({ file, rule: 'colour', value: v });
  }
  return out;
}

/** More than one variant="primary" inside a single html`` template. */
export function lintPrimaries(file: string, text: string): Problem[] {
  const out: Problem[] = [];
  for (const m of text.matchAll(/html`([\s\S]*?)`/g)) {
    const n = (m[1]?.match(/variant="primary"/g) ?? []).length;
    if (n > 1) out.push({ file, rule: 'primaries', value: `${n} primaries in one template` });
  }
  return out;
}

/** Custom property names defined (`--name:`) in a stylesheet, normally design/tokens.css. */
export function definedTokens(tokensCss: string): Set<string> {
  return new Set([...tokensCss.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1] ?? ''));
}

/** var(--sp-*) / var(--fs-*) references to tokens that tokens.css does not define. */
export function lintTokenRefs(file: string, text: string, defined: ReadonlySet<string>): Problem[] {
  const out: Problem[] = [];
  for (const m of text.matchAll(/var\(\s*(--(?:sp|fs)-[a-z0-9-]+)/g)) {
    const name = m[1] ?? '';
    if (!defined.has(name)) out.push({ file, rule: 'token-ref', value: name });
  }
  return out;
}

const BP_EDGES = Object.values(BREAKPOINTS).flatMap((b) => [b - 1, b, b + 1]);
/** Breakpoints in use before polish D15. Groups migrate these to the --bp edges; do not add to it. */
export const GRANDFATHERED_BREAKPOINTS_PX: readonly number[] = [480, 900, 1099, 1100, 1200];
export const ALLOWED_BREAKPOINTS_PX: readonly number[] = [...BP_EDGES, ...GRANDFATHERED_BREAKPOINTS_PX];

/** @media (min|max)-width values that are not a --bp edge (599/600/601, 959/960/961, 1279/1280/1281). */
export function lintBreakpoints(file: string, text: string): Problem[] {
  const out: Problem[] = [];
  for (const m of text.matchAll(/@media[^{]*/g)) {
    for (const w of m[0].matchAll(/(?:min|max)-width\s*:\s*(\d+)px/g)) {
      if (!ALLOWED_BREAKPOINTS_PX.includes(Number(w[1]))) out.push({ file, rule: 'breakpoint', value: `${w[1]}px` });
    }
  }
  return out;
}

export function lintSource(file: string, text: string, defined?: ReadonlySet<string>): Problem[] {
  const isTs = file.endsWith('.ts');
  return [
    ...lintSpacing(file, text),
    ...lintColors(file, text),
    ...(isTs ? lintPrimaries(file, text) : []),
    ...(defined ? lintTokenRefs(file, text, defined) : []),
    ...lintBreakpoints(file, text),
  ];
}
