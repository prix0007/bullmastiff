// profile-entry-add-delete: Settings → Profile adds, edits, moves and deletes whole experience roles,
// education entries and projects, at 1440, 1024 and 390. Each journey ends with Undo last change
// putting the profile back as it was (the shared E2E server's profile is unchanged). Demo text only.
import { test, expect } from '@playwright/test';
import { ensureReady } from './tutorials.helpers.js';

const SHOTS = 'test-results/profile-entries/';

async function profile(page, width) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto('/#settings-profile');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('profile-add-role')).toBeVisible();
}

const entries = async (request) => {
  const d = await (await request.get('/api/profile/doc')).json();
  return { experience: d.experience, education: d.education, projects: d.projects };
};

async function undoUntil(page, request, before) {
  for (let i = 0; i < 8; i++) {
    if (JSON.stringify(await entries(request)) === JSON.stringify(before)) return;
    await expect(page.getByTestId('profile-undo')).toBeEnabled();
    await page.getByTestId('profile-undo').click();
    await expect(page.getByTestId('profile-undo')).toBeEnabled({ timeout: 10_000 }).catch(() => undefined);
  }
  expect(await entries(request)).toEqual(before);
}

/** No horizontal page scroll at this width. */
async function noOverflow(page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over).toBeLessThanOrEqual(1);
}

const confirmDelete = async (entry) => {
  const btn = () => entry.locator('hud-confirm-delete').first().locator('button[part="button"]');
  await btn().click();
  await btn().click();
};

test.describe.serial('profile entries: add, edit, move, delete and undo roles, education and projects', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
  });

  for (const width of [1440, 1024, 390]) {
    test(`${width}: add a role (Present), edit it, move it up, delete it; Undo restores the profile`, async ({ page, request }) => {
      await profile(page, width);
      const before = await entries(request);
      const title = `Demo Sample Role ${width}`;
      await page.getByTestId('profile-add-role').click();
      await expect(page.getByTestId('profile-new-role-title')).toBeFocused();
      // Required fields say so inline.
      await page.getByTestId('profile-new-role-save').click();
      await expect(page.getByTestId('profile-new-role-title-error')).toBeVisible();
      await page.getByTestId('profile-new-role-title').fill(title);
      await page.getByTestId('profile-new-role-company').fill('Demo Sample Company');
      await page.getByTestId('profile-new-role-location').fill('Remote');
      await page.getByTestId('profile-new-role-start').fill('May 2016');
      await page.getByTestId('profile-new-role-present').check();
      await page.getByTestId('profile-new-role-bullet').fill('Demo sample bullet for a new role');
      await noOverflow(page);
      await page.screenshot({ path: `${SHOTS}${width}-role-form.png` });
      await page.getByTestId('profile-new-role-save').click();
      const role = page.locator('.pentry', { hasText: title });
      await expect(role).toBeVisible();
      await expect(role.getByTestId('pentry-edit')).toBeFocused();
      await expect(role).toContainText('May 2016');
      await expect(page.locator('.pitem', { hasText: 'Demo sample bullet for a new role' })).toBeVisible();

      // Edit its company.
      await role.getByTestId('pentry-edit').click();
      await page.getByTestId('profile-edit-role-company').fill('Demo Edited Company');
      await page.getByTestId('profile-edit-role-save').click();
      await expect(page.locator('.pentry', { hasText: 'Demo Edited Company' })).toBeVisible();

      // Move it up one.
      const ids = async () => page.locator('.pentry[data-id^="role/"]').evaluateAll((els) => els.map((e) => e.textContent ?? ''));
      const n = (await ids()).length;
      await page.locator('.pentry', { hasText: title }).getByTestId('pentry-up').click();
      if (n > 1) await expect.poll(async () => (await ids()).findIndex((t) => t.includes(title))).toBe(n - 2);
      await noOverflow(page);
      await page.screenshot({ path: `${SHOTS}${width}-role-added.png` });

      // Delete it (two-step).
      await confirmDelete(page.locator('.pentry', { hasText: title }));
      await expect(page.locator('.pentry', { hasText: title })).toHaveCount(0);
      await undoUntil(page, request, before);
      await expect(page.locator('.pentry', { hasText: title })).toHaveCount(0);
    });

    test(`${width}: add and delete an education entry and a project; Undo restores them`, async ({ page, request }) => {
      await profile(page, width);
      const before = await entries(request);
      await page.getByTestId('profile-add-edu').click();
      await page.getByTestId('profile-new-edu-school').fill(`Demo Sample School ${width}`);
      await page.getByTestId('profile-new-edu-degree').fill('Demo Sample Degree');
      await page.getByTestId('profile-new-edu-start').fill('2010');
      await page.getByTestId('profile-new-edu-end').fill('2014');
      await page.getByTestId('profile-new-edu-save').click();
      const edu = page.locator('.pentry', { hasText: `Demo Sample School ${width}` });
      await expect(edu.getByTestId('pentry-edit')).toBeFocused();

      await page.getByTestId('profile-add-project').click();
      await page.getByTestId('profile-new-project-name').fill(`Demo Sample Project ${width}`);
      await page.getByTestId('profile-new-project-stack').fill('Demo Stack');
      await page.getByTestId('profile-new-project-save').click();
      const proj = page.locator('.pentry', { hasText: `Demo Sample Project ${width}` });
      await expect(proj.getByTestId('pentry-edit')).toBeFocused();
      await noOverflow(page);
      await page.screenshot({ path: `${SHOTS}${width}-edu-project-added.png` });

      await confirmDelete(proj);
      await expect(page.locator('.pentry', { hasText: `Demo Sample Project ${width}` })).toHaveCount(0);
      await confirmDelete(page.locator('.pentry', { hasText: `Demo Sample School ${width}` }));
      await expect(page.locator('.pentry', { hasText: `Demo Sample School ${width}` })).toHaveCount(0);
      await undoUntil(page, request, before);
    });
  }
});
