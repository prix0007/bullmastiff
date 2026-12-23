// polish-ui-components G2 (Jobs), measured in Brave: the standard controls work by mouse and
// keyboard, and the p1 alignment findings hold at 1440, 1024 and 390.
import { test, expect } from '@playwright/test';
import { ensureReady, resetTutorials } from './tutorials.helpers.js';

async function ready(page, width = 1440) {
  await page.setViewportSize({ width, height: width >= 1024 ? 900 : 844 });
  await page.goto('/#jobs');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

async function searchJobs(page, q = 'react') {
  await page.getByTestId('jobs-query').fill(q);
  await page.getByTestId('jobs-search').click();
  await expect(page.getByTestId('jobs-search')).not.toHaveAttribute('aria-busy', 'true');
  const results = page.getByTestId('jobs-results');
  await expect(results.locator('.job-row').first()).toBeVisible();
  return results;
}

const box = async (loc) => {
  const b = await loc.boundingBox();
  expect(b, 'element has a box').not.toBeNull();
  return b;
};

test.describe.serial('polish G2: the Jobs stage', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
    // hide_ineligible off (fix-d): the shared profile's current role is in Bengaluru, so the profile
    // fallback would hide the USA-only Backend Engineer (Java) row; these checks are about layout.
    expect((await request.put('/api/preferences', { data: { hide_ineligible: false } })).ok()).toBeTruthy();
  });

  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
    await request.put('/api/preferences', { data: {} }).catch(() => {});
  });

  for (const width of [1440, 1024, 390]) {
    test(`p1-2 + p1-4 at ${width}: row actions start under the title and the Why bars share one track`, async ({ page }) => {
      await ready(page, width);
      const results = await searchJobs(page);
      const row = results.locator('.job-row').first();
      const title = await box(row.locator('.jt'));
      const acts = await box(row.locator('.acts'));
      expect(Math.abs(acts.x - title.x)).toBeLessThanOrEqual(1);
      await row.getByTestId('job-why-toggle').click();
      const bars = row.locator('.why-bar');
      await expect(bars.first()).toBeVisible();
      const xs = [];
      const ws = [];
      for (const b of await bars.all()) {
        const r = await box(b);
        xs.push(Math.round(r.x));
        ws.push(Math.round(r.width));
      }
      expect(new Set(xs).size, `bar lefts ${xs}`).toBe(1);
      expect(new Set(ws).size, `bar widths ${ws}`).toBe(1);
      const why = await box(row.getByTestId('job-why'));
      expect(Math.abs(why.x - title.x)).toBeLessThanOrEqual(1);
      // No horizontal overflow at any width.
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  }

  test('p1-3: "Also named" is its own line of chips under the gaps', async ({ page }) => {
    await ready(page);
    const results = await searchJobs(page);
    const java = results.locator('.job-row', { hasText: 'Backend Engineer (Java)' });
    await java.getByTestId('job-why-toggle').click();
    const also = java.locator('.why-also');
    await expect(also).toContainText('Also named');
    const gaps = await box(java.getByTestId('why-gaps').locator('.why-h'));
    const a = await box(also);
    expect(a.y).toBeGreaterThan(gaps.y + gaps.height - 1);
    // The chip is bordered (visible on the panel), not bare text.
    const border = await also.locator('hud-chip').first().evaluate((el) => getComputedStyle(el.shadowRoot.querySelector('span')).borderTopWidth);
    expect(parseFloat(border)).toBeGreaterThan(0);
  });

  test('p1-6: Sort is a segmented radio group (click and arrow keys) and the toolbar is one height', async ({ page }) => {
    await ready(page);
    const results = await searchJobs(page);
    const sort = page.getByTestId('jobs-sort');
    const prefs = await box(page.getByTestId('jobs-prefs-open'));
    const build = await box(page.getByTestId('jobs-build-selected'));
    const best = await box(sort.locator('sl-radio-button[value="fit"]'));
    expect(Math.abs(prefs.height - build.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(prefs.height - best.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(prefs.y + prefs.height / 2 - (best.y + best.height / 2))).toBeLessThanOrEqual(1);
    await sort.locator('sl-radio-button[value="date"]').click();
    await expect(sort).toHaveJSProperty('value', 'date');
    await expect(results.locator('.job-row').first().getByTestId('job-why-toggle')).toBeVisible();
    // Keyboard: the arrows move the choice.
    await page.keyboard.press('ArrowLeft');
    await expect(sort).toHaveJSProperty('value', 'fit');
  });

  test('Remote only is a switch that click and Space toggle; row checkboxes are input.check', async ({ page }) => {
    await ready(page);
    const remote = page.getByTestId('jobs-remote');
    await expect(remote).toHaveJSProperty('checked', false);
    await remote.click();
    await expect(remote).toHaveJSProperty('checked', true);
    await page.keyboard.press('Space');
    await expect(remote).toHaveJSProperty('checked', false);
    const results = await searchJobs(page);
    const check = results.locator('input.check[data-tutorial="job-select"]').first();
    await check.check();
    await expect(page.getByTestId('jobs-build-selected')).toContainText('(1)');
    await check.uncheck();
  });

  test('p1-7 + p1-8: hidden and dismissed toggles carry badge counts; Edit preferences opens the drawer', async ({ page, request }) => {
    await request.put('/api/preferences', { data: { exclude_title_words: ['backend'] } });
    await ready(page);
    const results = await searchJobs(page);
    const show = page.getByTestId('jobs-show-hidden');
    await expect(show.locator('sl-badge')).toHaveText(/^\s*\d+\s*$/);
    await show.click();
    await expect(show).toHaveAttribute('aria-expanded', 'true');
    const list = page.getByTestId('jobs-hidden');
    await expect(list).toBeVisible();
    // The list opens right under its toggle, above the results.
    const bar = await box(page.getByTestId('jobs-filtered'));
    const l = await box(list);
    const r = await box(results);
    expect(l.y).toBeGreaterThanOrEqual(bar.y + bar.height - 1);
    expect(l.y).toBeLessThan(r.y);
    // p1-5: the hidden row has no empty gutter: its title starts at the row's content edge.
    const hrow = list.locator('.job-row').first();
    const hb = await box(hrow);
    const ht = await box(hrow.locator('.jt'));
    expect(ht.x - hb.x).toBeLessThanOrEqual(12);
    // p1-8: Edit preferences opens the inline drawer and Esc gives focus back.
    const edit = page.getByTestId('jobs-filtered-edit');
    await edit.click();
    await expect(page.getByTestId('jobs-prefs-drawer')).toBeVisible();
    await expect(page).toHaveURL(/#jobs$/);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('jobs-prefs-drawer')).toBeHidden();
    await expect(edit).toBeFocused();
    await request.put('/api/preferences', { data: {} });
  });

  test('p1-16: a row shows a hover state', async ({ page }) => {
    await ready(page);
    const results = await searchJobs(page);
    const row = results.locator('.job-row').nth(1);
    const bg = () => row.evaluate((el) => getComputedStyle(el).backgroundColor);
    const before = await bg();
    await row.locator('.jm').hover();
    await expect.poll(bg).not.toBe(before);
  });

  test('p1-17: at 390 the search bar has Search and Save this search side by side, nothing overflows', async ({ page }) => {
    await ready(page, 390);
    const q = await box(page.getByTestId('jobs-query'));
    const search = await box(page.getByTestId('jobs-search'));
    const save = await box(page.getByTestId('jobs-save-search'));
    expect(Math.abs(search.y - save.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(search.height - save.height)).toBeLessThanOrEqual(1);
    expect(save.x + save.width).toBeLessThanOrEqual(q.x + q.width + 1);
    expect(Math.abs(search.x - q.x)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test('the Save-search dialog: interval is an sl-select (keyboard), Esc on the open list keeps the dialog', async ({ page }) => {
    await ready(page);
    await page.getByTestId('jobs-query').fill('svelte');
    await page.getByTestId('jobs-save-search').click();
    const dialog = page.getByTestId('save-search-dialog');
    await expect(dialog).toBeVisible();
    const interval = page.getByTestId('ss-interval');
    await expect(interval).toBeFocused();
    await expect(interval).toHaveJSProperty('value', '24');
    await page.keyboard.press('Enter');
    await expect(interval).toHaveJSProperty('open', true);
    await page.keyboard.press('Escape');
    await expect(interval).toHaveJSProperty('open', false);
    await expect(dialog).toBeVisible();
    await interval.locator('[part~="combobox"]').click();
    await expect(interval).toHaveJSProperty('open', true);
    await interval.locator('sl-option[value="12"]').click({ timeout: 5000 });
    await expect(interval).toHaveJSProperty('value', '12');
    // Footer order: Cancel, then the primary Save last.
    const cancel = await box(page.getByTestId('ss-cancel'));
    const save = await box(page.getByTestId('ss-save'));
    expect(save.x).toBeGreaterThan(cancel.x);
    await page.getByTestId('ss-close').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('jobs-save-search')).toBeFocused();
  });
});
