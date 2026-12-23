// Round 12 (G10): "Watch the build" ends only once the built mission is listed. The run is marked
// done before the stage has refreshed its missions, so the next step ("Find the from brief tag",
// "Open the new mission") would point at nothing for a moment: the card sat centred, untargeted.
import { afterEach, describe, expect, it } from 'vitest';
import { runs } from '../src/lib/runs';
import { buildFinished } from '../src/tutorials/catalogue/resumes/steps';

const run = (status: string, app_id: string | null) =>
  ({ id: 'r1', job: 'Demo', status, log: [], app_id, error: null, started_ms: 0, running_ms: 0, finished_ms: 1, position: null }) as never;

afterEach(() => {
  runs.runs.set([]);
  runs.follow.set(null);
  document.body.replaceChildren();
});

describe('the build-state condition waits for the built mission (round 12, G10)', () => {
  it('a done build whose mission is not listed yet is not over for the learner', () => {
    runs.runs.set([run('done', 'tutorial-built-2')]);
    runs.follow.set('r1');
    expect(buildFinished()).toBe(false);
  });

  it('it is over once the mission card is in the list (through shadow roots)', () => {
    runs.runs.set([run('done', 'tutorial-built-2')]);
    runs.follow.set('r1');
    const host = document.createElement('div');
    document.body.append(host);
    const card = document.createElement('article');
    card.dataset.appId = 'tutorial-built-2';
    host.attachShadow({ mode: 'open' }).append(card);
    expect(buildFinished()).toBe(true);
  });

  it('a failed build has no mission to wait for', () => {
    runs.runs.set([run('failed', null)]);
    runs.follow.set('r1');
    expect(buildFinished()).toBe(true);
  });
});
