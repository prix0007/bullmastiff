// Round 13, group 10: a demo action cancelled because the tutorial ended left hud-busy-button stuck
// on "Exporting… Ns" with aria-busy (sandbox.ts throws ApiError{kind:'aborted'} when the sandbox
// stops under a demo answer; the button took it for its own Cancel and never settled).
import { test, expect } from '@playwright/test';
import { ensureReady, resetTutorials } from './tutorials.helpers.js';

test.describe('round 13 g10: a busy button settles when the tutorial ends under it', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
    await resetTutorials(request);
  });

  test('Export my data, then Exit tutorial at once: the real Export button is idle again', async ({ page }) => {
    const downloads = [];
    page.on('download', (d) => downloads.push(d.suggestedFilename()));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#settings-privacy');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await page.evaluate(() => (location.hash = '#tutorial/settings-privacy'));
    await expect(page.getByTestId('coach-progress')).toBeVisible();

    const btn = page.getByTestId('export-btn').getByRole('button', { name: /Export/ }).first();
    await btn.click();
    await expect(btn).toHaveAttribute('aria-busy', 'true');
    // End the tutorial while the demo answer (700 ms) is still on its way.
    await page.getByTestId('coach-exit').click();
    await expect(page.getByTestId('coach')).toHaveCount(0);
    await expect(page.getByTestId('tutorial-banner')).toHaveCount(0);

    const main = page.getByTestId('export-btn').locator('button.main');
    await expect(main).toHaveAttribute('aria-busy', 'false');
    await expect(main).toHaveText(/Export my data/);
    await expect(page.getByTestId('export-btn').locator('[role="timer"]')).toHaveCount(0);
    await expect(page.getByTestId('export-btn').locator('.cancel')).toHaveCount(0);
    // A cancel is not a failure: no inline error, and nothing was downloaded.
    await expect(page.getByTestId('export-btn').locator('.error')).toHaveCount(0);
    await page.waitForTimeout(1500);
    await expect(main).toHaveAttribute('aria-busy', 'false');
    await expect(page.getByTestId('export-done')).toHaveCount(0);
    expect(downloads).toEqual([]);
  });
});
