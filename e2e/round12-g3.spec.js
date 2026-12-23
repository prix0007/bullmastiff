// Tutorials round 12, group 3 (the Jobs stage): a2-1, a2-3, a2-5, a2-6 and the Jobs half of a3-3,
// measured in Brave. Each test leaves no tutorial in progress and no feedback behind.
import { test, expect } from '@playwright/test';
import { coach, ensureReady, resetTutorials } from './tutorials.helpers.js';

async function ready(page, width = 1440) {
  await page.setViewportSize(width >= 1440 ? { width, height: 900 } : { width, height: 768 });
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

/** A row with no feedback yet (neither saved nor dismissed). */
const freshRow = (results) => results.locator('.job-row').filter({ has: results.page().locator('[data-testid="job-shortlist"][aria-pressed="false"]') }).first();

test.describe.serial('round 12 group 3: the Jobs stage', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });

  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
  });

  test('a2-1 + a2-5: a dismissed listing offers Restore, and restoring it closes its stale Undo toast', async ({ page }) => {
    await ready(page);
    const results = await searchJobs(page);
    const row = freshRow(results);
    const id = await row.getAttribute('data-job-id');
    await row.getByTestId('job-dismiss').click();
    const toast = page.getByTestId('feedback-toast');
    await expect(toast).toContainText('Dismissed');

    await page.getByTestId('jobs-show-dismissed').click();
    const box = page.getByTestId('jobs-dismissed');
    const restore = box.locator(`.job-row[data-job-id="${id}"]`).getByTestId('job-dismiss');
    // a2-5: the pressed button says what it does now.
    await expect(restore).toHaveText('Restore');
    await expect(restore).toHaveAttribute('aria-pressed', 'true');
    await expect(box).toContainText('press Restore');
    await restore.click();
    await expect(results.locator(`.job-row[data-job-id="${id}"]`)).toHaveCount(1);
    // a2-1: the toast about this listing goes with the dismiss it described.
    await expect(toast).toBeHidden();
    await expect(results.locator(`.job-row[data-job-id="${id}"]`).getByTestId('job-dismiss')).toHaveText('Dismiss');
  });

  test('a2-6: at 1024 the Remote only box, Search and Save this search wrap together', async ({ page }) => {
    await ready(page, 1024);
    const top = async (id) => (await page.getByTestId(id).boundingBox()).y;
    const search = await page.getByTestId('jobs-search').boundingBox();
    const save = await page.getByTestId('jobs-save-search').boundingBox();
    // Same row: the vertical centres line up.
    expect(Math.abs(search.y + search.height / 2 - (save.y + save.height / 2))).toBeLessThan(4);
    const remote = await page.getByTestId('jobs-remote').boundingBox();
    expect(Math.abs(remote.y + remote.height / 2 - (save.y + save.height / 2))).toBeLessThan(8);
    expect(await top('jobs-query')).toBeLessThanOrEqual(await top('jobs-save-search'));
  });

  test('a2-3 + a3-3: the drawer shows one save status, and the rerank clears "Preferences saved"', async ({ page }) => {
    test.setTimeout(120_000);
    await ready(page);
    await page.getByTestId('help-menu').click();
    await page.getByRole('menuitem', { name: 'Tutorials' }).click();
    await page.locator('[data-testid="tut-row"][data-id="jobs-rerank"]').getByTestId('tut-start').click();
    await expect(coach(page)).toBeVisible();
    await page.getByTestId('jobs-search').click();
    await expect(page.getByTestId('jobs-results').locator('.job-row').first()).toBeVisible();

    await page.getByTestId('jobs-prefs-open').click();
    const drawer = page.getByTestId('jobs-prefs-drawer');
    const state = page.getByTestId('jobs-prefs-foot').getByTestId('prefs-state');
    await drawer.getByTestId('prefs-rerank').getByRole('switch').focus();
    await page.keyboard.press('Space');
    // Unsaved edits are still said beside Save.
    await expect(state).toHaveText('Unsaved changes');
    await expect(state).toBeVisible();
    await page.getByTestId('jobs-prefs-foot').getByTestId('prefs-save').click();
    // a2-3: after Save, one line tells the state (Updating…, then what changed); the form's own
    // "Saving…"/"Saved" beside the button is not repeated.
    await expect(state).toBeHidden();
    await expect(page.getByTestId('jobs-prefs-change')).toBeVisible();
    await expect(state).toBeHidden();

    // improve-job-search D22: the tutorial's next step ("Search the demo listings") closes the drawer
    // itself once Preferences are saved, so there is no Show results to press here.
    await expect(page.getByTestId('jobs-prefs-drawer')).toBeHidden();
    // a3-3: the ranking step started by that search replaces the stale "Preferences saved" line
    // (improve-job-search D16: the step shows before the rows, then Claude's order).
    await expect(page.locator('[data-testid="jobs-rank-step"], [data-testid="jobs-rerank"]:has-text("Reranked by Claude")').first()).toBeVisible();
    await expect(page.getByTestId('jobs-status')).not.toContainText('Preferences saved');
    await expect(page.getByTestId('jobs-rerank')).toContainText('Reranked by Claude', { timeout: 30_000 });
    await expect(page.getByTestId('jobs-status')).not.toContainText('Preferences saved');
  });
});
