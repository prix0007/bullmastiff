/**
 * UI audit round 12, group 1 (coach card placement): an 8 px gap from the ring, the step's
 * context kept in view, the finished card in a corner clear of the results and the top bar.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BANNER_H, MIN_GAP, intersects, placeCoach, placeFinished, type Rect } from '../src/tutorials/placement';
import { TUTORIALS as catalogue } from '../src/tutorials/catalogue';
import type { ShownStep, TutorialDef } from '../src/tutorials/types';

const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const rect = (left: number, top: number, w: number, h: number): Rect => ({ left, top, right: left + w, bottom: top + h });
const box = (p: { x: number; y: number }, c: { w: number; h: number }): Rect => rect(p.x, p.y, c.w, c.h);
/** Clear space between two boxes (0 or less when they touch or overlap). */
const gap = (a: Rect, b: Rect) => Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);

const CARD = { w: 360, h: 260 };
const VPS = [
  { w: 1440, h: 900 },
  { w: 1024, h: 768 },
];

describe('placeCoach: at least 8 px between the card and the ring', () => {
  for (const vp of VPS) {
    it(`for a grid of targets, with and without context to keep clear (${vp.w})`, () => {
      let checked = 0;
      for (const s of [
        { w: 40, h: 32 },
        { w: 200, h: 40 },
        { w: 480, h: 120 },
      ]) {
        for (let x = 0; x + s.w <= vp.w; x += 96) {
          for (let y = 0; y + s.h <= vp.h; y += 64) {
            const t = rect(x, y, s.w, s.h);
            const ctx = rect(x, y + s.h + 4, Math.min(400, vp.w - x), 120);
            for (const avoid of [[], [ctx]]) {
              const p = placeCoach(t, CARD, vp, avoid);
              if (p.side.startsWith('sheet')) continue;
              expect(gap(box(p, CARD), t), `${JSON.stringify(t)} -> ${JSON.stringify(p)}`).toBeGreaterThanOrEqual(MIN_GAP);
              checked++;
            }
          }
        }
      }
      expect(checked).toBeGreaterThan(200);
    });
  }

  it('keeps the context clear by sliding along the target before giving up (a row of buttons with a status line below)', () => {
    const vp = { w: 1024, h: 768 };
    // A button in the middle of a form; its status line below, the panel it belongs to on the left.
    const t = rect(520, 360, 140, 36);
    const status = rect(300, 404, 700, 24);
    const panel = rect(0, 48, 500, 720);
    const p = placeCoach(t, CARD, vp, [status, panel]);
    const c = box(p, CARD);
    expect(p.side).not.toMatch(/sheet/);
    expect(intersects(c, status)).toBe(false);
    expect(intersects(c, panel)).toBe(false);
    expect(gap(c, t)).toBeGreaterThanOrEqual(MIN_GAP);
  });

  it('when no place keeps all the context clear, it still never covers the target and covers as little context as it can', () => {
    const vp = { w: 1024, h: 768 };
    const t = rect(560, 380, 120, 36);
    const big = rect(0, 48, 1024, 300);
    const low = rect(0, 430, 1024, 338);
    const p = placeCoach(t, CARD, vp, [big, low]);
    const c = box(p, CARD);
    expect(intersects(c, t)).toBe(false);
    expect(p.side).not.toMatch(/sheet/);
  });
});

describe('placeCoach: context listed first weighs more', () => {
  it('with no free place, it covers the last-listed context rather than the first (Pipeline at 1024)', () => {
    const vp = { w: 1024, h: 768 };
    const t = rect(216, 280, 368, 125);
    const applied = rect(603, 247, 382, 273);
    const offerHead = rect(616, 545, 356, 20);
    const interview = rect(208, 535, 382, 155);
    const c = box(placeCoach(t, CARD, vp, [applied, offerHead, interview]), CARD);
    expect(intersects(c, t)).toBe(false);
    expect(intersects(c, applied)).toBe(false);
    expect(intersects(c, offerHead)).toBe(false);
  });
});

