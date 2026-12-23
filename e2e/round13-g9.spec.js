// Tutorials round 13, group 9: flaky E2E tests, root causes.
//  round12-g7:141 (the sandbox banner measured 7px above main's top): the window itself scrolled.
//  Screen-reader-only text in the stages (position: absolute, no positioned ancestor) escaped the
//  content column's scroll box and made the document up to 48px taller than the window (and the
//  shared #sr-status line 1px taller), so a focus or scroll during a tutorial moved the whole
//  page and hid the top bar. The window must never be scrollable: nothing is taller than it.
import { test, expect } from '@playwright/test';
import { ensureReady } from './tutorials.helpers.js';

const STAGES = ['jobs', 'resumes', 'pipeline', 'outreach', 'inbox', 'letters', 'settings-account', 'settings-profile', 'settings-connections', 'settings-sources', 'settings-preferences', 'settings-saved', 'settings-learning', 'settings-privacy'];

const pageBox = () => ({ scrollY: window.scrollY, height: document.scrollingElement.scrollHeight, window: window.innerHeight });

test.describe('round 13 g9: the window never scrolls', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });

  for (const size of [
    { width: 1024, height: 500 },
    { width: 1024, height: 768 },
  ]) {
    test(`at ${size.width}x${size.height} no stage makes the page taller than the window`, async ({ page }) => {
      await page.setViewportSize(size);
      const tall = {};
      for (const s of STAGES) {
        await page.goto(`/#${s}`);
        await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
        // Let the stage chunk load and render its first fetch.
        await expect(page.locator('hud-app main h1:visible').first()).toBeVisible();
        await page.waitForLoadState('networkidle');
        const b = await page.evaluate(pageBox);
        if (b.height > b.window) tall[s] = `${b.height} > ${b.window}`;
      }
      expect(tall).toEqual({});
    });
  }

  test('the jobs-search tutorial at 1024x500 never scrolls the window (the top bar stays put)', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 500 });
    await page.goto('/#jobs');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await page.evaluate(() => {
      window.__maxScrollY = 0;
      window.addEventListener('scroll', () => (window.__maxScrollY = Math.max(window.__maxScrollY, window.scrollY)));
    });
    await page.goto('/#tutorial/jobs-search');
    await expect(page.getByTestId('tutorial-banner')).toBeVisible();
    await expect(page.getByTestId('coach')).toBeVisible();
    // The coach brings step 1's control into view: wait until the content column has settled.
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const b = await page.evaluate(pageBox);
    expect(b.height).toBeLessThanOrEqual(b.window);
    expect(await page.evaluate(() => window.__maxScrollY)).toBe(0);
  });
});

// tutorials-t3:125 (stuck at "Step 2 of 4" after Show me, once in a busy shard; 5 stressed shard
// runs and 50 stressed solo runs did not reproduce it). Step 2's Show me chose the demo file only
// if the Batch panel was open, and silently did nothing otherwise, so anything that closed the
// panel between the steps left the learner pressing a button that did nothing. Show me now opens
// the panel itself (as the step's setup does) and says so on the card if it still can't.
test('resumes-batch: Show me on step 2 works even when the Batch panel was closed in between', async ({ page, request }) => {
  await ensureReady(request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#tutorial/resumes-batch');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('coach-progress')).toHaveText('Step 1 of 4');
  await page.getByTestId('coach-show').click();
  await expect(page.getByTestId('coach-progress')).toHaveText('Step 2 of 4');
  // The learner (or a late re-render) closes the panel before pressing Show me.
  await page.getByTestId('batch-toggle').click();
  await expect(page.getByTestId('batch-toggle')).toHaveAttribute('aria-expanded', 'false');
  await page.getByTestId('coach-show').click();
  await expect(page.getByTestId('coach-progress')).toHaveText('Step 3 of 4', { timeout: 10_000 });
  await expect(page.getByTestId('batch-count')).toContainText('3 links');
  await page.getByTestId('coach-exit').click();
});
