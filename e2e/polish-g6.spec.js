// polish-ui-components G6: Settings → Preferences and Learning on the standard controls, measured in
// Brave at 1440, 1024 and 390 (p6-5..8, p6-15, p6-18, p1-9, p1-10, p1-12, the tab strip).
import { test, expect } from '@playwright/test';
import { ensureReady, resetTutorials } from './tutorials.helpers.js';

const SIZES = { desk: { width: 1440, height: 900 }, mid: { width: 1024, height: 800 }, phone: { width: 390, height: 844 } };

async function open(page, tab, size) {
  await page.setViewportSize(size);
  await page.goto(`/#settings-${tab}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId(`stab-${tab}`)).toHaveAttribute('aria-selected', 'true');
}

const box = (loc) => loc.evaluate((el) => {
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom, right: r.right };
});

test.describe('polish G6: Preferences and Learning', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });
  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
  });

  for (const [name, size] of Object.entries(SIZES)) {
    test(`layout at ${size.width}: group rhythm, sticky bar on one row, weights`, async ({ page }) => {
      await open(page, 'preferences', size);
      const form = page.getByTestId('prefs-form');
      await expect(form.getByTestId('prefs-seniority-min')).toBeVisible();
      // p6-5 / p1-9: groups are --sp-6 (24px) apart.
      const gaps = await form.locator('.pref-group + .pref-group').evaluateAll((els) =>
        els.map((el) => Math.round(el.getBoundingClientRect().top - el.previousElementSibling.getBoundingClientRect().bottom)),
      );
      expect(gaps.length).toBeGreaterThanOrEqual(5);
      for (const g of gaps) expect(g).toBe(24);
      // p6-8: the sticky bar has a divider and a shadow and stays on one row.
      const bar = form.locator('.prefs-bar');
      const st = await bar.evaluate((el) => ({ b: getComputedStyle(el).borderBottomWidth, s: getComputedStyle(el).boxShadow }));
      expect(st.b).toBe('1px');
      expect(st.s).not.toBe('none');
      const save = await box(page.getByTestId('prefs-save'));
      const discard = await box(page.getByTestId('prefs-discard'));
      const state = await box(page.getByTestId('prefs-state'));
      expect(Math.abs(save.y + save.h / 2 - (discard.y + discard.h / 2))).toBeLessThan(2);
      expect(Math.abs(save.y + save.h / 2 - (state.y + state.h / 2))).toBeLessThan(4);
      // No page-wide horizontal scroll.
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      // p6-18 / p1-12: weight labels never wrap at desktop; below 600 the slider sits under its label.
      const rows = await page.locator('#prefs-weights .weight').evaluateAll((els) =>
        els.map((el) => {
          const l = el.querySelector('label').getBoundingClientRect();
          const r = el.querySelector('input').getBoundingClientRect();
          const lh = parseFloat(getComputedStyle(el.querySelector('label')).lineHeight) || 20;
          return { lines: Math.round(l.height / lh), labelBottom: l.bottom, rangeTop: r.top, rangeLeft: r.left };
        }),
      );
      if (name === 'phone') {
        for (const r of rows) expect(r.rangeTop).toBeGreaterThanOrEqual(r.labelBottom - 1);
      } else {
        for (const r of rows) expect(r.lines).toBe(1);
        // One slider column: every slider starts at the same x.
        expect(new Set(rows.map((r) => Math.round(r.rangeLeft))).size).toBe(1);
      }
      // Salary: amount and currency are one joined group (touching, same height).
      const amt = await box(page.getByTestId('prefs-salary-amount'));
      const cur = await box(page.getByTestId('prefs-salary-currency').locator('[part~="combobox"]'));
      expect(Math.abs(amt.right - cur.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(amt.h - cur.h)).toBeLessThanOrEqual(1);
      expect(Math.abs(amt.bottom - cur.bottom)).toBeLessThanOrEqual(1);
    });
  }

  test('label hierarchy: group labels at --fs-md/600, sub-labels muted', async ({ page }) => {
    await open(page, 'preferences', SIZES.desk);
    const g = await page.locator('.group-label').first().evaluate((el) => ({ fs: getComputedStyle(el).fontSize, fw: getComputedStyle(el).fontWeight }));
    expect(g).toEqual({ fs: '13px', fw: '600' });
    const sub = await page.locator('.sub-label').first().evaluate((el) => getComputedStyle(el).color);
    const muted = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--muted').trim());
    const probe = await page.evaluate((c) => {
      const d = document.createElement('div');
      d.style.color = c;
      document.body.append(d);
      const v = getComputedStyle(d).color;
      d.remove();
      return v;
    }, muted);
    expect(sub).toBe(probe);
  });

  test('keyboard: remote radios with arrows, seniority select, rerank switch, chips', async ({ page, request }) => {
    // Start from the default preferences (other specs in the run may have saved some).
    const { defaults } = await (await request.get('/api/preferences')).json();
    expect((await request.put('/api/preferences', { data: defaults })).ok()).toBeTruthy();
    await open(page, 'preferences', SIZES.desk);
    // Empty chip lists are hidden.
    await expect(page.getByTestId('prefs-companies')).toBeHidden();
    await page.getByTestId('prefs-remote-ok').click();
    await expect(page.getByTestId('prefs-remote-ok')).toBeChecked();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('prefs-remote-only')).toBeChecked();
    await expect(page.getByTestId('prefs-remote-only')).toBeFocused();
    await expect(page.getByTestId('prefs-state')).toContainText('Unsaved');
    // Seniority: an sl-select operated from the keyboard.
    const min = page.getByTestId('prefs-seniority-min');
    // Tab order: the location field, its Add button, then From.
    await page.getByTestId('prefs-location-input').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(min).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(min.locator('sl-option[value="senior"]')).toBeVisible();
    // Arrow to the option and pick it with Enter; focus returns to the select.
    await page.keyboard.type('se');
    await page.keyboard.press('Enter');
    await expect(min).toHaveJSProperty('value', 'senior');
    await expect(min).toBeFocused();
    // The rerank switch: Space toggles it.
    const sw = page.getByTestId('prefs-rerank').getByRole('switch');
    await sw.focus();
    await page.keyboard.press('Space');
    await expect(sw).toBeChecked();
    // Number fields say their range and unit.
    await expect(page.locator('#prefs-rerank-top-n-help')).toContainText('2–50');
    await expect(page.locator('#prefs-rerank-cap-help')).toContainText('1–500');
    await page.getByTestId('prefs-discard').click();
    await expect(page.getByTestId('prefs-remote-ok')).toBeChecked();
  });

  test('tab strip: hover underline, inset focus ring', async ({ page }) => {
    await open(page, 'preferences', SIZES.desk);
    const tab = page.getByTestId('stab-saved');
    await tab.hover();
    expect(await tab.evaluate((el) => getComputedStyle(el).borderBottomColor)).not.toBe('rgba(0, 0, 0, 0)');
    await page.getByTestId('stab-preferences').focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    const ring = await page.getByTestId('stab-preferences').evaluate((el) => getComputedStyle(el).boxShadow);
    expect(ring).toContain('inset');
  });

  for (const size of Object.values(SIZES)) {
    test(`learning at ${size.width}: chip state, margin after the head, bordered track`, async ({ page }) => {
      await open(page, 'learning', size);
      const state = page.getByTestId('learning-state');
      await expect(state).toBeVisible();
      // Final polish F3 (q6-8): a hud-chip with a tone, at the chip token size.
      expect(await state.evaluate((el) => el.tagName)).toBe('HUD-CHIP');
      const head = await box(page.locator('.learning-head'));
      const what = await box(page.locator('#learning-what'));
      expect(what.y - head.bottom).toBeGreaterThanOrEqual(12);
      const track = page.getByTestId('learning-progress');
      expect(await track.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('1px');
      const sw = page.getByTestId('learning-use');
      await expect(sw.getByRole('switch')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }
});