describe('placeFinished: a corner clear of the results and the top bar, never a scroll', () => {
  const vp = { w: 1024, h: 768 };
  const banner = rect(0, 0, vp.w, BANNER_H);

  it('a last control in the top bar (Tour, Help) does not pull the card over the top bar', () => {
    const last = rect(900, 8, 80, 32);
    const p = placeFinished(last, CARD, vp, []);
    expect(p.side).toBe('corner');
    expect(p.scroll).toBe(0);
    expect(intersects(box(p, CARD), banner)).toBe(false);
  });

  it('a last control in the content: the card goes to a corner, not beside it over the content', () => {
    const last = rect(400, 200, 200, 40);
    const p = placeFinished(last, CARD, vp, []);
    expect(p.side).toBe('corner');
  });

  it('skips a corner that meets a result, and a top corner sits below the top bar', () => {
    const results = [rect(0, 400, 1024, 368)];
    const p = placeFinished(null, CARD, vp, results);
    const c = box(p, CARD);
    expect(results.some((r) => intersects(c, r))).toBe(false);
    expect(intersects(c, banner)).toBe(false);
    expect(p.y).toBeGreaterThanOrEqual(BANNER_H + 8);
  });

  it('when every corner meets a result, it takes the corner that covers the least', () => {
    // The left column is a big result; the right one has a small result at its bottom.
    const results = [rect(0, 48, 600, 720), rect(700, 700, 300, 60)];
    const p = placeFinished(null, CARD, vp, results);
    expect(p.x).toBeGreaterThan(600);
    expect(p.y).toBeLessThan(400);
  });
});

describe('step definitions name the context to keep clear', () => {
  const step = (def: TutorialDef, id: string) => def.steps.find((s) => s.id === id) as ShownStep;
  const byId = (id: string) => catalogue.find((d) => d.id === id)!;

  it('Outreach: the contacts hint and the follow-ups (step 1), the message (polish), the follow-ups (confirm)', () => {
    const o = byId('outreach');
    expect(step(o, 'add-contact').clear).toEqual(expect.arrayContaining(['#contact-hint', '[data-testid="followups"]']));
    expect(step(o, 'draft').clear).toEqual(expect.arrayContaining(['[data-testid="contacts"]']));
    expect(step(o, 'polish').clear).toEqual(expect.arrayContaining(['[data-testid="draft-editor"] textarea']));
    expect(step(o, 'confirm').clear).toEqual(expect.arrayContaining(['[data-testid="followups"]']));
  });

  it('Jobs feedback restore keeps the dismissed hint and the hidden summary clear', () => {
    expect(step(byId('jobs-feedback'), 'restore').clear).toEqual(expect.arrayContaining(['#jobs-dismissed .sub', '[data-testid="jobs-filtered"]']));
  });

  it('Pipeline drop keeps Applied and the Offer header clear', () => {
    expect(step(byId('pipeline-board'), 'drop').clear).toEqual(expect.arrayContaining(['[data-testid="col-applied"]', '[data-testid="col-offer"] h2', '[data-testid="col-interview"]']));
  });

  it('Letters send/approve keep Preview PDF, Send for review and the letter status clear', () => {
    const l = byId('letters');
    for (const id of ['send', 'send-confirm', 'approve', 'approve-confirm']) expect(step(l, id).clear, id).toEqual(expect.arrayContaining(['[data-testid="letter-state"]', '[data-testid="letter-render"]']));
  });

  it('Settings: Learning keeps its note, Privacy keeps Your data, Connections keeps the Claude note', () => {
    expect(step(byId('settings-learning'), 'use').clear).toEqual(expect.arrayContaining(['[data-testid="learning-note"]']));
    expect(step(byId('settings-privacy'), 'open-delete').clear).toEqual(expect.arrayContaining(['privacy-export']));
    expect(step(byId('settings-connections'), 'cap').clear).toEqual(expect.arrayContaining(['connections-claude-status']));
  });

  it('jobs-rerank: Read Claude’s reason waits for the reranked listing in its setup', () => {
    const s = step(byId('jobs-rerank'), 'reason');
    expect(s.setup).toBeTypeOf('function');
    expect(src('../src/tutorials/catalogue/jobs/jobs-rerank.ts')).toMatch(/waitFor\(\s*'\[data-tutorial="job-reranked"\]'/);
  });

  it('Job sources: the first portal group is a result the finished card keeps clear of (a3-5)', () => {
    expect(src('../src/stages/settings/tab-sources.ts')).toMatch(/class="portal-group"[^>]*\?data-tutorial-result=\$\{i === 0\}/);
  });

  it('first-resume: Read the ATS score closes Activity first', () => {
    expect(src('../src/tutorials/catalogue/resumes/first-resume.ts')).toMatch(/id: 'score'[\s\S]{0,400}setup: async \(\) => \{[\s\S]{0,120}closeActivity\(\)/);
  });
});
