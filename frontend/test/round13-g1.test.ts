/**
 * UI audit round 13, group 1 (placement core):
 * - a1-6 / b1-3: the 8 px gap between the card and the ring is a hard rule, also for a sheet.
 * - b1-2: the card never covers its target; when no side clears it, the sheet is cut to the free
 *   band beside the target (`maxH`, the card scrolls inside) instead of lying on it.
 * - sibling content: covering form fields and buttons near the target, or the toast region, costs.
 * - b3-2: the finished card docks in a bottom corner of the content column, not on the sidebar.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { MIN_GAP, contentArea, intersects, nearbyControls, placeCoach, placeFinished, type Placement, type Rect } from '../src/tutorials/placement';

const rect = (left: number, top: number, w: number, h: number): Rect => ({ left, top, right: left + w, bottom: top + h });
/** The card as it is drawn: cut to `maxH` when the placement asks for it. */
const drawn = (p: Placement, c: { w: number; h: number }): Rect => rect(p.x, p.y, c.w, Math.min(c.h, p.maxH ?? c.h));
const gap = (a: Rect, b: Rect) => Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);
const VPS = [
  { w: 1440, h: 900 },
  { w: 1024, h: 768 },
];

afterEach(() => {
  document.body.innerHTML = '';
});

describe('placeCoach: the card never covers its target and keeps 8 px from the ring (hard)', () => {
  it('Letters step 3 at 1024: a big target with no room beside, above or below (b1-2)', () => {
    const vp = { w: 1024, h: 768 };
    const ring = { left: 219, top: 287, right: 974, bottom: 539 };
    const card = { w: 360, h: 330 };
    const p = placeCoach(ring, card, vp, [], []);
    const c = drawn(p, card);
    expect(intersects(c, ring), JSON.stringify(p)).toBe(false);
    expect(gap(c, ring)).toBeGreaterThanOrEqual(MIN_GAP);
    expect(c.top).toBeGreaterThanOrEqual(0);
    expect(c.bottom).toBeLessThanOrEqual(vp.h);
  });

  for (const vp of VPS) {
    it(`for a grid of targets up to most of the screen, every placement, sheets included (${vp.w})`, () => {
      let checked = 0;
      for (const card of [
        { w: 360, h: 260 },
        { w: 360, h: 330 },
      ]) {
        for (const s of [
          { w: 40, h: 32 },
          { w: 480, h: 120 },
          { w: 760, h: 260 },
          { w: vp.w - 200, h: vp.h - 360 },
        ]) {
          for (let x = 0; x + s.w <= vp.w; x += 120) {
            for (let y = 0; y + s.h <= vp.h; y += 80) {
              const t = rect(x, y, s.w, s.h);
              const p = placeCoach(t, card, vp, [], []);
              const c = drawn(p, card);
              expect(gap(c, t), `${JSON.stringify(t)} -> ${JSON.stringify(p)}`).toBeGreaterThanOrEqual(MIN_GAP);
              expect(c.top).toBeGreaterThanOrEqual(0);
              expect(c.bottom).toBeLessThanOrEqual(vp.h);
              checked++;
            }
          }
        }
      }
      expect(checked).toBeGreaterThan(150);
    });
  }

  it('a sheet still asks to scroll the target clear, so the card can grow back to full size', () => {
    const vp = { w: 1024, h: 768 };
    const p = placeCoach(rect(20, 40, 980, 600), { w: 360, h: 240 }, vp, [], []);
    expect(p.side).toBe('sheet-bottom');
    expect(p.scroll).toBeGreaterThan(0);
    expect(p.maxH).toBeGreaterThan(0);
  });
});

