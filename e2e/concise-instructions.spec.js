// ui-concise-instructions: long instructions are a short line plus an info tip (a tooltip with the
// full text, described to screen readers), and a "More info" disclosure inside a modal, where an
// sl-tooltip would eat Esc (ui-components D6). What must be read before an irreversible step stays.
import { test, expect } from '@playwright/test';
import { ensureAccount, connectFakeGmail, disconnectGmail } from './port-c.helpers.js';
import { infoTipText } from './ui.js';

const WIDTHS = [1440, 390];

async function mailConfigured(request) {
  return !!(await (await request.get('/api/outreach')).json()).settings?.configured;
}

test.describe('concise instructions', () => {
  test.beforeAll(async ({ request }) => {
    await ensureAccount(request);
  });

  for (const width of WIDTHS) {
    test(`${width}: Connections shows a short Gmail line; the info button holds the full text and opens on focus`, async ({ page, request }) => {
      const was = await mailConfigured(request);
      await disconnectGmail(request);
      try {
        await page.setViewportSize({ width, height: width > 600 ? 900 : 844 });
        await page.goto('/#settings-connections');
        const hint = page.getByTestId('gmail-hint');
        await expect(hint).toBeVisible();
        await expect(hint).toContainText('Use a Google app password');
        // The short line keeps the how-to and is at most three lines (it was up to five at 390).
        const lines = await hint.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
        expect(lines).toBeLessThanOrEqual(3);
        // The send reassurance stays in view (UX review).
        await expect(page.locator('p.hint').filter({ hasText: /^Nothing is sent without your confirmation\.$/ })).toBeVisible();

        const btn = hint.getByRole('button', { name: 'About app passwords' });
        await expect(btn).toBeVisible();
        const box = await btn.boundingBox();
        expect(box.width).toBeGreaterThanOrEqual(24);
        expect(box.height).toBeGreaterThanOrEqual(24);
        const full = await infoTipText(hint.locator('hud-info-tip'));
        expect(full).toContain('2-Step Verification');
        expect(full).toContain('never shown again');
        expect(full).toContain('Nothing is sent without your confirmation.');

        // Keyboard: focus opens the tooltip, Esc closes it, focus stays on the button.
        const tip = hint.locator('hud-info-tip sl-tooltip');
        await btn.focus();
        await expect(tip).toHaveAttribute('open', '');
        await expect(tip).toHaveAttribute('content', full);
        await page.keyboard.press('Escape');
        await expect(tip).not.toHaveAttribute('open', '');
        await expect(btn).toBeFocused();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      } finally {
        if (was) await connectFakeGmail(request);
      }
    });
  }

  test('Job sources at 390: the portal search is in the first screen, the policy is in the tip', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/#settings-sources');
    const panel = page.getByTestId('portals-panel');
    const tip = panel.locator('hud-info-tip').first();
    expect(await infoTipText(tip)).toContain('Sites whose terms forbid automated access are only ever links.');
    await page.evaluate(() => window.scrollTo(0, 0));
    const search = await page.getByTestId('portals-search').boundingBox();
    expect(search.y + search.height).toBeLessThan(844);
  });

  test('the Jobs Preferences drawer uses "More info" disclosures, no tooltip, and Esc still closes it', async ({ page }) => {
    await page.goto('/#jobs');
    await page.getByTestId('jobs-prefs-open').click();
    const drawer = page.getByTestId('jobs-prefs-drawer');
    await expect(drawer).toBeVisible();
    const tips = drawer.locator('hud-info-tip');
    await expect(tips.first()).toBeVisible();
    // The drawer's sections render as the preferences load: wait for them, then count.
    await expect.poll(() => tips.count()).toBeGreaterThan(3);
    const n = await tips.count();
    for (let i = 0; i < n; i++) await expect(tips.nth(i)).toHaveAttribute('in-modal', '');
    await expect(drawer.locator('hud-info-tip sl-tooltip')).toHaveCount(0);

    // The Claude ranking switch: what is sent stays in view (consent); how it ranks is on request.
    const rerank = drawer.getByTestId('prefs-rerank-panel');
    await expect(rerank.getByText(/never your name, employers, contacts/)).toBeVisible();
    const more = rerank.locator('hud-info-tip').getByText('More info');
    await more.click();
    expect(await infoTipText(rerank.locator('hud-info-tip'))).toContain('checked for invented facts');
    await expect(rerank.locator('hud-info-tip').locator('details')).toHaveAttribute('open', '');

    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
  });

  test('Delete everything keeps its backup notice in view (irreversible)', async ({ page }) => {
    await page.goto('/#settings-privacy');
    const panel = page.locator('section[aria-labelledby="h-delete"]');
    await expect(panel).toContainText('Remove all your data and start over.');
    expect(await infoTipText(panel.locator('hud-info-tip'))).toContain('You confirm by typing a phrase.');
    await page.getByTestId('delete-open').click();
    await expect(page.getByRole('dialog', { name: 'Delete everything?' })).toBeVisible();
    const dialog = page.getByTestId('delete-dialog');
    await expect(dialog.getByText('A backup is made first.')).toBeVisible();
    await expect(dialog.locator('hud-info-tip')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Delete everything?' })).toBeHidden();
  });
});
