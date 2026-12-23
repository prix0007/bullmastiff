// Tutorials round 14, polish fixer P1 (whole-app audit c9).
//  c9-1: at 390, closing the chat with Esc left the "Resumes" heading half under the top bar
//        (Ask Claude had been scrolled into view to open it). The heading is whole after the close.
//        Since add-assistant 7.1 the chat is the global assistant (a drawer at 390), and since
//        remove-ask-claude-entry-points it opens from the title bar's Assistant button.
//  c9-2: at 1024 the topbar stats cut "Avg ATS" to "100." / "AVG". Every visible stat is whole.
//  c9-4: at 390 the Settings tab row scrolled sideways with no hint ("Preferences" cut to "P"). The row
//        fades at the edge that has more tabs, and the tab chosen by the hash is centred in the row.
import { test, expect } from '@playwright/test';
import { ensureReady, resetTutorials } from './tutorials.helpers.js';
import { ensureApplication, onlyMission } from './port-c.helpers.js';

const PHONE = { width: 390, height: 844 };

async function ready(page, hash, size) {
  await page.setViewportSize(size);
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

test.describe('round 14 p1: whole-app polish', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });
  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
  });

  test('c9-1: at 390 the Resumes heading is whole after Esc closes the assistant', async ({ page, request }) => {
    test.setTimeout(180_000);
    const appId = await ensureApplication(request);
    // The audit case has the heading near the top of the column: one mission listed.
    await onlyMission(page, appId);
    await ready(page, '#resumes', PHONE);
    await page.getByTestId('mission-log').locator(`[data-app-id="${appId}"]`).getByTestId('open-btn').click();
    const entry = page.getByTestId('assistant-toggle');
    await expect(entry).toBeAttached();
    await page.locator('hud-app main').evaluate((el) => {
      el.scrollTop = 0;
    });
    await entry.click();
    await expect(page.getByTestId('assistant-panel')).toBeVisible();
    await page.getByTestId('assistant-input').focus();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('assistant-panel')).toBeHidden();
    await expect(entry).toBeFocused();
    const geo = {
      h1: await page.locator('#resumes-h1').evaluate((el) => el.getBoundingClientRect().top),
      header: await page.locator('hud-app header.topbar').evaluate((el) => el.getBoundingClientRect().bottom),
    };
    expect(geo.h1).toBeGreaterThanOrEqual(geo.header);
    // Focus is never fully hidden (WCAG 2.4.11): the Assistant button is on screen.
    const r = await entry.evaluate((el) => el.getBoundingClientRect().toJSON());
    expect(r.top).toBeLessThan(PHONE.height);
  });

  for (const size of [
    { width: 1024, height: 768 },
    { width: 1440, height: 900 },
  ]) {
    test(`c9-2: at ${size.width} every visible topbar stat is whole`, async ({ page }) => {
      // Widest realistic values: three-digit counts and a 100.0% average.
      await page.route('**/api/stats', (r) =>
        r.fulfill({ contentType: 'application/json', body: JSON.stringify({ total: 999, by_status: { applied: 999, interview: 99, offer: 99 }, avg_match: 100, downloads: 999, top_gaps: [] }) }),
      );
      await ready(page, '#resumes', size);
      await expect(page.getByTestId('stat-avg')).toHaveText('100.0%');
      const cut = await page.evaluate(() => {
        const box = document.querySelector('hud-stats').getBoundingClientRect();
        return [...document.querySelectorAll('hud-stats .stat')]
          .filter((s) => s.checkVisibility())
          .flatMap((s) => [s, s.querySelector('dt'), s.querySelector('dd')])
          .filter((e) => {
            const r = e.getBoundingClientRect();
            return r.right > box.right + 0.5 || r.left < box.left - 0.5 || e.scrollWidth > e.clientWidth + 0.5;
          })
          .map((e) => e.textContent);
      });
      expect(cut).toEqual([]);
      // Missions and Avg ATS always show; Downloads/Applied only on wide screens.
      await expect(page.getByTestId('stat-total')).toBeVisible();
      await expect(page.getByTestId('stat-avg')).toBeVisible();
      if (size.width >= 1440) await expect(page.getByTestId('stat-downloads')).toBeVisible();
    });
  }

  test('c9-4: at 390 the Settings tab row hints at more tabs and centres the hash-selected tab', async ({ page }) => {
    await ready(page, '#settings-account', PHONE);
    const row = page.locator('hud-stage-settings .tabs');
    await expect(page.getByTestId('stab-account')).toHaveAttribute('aria-selected', 'true');
    // At the start: more tabs to the right only.
    await expect(row).toHaveAttribute('data-more', 'end');
    expect(await row.evaluate((el) => getComputedStyle(el).maskImage)).not.toBe('none');

    await page.goto('/#settings-preferences');
    const tab = page.getByTestId('stab-preferences');
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect
      .poll(() =>
        row.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const t = el.querySelector('[data-testid="stab-preferences"]').getBoundingClientRect();
          return Math.abs(t.left + t.width / 2 - (r.left + r.width / 2)) < 2 && t.left >= r.left && t.right <= r.right;
        }),
      )
      .toBe(true);
    // In the middle: more tabs on both sides.
    await expect(row).toHaveAttribute('data-more', 'both');

    await page.goto('/#settings-privacy');
    await expect(page.getByTestId('stab-privacy')).toHaveAttribute('aria-selected', 'true');
    await expect(row).toHaveAttribute('data-more', 'start');
  });

  test('c9-4: at 1440 the Settings tab row fits and has no fade', async ({ page }) => {
    await ready(page, '#settings-account', { width: 1440, height: 900 });
    const row = page.locator('hud-stage-settings .tabs');
    await expect(page.getByTestId('stab-account')).toHaveAttribute('aria-selected', 'true');
    await expect(row).toHaveAttribute('data-more', '');
    expect(await row.evaluate((el) => getComputedStyle(el).maskImage)).toBe('none');
  });
});
