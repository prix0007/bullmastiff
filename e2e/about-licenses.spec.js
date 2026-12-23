// desktop-oss-release 6.2 and 8.1: Settings → Privacy & data → About (version, license, notices,
// source, security contact as text) and the /licenses page (a skip link, a heading per part and per
// license, wrapping monospace text, keyboard scroll, no horizontal page scroll on a phone width).
// Read-only: it changes nothing on the shared server.
import { test, expect } from '@playwright/test';
import { ensureAccount } from './port-c.helpers.js';

test.describe('About and third-party notices', () => {
  test.beforeAll(async ({ request }) => {
    await ensureAccount(request);
  });

  test('the About card shows the version and license, and opens the notices in a new tab', async ({ page, context }) => {
    await page.goto('/#settings-privacy');
    const panel = page.getByTestId('stab-panel-privacy');
    const about = panel.getByRole('region', { name: 'About' });
    await expect(about).toBeVisible();
    await expect(about.getByTestId('about-version')).toHaveText(/^\d+\.\d+\.\d+$/);
    await expect(about.getByTestId('about-license')).toHaveText('Apache-2.0');
    await expect(about.getByTestId('about-source')).toContainText('github.com/prix0007/bullmastiff');
    await expect(about.getByTestId('about-security')).toContainText('GitHub private vulnerability reporting');
    await expect(about.getByTestId('about-security')).not.toContainText('@');
    const link = about.getByRole('link', { name: /Third-party notices/ });
    await expect(link).toHaveAttribute('href', '/licenses');
    await link.focus();
    await expect(link).toBeFocused();
    const [notices] = await Promise.all([context.waitForEvent('page'), link.press('Enter')]);
    await notices.waitForLoadState();
    await expect(notices).toHaveURL(/\/licenses$/);
    await expect(notices.getByRole('heading', { level: 1, name: 'Third-party notices' })).toBeVisible();
    await notices.close();
  });

  test('the notices page is readable: skip link, headings, wrapping text, keyboard scroll, no sideways scroll', async ({ page }) => {
    const errors = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.setViewportSize({ width: 400, height: 800 });
    await page.goto('/licenses');
    await expect(page).toHaveTitle(/Third-party notices/);
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to the notices' });
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    await page.keyboard.press('Enter');
    await expect(page.locator('main#notices')).toBeFocused();
    for (const name of ['Rust crates', 'Frontend packages', 'Tectonic (the bundled LaTeX engine)']) {
      await expect(page.getByRole('heading', { level: 2, name })).toBeVisible();
    }
    expect(await page.getByRole('heading', { level: 3 }).count()).toBeGreaterThan(10);
    const pre = page.locator('pre').first();
    await expect(pre).toHaveCSS('white-space', 'pre-wrap');
    await expect(pre).not.toHaveAttribute('tabindex');
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(sideways).toBeLessThanOrEqual(0);
    const before = await page.evaluate(() => window.scrollY);
    await page.keyboard.press('PageDown');
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(before);
    expect(errors, 'no CSP or console errors').toEqual([]);
  });
});
