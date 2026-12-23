// UI audit round 13, group 2 (catalogue step hints) in Brave: b6-1, b6-2, b6-3 (Outreach), b5-1
// (Letters step 4), b3-1 (Learning retrain), b3-3 (Save this search step 3), b4-1 (Watch the build)
// and b4-3 (Profile bullet rows). The step data rules are frontend/src/tutorials/catalogue/round13-g2.test.ts.
import { test, expect } from '@playwright/test';
import { ensureReady, expectStep, resetTutorials } from './tutorials.helpers.js';

async function start(page, id, width = 1024) {
  await page.setViewportSize({ width, height: width === 1024 ? 768 : 900 });
  await page.goto('/#jobs');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await page.goto(`/#tutorial/${id}`);
  await expect(page.getByTestId('coach')).toBeVisible();
}

const show = (p) => p.getByTestId('coach-show').click();
const next = (p) => p.getByTestId('coach-next').click();

/**
 * In page: which of `sels` (the first visible match of each, through shadow roots) the coach card
 * meets, as "selector l,t-r,b"; with the card's own box.
 */
function meets([sels, every]) {
  const all = (sel, root = document, out = []) => {
    for (const el of root.querySelectorAll(sel)) out.push(el);
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) all(sel, el.shadowRoot, out);
    return out;
  };
  const card = all('hud-coachmark')[0]?.shadowRoot?.querySelector('[data-testid="coach"]');
  if (!card) return { card: null, hits: ['no card'] };
  const c = card.getBoundingClientRect();
  const hits = [];
  for (const sel of sels) {
    const shown = all(sel).filter((e) => e.getClientRects().length);
    for (const el of every ? shown : shown.slice(0, 1)) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (c.left < r.right && r.left < c.right && c.top < r.bottom && r.top < c.bottom) hits.push(`${sel} ${Math.round(r.left)},${Math.round(r.top)}-${Math.round(r.right)},${Math.round(r.bottom)}`);
    }
  }
  return { card: { left: Math.round(c.left), top: Math.round(c.top), right: Math.round(c.right), bottom: Math.round(c.bottom) }, hits };
}

/** The settled card meets none of `sels` (the first visible match of each, or `every` match). */
async function expectClearOf(page, sels, what, every = false) {
  let r = null;
  let prev = '';
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(150);
    r = await page.evaluate(meets, [sels, every]);
    const key = JSON.stringify(r.card);
    if (key === prev && r.card) break;
    prev = key;
  }
  expect(r.hits, `${what}: the card ${JSON.stringify(r.card)} covers`).toEqual([]);
}

const CONTACT = ['[data-testid="contact-name"]', '[data-testid="contact-email"]', '[data-testid="contact-role"]'];

