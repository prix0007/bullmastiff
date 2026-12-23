// workable-smartrecruiters-api-intake: a pasted Workable posting link is read from the Workable API
// (here the fixture server, through RESUME_JOBSEARCH_BASE) with no page fetch and no browser tab.
// Fictional company only (Tideway Labs, tests/fixtures/jobs/search/workable-tidewaydemo-*.json).
import { test, expect } from '@playwright/test';
import { hud } from './ui.js';
import { ensureAccount } from './port-c.helpers.js';
import { resetSharedState } from './tutorials.helpers.js';

const LINK = 'https://apply.workable.com/tidewaydemo/j/TW77DEMO01/';

test.beforeAll(async ({ request }) => {
  await ensureAccount(request);
  await resetSharedState(request);
});

test('a pasted Workable link opens the job from the Workable API', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto(hud('/'));
  await page.getByTestId('url-input').fill(LINK);
  await page.getByTestId('launch-btn').click();

  const log = page.getByTestId('telemetry-log');
  await expect(log).toContainText('Extraction eval [workable-api]');
  await expect(log).not.toContainText('Falling back to the browser');
  await expect(log).toContainText('Mission complete', { timeout: 150_000 });
  await expect(page.getByTestId('source-info')).toContainText('workable-api');

  const row = page.getByTestId('mission-log').locator('[data-app-id="senior-frontend-engineer-tideway-labs"]');
  await expect(row).toBeVisible();
  await expect(row.getByTestId('source-link')).toHaveAttribute('href', LINK);

  // jd-cleaning: the saved JD opens from the source line, by keyboard too.
  const toggle = page.getByTestId('source-info').getByTestId('jd-view-toggle');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const box = await toggle.boundingBox();
  expect(box.height).toBeGreaterThanOrEqual(24);
  await expect(page.getByTestId('source-info').getByTestId('jd-text')).toContainText('Tideway');
});
