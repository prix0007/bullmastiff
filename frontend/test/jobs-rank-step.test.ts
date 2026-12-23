// improve-job-search Track C (task 3.3, D17-D18): the "Ranking with Claude…" step shown instead of
// rows. One status (announced once, the ticking seconds hidden from screen readers), a labelled
// native progress bar, "Show without Claude", what is sent, and the tutorial busy text.
import { afterEach, describe, expect, it } from 'vitest';
import '../src/stages/jobs/jobs-rank-step';
import type { HudRankStep } from '../src/stages/jobs/jobs-rank-step';
import { mount, settle } from './helpers';

afterEach(() => {
  document.body.innerHTML = '';
});

async function step() {
  const el = await mount<HudRankStep>('<hud-rank-step></hud-rank-step>');
  el.plan = { will_run: true, skipped: null, top_n: 20, cached: 14, to_send: 6, timeout_ms: 20000, usage: { used: 3, cap: 20 }, applied: null };
  el.found = 48;
  el.started = Date.now() - 5000;
  await settle(el);
  return el;
}

describe('hud-rank-step', () => {
  it('states the plan, the elapsed time against the limit and what is sent', async () => {
    const el = await step();
    const root = el.shadowRoot!;
    const box = root.querySelector('[data-testid="jobs-rank-step"]')!;
    // Not a live region (review round 1): Jobs announces the step once when it starts.
    expect(box.hasAttribute('role')).toBe(false);
    expect(box.getAttribute('data-tutorial-busy')).toBe('Ranking the results with Claude…');
    expect(box.textContent).toContain('Ranking with Claude…');
    expect(box.textContent).toContain('Found 48 · ranking the top 20 (14 saved, 6 new)');
    expect(box.textContent).toContain('Sends listing text and a profile summary without your name or contacts');
    const bar = root.querySelector<HTMLProgressElement>('progress[data-testid="jobs-rank-step-progress"]')!;
    expect(bar.getAttribute('aria-label')).toBe('Ranking progress, up to 20 s');
    expect(Number(bar.max)).toBe(1);
    expect(Number(bar.value)).toBeGreaterThan(0.2);
    // The seconds tick visually; screen readers hear the status once.
    expect(root.querySelector('.elapsed')!.getAttribute('aria-hidden')).toBe('true');
  });

  it('"Show without Claude" is a button that fires rank-skip', async () => {
    const el = await step();
    const skip = el.shadowRoot!.querySelector<HTMLButtonElement>('[data-testid="jobs-rank-step-skip"]')!;
    expect(skip.tagName).toBe('BUTTON');
    expect(skip.classList.contains('btn')).toBe(true);
    expect(skip.textContent).toContain('Show without Claude');
    let fired = 0;
    el.addEventListener('rank-skip', () => fired++);
    skip.click();
    expect(fired).toBe(1);
  });

  it('offers to turn the ranking off in the Preferences drawer (rank-prefs)', async () => {
    const el = await step();
    const off = el.shadowRoot!.querySelector<HTMLButtonElement>('[data-testid="jobs-rank-step-off"]')!;
    expect(off.getAttribute('aria-haspopup')).toBe('dialog');
    let fired = 0;
    el.addEventListener('rank-prefs', () => fired++);
    off.click();
    expect(fired).toBe(1);
  });
});
