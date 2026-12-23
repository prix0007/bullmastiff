// The Jobs query tip ("Tip: quotes for an exact phrase…") and its after-search twin ("This search
// reads as: …") sit in normal flow between the search bar and the filter bar: no overlap with either
// at 1440, 1024 and 390, lined up with the search field, small muted text, and described to the
// field by aria-describedby. The filter bar under it: on one row, its labels share one top and one
// size, and the "Only with salary" switch is centred on the controls, not on the labels above them.
import { test, expect } from '@playwright/test';
import { ensureReady, resetSharedState } from './tutorials.helpers.js';

const WIDTHS = { 1440: 900, 1024: 768, 390: 844 };
const SHOTS = process.env.JOBS_TIP_SHOTS || '';

async function openJobs(page, width) {
  await page.setViewportSize({ width, height: WIDTHS[width] });
  await page.goto('/#jobs');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('jobs-query')).toBeVisible();
}

async function box(loc, what) {
  const b = await loc.boundingBox();
  expect(b, `${what} has a box`).not.toBeNull();
  return { top: b.y, bottom: b.y + b.height, left: b.x, right: b.x + b.width, height: b.height };
}

/** The tip (or hints line) is below the whole search bar and above the filter bar, never on them. */
async function expectInFlow(page, tip, width) {
  const bar = await box(page.locator('form.bar'), 'form.bar');
  const t = await box(tip, 'the tip');
  const filters = await box(page.locator('hud-jobs-filters'), 'hud-jobs-filters');
  const query = await box(page.getByTestId('jobs-query'), 'the search field');
  expect(t.top, `${width}: the tip starts below the search bar (bar ends at ${bar.bottom})`).toBeGreaterThanOrEqual(bar.bottom + 4);
  expect(t.bottom, `${width}: the tip ends above the filter bar (filters start at ${filters.top})`).toBeLessThanOrEqual(filters.top - 4);
  expect(Math.abs(t.left - query.left), `${width}: the tip lines up with the search field`).toBeLessThanOrEqual(1);
  expect(t.right, `${width}: the tip stays inside the bar's width`).toBeLessThanOrEqual(bar.right + 1);
}

test.describe('Jobs: the query tip and the top area', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
    await resetSharedState(request);
  });

  for (const width of Object.keys(WIDTHS).map(Number)) {
    test(`${width}: the tip sits between the search bar and the filters, muted, described to the field`, async ({ page }) => {
      await openJobs(page, width);
      const tip = page.locator('#jobs-query-tip');
      await expect(tip).toBeVisible();
      await expect(tip).toContainText('“quotes” for an exact phrase');
      await expectInFlow(page, tip, width);
      const style = await tip.evaluate((el) => {
        // --muted resolved in the tip's own scope, through a probe beside it.
        const probe = document.createElement('span');
        probe.style.color = 'var(--muted)';
        el.parentNode.appendChild(probe);
        const muted = getComputedStyle(probe).color;
        probe.remove();
        return { fontSize: getComputedStyle(el).fontSize, color: getComputedStyle(el).color, muted };
      });
      expect(style.fontSize, 'the tip is --fs-xs').toBe('11px');
      expect(style.color, 'the tip is --muted').toBe(style.muted);
      await expect(tip.locator('sl-icon[name="info-circle"]')).toHaveAttribute('aria-hidden', 'true');
      const ids = ((await page.getByTestId('jobs-query').getAttribute('aria-describedby')) ?? '').split(/\s+/);
      expect(ids).toContain(await tip.getAttribute('id'));
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/tip-${width}.png` });
    });

    test(`${width}: after a search, "This search reads as" takes the same place`, async ({ page }) => {
      await openJobs(page, width);
      await page.getByTestId('jobs-query').fill('"react engineer" -solidity');
      await page.getByTestId('jobs-search').click();
      const hints = page.getByTestId('jobs-query-hints');
      await expect(hints).toContainText('Exact phrase: “react engineer”');
      await expect(page.getByTestId('jobs-search')).not.toHaveAttribute('aria-busy', 'true');
      await expectInFlow(page, hints, width);
      const ids = ((await page.getByTestId('jobs-query').getAttribute('aria-describedby')) ?? '').split(/\s+/);
      expect(ids).toContain(await hints.getAttribute('id'));
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/hints-${width}.png` });
    });
  }
  for (const width of [1440, 1024]) {
    test(`${width}: the quick filters' labels line up, and the switch sits on the control line`, async ({ page }) => {
      await openJobs(page, width);
      const posted = page.getByTestId('jobs-filter-posted');
      await expect(posted).toBeVisible();
      const slLabel = async (testId) =>
        page.getByTestId(testId).evaluate((el) => {
          const l = el.shadowRoot.querySelector('[part~="form-control-label"]');
          const r = l.getBoundingClientRect();
          return { top: r.y, fontSize: getComputedStyle(l).fontSize };
        });
      const salaryLabel = await page.locator('label[for="jf-salary"]').evaluate((l) => ({ top: l.getBoundingClientRect().y, fontSize: getComputedStyle(l).fontSize }));
      const labels = { posted: await slLabel('jobs-filter-posted'), workmode: await slLabel('jobs-filter-workmode'), salary: salaryLabel };
      for (const [name, l] of Object.entries(labels)) {
        expect(Math.abs(l.top - labels.posted.top), `${width}: the ${name} label's top (${l.top}) is the Posted label's (${labels.posted.top})`).toBeLessThanOrEqual(1);
        expect(l.fontSize, `${width}: the ${name} label is the Posted label's size`).toBe(labels.posted.fontSize);
      }
      const centre = (b) => b.top + b.height / 2;
      const input = await box(page.getByTestId('jobs-filter-salary'), 'the salary field');
      const sw = await box(page.getByTestId('jobs-filter-salary-required'), 'the Only with salary switch');
      expect(Math.abs(centre(sw) - centre(input)), `${width}: the switch is centred on the controls (${centre(sw)} vs ${centre(input)})`).toBeLessThanOrEqual(1);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/filters-${width}.png` });
    });
  }
});
