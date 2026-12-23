// Round 14, P2 (c2-2): in the Jobs tutorials the coach card keeps clear of the sibling controls the
// learner still needs (the search bar, Learn this, Sort, Build selected, the "Also search on" links),
// the sandbox banner's Exit button and the Undo toast. Each step names them in its `clear` list.
import { describe, expect, it } from 'vitest';
import { jobsFeedback } from '../src/tutorials/catalogue/jobs/jobs-feedback';
import { jobsToResume } from '../src/tutorials/catalogue/jobs/jobs-to-resume';
import type { TutorialDef } from '../src/tutorials/types';

const clearOf = (def: TutorialDef, id: string): readonly string[] => {
  const s = def.steps.find((x) => x.id === id) as { clear?: readonly string[] } | undefined;
  expect(s, `${def.id} has a step ${id}`).toBeTruthy();
  return s?.clear ?? [];
};

const EXIT = '[data-testid="tutorial-banner-exit"]';
const LEARN = '[data-testid="learn-this"]';

describe('round 14 P2: Jobs tutorial steps keep their sibling controls clear (c2-2)', () => {
  it('jobs-feedback Dismiss keeps the Exit button and the search bar clear', () => {
    expect(clearOf(jobsFeedback, 'dismiss')).toEqual(expect.arrayContaining([EXIT, 'jobs-query', 'jobs-location', 'jobs-save-search', LEARN]));
  });
  it('jobs-feedback Show dismissed keeps the search bar, Learn this and Build selected clear', () => {
    expect(clearOf(jobsFeedback, 'show-dismissed')).toEqual(expect.arrayContaining([EXIT, 'jobs-query', 'jobs-location', 'jobs-save-search', 'jobs-build-selected', LEARN]));
  });
  it('jobs-feedback Restore keeps the Undo toast clear, after its own context', () => {
    const c = clearOf(jobsFeedback, 'restore');
    expect(c.slice(0, 2)).toEqual(['#jobs-dismissed .sub', '[data-testid="jobs-filtered"]']);
    expect(c).toContain('[data-testid="feedback-toast"]');
  });
  it('jobs-to-resume Select keeps the query, the Also search on links and Sort clear', () => {
    expect(clearOf(jobsToResume, 'select')).toEqual(expect.arrayContaining([EXIT, 'jobs-query', 'jobs-search', 'jobs-save-search', 'jobs-also', 'jobs-sort', 'jobs-build-selected']));
  });
  it('every clear entry is an anchor id or a selector starting with [ # .', () => {
    for (const def of [jobsFeedback, jobsToResume])
      for (const s of def.steps) for (const c of (s as { clear?: readonly string[] }).clear ?? []) expect(c).toMatch(/^([[#.]|[a-z][a-z0-9-]*$)/);
  });
});
