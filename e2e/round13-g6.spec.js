// Round 13, group 6 (Outreach): b6-4 an inline error under Name never pushes Role out of line;
// b6-5 the "Continue the Outreach tutorial?" toast does not linger over the stage once the learner
// takes the stage's own Learn this (which resumes the same tutorial).
import { test, expect } from '@playwright/test';
import { ensureAccount, ensureApplication } from './port-c.helpers.js';
import { ensureReady, resetTutorials } from './tutorials.helpers.js';
import { slPick } from './sl.helpers.js';

test.describe.serial('round 13 g6: Outreach', () => {
  let appId;

  test.beforeAll(async ({ request }) => {
    test.setTimeout(150_000);
    await ensureAccount(request);
    appId = await ensureApplication(request);
  });

  for (const width of [1440, 1024]) {
    test(`b6-4: at ${width} the Name error leaves the Name and Role inputs on one line`, async ({ page }) => {
      await page.setViewportSize({ width, height: 768 });
      await page.goto('/#outreach');
      await slPick(page, 'outreach-app', appId);
      await page.getByTestId('contact-add').click();
      await expect(page.locator('#contact-name-error')).toBeVisible();
      const name = await page.getByTestId('contact-name').boundingBox();
      const role = await page.getByTestId('contact-role').boundingBox();
      // Side by side at these widths, and top-aligned: the error sits under Name without moving Role.
      expect(Math.abs(name.x - role.x)).toBeGreaterThan(20);
      expect(Math.abs(name.y - role.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(name.height - role.height)).toBeLessThanOrEqual(1);
      const [ln, lr] = await Promise.all(['contact-name', 'contact-role'].map((id) => page.locator(`label[for="${id}"]`).boundingBox()));
      expect(Math.abs(ln.y - lr.y)).toBeLessThanOrEqual(1);
    });
  }

  test('b6-5: taking Learn this on Outreach clears the resume offer toast', async ({ page, request }) => {
    await ensureReady(request);
    const put = await request.put('/api/tutorials/progress', {
      data: { v: 1, progress: { outreach: { status: 'in_progress', step: 0, updated_ms: Date.now() } }, nudges: [] },
    });
    expect(put.ok()).toBeTruthy();
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/#outreach');
    const offer = page.locator('.toast').filter({ hasText: 'Continue the Outreach tutorial?' });
    await expect(offer).toBeVisible();
    // The app's reload offer is the shorter one from hud-learn-this (points to Learn this / Help).
    await expect(offer).toContainText('Learn this or Help → Tutorials picks it up later.');
    await page.getByTestId('learn-this').click();
    await expect(page.getByTestId('coach')).toBeVisible();
    await expect(offer).toHaveCount(0);
    await page.getByTestId('coach-exit').click();
    await expect(page.getByTestId('coach')).toHaveCount(0);
    await resetTutorials(request);
  });
});
