import { describe, expect, it } from 'vitest';
import { intersects, placeCoach, type Rect } from '../src/tutorials/placement';

const CARD = { w: 360, h: 240 };
const VIEWPORTS = [
  { w: 1440, h: 900 },
  { w: 1024, h: 768 },
];

const rect = (left: number, top: number, w: number, h: number): Rect => ({ left, top, right: left + w, bottom: top + h });

function cardRect(p: { x: number; y: number }, card = CARD): Rect {
  return rect(p.x, p.y, card.w, card.h);
}

describe('placeCoach', () => {
  it('intersects is strict about touching edges', () => {
    expect(intersects(rect(0, 0, 10, 10), rect(10, 0, 10, 10))).toBe(false);
    expect(intersects(rect(0, 0, 10, 10), rect(9, 9, 10, 10))).toBe(true);
  });

  for (const vp of VIEWPORTS) {
    it(`never covers the target and stays on screen, for a grid of targets at ${vp.w}x${vp.h}`, () => {
      const sizes = [
        { w: 40, h: 32 },
        { w: 160, h: 36 },
        { w: 480, h: 48 },
        { w: 320, h: 240 },
      ];
      let checked = 0;
      for (const s of sizes) {
        for (let x = 0; x + s.w <= vp.w; x += 64) {
          for (let y = 0; y + s.h <= vp.h; y += 48) {
            const t = rect(x, y, s.w, s.h);
            const p = placeCoach(t, CARD, vp);
            const c = cardRect(p);
            expect(intersects(c, t), `target ${JSON.stringify(t)} -> ${JSON.stringify(p)}`).toBe(false);
            expect(c.left).toBeGreaterThanOrEqual(0);
            expect(c.top).toBeGreaterThanOrEqual(0);
            expect(c.right).toBeLessThanOrEqual(vp.w);
            expect(c.bottom).toBeLessThanOrEqual(vp.h);
            checked++;
          }
        }
      }
      expect(checked).toBeGreaterThan(400);
    });
  }

  it('prefers beside a narrow target, then below', () => {
    const vp = { w: 1440, h: 900 };
    expect(placeCoach(rect(200, 300, 120, 36), CARD, vp).side).toBe('right');
    expect(placeCoach(rect(100, 100, 1200, 40), CARD, vp).side).toBe('below');
  });

  it('keeps clear of the extra rectangles it is asked to avoid (the target panel)', () => {
    const vp = { w: 1440, h: 900 };
    const target = rect(200, 100, 120, 36);
    const panel = rect(320, 60, 700, 300);
    const p = placeCoach(target, CARD, vp, [panel]);
    expect(intersects(cardRect(p), panel)).toBe(false);
    expect(intersects(cardRect(p), target)).toBe(false);
  });

  it('docks as a sheet on the side away from a target too big to sit beside, and asks to scroll it clear', () => {
    const vp = { w: 1024, h: 768 };
    const high = placeCoach(rect(20, 40, 980, 600), CARD, vp);
    expect(high.side).toBe('sheet-bottom');
    // Round 13 (b1-2): until it is scrolled, the sheet is cut to the band below the target (maxH).
    expect(high.y + Math.min(CARD.h, high.maxH ?? CARD.h)).toBeLessThanOrEqual(vp.h);
    expect(high.y).toBeGreaterThanOrEqual(40 + 600);
    // The rest of the target fits above the sheet once it is scrolled up by `scroll`.
    expect(high.scroll).toBeGreaterThan(0);
    const low = placeCoach(rect(20, 200, 980, 560), CARD, vp);
    expect(low.side).toBe('sheet-top');
    expect(low.y).toBeGreaterThanOrEqual(0);
  });
});
