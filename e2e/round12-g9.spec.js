// Round 12, group 9 (a8-1 HIGH, SAFETY; a7-3; a7-4) in Brave.
//
// a8-1: ending the Connections tutorial (Exit, Esc, or Done after Skip) left the demo Gmail card on
// screen, and its Disconnect sent a REAL DELETE /api/mail/account. After the fix the real (not
// connected) Gmail form shows, no demo text is left, and no write to /api/mail/* is ever sent.
import { test, expect } from '@playwright/test';
import { ensureReady, resetSharedState, resetTutorials } from './tutorials.helpers.js';

async function ready(page, hash) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

/** Every write to /api/mail/* the page sends. */
function mailWrites(page) {
  const seen = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/mail') && r.method() !== 'GET') seen.push(`${r.method()} ${u.pathname}`);
  });
  return seen;
}

const conn = (page) => page.locator('hud-settings-connections');

// Isolation (polish merge): no tutorial in progress and no saved searches from an earlier spec.
test.beforeAll(async ({ request }) => {
  await ensureReady(request);
  await resetSharedState(request);
});

test.describe('round 12 g9: a8-1 the demo Gmail never outlives the Connections tutorial', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
    await resetTutorials(request);
    // Self-contained (round 12 merge): an earlier spec in the same run may have connected the fake
    // Gmail; these tests start from "not connected". The API call is not a page request, so the
    // page's /api/mail write log below stays empty.
    const mail = await (await request.get('/api/outreach')).json();
    if (mail.settings?.configured) expect((await request.delete('/api/mail/account')).ok()).toBeTruthy();
  });

  for (const how of ['exit', 'esc', 'skip-then-done']) {
    test(`after ${how}: the real Gmail form shows, no demo card, and no /api/mail write`, async ({ page }) => {
      const writes = mailWrites(page);
      await ready(page, '#settings-connections');
      await expect(conn(page).getByTestId('gmail-email')).toBeVisible();
      await page.evaluate(() => (location.hash = '#tutorial/settings-connections'));
      await expect(page.getByTestId('coach-progress')).toBeVisible();
      // End it at once, while the demo answers (700 ms) are still on their way.
      if (how === 'exit') await page.getByTestId('coach-exit').click();
      else if (how === 'esc') {
        await page.getByTestId('coach-title').focus();
        await page.keyboard.press('Escape');
      } else {
        for (let i = 0; i < 12 && !(await page.getByTestId('coach-done').isVisible()); i++) {
          const skip = page.getByTestId('coach-skip');
          if (await skip.isVisible()) await skip.click();
          await page.waitForTimeout(150);
        }
        await page.getByTestId('coach-done').click();
      }
      await expect(page.getByTestId('coach')).toHaveCount(0);
      await expect(page.getByTestId('tutorial-banner')).toHaveCount(0);
      await page.waitForTimeout(1500);
      await expect(conn(page).getByTestId('gmail-email')).toBeVisible();
      await expect(conn(page).getByTestId('gmail-status')).toHaveCount(0);
      await expect(conn(page).getByTestId('gmail-disconnect')).toHaveCount(0);
      await expect(conn(page)).not.toContainText('demo.example.com');
      await expect(conn(page)).not.toContainText('Demo Claude');
      await expect(conn(page)).not.toContainText('(tutorial: disabled)');
      expect(writes).toEqual([]);
    });
  }
});

test.describe('round 12 g9: shell details', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });

  test('a7-3: the Activity empty-state CTA is content-width, and the open toggle looks pressed', async ({ page }) => {
    await ready(page, '#jobs');
    const toggle = page.getByTestId('activity-toggle');
    const before = await toggle.evaluate((b) => getComputedStyle(b).backgroundColor);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const cta = page.getByTestId('activity-empty-cta');
    await expect(cta).toBeVisible();
    const w = await cta.evaluate((el) => el.getBoundingClientRect().width);
    expect(w).toBeLessThanOrEqual(240);
    await page.mouse.move(0, 0);
    const after = await toggle.evaluate((b) => getComputedStyle(b).backgroundColor);
    expect(after).not.toBe(before);
  });

  test('a7-4: with no notifications the drawer does not say "All read"', async ({ page }) => {
    // The state under test is "no notifications". They outlive the saved searches that made them
    // (an earlier spec's Run now), and nothing clears them, so the test sets that state itself.
    await page.route('**/api/notifications', (route) =>
      route.request().method() === 'GET' ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], unread: 0 }) }) : route.continue(),
    );
    await ready(page, '#jobs');
    await page.getByTestId('notif-bell').click();
    await expect(page.getByTestId('notif-empty')).toBeVisible();
    await expect(page.getByTestId('notif-unread')).not.toContainText('All read');
  });
});
