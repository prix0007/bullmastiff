// "Go to item from assistant doesn't work" (the user, 2026-12-08). Go to item on an assistant card
// opens the item's stage through the router, waits for it to load, then shows the item:
// - from Jobs, an accepted summary edit lands on Settings → Profile with that summary focused and
//   outlined (side panel at 1440, drawer at 390);
// - after an add is accepted, Go to item is the new headline;
// - a mission line card, from Jobs, opens the mission in Resumes with its line focused;
// - a letter card opens that letter in Letters.
// The fake assistant answers (RESUME_FAKE_ASSISTANT); every change is undone.
import { test, expect } from '@playwright/test';
import { ensureReady } from './tutorials.helpers.js';
import { ensureApplication } from './port-c.helpers.js';

const SHOTS = 'test-results/goto/';

async function ready(page, hash, width) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

async function ask(page, text) {
  if (!(await page.getByTestId('assistant-input').isVisible())) await page.getByTestId('assistant-toggle').click();
  await expect(page.locator('hud-assistant')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('assistant-new').click();
  await page.getByTestId('assistant-input').fill(text);
  await page.getByTestId('assistant-send').click();
  const card = page.getByTestId('assistant-card').last();
  await expect(card).toBeVisible({ timeout: 30_000 });
  return card;
}

test.describe.serial('Go to item', () => {
  let appId;
  test.beforeAll(async ({ request }) => {
    test.setTimeout(180_000);
    await ensureReady(request);
    appId = await ensureApplication(request);
  });

  for (const width of [1440, 390]) {
    test(`${width}: from Jobs, an accepted summary edit goes to Settings → Profile, the summary focused and outlined`, async ({ page }) => {
      await ready(page, '#jobs', width);
      const card = await ask(page, 'Tighten my summary');
      await card.getByTestId('assistant-accept').click();
      await expect(card.getByTestId('assistant-undo')).toBeVisible();
      await card.getByTestId('assistant-goto').click();
      await expect(page).toHaveURL(/#settings-profile$/);
      const item = page.locator('.pitem[data-id="summary/0"]');
      await expect(item.getByTestId('pitem-edit')).toBeFocused();
      await expect(item).toHaveClass(/improve-target/);
      await page.screenshot({ path: `${SHOTS}${width}-summary.png` });
      // Undo the demo edit (the drawer closed at 390: open it again).
      if (!(await page.getByTestId('assistant-input').isVisible())) await page.getByTestId('assistant-toggle').click();
      await page.getByTestId('assistant-card').last().getByTestId('assistant-undo').click();
      await expect(page.getByTestId('assistant-card').last().getByTestId('assistant-accept')).toBeVisible();
    });
  }

  test('1440: after an add is accepted, Go to item is the new headline', async ({ page }) => {
    await ready(page, '#jobs', 1440);
    const card = await ask(page, 'Add a headline: Demo Goto Analyst (Sample)');
    await expect(card.getByTestId('assistant-goto')).toHaveCount(0);
    await card.getByTestId('assistant-accept').click();
    await card.getByTestId('assistant-goto').click();
    await expect(page).toHaveURL(/#settings-profile$/);
    const item = page.locator('.pitem', { hasText: 'Demo Goto Analyst (Sample)' });
    await expect(item.getByTestId('pitem-edit')).toBeFocused();
    await page.getByTestId('assistant-card').last().getByTestId('assistant-undo').click();
    await expect(page.locator('.pitem', { hasText: 'Demo Goto Analyst (Sample)' })).toHaveCount(0);
  });

  for (const width of [1440, 390]) {
    test(`${width}: a mission line card, from Jobs, opens the mission in Resumes with the line focused`, async ({ page }) => {
      await ready(page, '#resumes', width);
      await page.getByTestId('mission-log').locator(`[data-app-id="${appId}"]`).getByTestId('open-btn').click();
      const card = await ask(page, 'Make my top bullet punchier.');
      await expect(card).toContainText(/Edit a line/);
      if (width >= 1024) {
        await page.getByTestId('nav-jobs').click();
        await expect(page).toHaveURL(/#jobs/);
      }
      await card.getByTestId('assistant-goto').click();
      await expect(page).toHaveURL(/#resumes/);
      await expect(page.locator('.doc-line:focus')).toHaveCount(1, { timeout: 30_000 });
      await page.screenshot({ path: `${SHOTS}${width}-mission-line.png` });
    });
  }

  test('1440: a letter card opens the letter', async ({ page, request }) => {
    const bullets = await (await request.get('/api/profile/bullets')).json();
    const rec = await (await request.post('/api/recommenders', { data: { name: 'Goto Example', email: 'goto@example.org', title: 'Demo Manager', org: 'Example Org', relationship: 'my demo manager', known_since: '2020', notes: '', evidence: [bullets[0].id] } })).json();
    const letter = await (await request.post('/api/letters/generate', { data: { recommender_id: rec.id } })).json();
    await ready(page, `#/letters/letter/${letter.id}`, 1440);
    await expect(page.getByTestId('letter-body')).toBeVisible();
    const card = await ask(page, 'Improve this letter: tighten it and make it more specific. Use only what my recommender witnessed and keep their voice.');
    await page.getByTestId('nav-jobs').click();
    await card.getByTestId('assistant-goto').click();
    await expect(page).toHaveURL(/#\/?letters/);
    await expect(page.locator(`[data-letter-id="${letter.id}"][aria-current="true"], [data-letter-id="${letter.id}"].on`).first()).toBeVisible();
    await expect(page.getByTestId('letter-body')).toHaveValue(letter.body.slice(0, 20) ? new RegExp(letter.body.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) : /./);
    await request.delete(`/api/recommenders/${rec.id}`);
  });
});
