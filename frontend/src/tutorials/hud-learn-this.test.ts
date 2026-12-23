import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deep, fakeFetch } from '../../test/fake-fetch';
import { account } from '../lib/account';
import { primaryFor } from './catalogue';
import { interactiveCount, stepNumber } from './engine';
import { progressStore } from './progress';
import { offerTutorialResume, RESUME_OFFER_MS, RESUME_TOAST_KEY, type HudLearnThis } from './hud-learn-this';
import { TOAST_TIMEOUTS, toasts } from '../lib/toast';
import { tutorialRunner } from './runner';

async function loadProgress(progress: Record<string, { status: string; step: number }> = {}): Promise<void> {
  fakeFetch({ 'GET /api/tutorials/progress': () => ({ v: 1, progress, nudges: [] }), 'PUT /api/tutorials/progress': (b) => b });
  await progressStore.load();
}

async function mountLearn(area: string): Promise<HudLearnThis> {
  const el = document.createElement('hud-learn-this');
  el.area = area;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

beforeEach(() => {
  progressStore.reset();
  document.body.innerHTML = '<div id="sr-status" role="status" aria-live="polite"></div>';
});
afterEach(() => {
  document.body.innerHTML = '';
  progressStore.reset();
  account.set(undefined);
});

// The Learn this menu is sl-dropdown + sl-menu since polish G9: its markup is in polish-g9.test.ts and
// its keyboard behaviour (roving tabindex, Home/End, Esc, Tab, outside click) in e2e/polish-g9.spec.js
// and e2e/round12-g2.spec.js, since Shoelace's popup and focus need a real browser.

describe('Learn this in-progress state (round 12, a0-5)', () => {
  it('says "resumes at step n of m" to screen readers, not only in the title', async () => {
    const t = primaryFor('jobs')!;
    await loadProgress({ [t.id]: { status: 'in_progress', step: 2 } });
    const el = await mountLearn('jobs');
    const btn = deep<HTMLButtonElement>(el.shadowRoot!, '[data-testid="learn-this"]')!;
    const ids = (btn.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    const desc = ids.map((id) => el.shadowRoot!.getElementById(id)?.textContent ?? '').join(' ');
    expect(desc).toContain(`resumes at step ${stepNumber(t, 2)} of ${interactiveCount(t)}`);
  });
});

describe('Tutorial nudge Dismiss (round 12, a0-1)', () => {
  it('moves focus to the Learn this button, not body', async () => {
    await loadProgress();
    account.set({ name: 'A', email: 'a@example.com', tour_done: true });
    const host = document.createElement('div');
    document.body.append(host);
    const sr = host.attachShadow({ mode: 'open' });
    sr.innerHTML = '<div class="stage-head"><h1 tabindex="-1">Jobs</h1><hud-learn-this area="jobs"></hud-learn-this></div><hud-tutorial-nudge area="jobs"></hud-tutorial-nudge>';
    const nudge = sr.querySelector('hud-tutorial-nudge') as HTMLElement & { updateComplete: Promise<unknown> };
    await nudge.updateComplete;
    const dismiss = deep<HTMLButtonElement>(nudge.shadowRoot!, '[data-testid="nudge-dismiss"]')!;
    expect(dismiss).toBeTruthy();
    dismiss.focus();
    dismiss.click();
    await nudge.updateComplete;
    expect(deep(nudge.shadowRoot!, '[data-testid="tutorial-nudge"]')).toBeNull();
    const lt = sr.querySelector('hud-learn-this')!;
    expect(sr.activeElement).toBe(lt);
    expect(lt.shadowRoot!.activeElement?.getAttribute('data-testid')).toBe('learn-this');
  });
});

describe('The resume offer toast (round 13, b6-5)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    toasts.clear();
  });

  it('offers the most recent in-progress tutorial, points to Learn this, and leaves after RESUME_OFFER_MS', async () => {
    const t = primaryFor('outreach')!;
    await loadProgress({ [t.id]: { status: 'in_progress', step: 0 } });
    vi.useFakeTimers();
    expect(offerTutorialResume(null)).toBe(true);
    const shown = toasts.list().find((x) => x.key === RESUME_TOAST_KEY)!;
    expect(shown.message).toContain(`Continue the ${t.title} tutorial? Step ${stepNumber(t, 0)} of ${interactiveCount(t)}.`);
    expect(shown.message).toContain('Learn this');
    expect(shown.action?.label).toBe('Resume');
    expect(RESUME_OFFER_MS).toBeLessThan(TOAST_TIMEOUTS.action);
    vi.advanceTimersByTime(RESUME_OFFER_MS - 1);
    expect(toasts.list().some((x) => x.key === RESUME_TOAST_KEY)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(toasts.list().some((x) => x.key === RESUME_TOAST_KEY)).toBe(false);
  });

  it('offers nothing when no tutorial is in progress', async () => {
    await loadProgress();
    expect(offerTutorialResume(null)).toBe(false);
    expect(toasts.list()).toHaveLength(0);
  });

  it('starting from Learn this clears the offer (the learner took it)', async () => {
    const t = primaryFor('outreach')!;
    await loadProgress({ [t.id]: { status: 'in_progress', step: 0 } });
    const start = vi.spyOn(tutorialRunner, 'start').mockResolvedValue();
    offerTutorialResume(null);
    const el = await mountLearn('outreach');
    deep<HTMLButtonElement>(el.shadowRoot!, '[data-testid="learn-this"]')!.click();
    expect(start).toHaveBeenCalledWith(t.id, expect.anything());
    expect(toasts.list().some((x) => x.key === RESUME_TOAST_KEY)).toBe(false);
  });
});

describe('Tutorial nudges after setup without the tour (fr-setup review)', () => {
  it('shows the nudge for a finished setup whose tour never ran (setup_done, tour_done false)', async () => {
    await loadProgress();
    account.set({ name: 'A', email: 'a@example.com', tour_done: false, setup_done: true });
    const host = document.createElement('div');
    document.body.append(host);
    const sr = host.attachShadow({ mode: 'open' });
    sr.innerHTML = '<hud-tutorial-nudge area="jobs"></hud-tutorial-nudge>';
    const nudge = sr.querySelector('hud-tutorial-nudge') as HTMLElement & { updateComplete: Promise<unknown> };
    await nudge.updateComplete;
    expect(deep(nudge.shadowRoot!, '[data-testid="tutorial-nudge"]')).toBeTruthy();
    host.remove();
  });
});
