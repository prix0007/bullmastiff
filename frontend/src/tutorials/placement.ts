/**
 * Where the coach mark goes (design D4): beside, below or above the target, then a viewport corner,
 * always clear of the target and of the extra rectangles to avoid (the target's panel, an open
 * dialog). When nothing fits, it docks as a sheet on the edge away from the target and says how far
 * to scroll so the target is clear of it (cut to the free band until then). The geometry is pure and
 * unit-tested on a grid at 1440x900 and 1024x768; `nearbyControls` and `contentArea` read the page
 * for the defaults.
 */
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type Side = 'right' | 'left' | 'below' | 'above' | 'corner' | 'sheet-bottom' | 'sheet-top';

export interface Placement {
  x: number;
  y: number;
  side: Side;
  /** Scroll the page by this much (px, positive = down) so the target is clear of a sheet. */
  scroll: number;
  /**
   * Round 13 (b1-2): the card's greatest height here (it scrolls inside). Set only on a sheet when
   * the full card would not fit beside the target: the card is cut to the free band rather than
   * lying on the target, until the page is scrolled by `scroll` and it is placed again.
   */
  maxH?: number;
}

const GAP = 16;
/** The least space between a card and the window's edge (p8-6: one 16 px inset for step and finished cards, as the tour). */
export const EDGE = 16;
/** Below this width (the 600 breakpoint) the card is centred: a phone has no room beside a control. */
export const PHONE_W = 600;
/** The least clear space between the card and the spotlight ring (round 12: the card never touches it). */
export const MIN_GAP = 8;
/** The shell's top bar (`--banner-h`): the finished card never sits on it (round 12, a3-1). */
export const BANNER_H = 48;
/** A sheet is never cut below this (a target taller than the screen cannot be cleared anyway). */
const MIN_SHEET_H = 96;
/** How far from the target a field or button counts as its sibling content (round 13). */
const NEAR = 240;
/** What covering 1 px² of a nearby control or the toast region costs, next to 1 per px² of context. */
const SOFT_WEIGHT = 0.5;
/** What a corner costs over a place beside the target (it is further from what it explains). */
const CORNER_COST = 1500;

/**
 * The window the cards are placed in (p8-6): the root's client box, so a vertical scrollbar is not
 * counted as room (innerWidth includes it, and a card at the right edge sat under it).
 */
export function viewport(): { w: number; h: number } {
  const d = typeof document !== 'undefined' ? document.documentElement : null;
  const iw = typeof window !== 'undefined' ? window.innerWidth : 0;
  const ih = typeof window !== 'undefined' ? window.innerHeight : 0;
  return { w: d?.clientWidth || iw || 1024, h: d?.clientHeight || ih || 768 };
}

/** The sandbox banner's height under the top bar (`--tut-sticky-top` on #main, set by hud-app), else 0. */
export function stickyTop(): number {
  if (typeof document === 'undefined') return 0;
  const main = document.getElementById('main');
  if (!main) return 0;
  return parseFloat(getComputedStyle(main).getPropertyValue('--tut-sticky-top')) || 0;
}

/** Overlap with a positive area (touching edges do not count). */
export function intersects(a: Rect, b: Rect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/** The area two boxes share (0 when they only touch). */
function overlap(a: Rect, b: Rect): number {
  return Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
}

const grow = (r: Rect, by: number): Rect => ({ left: r.left - by, top: r.top - by, right: r.right + by, bottom: r.bottom + by });

/** Every element in the document and its open shadow roots that matches, except the coach mark's own. */
function deepAll(match: (el: Element) => boolean): Element[] {
  const out: Element[] = [];
  const walk = (root: Document | ShadowRoot) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.localName === 'hud-coachmark' || el.localName === 'hud-coach-inline') continue;
      if (match(el)) out.push(el);
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  if (typeof document !== 'undefined') walk(document);
  return out;
}

const CONTROL = new Set(['input', 'textarea', 'select', 'button', 'sl-input', 'sl-textarea', 'sl-select', 'sl-button', 'sl-checkbox', 'sl-switch']);

/**
 * Round 13 (sibling content): the form fields and buttons within NEAR px of the target, and the toast
 * region. The card prefers places that leave them in view (a step that asks for a name should not
 * lie on the Name field). The target's own controls are not listed: they are the target.
 */
export function nearbyControls(target: Rect, vp: { w: number; h: number }): Rect[] {
  const zone = grow(target, NEAR);
  const out: Rect[] = [];
  for (const el of deepAll((e) => CONTROL.has(e.localName) || e.getAttribute('role') === 'button' || e.localName === 'hud-toast-stack')) {
    if (!el.getClientRects().length) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.right <= 0 || r.bottom <= 0 || r.left >= vp.w || r.top >= vp.h) continue;
    const b: Rect = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    if (el.localName === 'hud-toast-stack') {
      out.push(b);
      continue;
    }
    if (intersects(b, target) || !intersects(b, zone)) continue;
    out.push(b);
  }
  return out;
}

