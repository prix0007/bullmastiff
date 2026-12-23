// UI audit round 12, group 1 (coach card placement): the card keeps an 8 px gap from the spotlight
// ring, stays off the parts a step names as its context (`clear`), and the finished card sits in a
// corner clear of the results and the top bar without scrolling the window. Measured in Brave.
import { test, expect } from '@playwright/test';
import { coach, ensureReady, resetTutorials } from './tutorials.helpers.js';

const SHOTS = 'test-results/round12-g1/';
const shot = (page, name) => page.screenshot({ path: `${SHOTS}${name}.png` });

async function ready(page, hash, width) {
  await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

async function primaryAction(page) {
  for (const id of ['coach-inline-show', 'coach-inline-next']) {
    const all = page.getByTestId(id);
    for (let i = 0; i < (await all.count()); i++) if (await all.nth(i).isVisible()) return all.nth(i);
  }
  const next = page.getByTestId('coach-next');
  return (await next.isVisible()) ? next : page.getByTestId('coach-show');
}

/** Run the open tutorial by its primary actions until `stop` (a progress text) or the finished card. */
async function showMeTo(page, stop = 'Finished') {
  let before = 0;
  for (let guard = 0; guard < 20; guard++) {
    const progress = (await page.getByTestId('coach-progress').textContent())?.trim() ?? '';
    if (progress === stop || progress === 'Finished') return before;
    before = await page.evaluate(() => window.scrollY);
    const moved = await (await primaryAction(page)).click({ timeout: 5_000 }).then(() => false, () => true);
    if (moved) continue;
    await expect(page.getByTestId('coach-progress')).not.toHaveText(progress, { timeout: 30_000 });
  }
  await expect(page.getByTestId('coach-progress')).toHaveText(stop);
}

/** In page: the card, the ring, the top bar and the first visible match of each selector (through shadow roots). */
function measure(sels) {
  const all = (sel, root = document, out = []) => {
    for (const el of root.querySelectorAll(sel)) out.push(el);
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) all(sel, el.shadowRoot, out);
    return out;
  };
  const box = (el) => {
    if (!el || !el.getClientRects().length) return null;
    const r = el.getBoundingClientRect();
    return r.width && r.height ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null;
  };
  const host = all('hud-coachmark')[0];
  const card = box(host?.shadowRoot?.querySelector('[data-testid="coach"]'));
  const spot = box(host?.shadowRoot?.querySelector('[data-testid="coach-spot"]'));
  const keep = {};
  for (const s of sels) keep[s] = all(s).map(box).find(Boolean) ?? null;
  return { card, spot, keep, topbar: box(document.querySelector('hud-app .topbar')), scrollY: window.scrollY, waiting: !!host?.shadowRoot?.querySelector('[data-testid="coach-waiting"]') };
}

/** Wait for the card to settle, then measure. */
async function settled(page, sels = []) {
  let r = await page.evaluate(measure, sels);
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(150);
    const next = await page.evaluate(measure, sels);
    const same = JSON.stringify(next.card) === JSON.stringify(r.card) && JSON.stringify(next.spot) === JSON.stringify(r.spot);
    r = next;
    if (same && r.card) break;
  }
  return r;
}

const meets = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
/** The clear space between two boxes (0 or less when they touch or overlap). */
const gap = (a, b) => Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);

function expectClear(r, label) {
  expect(r.card, `${label}: the card is shown`).not.toBeNull();
  if (r.spot) expect(gap(r.card, r.spot), `${label}: gap between the card ${JSON.stringify(r.card)} and the ring ${JSON.stringify(r.spot)}`).toBeGreaterThanOrEqual(8);
  for (const [sel, b] of Object.entries(r.keep)) if (b) expect(meets(r.card, b), `${label}: the card ${JSON.stringify(r.card)} covers ${sel} ${JSON.stringify(b)}`).toBe(false);
}

/** Steps to check: [tutorial, width, entry hash, progress text, selectors the card must keep clear of]. */
const STEPS = [
  ['outreach', 1440, '#outreach', 'Step 1 of 8', ['#contact-hint', '[data-testid="followups"]']],
  ['outreach', 1024, '#outreach', 'Step 2 of 8', []],
  ['outreach', 1024, '#outreach', 'Step 3 of 8', ['[data-testid="draft-editor"] textarea']],
  ['outreach', 1024, '#outreach', 'Step 6 of 8', ['[data-testid="followups"]']],
  ['jobs-feedback', 1440, '#jobs', 'Step 5 of 7', ['#jobs-dismissed .sub', '[data-testid="jobs-filtered"]']],
  ['jobs-feedback', 1024, '#jobs', 'Step 5 of 7', ['#jobs-dismissed .sub', '[data-testid="jobs-filtered"]']],
  ['settings-learning', 1024, '#settings-learning', 'Step 3 of 5', ['[data-testid="learning-note"]']],
  ['pipeline-board', 1024, '#pipeline', 'Step 3 of 4', ['[data-testid="col-applied"] ul', '[data-testid="col-offer"] h2']],
  ['letters', 1024, '#letters', 'Step 5 of 8', ['[data-testid="letter-state"]', '[data-testid="letter-render"]']],
  ['letters', 1440, '#letters', 'Step 7 of 8', ['[data-testid="letter-state"]', '[data-testid="letter-render"]', '[data-testid="letter-send"]']],
  ['letters', 1440, '#letters', 'Step 8 of 8', ['[data-testid="letter-state"]', '[data-testid="letter-render"]']],
  ['settings-privacy', 1024, '#settings-privacy', 'Step 3 of 5', ['[data-tutorial="privacy-export"]']],
  ['settings-connections', 1024, '#settings-connections', 'Step 2 of 5', ['[data-testid="claude-demo-state"]']],
];

