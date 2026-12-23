// v2 final (openspec/changes/v2-p6-hardening T3): the generators in the Lit HUD. Resumes → Generate:
// cover letter, application answers (paste the questions) and interview prep, each with progress and
// Cancel, a draft viewer (DRAFT until approved) with Approve, Edit and Regenerate (which asks before
// replacing approved or edited text), and the cover letter's PDF. Generation is local (no polish) unless
// the journey ticks "Polish with Claude"; then the fake assistant (RESUME_FAKE_ASSISTANT_DELAY_MS) runs.
import { test, expect } from '@playwright/test';
import { ensureAccount, ensureApplication, a11yProbe } from './port-c.helpers.js';

let appId = '';

async function openApp(page) {
  await page.goto('/#resumes');
  await page.getByTestId('mission-log').locator(`[data-app-id="${appId}"]`).getByTestId('open-btn').click();
  await expect(page.getByTestId('detail-title')).toHaveText(/Globex/);
}

async function openGenerator(page, kind) {
  await page.getByTestId('generate-btn').click();
  await page.getByTestId(`gen-${kind}`).click();
  const gen = page.getByTestId('generator');
  await expect(gen).toBeVisible();
  return gen;
}

/** Own state: an earlier spec on the shared server may have left a draft of this kind, and the
 * generator then opens on it; New draft gives the test its own empty form. */
async function freshForm(gen) {
  await expect(gen.getByTestId('gen-start').or(gen.getByTestId('gen-doc'))).toBeVisible();
  if (await gen.getByTestId('gen-doc').isVisible()) await gen.getByTestId('gen-new').click();
  await expect(gen.getByTestId('gen-start')).toBeVisible();
}

async function docs(request, kind) {
  return (await (await request.get(`/api/documents?app_id=${appId}&kind=${kind}`)).json()).documents;
}

