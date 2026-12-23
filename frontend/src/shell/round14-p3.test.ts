import { describe, expect, it } from 'vitest';
import { dockBottom } from './tour-steps';

// Round 14 (c1-5): at 390 the Welcome tour's card lay on its spotlit target (steps 5-7).
const vp = { w: 390, h: 844 };
const card = { w: 358, h: 300 };
const overlaps = (a: { left: number; top: number; right: number; bottom: number }, b: { left: number; top: number; right: number; bottom: number }) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

describe('dockBottom (round 14, c1-5)', () => {
  it('docks the card at the bottom and keeps the ring to the band above it', () => {
    const d = dockBottom({ left: 6, top: 60, right: 384, bottom: 700 }, card, vp);
    expect(d).not.toBeNull();
    expect(d!.pos.y + card.h).toBe(vp.h - 16);
    const box = { left: d!.pos.x, top: d!.pos.y, right: d!.pos.x + card.w, bottom: d!.pos.y + card.h };
    expect(overlaps(box, d!.spot)).toBe(false);
    expect(d!.spot.top).toBe(60);
  });

  it('gives up when the target starts below where the card would dock (it must be scrolled first)', () => {
    expect(dockBottom({ left: 6, top: 600, right: 384, bottom: 700 }, card, vp)).toBeNull();
  });
});