test.describe('UI audit round 13, group 2', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });
  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
  });

  test('b6-1, b6-2, b6-3: Outreach at 1024 keeps the contact fields, the draft body and the Gmail form in view', async ({ page }) => {
    await start(page, 'outreach');
    await expectStep(page, 1, 8, 'Add the demo contact');
    await expectClearOf(page, CONTACT, 'step 1');
    await show(page);
    await expectStep(page, 2, 8, 'Click Draft email');
    await show(page);
    await expectStep(page, 3, 8, 'Click Polish with Claude');
    await show(page);
    await expectStep(page, 4, 8, 'Check Attach the tailored resume');
    await show(page);
    await expectStep(page, 5, 8, 'Click Send…');
    await show(page);
    await expectStep(page, 6, 8, 'Press the named confirm');
    await expectClearOf(page, ['[data-testid="draft-body"]'], 'step 6');
    await page.getByTestId('draft-send-confirm').click();
    await expectStep(page, 7, 8, 'Read the follow-ups due');
    await expectClearOf(page, CONTACT, 'step 7');
    await next(page);
    await expectStep(page, 8, 8, 'Open the mail settings');
    await show(page);
    await expect(page.getByTestId('coach-progress')).toHaveText('Finished');
    await expect(page.getByTestId('gmail-status')).toBeVisible();
    await expectClearOf(page, ['[data-testid="gmail-status"]', '[data-tutorial="connections-cap"]', '[data-tutorial="connections-follow-up"]', '[data-testid="gmail-disconnect"]'], 'finished');
    await page.getByTestId('coach-done').click();
  });

  test('b5-1: Letters step 4 (Preview PDF) at 1024 keeps Send for review and the letter state in view', async ({ page }) => {
    await start(page, 'letters');
    await show(page);
    await expectStep(page, 2, 8, 'Click Draft letter');
    await show(page);
    await expectStep(page, 3, 8, 'Change a sentence in the letter');
    await show(page);
    await expectStep(page, 4, 8, 'Click Preview PDF');
    await expectClearOf(page, ['[data-testid="letter-state"]', '[data-testid="letter-send"]'], 'step 4');
    await page.keyboard.press('Escape');
  });

  test('b3-1: Learning: a second Show me on the demo retrain does not start another one; the result stays in view', async ({ page }) => {
    await start(page, 'settings-learning');
    await next(page);
    await expectStep(page, 2, 5, 'Click Retrain now');
    await show(page);
    await expect(page.getByTestId('learning-retrain')).toHaveAttribute('aria-busy', 'true');
    // The learner presses Show me again while the demo retrain runs.
    await page.getByTestId('coach-show').dispatchEvent('click');
    await expectStep(page, 3, 5, 'Turn on Use learned ranking');
    await expect(page.getByTestId('learning-decision')).toContainText('Demo:');
    // The retrain is over: no second one runs ("Retraining… 0s" forever).
    await page.waitForTimeout(1500);
    await expect(page.getByTestId('learning-retrain')).toHaveAttribute('aria-busy', 'false', { timeout: 3000 });
    await expect(page.getByTestId('learning-cancel')).toBeHidden({ timeout: 1000 });
    await expectClearOf(page, ['[data-testid="learning-decision"]'], 'step 3');
    await page.keyboard.press('Escape');
  });

  test('b3-3: Save this search step 3 shows once the saved list has the search just saved', async ({ page }) => {
    await start(page, 'jobs-save-search', 1440);
    await show(page);
    await expectStep(page, 2, 5, 'Save this search');
    await show(page);
    await expectStep(page, 3, 5, 'Press Run now');
    // At the moment step 3 shows, the list is rendered with the new search first, not loading.
    const first = page.getByTestId('saved-row').first();
    await expect(first).toHaveAttribute('data-id', /^tutorial-new-search-/, { timeout: 1 });
    await expect(page.getByTestId('coach')).toHaveAttribute('data-target-selector', /saved-run/);
    await page.keyboard.press('Escape');
  });

  test('b4-1: Watch the build at 1024: Show me keeps Activity closed, and the step ends when the build is done', async ({ page }) => {
    await start(page, 'first-resume');
    await show(page);
    await expectStep(page, 2, 6, 'Paste the demo job description');
    await show(page);
    await expectStep(page, 3, 6, 'Click Launch');
    await show(page);
    await expectStep(page, 4, 6, 'Watch the build');
    // In page, every 50 ms until the step changes: was Activity ever opened, did the card ever wait
    // for a control that is gone (the in-flight row, once the build is done)?
    const seen = page.evaluate(
      () =>
        new Promise((resolve) => {
          const deep = (sel, root = document) => {
            const hit = root.querySelector(sel);
            if (hit) return hit;
            for (const el of root.querySelectorAll('*')) if (el.shadowRoot) {
              const inner = deep(sel, el.shadowRoot);
              if (inner) return inner;
            }
            return null;
          };
          const out = { activity: false, waiting: false };
          const end = Date.now() + 20000;
          const tick = () => {
            const card = deep('hud-coachmark')?.shadowRoot?.querySelector('[data-testid="coach"]');
            const title = card?.querySelector('[data-testid="coach-title"]')?.textContent?.trim();
            if (deep('hud-activity')?.dataset.open === 'true') out.activity = true;
            if (title === 'Watch the build' && /Waiting for this control/.test(card?.textContent ?? '')) out.waiting = true;
            if (title === 'Read the ATS score' || Date.now() > end) resolve(out);
            else setTimeout(tick, 50);
          };
          tick();
        }),
    );
    await show(page);
    expect(await seen, 'Activity stays closed, and the card never waits for a gone control').toEqual({ activity: false, waiting: false });
    await expectStep(page, 5, 6, 'Read the ATS score');
    await page.keyboard.press('Escape');
  });

  test('b4-3: Profile steps 4 and 5 at 1024 keep the bullet rows in view', async ({ page }) => {
    await start(page, 'settings-profile');
    await show(page);
    await expectStep(page, 2, 7, 'Change the headline text');
    await show(page);
    await expectStep(page, 3, 7, 'Click Save everywhere');
    await show(page);
    await expectStep(page, 4, 7, 'Click Pin on a bullet');
    await expectClearOf(page, ['.pitem.bullet .ptext'], 'step 4', true);
    await show(page);
    await expectStep(page, 5, 7, 'Add a bullet');
    await expectClearOf(page, ['.pitem.bullet .ptext'], 'step 5', true);
    await page.keyboard.press('Escape');
  });
});
