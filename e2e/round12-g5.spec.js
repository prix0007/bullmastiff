// Round 12, G5 (Letters): audit a5-2. The real app refuses a recommender with only a name and an
// email on the client, field by field (no request, no Retry); the Letters tutorial's Show me fills
// every field the server requires, and its sandbox refuses what the real app refuses.
import { test, expect } from '@playwright/test';
import { ensureReady, expectStep } from './tutorials.helpers.js';

test.beforeEach(async ({ request }) => {
  await ensureReady(request);
});

async function onLetters(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#letters');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('rec-name')).toBeVisible();
}

test('a5-2: name and email alone are refused per field before any request, without Retry', async ({ page }) => {
  await onLetters(page);
  const posts = [];
  page.on('request', (r) => r.method() === 'POST' && r.url().includes('/api/recommenders') && posts.push(r.url()));
  for (const id of ['rec-name', 'rec-email', 'rec-title', 'rec-org', 'rec-relationship', 'rec-since']) await expect(page.getByTestId(id)).toHaveAttribute('aria-required', 'true');
  await page.getByTestId('rec-name').fill('Sam Lee');
  await page.getByTestId('rec-email').fill('sam@example.org');
  await page.getByTestId('rec-save').click();
  await expect(page.getByTestId('rec-title')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByTestId('rec-title')).toBeFocused();
  await expect(page.locator('#rec-title-error')).toContainText(/title/i);
  await expect(page.getByTestId('view-letters').locator('.retry')).toHaveCount(0);
  expect(posts).toEqual([]);
});

test('a5-2: the Letters tutorial Show me fills every required field and saves the demo recommender', async ({ page }) => {
  await onLetters(page);
  await page.goto('/#tutorial/letters');
  await expectStep(page, 1, 8, 'Add the demo recommender');
  await expect(page.getByTestId('coach')).toContainText('Demo engineering lead');
  await page.getByTestId('coach-show').click();
  await expectStep(page, 2, 8, 'Click Draft letter');
  await expect(page.getByTestId('recommenders')).toContainText('Demo engineering lead, Sample Studio');
  await page.keyboard.press('Escape');
});

test('a5-2: in the tutorial sandbox, name and email alone are refused the same way', async ({ page }) => {
  await onLetters(page);
  await page.goto('/#tutorial/letters');
  await expectStep(page, 1, 8, 'Add the demo recommender');
  await page.getByTestId('rec-name').fill('Alex Demo');
  await page.getByTestId('rec-email').fill('alex@demo.example.com');
  await page.getByTestId('rec-save').click();
  await expect(page.getByTestId('rec-title')).toHaveAttribute('aria-invalid', 'true');
  await expectStep(page, 1, 8, 'Add the demo recommender');
  await page.keyboard.press('Escape');
});
