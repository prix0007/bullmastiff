// add-auto-apply, Track C (design D28, D29): the "Auto-apply to a listing" tutorial end to end, in
// the tutorial sandbox. It must never reach the server's /api/apply/* routes, never start a browser
// (GET /api/apply/current stays null) and never submit anything to the fixture ATS.
//
// It needs Track B's tutorial and Track A's routes (for the null-session check), so it is fixme
// until HUD_APPLY_E2E=1, like e2e/auto-apply.spec.js.
import { test, expect } from '@playwright/test';
import { APPLY_E2E, APPLY_PENDING, USER_ANSWERS, atsSubmissions, card, fieldRow, resetAts } from './apply.helpers.js';
import { coach, ensureReady, expectCleanedUp, resetTutorials, riskyLog, walkTutorial } from './tutorials.helpers.js';

const SHOTS = 'test-results/tutorials-auto-apply/';
const ID = 'resumes-auto-apply';

test.describe.serial('Tutorial: Auto-apply to a listing (D28)', () => {
  test.fixme(!APPLY_E2E, APPLY_PENDING);

  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
    await resetAts(request);
  });

  test.beforeEach(async ({ request }) => {
    await resetTutorials(request);
  });

  test('walks the demo form to "Submitted (tutorial: nothing was sent)" with no apply request, no browser and no submission', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Counted from the moment the sandbox is on: the Resumes stage may load GET /api/apply/missions
    // for real before the tutorial starts.
    let sandboxOn = false;
    const applyCalls = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (sandboxOn && u.pathname.startsWith('/api/apply/')) applyCalls.push(`${r.method()} ${u.pathname}`);
    });
    const log = riskyLog(page, [/^\/api\/apply\//, /^\/api\/applications/, /^\/api\/documents/]);
    await page.goto(`/#tutorial/${ID}`);
    await expect(page.getByTestId('view-resumes')).toBeVisible();
    await expect(coach(page)).toBeVisible();
    await expect(page.getByTestId('tutorial-banner')).toBeVisible();
    sandboxOn = true;

    await walkTutorial(page, request, ID, [
      // Show me presses the Apply trigger, then "Auto-apply on Greenhouse (demo)".
      { instruction: 'Open Apply, then Auto-apply', act: (p) => p.getByTestId('coach-show').click() },
      {
        instruction: 'Watch it fill the form',
        act: async (p) => {
          await expect(card(p)).toBeVisible();
          await expect(p.getByTestId('apply-demo-form')).toContainText('Tutorial · a demo listing on a fictional ATS: no browser was opened.');
          await expect(card(p)).toContainText('demo-ats.example.com');
          await expect(card(p).getByTestId('apply-fields')).toBeVisible();
          await p.screenshot({ path: `${SHOTS}review-1440.png` });
        },
      },
      {
        instruction: 'Fill in the notice period',
        act: async (p) => {
          const row = fieldRow(p, 'notice_period');
          await row.getByRole('button', { name: /Edit/ }).click();
          await row.getByRole('textbox').fill(USER_ANSWERS.notice_period);
          await row.getByRole('button', { name: 'Save' }).click();
        },
      },
      { instruction: 'Review the draft answer', act: (p) => fieldRow(p, 'custom_question').getByTestId('apply-accept-draft').click() },
      {
        instruction: 'Click Submit application',
        act: async (p) => {
          await card(p).getByTestId('apply-submit').click();
          await expect(card(p)).toContainText('Submitted (tutorial: nothing was sent)');
          await p.screenshot({ path: `${SHOTS}submitted-1440.png` });
        },
      },
      // Done closes the card, so the finished card has the stage to itself (round 11, Y2).
      { instruction: 'Click Done', act: async (p) => {
        await card(p).getByTestId('apply-done').click();
        await expect(card(p)).toBeHidden();
      } },
    ]);

    await expectCleanedUp(page);
    expect(applyCalls, 'the sandbox mocks every /api/apply route in the page').toEqual([]);
    expect(log.report()).toEqual([]);
    const cur = await request.get('/api/apply/current');
    expect(cur.ok()).toBeTruthy();
    expect(await cur.json()).toEqual({ session: null });
    expect(await atsSubmissions(request)).toEqual([]);
  });
});
