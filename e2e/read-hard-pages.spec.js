// desktop-security-hardening 6 / 9.1 (design D5): Settings → Job sources → "Read hard pages".
// Off on a new install; a short label with an info tip; switching it saves (and back), with a
// keyboard-reachable switch of at least 24 px. The fetch fallback itself is covered by
// tests/fetch_fallback.rs (no browser is ever opened here: RESUME_NO_BROWSER_FETCH=1).
import { test, expect } from '@playwright/test';
import { ensureReady } from './tutorials.helpers.js';

test.describe('Read hard pages', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
    // A clean start whatever an earlier run left.
    expect((await request.put('/api/fetch-fallback', { data: { on: false } })).ok()).toBeTruthy();
  });
  test.afterAll(async ({ request }) => {
    await request.put('/api/fetch-fallback', { data: { on: false } });
  });

  test('is off by default, explains itself in a tip, and saves when switched', async ({ page, request }) => {
    await page.goto('/#settings-sources');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    const panel = page.getByTestId('hard-pages-panel');
    await panel.scrollIntoViewIfNeeded();
    const sw = panel.getByRole('switch', { name: 'Read hard pages' });
    await expect(sw).toBeVisible();
    await expect(sw).not.toBeChecked();
    await expect(panel.getByRole('button', { name: 'About Read hard pages' })).toBeVisible();
    const box = await panel.getByTestId('hard-pages-switch').boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(24);

    await sw.focus();
    await page.keyboard.press('Space');
    await expect(sw).toBeChecked();
    await expect(panel.getByTestId('hard-pages-live')).toHaveText('Read hard pages is on.');
    expect(await (await request.get('/api/fetch-fallback')).json()).toEqual({ on: true });

    await page.reload();
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    const again = page.getByTestId('hard-pages-panel').getByRole('switch', { name: 'Read hard pages' });
    await expect(again).toBeChecked();
    // Pointer users click the switch's label row (the input itself is visually hidden by Shoelace).
    await page.getByTestId('hard-pages-switch').click();
    await expect(again).not.toBeChecked();
    await expect.poll(async () => (await (await request.get('/api/fetch-fallback')).json()).on).toBe(false);
  });
});
