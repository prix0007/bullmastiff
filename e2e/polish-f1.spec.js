// polish-ui-components F1 (round 17 leftovers), measured in Brave: the Jobs Preferences drawer
// (q1-1 rerank fields, q1-2 footer), the hidden toggle row (q1-5), a lone ghost button (q1-3),
// the row tooltips (q9-7) and the shared input focus (q9-2).
import { test, expect } from '@playwright/test';
import { ensureReady, resetTutorials } from './tutorials.helpers.js';

const DEFAULT_PREFS = { remote_ok: true, remote_only: false, locations: [], seniority_min: null, seniority_max: null, exclude_title_words: [], exclude_companies: [], salary_floor: null };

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

test.describe('polish F1: Jobs and shared styles', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
    await request.put('/api/preferences', { data: DEFAULT_PREFS });
  });

  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
    await request.put('/api/preferences', { data: DEFAULT_PREFS }).catch(() => {});
  });

  for (const width of [1440, 390]) {
    test(`q1-1 + q1-2 at ${width}: the rerank fields share one baseline; the footer is one row, clean and dirty`, async ({ page }) => {
      await ready(page, width);
      await page.getByTestId('jobs-prefs-open').click();
      await expect(page.getByRole('dialog', { name: 'Preferences' })).toBeVisible();
      const foot = page.getByTestId('jobs-prefs-foot');
      const oneRow = async () => {
        const kids = [foot.getByTestId('prefs-discard'), foot.getByTestId('prefs-save')];
        const state = foot.getByTestId('prefs-state');
        if (await state.isVisible()) kids.unshift(state);
        const ys = [];
        for (const k of kids) {
          const b = await box(k);
          ys.push(Math.round(b.y + b.height / 2));
        }
        expect(Math.max(...ys) - Math.min(...ys), `centres ${ys}`).toBeLessThanOrEqual(2);
        const f = await box(foot);
        const s = await box(foot.getByTestId('prefs-save'));
        expect(s.x + s.width).toBeLessThanOrEqual(f.x + f.width + 1);
      };
      const st = foot.getByTestId('prefs-state');
      await expect(st).not.toHaveText('');
      // no-hidden-text jobs-5: its full text is on screen (it wraps), never only in a title.
      const readsInFull = () => st.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1 && getComputedStyle(el).textOverflow !== 'ellipsis');
      await expect.poll(readsInFull).toBe(true);
      await oneRow();

      const top = page.getByTestId('prefs-rerank-top-n');
      const cap = page.getByTestId('prefs-rerank-cap');
      await top.scrollIntoViewIfNeeded();
      const t = await box(top);
      const c = await box(cap);
      if (width >= 600) {
        // Side by side: the inputs share one top, the labels one top, the help texts one top.
        expect(Math.abs(t.y - c.y), `inputs ${t.y} vs ${c.y}`).toBeLessThanOrEqual(1);
        const lt = await box(page.locator('hud-jobs-prefs label[for="prefs-rerank-top-n"]'));
        const lc = await box(page.locator('hud-jobs-prefs label[for="prefs-rerank-cap"]'));
        expect(Math.abs(lt.y - lc.y)).toBeLessThanOrEqual(1);
        const ht = await box(page.locator('hud-jobs-prefs #prefs-rerank-top-n-help'));
        const hc = await box(page.locator('hud-jobs-prefs #prefs-rerank-cap-help'));
        expect(Math.abs(ht.y - hc.y)).toBeLessThanOrEqual(1);
      } else {
        expect(c.y).toBeGreaterThan(t.y + t.height);
      }

      // Dirty: still one row.
      await top.fill('12');
      await expect(foot.getByTestId('prefs-state')).toHaveText('Unsaved changes');
      await oneRow();
      await foot.getByTestId('prefs-discard').click();
      // A longer clean state wraps in its cell (no-hidden-text jobs-5) instead of pushing Save to a
      // second row. Last: writing the text by hand detaches it from the form's render.
      await expect(st).not.toHaveText('Unsaved changes');
      await st.evaluate((el) => (el.textContent = 'Nothing filtered yet; a longer state line still fits in its cell'));
      await oneRow();
      expect(await readsInFull()).toBe(true);
    });
  }

  test('q1-5 + q1-3: "Hidden (n)" with Edit preferences on its row; a lone ghost button lines up with the text', async ({ page, request }) => {
    await request.put('/api/preferences', { data: { ...DEFAULT_PREFS, exclude_title_words: ['backend'] } });
    await ready(page);
    await searchJobs(page);
    const show = page.getByTestId('jobs-show-hidden');
    await expect(show).toHaveAttribute('aria-expanded', 'false');
    await expect(show).toHaveText(/^\s*Hidden\s*\d+\s*$/);
    const edit = page.getByTestId('jobs-filtered-edit');
    const s = await box(show);
    const e = await box(edit);
    expect(Math.abs(s.y + s.height / 2 - (e.y + e.height / 2))).toBeLessThanOrEqual(2);
    await show.click();
    await expect(show).toHaveAttribute('aria-expanded', 'true');
    await expect(show).toHaveText(/^\s*Hidden\s*\d+\s*$/);
    const row = page.getByTestId('jobs-hidden').locator('.job-row').first();
    const open = row.locator('.acts a.btn.ghost');
    await expect(open).toBeVisible();
    const icon = await box(open.locator('sl-icon'));
    const title = await box(row.locator('.jt'));
    expect(Math.abs(icon.x - title.x), `icon ${icon.x} vs title ${title.x}`).toBeLessThanOrEqual(1);
  });

  test('q9-7: Save shows its hint as an sl-tooltip on hover; the row keeps working', async ({ page }) => {
    await ready(page);
    const results = await searchJobs(page);
    const row = results.locator('.job-row').first();
    const save = row.getByTestId('job-shortlist');
    await expect(save).not.toHaveAttribute('title', /.*/);
    await save.hover();
    await expect.poll(() => save.evaluate((el) => !!el.closest('sl-tooltip')?.open)).toBe(true);
    await expect(page.getByRole('tooltip').filter({ hasText: 'records a Save' })).toBeVisible();
    await page.mouse.move(0, 0);
    await expect.poll(() => save.evaluate((el) => !!el.closest('sl-tooltip')?.open)).toBe(false);
  });

  test('q9-2: a Jobs input shows the token outline on keyboard focus, no box-shadow ring', async ({ page }) => {
    await ready(page);
    await page.getByTestId('jobs-query').focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const st = await page.getByTestId('jobs-query').evaluate((el) => {
      const c = getComputedStyle(el);
      return { outline: c.outlineStyle, shadow: c.boxShadow };
    });
    expect(st.outline).not.toBe('none');
    expect(st.shadow).toBe('none');
  });
});
