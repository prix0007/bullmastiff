// Round 12, G5 (audit a5-2): the Letters sandbox refuses a recommender the real server refuses,
// and the Letters tutorial asks for (and Show me fills) every field the server requires.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api';
import { lettersApi } from '../src/lib/outreach-api';
import { sandbox } from '../src/tutorials/sandbox';
import { tutorialById } from '../src/tutorials/catalogue';
import { DEMO_RECOMMENDER } from '../src/tutorials/demo-data';
import { validateRecommender } from '../src/stages/letters/logic';

let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchSpy);
  sandbox.delayMs = 0;
});
afterEach(() => {
  sandbox.stop();
  vi.unstubAllGlobals();
});

const full = { name: 'Alex Demo', email: 'alex@demo.example.com', title: 'Demo engineering lead', org: 'Sample Studio', relationship: 'Demo manager', known_since: '2023', notes: '', evidence: [] as string[] };

describe('Letters sandbox: the same rules as the real server', () => {
  it('a recommender with only name and email is refused with the server message, like the real app', async () => {
    sandbox.start();
    const err = await lettersApi.addRecommender({ ...full, title: '', org: '', relationship: '', known_since: '' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(400);
    expect((err as ApiError).message).toBe('title is required');
    expect((await lettersApi.overview()).recommenders).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('an update is checked the same way; a complete recommender is accepted', async () => {
    sandbox.start();
    const r = await lettersApi.addRecommender(full);
    const err = await lettersApi.updateRecommender(r.id, { ...full, email: 'nope' }).catch((e: unknown) => e);
    expect((err as ApiError).status).toBe(400);
    expect((err as ApiError).message).toBe('not a valid email address');
  });

  it('the demo recommender passes the real rules', () => {
    expect(validateRecommender({ notes: '', ...DEMO_RECOMMENDER })).toEqual({});
  });
});

describe('Letters tutorial: step text names every required field', () => {
  it('the recommender step asks for title, organization, relationship and since', () => {
    const step = tutorialById('letters')!.steps.find((s) => s.id === 'recommender') as { detail: string };
    expect(step.detail).toContain(DEMO_RECOMMENDER.title);
    expect(step.detail).toContain(DEMO_RECOMMENDER.org);
    expect(step.detail).toMatch(/how they know you/i);
    expect(step.detail).toMatch(/known since/i);
  });
});
