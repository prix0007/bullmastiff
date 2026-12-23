// Round 13, group 5 (b5-2, b5-3) in Brave.
// b5-2: Esc while the generator's Approve confirm is armed only disarms it: focus returns to Approve,
//       the drawer stays open (modal, and modeless in a tutorial) and the tutorial is not exited.
// b5-3: after Draft letter, focus goes to the letter heading at the top of the panel (in view) and
//       "Draft, not approved" is announced, not to the body textarea further down.
import { test, expect } from '@playwright/test';
import { ensureReady, resetTutorials, coach, expectStep } from './tutorials.helpers.js';
import { ensureApplication } from './port-c.helpers.js';
import { slPick } from './sl.helpers.js';

async function openCoverLetterDraft(page, request) {
  const appId = await ensureApplication(request);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#resumes');
  await page.getByTestId('mission-log').locator(`[data-app-id="${appId}"]`).getByTestId('open-btn').click();
  await page.getByTestId('generate-btn').click();
  await page.getByTestId('gen-cover_letter').click();
  const gen = page.getByTestId('generator');
  await expect(gen.getByTestId('gen-start').or(gen.getByTestId('gen-doc'))).toBeVisible();
  if (!(await gen.getByTestId('gen-doc').isVisible())) {
    await gen.getByTestId('gen-start').click();
    await expect(gen.getByTestId('gen-doc')).toBeVisible();
  }
  return gen;
}

test.describe.serial('Round 13 g5: generator confirm Esc and Letters focus', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
  });

  test.beforeEach(async ({ request }) => {
    await resetTutorials(request);
  });

  test('b5-2: Esc on the armed Approve confirm disarms it, returns focus to Approve and keeps the drawer open', async ({ page, request }) => {
    const gen = await openCoverLetterDraft(page, request);
    if (!(await gen.getByTestId('gen-approve').isVisible())) {
      // An approved latest draft has no Approve: start a fresh draft.
      await gen.getByTestId('gen-new').click();
      await gen.getByTestId('gen-start').click();
    }
    const approvals = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && /\/approve$/.test(new URL(r.url()).pathname)) approvals.push(r.url());
    });
    await gen.getByTestId('gen-approve').click();
    await expect(gen.getByTestId('gen-approve-confirm').getByRole('button')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(gen.getByTestId('gen-approve-confirm')).toHaveCount(0);
    await expect(gen.getByTestId('gen-approve')).toBeFocused();
    await expect(gen.getByTestId('gen-doc')).toBeVisible();
    // Esc from Cancel (still inside the armed row) does the same.
    await gen.getByTestId('gen-approve').click();
    await gen.getByTestId('gen-approve-cancel').focus();
    await page.keyboard.press('Escape');
    await expect(gen.getByTestId('gen-approve')).toBeFocused();
    await expect(gen.getByTestId('gen-doc')).toBeVisible();
    // Armed, with focus elsewhere in the drawer (the text): Esc still only disarms.
    await gen.getByTestId('gen-approve').click();
    await gen.getByTestId('gen-body').focus();
    await page.keyboard.press('Escape');
    await expect(gen.getByTestId('gen-approve')).toBeFocused();
    await expect(gen.getByTestId('gen-doc')).toBeVisible();
    // Not armed: Esc closes the drawer as before.
    await page.keyboard.press('Escape');
    await expect(gen).toBeHidden();
    expect(approvals).toEqual([]);
  });

  test('b5-2 in the generators tutorial: Esc on the armed confirm disarms it and neither closes the drawer nor exits', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#tutorial/resumes-generators');
    await expect(coach(page)).toBeVisible();
    await page.getByTestId('coach-show').click();
    await expectStep(page, 2, 8, 'Click Generate draft');
    await page.getByTestId('gen-start').click();
    await expectStep(page, 3, 8, 'Change a word and save');
    await page.getByTestId('gen-edit').click();
    await page.getByTestId('gen-edit-text').fill('Dear Demo Co team,\n\nAn edited demo cover letter.');
    await page.getByTestId('gen-edit-save').click();
    await expectStep(page, 4, 8, 'Click Approve, then confirm');
    await page.getByTestId('gen-approve').click();
    const confirm = page.getByTestId('gen-approve-confirm').getByRole('button');
    await expect(confirm).toBeVisible();
    await confirm.focus();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('gen-approve-confirm')).toHaveCount(0);
    await expect(page.getByTestId('gen-approve')).toBeFocused();
    await expect(page.getByTestId('generator').getByTestId('gen-doc')).toBeVisible();
    await expectStep(page, 4, 8, 'Click Approve, then confirm');
    await page.keyboard.press('Escape');
  });

  test('b5-3: after Draft letter the letter heading is focused and in view, and "Draft, not approved" is said', async ({ page, request }) => {
    const appId = await ensureApplication(request);
    const tag = `G5 ${Date.now()}`;
    const r = await request.post('/api/recommenders', {
      data: { name: `Robin ${tag}`, email: 'robin@example.org', title: 'Staff Engineer', org: 'Example Org', relationship: 'my tech lead', known_since: '2022', notes: 'Saw the SSR migration.', evidence: [] },
    });
    expect(r.ok()).toBeTruthy();
    const rec = await r.json();
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/#letters');
    await slPick(page, 'letter-rec', rec.id);
    await slPick(page, 'letter-app', appId);
    await expect(page.getByTestId('letter-generate')).toHaveText(/Draft letter/);
    await page.getByTestId('letter-generate').click();
    await expect(page.getByTestId('letter-body')).toHaveValue(/./);
    const heading = page.locator('#h-letter');
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
    await expect(page.getByTestId('letter-status')).toBeInViewport();
    await expect(page.locator('#sr-status')).toContainText('Draft, not approved');
    await request.delete(`/api/recommenders/${rec.id}`);
  });
});
