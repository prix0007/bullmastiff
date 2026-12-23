// Round 13 merge, full run (round12-g4:91 under load): leaving the edited text counts as the action
// (G0), and the inline note above the generator then said "Done, moving on…" on a new line. That
// pushed the panel down between the learner's mousedown and mouseup on Save, so the click missed.
// The note keeps one status line reserved: nothing under it moves when the status changes.
import { test, expect } from '@playwright/test';
import { ensureReady, resetTutorials, expectStep } from './tutorials.helpers.js';

test.describe('round 13 merge: the inline note never moves the panel under the pointer', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });
  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
  });

  test('generators step 3: opening the editor is not the action, and nothing moves Save', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#tutorial/resumes-generators');
    await page.getByTestId('coach-show').click();
    await expectStep(page, 2, 8, 'Click Generate draft');
    await page.getByTestId('gen-start').click();
    await expectStep(page, 3, 8, 'Change a word and save');
    await page.getByTestId('gen-edit').click();
    const text = page.getByTestId('gen-edit-text');
    await text.fill('Dear Demo Co team,\n\nAn edited demo cover letter.');
    const save = page.getByTestId('gen-edit-save');
    const before = await save.boundingBox();
    // Opening the editor is not the action (the save is): no "Done, moving on…" yet. Past the
    // runner's last check (300 ms), nothing above Save has changed, so Save has not moved.
    await page.waitForTimeout(400);
    await expect(page.getByTestId('coach-inline-advancing')).toHaveCount(0);
    // What a mousedown on Save does first: the field loses focus.
    await text.evaluate((el) => el.blur());
    await page.waitForTimeout(400);
    const after = await save.boundingBox();
    expect(Math.abs(after.y - before.y), 'Save moved under the pointer').toBeLessThan(0.5);
    await save.click();
    await expectStep(page, 4, 8, 'Click Approve, then confirm');
    await page.keyboard.press('Escape');
  });
});
