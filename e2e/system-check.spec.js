// desktop-core-portable 8.2 and 9.1: Settings → Privacy & data → System check shows the
// GET /api/system report (the same one `resume doctor` prints) as a list with a text status per
// row, the data folder with Copy path, and Copy report. The report is redacted: no email address,
// no home folder name.
import { test, expect } from '@playwright/test';
import { ensureReady } from './tutorials.helpers.js';

test('privacy tab lists the system check with a text status per row', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await ensureReady(page.request);
  await page.goto('/#settings-privacy');
  await expect(page.getByRole('tab', { name: 'Privacy & data' })).toHaveAttribute('aria-selected', 'true');

  const card = page.getByTestId('system-check');
  await expect(card.getByRole('heading', { name: 'System check' })).toBeVisible();
  await expect(card.getByTestId('system-summary')).toHaveText(/passed|warning|problem/);
  const rows = card.getByTestId('system-check-row');
  expect(await rows.count()).toBeGreaterThanOrEqual(10);
  for (const s of await card.getByTestId('system-check-status').allTextContents()) expect(['OK', 'Warning', 'Problem']).toContain(s.trim());
  await expect(card.locator('[data-check="data_dir"]')).toContainText('Data folder');
  await expect(card.getByTestId('system-data-folder')).toBeVisible();

  // Copy report: plain text, redacted.
  await card.getByTestId('system-copy').getByRole('button').click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('Bullmastiff system check');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('[OK] Data folder');
  expect(copied).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
  expect(copied).not.toMatch(/\/Users\/[^~/\s]+/);

  // Check again keeps the list (busy, then the fresh report).
  await card.getByTestId('system-recheck').getByRole('button', { name: 'Check again' }).click();
  await expect(card.getByTestId('system-summary')).toHaveText(/passed|warning|problem/);
});

test('GET /api/system is the redacted report', async ({ page }) => {
  await ensureReady(page.request);
  const r = await page.request.get('/api/system');
  expect(r.ok()).toBeTruthy();
  const body = await r.json();
  const ids = body.checks.map((c) => c.id);
  for (const id of ['data_dir', 'database', 'tool:tectonic', 'pdf_text', 'keyring', 'browser', 'ai_provider', 'gmail']) expect(ids).toContain(id);
  const text = JSON.stringify(body);
  expect(text).not.toContain('test.user@example.com');
  expect(text).not.toMatch(/\/Users\/[^~/"]+/);
});