test.describe('v2 final: generators in Resumes', () => {
  test.beforeAll(async ({ request }) => {
    await ensureAccount(request);
    appId = await ensureApplication(request);
  });

  test('cover letter: generate a DRAFT, download its PDF, approve it (recorded in the audit log)', async ({ page, request }) => {
    await openApp(page);
    const gen = await openGenerator(page, 'cover_letter');
    await expect(page.getByRole('dialog', { name: /Cover letter/ })).toBeVisible();
    // Own state: an earlier spec may have left a cover letter for this application, and the
    // generator then opens on it. New draft gives this test its own empty form.
    await expect(gen.getByTestId('gen-start').or(gen.getByTestId('gen-doc'))).toBeVisible();
    if (await gen.getByTestId('gen-doc').isVisible()) await gen.getByTestId('gen-new').click();
    await expect(gen.getByTestId('gen-start')).toBeVisible();
    // Nothing leaves the machine by default: the polish is opt-in and says what it sends.
    // An sl-switch since polish G3.
    await expect(gen.getByTestId('gen-polish')).toHaveJSProperty('checked', false);
    await gen.getByTestId('gen-start').click();
    const doc = gen.getByTestId('gen-doc');
    await expect(doc).toBeVisible();
    await expect(gen.getByTestId('gen-status')).toHaveText('DRAFT');
    await expect(gen.getByTestId('gen-body')).toContainText(/\w+/);
    // PDF: a download, with progress while it renders.
    const [download] = await Promise.all([page.waitForEvent('download'), gen.getByTestId('gen-pdf').getByRole('button', { name: /PDF/ }).click()]);
    expect(download.suggestedFilename()).toMatch(/CoverLetter.*\.pdf$/);
    // Round 12 (a5-3): Approve asks a named confirm first, as Letters does.
    await gen.getByTestId('gen-approve').click();
    await gen.getByTestId('gen-approve-confirm').getByRole('button', { name: /Confirm: I read this cover letter and approve it/ }).click();
    await expect(gen.getByTestId('gen-status')).toHaveText('Approved');
    await expect(gen.getByTestId('gen-approve')).toBeHidden();
    const log = await (await request.get('/api/audit-log?kind=approval&limit=5')).json();
    expect(log.entries[0].summary).toContain('Cover letter approved');
  });

  test('progress shows the step and elapsed time; Cancel stops it and nothing is saved', async ({ page, request }) => {
    const before = (await docs(request, 'interview_prep')).length;
    await openApp(page);
    const gen = await openGenerator(page, 'interview_prep');
    await freshForm(gen);
    await gen.getByTestId('gen-polish').locator('[part~="control"]').click();
    await expect(gen.getByTestId('gen-polish')).toHaveJSProperty('checked', true);
    await gen.getByTestId('gen-start').click();
    const progress = gen.getByTestId('gen-progress');
    await expect(progress).toBeVisible();
    await expect(progress).toHaveAttribute('role', 'status');
    await expect(progress).toContainText('Polishing');
    await gen.getByTestId('gen-cancel').click();
    await expect(gen.getByTestId('gen-note')).toContainText('Cancelled');
    await expect(progress).toBeHidden();
    // The fake polish would have finished by now: a cancelled job stores nothing.
    await page.waitForTimeout(3000);
    expect((await docs(request, 'interview_prep')).length).toBe(before);
    await expect(gen.getByTestId('gen-start')).toBeEnabled();
  });

  test('application answers: the questions are required; edit (fact-guarded), then regenerate asks before replacing', async ({ page }) => {
    await openApp(page);
    const gen = await openGenerator(page, 'answers');
    await freshForm(gen);
    await gen.getByTestId('gen-start').click();
    await expect(gen.getByTestId('gen-questions-error')).toContainText('question');
    await expect(gen.getByTestId('gen-questions')).toBeFocused();
    await gen.getByTestId('gen-questions').fill('1. Why do you want to work at Globex?\n2. Describe a project you led.');
    await gen.getByTestId('gen-start').click();
    await expect(gen.getByTestId('gen-status')).toHaveText('DRAFT');
    await expect(gen.getByTestId('gen-items')).toContainText('Why do you want to work at Globex?');
    await expect(gen.getByTestId('gen-items')).toContainText('Describe a project you led.');

    // An edit that invents experience is refused by the fact guard; the stored text stays.
    const original = await gen.getByTestId('gen-body').innerText();
    await gen.getByTestId('gen-edit').click();
    const box = gen.getByTestId('gen-edit-text');
    await expect(box).toBeFocused();
    await box.fill(`${original}\n\nI have 37 years of COBOL mainframe experience at NASA.`);
    await gen.getByTestId('gen-edit-save').getByRole('button').click();
    // Round 8 V4: the refusal is under Save and Cancel (one row), points at the fix, has no Retry.
    const refused = gen.getByTestId('gen-edit-error');
    await expect(refused).toContainText('refused');
    await expect(refused).toContainText('add it to your profile');
    await expect(gen.getByRole('button', { name: 'Retry' })).toHaveCount(0);
    await expect(box).toBeFocused();
    const [saveBox, cancelBox] = [await gen.getByTestId('gen-edit-save').boundingBox(), await gen.getByTestId('gen-edit-cancel').boundingBox()];
    expect(Math.abs(saveBox.y + saveBox.height / 2 - (cancelBox.y + cancelBox.height / 2))).toBeLessThan(4);
    expect((await refused.boundingBox()).y).toBeGreaterThan(saveBox.y);
    await gen.getByTestId('gen-edit-cancel').click();
    await expect(gen.getByTestId('gen-body')).not.toContainText('COBOL');

    // A harmless edit is saved; it stays a DRAFT and is marked edited.
    await gen.getByTestId('gen-edit').click();
    await gen.getByTestId('gen-edit-text').fill(`${original}\n\nThank you for reading.`);
    await gen.getByTestId('gen-edit-save').getByRole('button').click();
    await expect(gen.getByTestId('gen-body')).toContainText('Thank you for reading.');
    await expect(gen.getByTestId('gen-status')).toHaveText('DRAFT');
    await expect(gen.getByTestId('gen-edited')).toBeVisible();

    // Regenerate asks first; Keep changes nothing.
    await gen.getByTestId('gen-regenerate').click();
    const ask = gen.getByTestId('gen-replace-confirm');
    await expect(ask).toBeVisible();
    await expect(ask).toContainText('edited');
    await expect(gen.getByTestId('gen-replace-no')).toBeFocused();
    await gen.getByTestId('gen-replace-no').click();
    await expect(ask).toBeHidden();
    await expect(gen.getByTestId('gen-body')).toContainText('Thank you for reading.');
    // Replace: a fresh draft without the hand edit.
    await gen.getByTestId('gen-regenerate').click();
    await gen.getByTestId('gen-replace-yes').click();
    await expect(gen.getByTestId('gen-body')).not.toContainText('Thank you for reading.');
    await expect(gen.getByTestId('gen-edited')).toBeHidden();
    await expect(gen.getByTestId('gen-status')).toHaveText('DRAFT');
  });

  test('interview prep: keyboard only, from the Generate menu to the draft and back; no PDF button', async ({ page }) => {
    await openApp(page);
    await page.getByTestId('generate-btn').focus();
    // ArrowDown opens the menu on its first item (the ARIA menu button pattern).
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('gen-cover_letter')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('gen-interview_prep')).toBeFocused();
    await page.keyboard.press('Enter');
    const gen = page.getByTestId('generator');
    await expect(page.getByRole('dialog', { name: /Interview prep/ })).toBeVisible();
    // No interview prep yet (the earlier one was cancelled): the form, its primary action focused.
    await expect(gen.getByTestId('gen-start')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(gen.getByTestId('gen-status')).toHaveText('DRAFT');
    await expect(gen.getByTestId('gen-pdf')).toHaveCount(0);
    const probe = await a11yProbe(page, 'generator');
    expect(probe.nameless).toEqual([]);
    expect(probe.small).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(gen).toBeHidden();
    await expect(page.getByTestId('generate-btn')).toBeFocused();
  });

  test('a failed generation shows the cause, and Generate draft tries again', async ({ page }) => {
    await openApp(page);
    let failed = false;
    await page.route('**/api/generate/cover-letter', (route) => {
      if (failed) return route.continue();
      failed = true;
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'the generator is busy', retryable: true }) });
    });
    const gen = await openGenerator(page, 'cover_letter');
    // The earlier cover letter loads first: New draft opens the form.
    await expect(gen.getByTestId('gen-doc').or(gen.getByTestId('gen-start')).first()).toBeVisible();
    if (await gen.getByTestId('gen-new').isVisible()) await gen.getByTestId('gen-new').click();
    await gen.getByTestId('gen-start').click();
    const err = gen.getByTestId('gen-error');
    await expect(err).toContainText('The generator is busy'); // the cause as a sentence (round 9, W3)
    // Round 8 V4: one way to try again: the primary Generate draft, not a second Retry beside it.
    await expect(err.getByRole('button', { name: 'Retry' })).toHaveCount(0);
    await expect(err).toContainText('Generate draft');
    await gen.getByTestId('gen-start').click();
    await expect(gen.getByTestId('gen-status')).toHaveText('DRAFT');
  });

  test('screenshots: the generator drawer at 1440 and 1024', async ({ page }) => {
    for (const [w, h] of [[1440, 900], [1024, 768]]) {
      await page.setViewportSize({ width: w, height: h });
      await openApp(page);
      const gen = await openGenerator(page, 'cover_letter');
      await expect(gen.getByTestId('gen-doc').or(gen.getByTestId('gen-start')).first()).toBeVisible();
      await page.screenshot({ path: `test-results/v2-generator-${w}.png` });
      await page.keyboard.press('Escape');
    }
  });
});
