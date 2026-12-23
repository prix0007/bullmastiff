// UI audit round 12, group 2 (the Tutorials hub and Learn this): a0-1, a0-2, a0-3, a0-4, a0-5,
// a0-7, a0-8 in Brave. The unit rules are frontend/src/tutorials/hud-tutorials-hub.test.ts and
// hud-learn-this.test.ts.
import { test, expect } from '@playwright/test';
import { ensureReady, resetTutorials } from './tutorials.helpers.js';

async function ready(page, hash) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

/** In page: the focused element through shadow roots, as "tag[data-testid]#id". */
const focused = () => {
  let a = document.activeElement;
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  return a ? `${a.localName}[${a.getAttribute('data-testid') ?? ''}]#${a.id}` : 'none';
};

async function openHub(page) {
  await page.getByTestId('help-menu').click();
  await page.getByRole('menuitem', { name: 'Tutorials' }).click();
  await expect(page.getByTestId('tutorials-hub')).toBeVisible();
}

test.describe.serial('UI audit round 12, group 2', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });
  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
  });

  test('a0-2, a0-7: a failed load is said in plain words; Retry focuses the filter and says the progress', async ({ page }) => {
    let fail = true;
    await page.route('**/api/tutorials/progress', (route) =>
      fail && route.request().method() === 'GET' ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"tutorials store: boom"}' }) : route.continue(),
    );
    await ready(page, '#jobs');
    await openHub(page);
    const banner = page.getByTestId('tutorials-hub').locator('hud-error');
    await expect(banner).toBeVisible();
    await expect(banner).not.toContainText('boom');
    await expect(page.getByTestId('tut-status')).toHaveCount(0);
    fail = false;
    await banner.getByRole('button', { name: 'Retry' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('tut-count')).toHaveText(/^\d+ of 43 done$/);
    const count = (await page.getByTestId('tut-count').textContent()).trim();
    // Polish G9: the filter is an sl-input; its inner input has focus.
    await expect(page.getByTestId('tut-filter').locator('input')).toBeFocused();
    await expect(page.locator('#sr-status')).toHaveText(`Progress loaded, ${count}`);
  });

  test('a0-3, a0-8: the filter count is a polite status; the Done check mark is hidden', async ({ page, request }) => {
    expect((await request.put('/api/tutorials/progress', { data: { v: 1, progress: { welcome: { status: 'done', step: 0 } }, nudges: [] } })).ok()).toBeTruthy();
    await ready(page, '#jobs');
    await openHub(page);
    await page.getByTestId('tut-filter').locator('input').fill('jobs');
    const rows = await page.getByTestId('tut-row').count();
    await expect(page.getByTestId('tut-shown')).toHaveText(`Showing ${rows} of 43 tutorials`);
    await expect(page.getByTestId('tut-shown')).toHaveAttribute('role', 'status');
    await page.getByTestId('tut-filter').locator('input').fill('');
    const chip = page.locator('[data-testid="tut-row"][data-id="welcome"] [data-testid="tut-status"]');
    await expect(chip.locator('[aria-hidden="true"]')).toHaveText('✓');
  });

  test('a0-4: the Learn this menu: roving tabindex, Home/End, Tab and an outside click close it', async ({ page }) => {
    await ready(page, '#resumes');
    const view = page.getByTestId('view-resumes');
    await view.getByTestId('learn-this-more').click();
    const menu = view.getByRole('menu', { name: 'Resumes tutorials' });
    const items = menu.getByRole('menuitem');
    await expect(items.first()).toBeFocused();
    await expect(items.first()).toHaveAttribute('tabindex', '0');
    await expect(items.nth(1)).toHaveAttribute('tabindex', '-1');
    await page.keyboard.press('End');
    await expect(items.last()).toBeFocused();
    await page.keyboard.press('Home');
    await expect(items.first()).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(menu).toBeHidden(); // sl-menu stays in the DOM, hidden (polish G9)
    await view.getByTestId('learn-this-more').click();
    await expect(menu).toBeVisible();
    await page.mouse.click(5, 450);
    await expect(menu).toBeHidden(); // sl-menu stays in the DOM, hidden (polish G9)
  });

  test('a0-5: an in-progress Learn this says where it resumes', async ({ page, request }) => {
    expect((await request.put('/api/tutorials/progress', { data: { v: 1, progress: { 'jobs-search': { status: 'in_progress', step: 2 } }, nudges: [] } })).ok()).toBeTruthy();
    await ready(page, '#jobs');
    await expect(page.getByTestId('view-jobs').getByTestId('learn-this')).toHaveAccessibleDescription(/resumes at step \d+ of \d+/);
  });

  test('a0-1: dismissing the nudge with the keyboard moves focus to Learn this, not body', async ({ page }) => {
    await ready(page, '#inbox');
    const nudge = page.getByTestId('tutorial-nudge');
    await expect(nudge).toBeVisible();
    await page.getByTestId('nudge-dismiss').focus();
    await page.keyboard.press('Enter');
    await expect(nudge).toHaveCount(0);
    await expect.poll(() => page.evaluate(focused)).toContain('[learn-this]');
  });
});