/**
 * p8-7: the sandbox banner and every tab strip on screen. The card would rather not cover them (the
 * banner says the data is demo data; a tab strip is how the learner gets back), so they count as
 * sibling content: soft, never a hard no.
 */
export function softAvoidRects(vp: { w: number; h: number }): Rect[] {
  const out: Rect[] = [];
  for (const el of deepAll((e) => e.getAttribute('data-testid') === 'tutorial-banner' || e.getAttribute('role') === 'tablist')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.right <= 0 || r.bottom <= 0 || r.left >= vp.w || r.top >= vp.h) continue;
    out.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  }
  return out;
}

/**
 * Round 13 (b3-2): the content column (`#main`), cut to the window. The window when there is no
 * `#main` (a unit test, a page without the shell).
 */
export function contentArea(vp: { w: number; h: number }): Rect {
  const all: Rect = { left: 0, top: 0, right: vp.w, bottom: vp.h };
  if (typeof document === 'undefined') return all;
  const main = document.getElementById('main');
  if (!main || !main.getClientRects().length) return all;
  const r = main.getBoundingClientRect();
  const cut: Rect = { left: Math.max(0, r.left), top: Math.max(0, r.top), right: Math.min(vp.w, r.right), bottom: Math.min(vp.h, r.bottom) };
  return cut.right > cut.left && cut.bottom > cut.top ? cut : all;
}

/**
 * `avoid` is the step's context (its `clear` selectors: a status line, the panel the next step
 * reads) and an open dialog. `nearby` is the sibling content (fields and buttons near the target,
 * the toast region; by default read from the page): covering it costs less than covering context.
 * The card tries each side of the target, also slid along it, then the corners; it takes the place
 * that covers the least (earlier context weighs more), and never the target or the 8 px around it.
 * Only when nothing beside the target fits does it dock as a sheet, cut to the free band.
 */
export function placeCoach(
  target: Rect,
  // The card's natural size (never one already cut by `maxH`). `sheet` is its natural size as a
  // sheet (wider, so shorter); without it the sheet is assumed to be the card's size.
  card: { w: number; h: number; sheet?: { w: number; h: number } },
  vp: { w: number; h: number },
  avoid: readonly Rect[] = [],
  nearby: readonly Rect[] = [...nearbyControls(target, vp), ...softAvoidRects(vp)],
  // p8-7: the top band starts below the top bar AND the sandbox banner under it (--tut-sticky-top).
  opts: { top?: number } = { top: stickyTop() },
): Placement {
  const topBand = BANNER_H + (opts.top ?? 0) + EDGE;
  const phone = vp.w < PHONE_W;
  // p8-6: on a phone the card is centred across the window.
  const centreX = Math.max(EDGE, Math.round((vp.w - card.w) / 2));
  const clampX = (x: number) => (phone ? centreX : Math.max(EDGE, Math.min(x, vp.w - card.w - EDGE)));
  const clampY = (y: number) => Math.max(EDGE, Math.min(y, vp.h - card.h - EDGE));
  // The ring and the card never come closer than MIN_GAP.
  const t = grow(target, MIN_GAP);
  const boxAt = (x: number, y: number): Rect => ({ left: x, top: y, right: x + card.w, bottom: y + card.h });
  const usable = (x: number, y: number) => {
    const r = boxAt(x, y);
    return x >= 0 && y >= 0 && r.right <= vp.w && r.bottom <= vp.h && !intersects(r, t);
  };
  const narrow = target.right - target.left < vp.w * 0.3;
  const candidates: Array<[Side, number, number]> = [];
  // Beside: level with the target's top, then with its bottom (a status line under it stays clear),
  // then at the top and the bottom of the screen (round 13: slid clear of the fields beside it).
  const ys = [clampY(target.top), clampY(target.bottom - card.h), clampY(topBand), clampY(vp.h)];
  const beside = (): Array<[Side, number, number]> => [
    ...ys.flatMap((y): Array<[Side, number, number]> => [
      ['right', target.right + GAP, y],
      ['left', target.left - GAP - card.w, y],
    ]),
  ];
  // Below and above: under the target's left edge, its right edge, then at either side of the screen.
  const xs = phone ? [centreX] : [clampX(target.left), clampX(target.right - card.w), EDGE, vp.w - card.w - EDGE];
  const vertical: Array<[Side, number, number]> = [
    ...xs.map((x): [Side, number, number] => ['below', x, target.bottom + GAP]),
    ...xs.map((x): [Side, number, number] => ['above', x, target.top - GAP - card.h]),
  ];
  if (phone) candidates.push(...vertical);
  else if (narrow) candidates.push(...beside(), ...vertical);
  else candidates.push(...vertical, ...beside());
  // Top corners sit below the top bar (and the sandbox banner).
  const top = Math.max(EDGE, Math.min(topBand, vp.h - card.h - EDGE));
  const right = phone ? centreX : vp.w - card.w - EDGE;
  const left = phone ? centreX : EDGE;
  for (const [x, y] of [
    [right, vp.h - card.h - EDGE],
    [left, vp.h - card.h - EDGE],
    [right, top],
    [left, top],
  ] as const)
    candidates.push(['corner', x, y]);
  let best: { p: Placement; cost: number } | null = null;
  for (const [side, x, y] of candidates) {
    if (!usable(x, y)) continue;
    const r = boxAt(x, y);
    // Earlier context weighs more: a step lists what matters most first.
    const context = avoid.reduce((n, a, i) => n + overlap(r, a) * (avoid.length - i), 0);
    const sibling = nearby.reduce((n, a) => n + overlap(r, a), 0) * SOFT_WEIGHT;
    // Context always outweighs sibling content: scale it past any sibling cost.
    const cost = context * (1 + vp.w * vp.h) + sibling + (side === 'corner' ? CORNER_COST : 0);
    if (cost === 0) return { x, y, side, scroll: 0 };
    if (!best || cost < best.cost) best = { p: { x, y, side, scroll: 0 }, cost };
  }
  if (best) return best.p;

  // A sheet on the side with the most room beside the target; scroll the target clear of it. Until
  // then the card is cut to the free band (`maxH`), so it never lies on the target (round 13, b1-2).
  const sheet = card.sheet ?? card;
  const x = Math.max(EDGE, Math.min((vp.w - sheet.w) / 2, vp.w - sheet.w - EDGE));
  const roomBelow = vp.h - EDGE - t.bottom;
  const roomAbove = t.top - EDGE;
  const centre = (target.top + target.bottom) / 2;
  const downward = roomBelow === roomAbove ? centre < vp.h / 2 : roomBelow > roomAbove;
  if (downward) {
    const full = vp.h - sheet.h - EDGE;
    const y = Math.max(full, Math.min(t.bottom, vp.h - EDGE - MIN_SHEET_H));
    const p: Placement = { x, y, side: 'sheet-bottom', scroll: Math.max(0, t.bottom - full) };
    if (y > full) p.maxH = vp.h - EDGE - y;
    return p;
  }
  const y = EDGE;
  const p: Placement = { x, y, side: 'sheet-top', scroll: Math.min(0, -(y + sheet.h - t.top)) };
  if (y + sheet.h > t.top) p.maxH = Math.max(MIN_SHEET_H, t.top - y);
  return p;
}

