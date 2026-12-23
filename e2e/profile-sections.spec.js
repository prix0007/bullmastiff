// profile-add-delete: Settings → Profile adds and deletes headlines, summaries and skill groups, at
// 1440 and 390. For each: Add (inline form, Save), the new item shows; Delete (the red ghost trash,
// then the solid red confirm) removes it; Undo last change brings it back; a second Undo leaves the
// profile as it was. An empty section offers its Add button. Demo text only.
import { test, expect } from '@playwright/test';
import { ensureReady } from './tutorials.helpers.js';

const SHOTS = 'test-results/profile-sections/';

const KINDS = [
  { key: 'headline', label: 'headline', text: (w) => `Demo Sample Headline ${w}`, fill: async (page, w) => page.getByTestId('profile-new-headline').fill(`Demo Sample Headline ${w}`) },
  { key: 'summary', label: 'summary', text: (w) => `Demo sample summary at ${w}.`, fill: async (page, w) => page.getByTestId('profile-new-summary').fill(`Demo sample summary at ${w}.`) },
  {
    key: 'skills',
    label: 'skills group',
    text: () => 'Demo Tool One, Demo Tool Two',
    fill: async (page, w) => {
      await page.getByTestId('profile-new-skills-category').fill(`Demo Group ${w}`);
      await page.getByTestId('profile-new-skills-items').fill('Demo Tool One, Demo Tool Two');
    },
  },
];

async function profile(page, width) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto('/#settings-profile');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('profile-add-headline')).toBeVisible();
}

test.describe.serial('profile sections: add, delete and undo', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
  });

  for (const width of [1440, 390]) {
    for (const k of KINDS) {
      test(`${width}: add a ${k.label}, delete it, Undo brings it back`, async ({ page, request }) => {
        await profile(page, width);
        const before = await (await request.get('/api/profile/doc')).json();
        await page.getByTestId(`profile-add-${k.key}`).click();
        await k.fill(page, width);
        await page.getByTestId(`profile-new-${k.key}-save`).click();
        const item = page.locator('.pitem', { hasText: k.text(width) });
        await expect(item).toBeVisible();
        await expect(item.getByTestId('pitem-edit')).toBeFocused();
        await page.screenshot({ path: `${SHOTS}${width}-${k.key}-added.png` });
        const del = item.locator('hud-confirm-delete').locator('button[part="button"]');
        await del.click();
        await item.locator('hud-confirm-delete').locator('button[part="button"]').click();
        await expect(page.locator('.pitem', { hasText: k.text(width) })).toHaveCount(0);
        await page.getByTestId('profile-undo').click();
        await expect(page.locator('.pitem', { hasText: k.text(width) })).toBeVisible();
        await page.getByTestId('profile-undo').click();
        await expect(page.locator('.pitem', { hasText: k.text(width) })).toHaveCount(0);
        const after = await (await request.get('/api/profile/doc')).json();
        expect([after.headlines, after.summaries, after.skills]).toEqual([before.headlines, before.summaries, before.skills]);
      });
    }

    test(`${width}: an empty skills section offers Add skills group`, async ({ page }) => {
      await page.route('**/api/profile/doc', async (route) => {
        const res = await route.fetch();
        const body = await res.json();
        body.skills = [];
        await route.fulfill({ response: res, json: body });
      });
      await profile(page, width);
      const empty = page.getByTestId('profile-empty-skills');
      await expect(empty).toBeVisible();
      await expect(page.locator('section', { has: empty }).getByTestId('profile-add-skills')).toBeVisible();
      await page.screenshot({ path: `${SHOTS}${width}-empty-skills.png` });
    });
  }
});
