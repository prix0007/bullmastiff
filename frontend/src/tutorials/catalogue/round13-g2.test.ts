// UI audit round 13, group 2 (catalogue step hints): what each step keeps clear of (its `clear`
// context) and when "Watch the build" is over. The behaviour in Brave is e2e/round13-g2.spec.js.
import { afterEach, describe, expect, it } from 'vitest';
import { runs } from '../../lib/runs';
import type { DoStep, Step, TutorialDef } from '../types';
import { outreach } from './comms/outreach';
import { letters } from './comms/letters';
import { settingsLearning } from './settings/learning';
import { settingsProfile } from './settings/profile';
import { firstResume } from './resumes/first-resume';
import { selectorFor } from '../targets';
import { TUTORIALS } from '.';

const step = (def: TutorialDef, id: string): Step & { clear?: readonly string[] } => {
  const s = def.steps.find((x) => x.id === id);
  if (!s) throw new Error(`${def.id} has no step ${id}`);
  return s as Step & { clear?: readonly string[] };
};
const clearOf = (def: TutorialDef, id: string) => step(def, id).clear ?? [];

describe('round 13, group 2: step context (clear)', () => {
  it('b6-1: Outreach steps 1 and 7 keep the contact fields (name, email, role) in view', () => {
    for (const id of ['add-contact', 'followups']) {
      const c = clearOf(outreach, id);
      expect(c, id).toEqual(expect.arrayContaining(['[data-testid="contact-name"]', '[data-testid="contact-email"]', '[data-testid="contact-role"]']));
    }
  });

  it('b6-2: Outreach step 6 (the named confirm) keeps the draft body in view', () => {
    expect(clearOf(outreach, 'confirm')).toContain('[data-testid="draft-body"]');
  });

  it('b6-3: the Outreach finished card keeps the Gmail form clear (the last step names it)', () => {
    expect(clearOf(outreach, 'mail-settings')).toContain('[aria-labelledby="h-gmail"]');
  });

  it('b5-1: Letters step 4 (Preview PDF) keeps Send for review and the letter state in view, like steps 5-8', () => {
    const c = clearOf(letters, 'render');
    expect(c).toEqual(expect.arrayContaining(['[data-testid="letter-state"]', '[data-testid="letter-send"]']));
    expect(c, 'never its own control').not.toContain('[data-testid="letter-render"]');
  });

  it('b3-1: Learning steps 2 and 3 keep the retrain result text in view', () => {
    expect(clearOf(settingsLearning, 'retrain')).toContain('[data-testid="learning-decision"]');
    expect(clearOf(settingsLearning, 'use')).toContain('[data-testid="learning-decision"]');
  });

  it('b4-3: Profile steps 4 and 5 keep the bullet rows in view', () => {
    expect(clearOf(settingsProfile, 'pin')).toContain('.pitem.bullet');
    expect(clearOf(settingsProfile, 'add')).toContain('.pitem.bullet');
  });
});

describe('round 13, group 2: every clear entry is a valid selector', () => {
  it('as an anchor id or a selector starting with [, # or . (a bare "section[…]" became an invalid anchor)', () => {
    for (const def of TUTORIALS) {
      for (const s of def.steps) {
        for (const c of (s as { clear?: readonly string[] }).clear ?? []) {
          expect(() => document.querySelector(selectorFor(c)), `${def.id}/${s.id}: ${c}`).not.toThrow();
          // The finished card matches the last step's entries with Element.matches (raw selectors).
          if (/^[[#.]/.test(c)) expect(() => document.body.matches(c), `${def.id}/${s.id}: ${c}`).not.toThrow();
        }
      }
    }
  });
});

describe('round 13, group 2: b4-1, Watch the build ends when the build does', () => {
  afterEach(() => {
    runs.runs.set([]);
    runs.follow.set(null);
  });

  const watch = () => step(firstResume, 'watch') as DoStep;

  it('is met when the followed build is done, before its mission is listed', () => {
    const until = watch().until;
    expect(until.kind).toBe('state');
    if (until.kind !== 'state') return;
    runs.runs.set([{ id: 'r1', status: 'running', job: 'Demo', app_id: 'app-1' } as never]);
    runs.follow.set('r1');
    expect(until.test()).toBe(false);
    runs.runs.set([{ id: 'r1', status: 'done', job: 'Demo', app_id: 'app-1' } as never]);
    expect(until.test(), 'done, its mission not on screen yet').toBe(true);
  });

  it('is met when the followed build failed (the next step says so)', () => {
    const until = watch().until;
    if (until.kind !== 'state') throw new Error('state');
    runs.runs.set([{ id: 'r1', status: 'failed', job: 'Demo' } as never]);
    runs.follow.set('r1');
    expect(until.test()).toBe(true);
  });

  it('has a setup (it closes Activity)', () => {
    expect(typeof watch().setup).toBe('function');
  });
});