describe('placeCoach: nearby controls and the toast region are costly to cover', () => {
  it('Outreach step 1: the card does not lie on the Name and Email fields beside the target (b6-1)', () => {
    const vp = { w: 1024, h: 768 };
    // Add contact, with the Name/Role row and the Email field above it, in the left column.
    const ring = rect(219, 226, 148, 44);
    const fields = [rect(225, 108, 167, 34), rect(404, 108, 167, 34), rect(225, 176, 346, 34)];
    const card = { w: 360, h: 300 };
    const p = placeCoach(ring, card, vp, [], fields);
    const c = drawn(p, card);
    expect(fields.some((f) => intersects(c, f)), JSON.stringify(p)).toBe(false);
    expect(gap(c, ring)).toBeGreaterThanOrEqual(MIN_GAP);
  });

  it('the step’s own context still weighs more than a nearby control', () => {
    const vp = { w: 1024, h: 768 };
    const ring = rect(400, 300, 120, 40);
    const context = rect(530, 200, 494, 400); // right of the target
    const button = rect(100, 300, 120, 40); // left of the target
    const card = { w: 360, h: 260 };
    const p = placeCoach(ring, card, vp, [context], [button]);
    expect(intersects(drawn(p, card), context)).toBe(false);
  });

  it('nearbyControls lists fields and buttons near the target, not the target’s own, not far ones, and the toast region', () => {
    document.body.innerHTML = `
      <input id="near" style="position:fixed;left:100px;top:100px;width:100px;height:30px">
      <button id="inside" style="position:fixed;left:300px;top:100px;width:60px;height:30px">In</button>
      <button id="far" style="position:fixed;left:900px;top:700px;width:60px;height:30px">Far</button>`;
    const box = (id: string, r: Rect) => {
      const el = document.getElementById(id)!;
      el.getBoundingClientRect = () => ({ ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON: () => r }) as DOMRect;
      el.getClientRects = () => [r] as unknown as DOMRectList;
    };
    box('near', rect(100, 100, 100, 30));
    box('inside', rect(300, 100, 60, 30));
    box('far', rect(900, 700, 60, 30));
    const stack = document.createElement('hud-toast-stack');
    document.body.append(stack);
    box2(stack, rect(700, 600, 300, 100));
    const got = nearbyControls(rect(290, 90, 80, 50), { w: 1024, h: 768 });
    expect(got).toContainEqual(rect(100, 100, 100, 30));
    expect(got).toContainEqual(rect(700, 600, 300, 100));
    expect(got).not.toContainEqual(rect(300, 100, 60, 30));
    expect(got).not.toContainEqual(rect(900, 700, 60, 30));
  });
});

function box2(el: Element, r: Rect) {
  el.getBoundingClientRect = () => ({ ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON: () => r }) as DOMRect;
  el.getClientRects = () => [r] as unknown as DOMRectList;
}

describe('placeFinished: a bottom corner of the content column (b3-2)', () => {
  const vp = { w: 1024, h: 768 };
  const card = { w: 360, h: 260 };
  const main = rect(184, 48, 840, 720);

  it('bottom-left of the content, clear of the sidebar', () => {
    const p = placeFinished(null, card, vp, [], main);
    // Polish G9 (p8-6): the inset is EDGE = 16.
    expect(p.x).toBe(184 + 16);
    expect(p.y).toBe(vp.h - card.h - 16);
  });

  it('bottom-right of the content when the bottom-left meets a result', () => {
    const p = placeFinished(null, card, vp, [rect(184, 500, 400, 268)], main);
    expect(p.x).toBe(vp.w - card.w - 16);
    expect(p.y).toBe(vp.h - card.h - 16);
  });

  it('falls back to the window when the content column is too narrow for the card (phone)', () => {
    const p = placeFinished(null, card, { w: 390, h: 844 }, [], rect(0, 56, 390, 788));
    // Polish G9 (p8-6): centred on a phone, never closer than EDGE = 16.
    expect(p.x).toBe(16);
  });

  it('contentArea reads #main, cut to the window, and is the window when there is no #main', () => {
    expect(contentArea(vp)).toEqual(rect(0, 0, vp.w, vp.h));
    document.body.innerHTML = '<main id="main"></main>';
    box2(document.getElementById('main')!, rect(184, 48, 900, 900));
    expect(contentArea(vp)).toEqual(rect(184, 48, 840, 720));
  });

  it('the finished card uses the content column by default', () => {
    document.body.innerHTML = '<main id="main"></main>';
    box2(document.getElementById('main')!, main);
    expect(placeFinished(null, card, vp, []).x).toBe(200);
  });
});
