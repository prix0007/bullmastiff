// Round 13 merge (G9 follow-up): a Show me whose control never appears must fail loudly, so the
// coach card says "Show me didn't work" instead of nothing happening. G9 fixed resumes-batch; these
// are the other catalogue helpers that used to `if (!el) return` after waitFor.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/bridge', async (orig) => ({
  ...(await orig<typeof import('../../lib/bridge')>()),
  // The control is never there.
  waitFor: vi.fn(async () => null),
  press: vi.fn(async () => undefined),
  typeInto: vi.fn(async () => undefined),
}));

import type { Step, TutorialDef } from '../types';
import { settingsSources } from './settings/sources';
import { settingsPreferences } from './settings/preferences';
import { pipelineBoard } from './pipeline/pipeline-board';
import { letters } from './comms/letters';
import { jobsPreferences } from './jobs/jobs-preferences';
import { palette } from './core/palette';
import { choose, another, setNumber } from './comms/helpers';
import { firstRunSetup } from './core/first-run';
import { settingsProfileSources } from './settings/profile-sources';

const showMeOf = (def: TutorialDef, id: string) => {
  const s = def.steps.find((x) => x.id === id) as (Step & { showMe?: () => Promise<void>; run?: () => Promise<void> }) | undefined;
  const run = s?.showMe ?? s?.run;
  if (!run) throw new Error(`${def.id} step ${id} has no Show me`);
  return run;
};

describe('round 13 merge: Show me never fails silently', () => {
  const cases: [TutorialDef, string][] = [
    [settingsSources, 'watch'],
    [settingsPreferences, 'weight'],
    [pipelineBoard, 'pick'],
    [pipelineBoard, 'drop'],
    [letters, 'edit'],
    [jobsPreferences, 'feed'],
    [palette, 'jump'],
    // Integration of add-onboarding-sources: its two tutorials follow the same rule.
    [firstRunSetup, 'open'],
    [firstRunSetup, 'next-sources'],
    [firstRunSetup, 'next-review'],
    [firstRunSetup, 'finish'],
    [settingsProfileSources, 'portfolio'],
    [settingsProfileSources, 'save'],
    [settingsProfileSources, 'import'],
    [settingsProfileSources, 'demo'],
    [settingsProfileSources, 'role'],
    [settingsProfileSources, 'apply'],
  ];
  for (const [def, id] of cases)
    it(`${def.id} / ${id}: rejects when its control never appears`, async () => {
      await expect(showMeOf(def, id)()).rejects.toThrow();
    });

  it('comms helpers choose and setNumber reject when the field never appears', async () => {
    await expect(choose('outreach-app', another)).rejects.toThrow();
    await expect(setNumber('prefs-weight', 0.5)).rejects.toThrow();
  });
});
