// p4 T4a review: the Jobs Preferences drawer hands its unsaved draft to the stage on close and
// gets it back on the next open (the form itself is not kept mounted: Settings has the same form,
// and two mounted copies would mean two drafts and duplicate test ids).
import { afterEach, describe, expect, it } from 'vitest';
import { deep, fakeFetch, until } from './fake-fetch';
import '../src/stages/jobs/jobs-prefs';
import type { HudJobsPrefs } from '../src/stages/jobs/jobs-prefs';
import type { Prefs } from '../src/stages/settings/prefs-model';

const saved: Prefs = {
  remote_ok: true,
  remote_only: false,
  locations: [],
  seniority_min: null,
  seniority_max: null,
  exclude_title_words: [],
  exclude_companies: [],
  salary_floor: null,
  weights: { skill_coverage: 0.5 },
};

async function mountPrefs(restore?: unknown): Promise<HudJobsPrefs> {
  fakeFetch({ 'GET /api/preferences': () => ({ preferences: saved, saved: true, defaults: saved, levels: ['junior', 'senior'], currencies: ['USD'] }) });
  const el = document.createElement('hud-jobs-prefs') as HudJobsPrefs;
  if (restore !== undefined) (el as unknown as { restore: unknown }).restore = restore;
  document.body.append(el);
  await until(() => expect(deep(el.shadowRoot!, '[data-testid="prefs-titles"]')).not.toBeNull());
  return el;
}

describe('inline Preferences: the draft outlives the drawer', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('a clean form is not dirty and hands back no draft', async () => {
    const el = await mountPrefs();
    expect(el.dirty).toBe(false);
    expect(el.takeDraft()).toBeNull();
  });

  it('a restored draft is shown, flagged unsaved, and handed back on the next close', async () => {
    const draft = { ...saved, exclude_title_words: ['intern'] };
    const el = await mountPrefs({ draft, salaryRaw: '' });
    expect(el.dirty).toBe(true);
    expect(deep(el.shadowRoot!, '[data-testid="prefs-titles"]')!.textContent).toContain('intern');
    // The state line is in the Jobs drawer footer now (polish merge); the host exposes its text.
    expect(el.stateText).toBe('Unsaved changes');
    expect(el.takeDraft()?.draft.exclude_title_words).toEqual(['intern']);
  });

  it('before the form has loaded, takeDraft says "unknown" (undefined), so the host keeps what it had', () => {
    fakeFetch({ 'GET /api/preferences': () => new Promise(() => {}) });
    const el = document.createElement('hud-jobs-prefs') as HudJobsPrefs;
    document.body.append(el);
    expect(el.takeDraft()).toBeUndefined();
  });
});