/**
 * The finished card (round 10 X5, round 11 Y2, round 12, round 13 b3-2): in a corner of the content
 * column (`area`, by default `#main`: never on the sidebar), never on a result the tutorial pointed
 * the learner to (`results`: the `[data-tutorial-result]` boxes on screen, the ATS score, an opened
 * reply, Why this ranks), never on the last step's control and never on the top bar. Bottom-left
 * first (toasts and Activity are on the right), then bottom-right, then the top corners below the
 * top bar. When every corner meets a result, the one that covers the least. It never asks to
 * scroll. A column too narrow for the card (a phone) gives way to the window.
 */
export function placeFinished(
  last: Rect | null,
  card: { w: number; h: number },
  vp: { w: number; h: number },
  results: readonly Rect[] = [],
  area: Rect = contentArea(vp),
): Placement {
  const col = area.right - area.left >= card.w + 2 * EDGE ? area : { left: 0, top: 0, right: vp.w, bottom: vp.h };
  const bottom = Math.max(EDGE, Math.min(col.bottom, vp.h) - card.h - EDGE);
  const top = Math.max(EDGE, Math.min(Math.max(BANNER_H, col.top) + EDGE, bottom));
  // p8-6: on a phone the finished card is centred, with the step card's inset.
  const phone = vp.w < PHONE_W;
  const centreX = Math.max(EDGE, Math.round((vp.w - card.w) / 2));
  const left = phone ? centreX : Math.max(EDGE, col.left + EDGE);
  const right = phone ? centreX : Math.max(left, Math.min(col.right, vp.w) - card.w - EDGE);
  const blocked = last ? [...results, grow(last, MIN_GAP)] : results;
  let best: { x: number; y: number; cost: number } | null = null;
  for (const [x, y] of [
    [left, bottom],
    [right, bottom],
    [left, top],
    [right, top],
  ] as const) {
    const r: Rect = { left: x, top: y, right: x + card.w, bottom: y + card.h };
    const cost = blocked.reduce((n, b) => n + overlap(r, b), 0);
    if (!best || cost < best.cost) best = { x, y, cost };
    if (cost === 0) break;
  }
  // Round 12 (merge step for G1): no corner is clear (jobs-portals at 1024: the Settings tab strip
  // above, the portal rows below). Slide along the left, then the right edge, to just below or
  // above a blocker, between the top bar and the bottom; a clear place there beats a covered corner.
  if (best!.cost > 0) {
    for (const x of [left, right]) {
      for (const b of blocked) {
        for (const y of [b.bottom, b.top - card.h]) {
          if (y < top || y > bottom) continue;
          const r: Rect = { left: x, top: y, right: x + card.w, bottom: y + card.h };
          if (blocked.every((o) => !intersects(r, o))) return { x, y, side: 'corner', scroll: 0 };
        }
      }
    }
  }
  return { x: best!.x, y: best!.y, side: 'corner', scroll: 0 };
}