/** Finished cards to check: [tutorial, width, entry hash, selectors the card must keep clear of]. */
const FINISHED = [
  ['jobs-search', 1024, '#jobs', ['[data-tutorial="job-fit"]', '[data-testid="job-why"]']],
  ['jobs-portals', 1024, '#jobs', ['[data-testid="portal-row"]']],
  ['outreach', 1024, '#outreach', ['[role="tablist"]', '[data-tutorial="connections-claude-status"]']],
  ['palette', 1024, '#pipeline', ['hud-state']],
];

test.describe('UI audit round 12, group 1: coach card placement', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });

  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
  });

  for (const [id, width, hash, step, keep] of STEPS) {
    test(`${id} ${step} at ${width}: an 8 px gap from the ring, and its context stays in view`, async ({ page }) => {
      test.setTimeout(4 * 60_000);
      await ready(page, hash, width);
      await page.goto(`/#tutorial/${id}`);
      await expect(coach(page)).toBeVisible();
      await showMeTo(page, step);
      await expect(page.getByTestId('coach-progress')).toHaveText(step);
      const r = await settled(page, keep);
      await shot(page, `${width}-${id}-${step.replace(/ /g, '')}`);
      expectClear(r, `${id} ${step}`);
      await page.keyboard.press('Escape');
    });
  }

  for (const [id, width, hash, keep] of FINISHED) {
    test(`${id} finished at ${width}: a corner clear of the results and the top bar, no scroll`, async ({ page }) => {
      test.setTimeout(4 * 60_000);
      await ready(page, hash, width);
      await page.goto(`/#tutorial/${id}`);
      await expect(coach(page)).toBeVisible();
      // The window scroll as the last step left it (a step may scroll its control into view).
      const before = await showMeTo(page);
      await expect(page.getByTestId('coach-progress')).toHaveText('Finished');
      const r = await settled(page, keep);
      await shot(page, `${width}-${id}-finished`);
      expect(r.scrollY, 'the window is not scrolled for the finished card').toBe(before);
      expect(r.topbar).not.toBeNull();
      expect(meets(r.card, r.topbar), `the finished card ${JSON.stringify(r.card)} covers the top bar`).toBe(false);
      expectClear(r, `${id} finished`);
      await page.getByTestId('coach-done').click();
    });
  }

  test('jobs-rerank step 4 shows once the reranked listing is there (no waiting card)', async ({ page }) => {
    test.setTimeout(4 * 60_000);
    await ready(page, '#jobs', 1024);
    await page.goto('/#tutorial/jobs-rerank');
    await expect(coach(page)).toBeVisible();
    await showMeTo(page, 'Step 4 of 6');
    await expect(page.getByTestId('coach-progress')).toHaveText('Step 4 of 6');
    const r = await page.evaluate(measure, ['[data-tutorial="job-reranked"]']);
    expect(r.waiting, 'the card says it is waiting for its control').toBe(false);
    expect(r.keep['[data-tutorial="job-reranked"]']).not.toBeNull();
    await page.keyboard.press('Escape');
  });

  test('first-resume "Read the ATS score" at 1024: Activity is closed, so the ATS detail shows', async ({ page }) => {
    test.setTimeout(5 * 60_000);
    await ready(page, '#resumes', 1024);
    await page.goto('/#tutorial/first-resume');
    await expect(coach(page)).toBeVisible();
    for (let guard = 0; guard < 20; guard++) {
      if ((await page.getByTestId('coach-title').textContent())?.trim() === 'Read the ATS score') break;
      const progress = (await page.getByTestId('coach-progress').textContent())?.trim() ?? '';
      const moved = await (await primaryAction(page)).click({ timeout: 5_000 }).then(() => false, () => true);
      if (!moved) await expect(page.getByTestId('coach-progress')).not.toHaveText(progress, { timeout: 30_000 });
    }
    await expect(page.getByTestId('coach-title')).toHaveText('Read the ATS score');
    await expect(page.locator('hud-activity')).toHaveAttribute('data-open', 'false');
    await shot(page, '1024-first-resume-ats');
    await page.keyboard.press('Escape');
  });
});
