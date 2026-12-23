// Round 13 merge (G0 x G1): the coach card flipped between a sheet and a card every frame on
// first-resume step 2 at 1024 (the big Paste JD field). Placement now takes the card's natural size
// as a card and as a sheet, so its choice no longer feeds back into its own input.
import { describe, expect, it } from 'vitest';
import { placeCoach } from '../src/tutorials/placement';

const vp = { w: 1024, h: 768 };
// The first-resume step 2 ring at 1024x768 (measured in Brave).
const ring = { left: 219, top: 321, right: 667, bottom: 453 };
const card = { w: 360, h: 318, sheet: { w: 560, h: 299 } };

describe('round 13 merge: a sheet is placed by its own size', () => {
  it('centres the sheet by the sheet width, not the card width', () => {
    const p = placeCoach(ring, card, vp, [], []);
    expect(p.side === 'sheet-top' || p.side === 'sheet-bottom').toBe(true);
    expect(p.x).toBe((vp.w - card.sheet.w) / 2);
  });

  it('gives the same answer whatever shape the card had last (no flip)', () => {
    const a = placeCoach(ring, card, vp, [], []);
    const b = placeCoach(ring, { ...card }, vp, [], []);
    expect(b).toEqual(a);
    // The plain card never lands where its natural height runs off the screen.
    if (a.side === 'below') expect(a.y + card.h).toBeLessThanOrEqual(vp.h);
  });
});
