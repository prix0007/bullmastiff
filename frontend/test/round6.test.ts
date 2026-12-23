// p4 Gate, UI audit round 6 U1 (docs/ux-audits/2026-12-06-round-6.md): a banner for a failed action
// describes a moment. When the shell hides the stage (it stays mounted), Jobs drops its search
// error, Pipeline its move error and Resumes its launch error, so a later visit never shows a stale
// failure (or offers a Retry that would redo a move the user has since made by hand).
import { afterEach, describe, expect, it } from 'vitest';
import { fakeFetch, until } from './fake-fetch';
import '../src/stages/jobs/hud-stage-jobs';
import '../src/stages/pipeline/hud-stage-pipeline';
import '../src/stages/resumes/hud-stage-resumes';

type Stage = HTMLElement & { updateComplete: Promise<boolean> } & Record<string, unknown>;

async function mountStage(tag: string): Promise<Stage> {
  const el = document.createElement(tag) as Stage;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

const cases: [tag: string, field: string, value: unknown][] = [
  ['hud-stage-jobs', 'searchError', { message: 'portals unreachable', query: { q: 'rust' } }],
  ['hud-stage-pipeline', 'moveError', { id: 'wayne', title: 'Wayne Frontend Developer', to: 'applied', message: 'the database is busy' }],
  ['hud-stage-resumes', 'launchError', { message: 'could not fetch the page', pasteJd: true, job: '' }],
];

describe('round 6 U1: action errors are cleared when the stage is left', () => {
  afterEach(() => {
    for (const [tag] of cases) document.body.querySelectorAll(tag).forEach((e) => e.remove());
  });

  for (const [tag, field, value] of cases) {
    it(`${tag} drops ${field} when hidden, and keeps it while visible`, async () => {
      fakeFetch({});
      const el = await mountStage(tag);
      el[field] = value;
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 0));
      expect(el[field], 'still visible').toEqual(value);
      el.hidden = true;
      await until(() => expect(el[field]).toBeNull());
    });
  }
});
