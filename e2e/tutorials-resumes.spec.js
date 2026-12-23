// add-feature-tutorials T2b: the Resumes & documents tutorials in Brave. Every tutorial is walked
// end to end by its real actions with the harness (coach-mark probe on every step), with Show me on
// at least one step each; one is left with Esc and resumed after a reload, one is run by keyboard
// only, one at 1024. The request log proves no build, edit, chat, generator or approve request left
// the page, and the cleanup check proves no demo mission is left behind.
import { test, expect } from '@playwright/test';
import { coach, ensureReady, expectCleanedUp, expectStep, probeCoach, progressOf, resetTutorials, riskyLog, walkTutorial } from './tutorials.helpers.js';

const SHOTS = 'test-results/tutorials-resumes/';
const DEMO_LINK = 'https://jobs.demo.example.com/demo-visual-designer';
const DEMO_JD = [
  'Demo Interaction Designer at Placeholder Inc',
  'A fictional job description for the tutorial. Nothing here is a real job.',
  'You will use Demo skill A and Demo skill B every day, and Demo skill C for the design system.',
  'Nice to have: Demo skill D and Demo skill E.',
].join('\n');

/** Writes a Resumes tutorial must never send: builds, edits, mission changes, chat, generators, approvals. */
const EXTRA_RISKY = [/^\/api\/edits$/, /^\/api\/applications/, /^\/api\/documents/, /^\/api\/analyze$/];

const showMe = (p) => p.getByTestId('coach-show').click();
const wait = async () => {};

async function start(page, id, width = 1440) {
  await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
  const log = riskyLog(page, EXTRA_RISKY);
  await page.goto(`/#tutorial/${id}`);
  await expect(page.getByTestId('view-resumes')).toBeVisible();
  await expect(coach(page)).toBeVisible();
  return log;
}

/** After the tutorial: no request left, no demo mission, the sandbox banner gone. */
async function expectClean(page, log) {
  await expectCleanedUp(page);
  await expect(page.locator('[data-app-id^="tutorial-"]')).toHaveCount(0);
  await expect(page.getByTestId('mission-tutorial-chip')).toHaveCount(0);
  expect(log.report()).toEqual([]);
}

const shot = (page, name) => page.screenshot({ path: `${SHOTS}${name}.png` });

test.describe.serial('Tutorials: Resumes & documents (T2b)', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
  });

  test.beforeEach(async ({ request }) => {
    await resetTutorials(request);
  });

  test('Learn this on Resumes starts "Tailor your first resume": paste a JD, launch, watch, read the score', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const log = riskyLog(page, EXTRA_RISKY);
    await page.goto('/#resumes');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    const nudge = page.getByTestId('view-resumes').getByTestId('tutorial-nudge');
    await expect(nudge).toContainText('Tailor your first resume');
    const learn = page.getByRole('button', { name: 'Learn this: Resumes tutorial' });
    await expect(learn).not.toHaveAttribute('aria-disabled', 'true');
    await learn.click();
    await expect(page.getByTestId('tutorial-banner')).toBeVisible();
    // Demo missions only, each with the Tutorial chip.
    await expect(page.locator('.mcard[data-app-id^="tutorial-app-"]')).toHaveCount(2);
    await expect(page.getByTestId('mission-tutorial-chip').first()).toHaveText('Tutorial');
    let n = 0;
    await walkTutorial(page, request, 'first-resume', [
      { instruction: 'Click Paste JD', act: async (p) => { await shot(p, `first-resume-${++n}`); await p.getByTestId('jd-toggle').click(); } },
      { instruction: 'Paste the demo job description', act: async (p) => { await shot(p, `first-resume-${++n}`); await p.getByTestId('jd-input').fill(DEMO_JD); } },
      {
        instruction: 'Click Launch',
        act: async (p) => {
          await expect(p.getByTestId('scan-chips')).toContainText('Demo skill D');
          await shot(p, `first-resume-${++n}`);
          await p.getByTestId('launch-btn').click();
        },
      },
      { instruction: 'Watch the build', act: async (p) => { await expect(p.getByTestId('preview-building')).toBeVisible(); await shot(p, `first-resume-${++n}`); } },
      { instruction: 'Read the ATS score', act: async (p) => { await shot(p, `first-resume-${++n}`); await p.getByTestId('coach-next').click(); } },
      { instruction: 'Switch to Edit text', act: async (p) => { await shot(p, `first-resume-${++n}`); await showMe(p); } },
    ]);
    await expect(learn).toBeFocused();
    await expectClean(page, log);
    // Used once: the nudge does not come back.
    await expect(nudge).toHaveCount(0);
  });

  test('Build from a job link: link, Launch, the build log in Activity, close Activity', async ({ page, request }) => {
    const log = await start(page, 'resumes-link');
    await walkTutorial(page, request, 'resumes-link', [
      { instruction: 'Paste the demo job link', act: showMe },
      { instruction: 'Click Launch', act: (p) => p.getByTestId('launch-btn').click() },
      { instruction: 'Click the build to see its log', act: (p) => p.getByTestId('mission-inflight').first().click() },
      { instruction: 'Watch the build finish', act: async (p) => { await expect(p.getByTestId('telemetry-log')).toContainText(`Fetching job link: ${DEMO_LINK}`); await shot(p, 'resumes-link-log'); } },
      { instruction: 'Close Activity', act: (p) => p.getByRole('button', { name: 'Close activity' }).click() },
    ]);
    await expectClean(page, log);
  });

  test('Describe the resume you want: brief, name, Launch, the "from brief" mission', async ({ page, request }) => {
    const log = await start(page, 'resumes-brief');
    await walkTutorial(page, request, 'resumes-brief', [
      { instruction: 'Click Describe resume', act: (p) => p.getByTestId('brief-toggle').click() },
      { instruction: 'Write what the resume should stress', act: showMe },
      { instruction: 'Type a name for the resume', act: (p) => p.getByTestId('job-input').fill('Demo brief resume') },
      { instruction: 'Click Launch', act: (p) => p.getByTestId('launch-btn').click() },
      { instruction: 'Watch the build', act: wait },
      {
        instruction: 'Find the “from brief” tag',
        act: async (p) => {
          await expect(p.locator('.mcard').filter({ hasText: 'Demo brief resume' }).getByTestId('brief-tag')).toBeVisible();
          await p.getByTestId('coach-next').click();
        },
      },
      { instruction: 'Open the new mission', act: (p) => p.getByTestId('open-btn').first().click() },
    ]);
    await expectClean(page, log);
  });

  test('Two build tutorials back to back, without a reload: the second one sees its build start too (review T2b-1)', async ({ page, request }) => {
    // Demo run ids start over with each sandbox session, so both builds are tutorial-run-1.
    const log = await start(page, 'resumes-link');
    await walkTutorial(page, request, 'resumes-link', [
      { instruction: 'Paste the demo job link', act: showMe },
      { instruction: 'Click Launch', act: (p) => p.getByTestId('launch-btn').click() },
      { instruction: 'Click the build to see its log', act: (p) => p.getByTestId('mission-inflight').first().click() },
      { instruction: 'Watch the build finish', act: async (p) => { await expect(p.getByTestId('telemetry-log')).toContainText(`Fetching job link: ${DEMO_LINK}`); } },
      { instruction: 'Close Activity', act: (p) => p.getByRole('button', { name: 'Close activity' }).click() },
    ]);
    await expectCleanedUp(page);
    await page.evaluate(() => (location.hash = '#tutorial/resumes-brief'));
    await expect(coach(page)).toBeVisible();
    await walkTutorial(page, request, 'resumes-brief', [
      { instruction: 'Click Describe resume', act: (p) => p.getByTestId('brief-toggle').click() },
      { instruction: 'Write what the resume should stress', act: showMe },
      { instruction: 'Type a name for the resume', act: (p) => p.getByTestId('job-input').fill('Demo brief resume') },
      { instruction: 'Click Launch', act: (p) => p.getByTestId('launch-btn').click() },
      { instruction: 'Watch the build', act: async (p) => { await shot(p, 'back-to-back-second-build'); } },
      {
        instruction: 'Find the “from brief” tag',
        act: async (p) => {
          await expect(p.locator('.mcard').filter({ hasText: 'Demo brief resume' }).getByTestId('brief-tag')).toBeVisible();
          await p.getByTestId('coach-next').click();
        },
      },
      { instruction: 'Open the new mission', act: (p) => p.getByTestId('open-btn').first().click() },
    ]);
    await expectClean(page, log);
  });

  test('Missions, Activity and the result: queue, log, the finished mission (a build cannot be stopped)', async ({ page, request }) => {
    const log = await start(page, 'resumes-result');
    await walkTutorial(page, request, 'resumes-result', [
      { instruction: 'Paste the demo job link', act: (p) => p.getByTestId('url-input').fill(DEMO_LINK) },
      { instruction: 'Click Launch', act: showMe },
      { instruction: 'Open Activity', act: (p) => p.getByTestId('activity-toggle').click() },
      { instruction: 'Pick the build in the queue', act: (p) => p.locator('#activity .qitem').first().click() },
      { instruction: 'Watch the build finish', act: async (p) => { await expect(p.getByTestId('coach-title')).toHaveText('Open the new mission'); } },
      {
        instruction: 'Open the new mission',
        act: async (p) => {
          await expect(p.getByTestId('open-btn').first()).toHaveText(/Demo Visual Designer/);
          await p.getByTestId('open-btn').first().click();
        },
      },
    ]);
    await expectClean(page, log);
  });

  test('The ATS score and gaps: the honesty rule, gaps are never added', async ({ page, request }) => {
    const log = await start(page, 'resumes-ats');
    await walkTutorial(page, request, 'resumes-ats', [
      { instruction: 'Open the first demo mission', act: showMe },
      {
        instruction: 'Read the ATS score',
        act: async (p) => {
          await expect(p.getByTestId('gap-chips')).toContainText('Demo skill D');
          await shot(p, 'resumes-ats-score');
          await p.getByTestId('coach-next').click();
        },
      },
      { instruction: 'Click Paste JD', act: (p) => p.getByTestId('jd-toggle').click() },
      { instruction: 'Paste the demo job description', act: (p) => p.getByTestId('jd-input').fill(DEMO_JD) },
    ]);
    await expectClean(page, log);
  });

  test('Edit the resume text: Esc keeps the progress, Resume after a reload, save for this resume, Reset undoes it', async ({ page, request }) => {
    const log = await start(page, 'resumes-edit');
    await page.getByTestId('open-btn').first().click();
    await expectStep(page, 2, 7, 'Switch to Edit text');
    await showMe(page);
    await expectStep(page, 3, 7, 'Click the first bullet');
    await page.keyboard.press('Escape');
    await expect(coach(page)).toHaveCount(0);
    await expect(page.getByTestId('tutorial-banner')).toHaveCount(0);
    await expect.poll(async () => progressOf(request, 'resumes-edit')).toMatchObject({ status: 'in_progress' });
    await expect(page.locator('[data-app-id^="tutorial-"]')).toHaveCount(0);

    await page.reload();
    const offer = page.locator('.toast').filter({ hasText: 'Continue the Edit the resume text tutorial? Step 3 of 7' });
    await expect(offer).toBeVisible();
    await offer.getByRole('button', { name: 'Resume' }).click();
    // Resume re-runs the setups: the demo mission is open on Edit text again.
    await expectStep(page, 3, 7, 'Click the first bullet');
    await expect(page.getByTestId('doc-tab-edit')).toHaveAttribute('checked', '');
    await probeCoach(page);
    await page.locator('[data-tutorial="resumes-line"]').click();
    await expectStep(page, 4, 7, 'Change the text');
    await probeCoach(page);
    await page.getByTestId('line-text').fill('Redesigned the demo checkout with Demo skill A.');
    await expectStep(page, 5, 7, 'Click Save: this resume');
    await probeCoach(page);
    await page.getByTestId('line-save-resume').click();
    await expectStep(page, 6, 7, 'Click the edited bullet');
    await probeCoach(page);
    const line = page.locator('[data-tutorial="resumes-line"]');
    await expect(line).toContainText('this resume');
    await line.click();
    await expectStep(page, 7, 7, 'Click Reset to undo');
    await probeCoach(page);
    await shot(page, 'resumes-edit-reset');
    await page.getByTestId('line-reset').click();
    await expect(page.getByTestId('coach-progress')).toHaveText('Finished');
    await page.getByTestId('coach-done').click();
    await expect.poll(async () => (await progressOf(request, 'resumes-edit'))?.status).toBe('done');
    await expectClean(page, log);
  });

  test('The PDF viewer at 1024: the demo PDF, Edit text and back, full screen with the next mission, Esc', async ({ page, request }) => {
    const log = await start(page, 'resumes-pdf', 1024);
    const pdf = await page.request.get('/tutorial/demo-resume.pdf');
    expect(pdf.headers()['content-type']).toBe('application/pdf');
    await walkTutorial(page, request, 'resumes-pdf', [
      { instruction: 'Open the first demo mission', act: (p) => p.getByTestId('open-btn').first().click() },
      // add-resume-rebuild: a read step on the Rebuild button.
      { instruction: 'Read what Rebuild does', act: (p) => p.getByTestId('coach-next').click() },
      {
        instruction: 'Switch to Edit text',
        act: async (p) => {
          await expect(p.getByTestId('pdf-preview')).toHaveAttribute('src', /^\/tutorial\/demo-resume\.pdf/);
          await shot(p, '1024-resumes-pdf-preview');
          await p.getByTestId('doc-tab-edit').click();
        },
      },
      { instruction: 'Switch back to the PDF', act: showMe },
      {
        instruction: 'Open full screen, then close it',
        act: async (p) => {
          await p.getByTestId('fullscreen-btn').click();
          await expect(p.getByTestId('viewer')).toBeVisible();
          const title = await p.locator('#viewer-title').textContent();
          await p.keyboard.press('ArrowRight');
          await expect(p.locator('#viewer-title')).not.toHaveText(title ?? '');
          await shot(p, '1024-resumes-pdf-viewer');
          await p.keyboard.press('Escape');
        },
      },
    ]);
    await expect(page.getByTestId('viewer')).toBeHidden();
    await expectClean(page, log);
  });

  test('Ask the assistant about a resume, by keyboard and Show me only at 1024: the demo reply in the assistant, an edit accepted, one blocked', async ({ page, request }) => {
    const log = await start(page, 'resumes-assistant', 1024);
    const total = 4;
    for (let n = 1; n <= total; n++) {
      await expect(page.getByTestId('coach-progress')).toHaveText(`Step ${n} of ${total}`);
      // The suggestion is enabled once the (demo) assistant's status is in, which also moves focus to
      // its composer: wait for that before taking the card's controls by keyboard.
      if (n === 3) await expect(page.locator('[data-tutorial="assistant-suggest-review"]')).toBeEnabled();
      await probeCoach(page);
      await shot(page, `1024-resumes-assistant-step${n}`);
      // Where the assistant is a drawer (7.1), once it is open the step is the coach note inside it.
      const inline = page.getByTestId('assistant-panel').getByTestId('coach-inline-show');
      if (await inline.isVisible()) {
        await inline.focus();
        await expect(inline).toBeFocused();
      } else {
        const inCoach = await page.evaluate(() => !!document.querySelector('hud-coachmark')?.shadowRoot?.activeElement);
        if (!inCoach) {
          await page.keyboard.press('Alt+KeyT');
          await expect(page.getByTestId('coach-title')).toBeFocused();
        }
        await page.keyboard.press('Tab');
        await expect(page.getByTestId('coach-show')).toBeFocused();
      }
      await page.keyboard.press('Enter');
      if (n === 3) {
        // The assistant is about the demo resume (add-assistant 7.1), opened from the title bar.
        await expect(page.getByTestId('assistant-context')).toContainText('Resumes');
        await expect(page.getByTestId('assistant-msgs')).toContainText('Demo reply');
        await expect(page.getByTestId('assistant-msgs')).toContainText('Demo skill D is not in your profile');
        await expect(page.getByTestId('assistant-card').last().getByTestId('assistant-card-status')).toHaveText('Blocked');
      }
    }
    await expect(page.getByTestId('coach-progress')).toHaveText('Finished');
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('coach-done')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await progressOf(request, 'resumes-assistant'))?.status).toBe('done');
    await expectClean(page, log);
  });

  test('Cover letter, answers and interview prep: draft, edit, approve (demo), regenerate asks first, Cancel keeps the text', async ({ page, request }) => {
    const log = await start(page, 'resumes-generators');
    await walkTutorial(page, request, 'resumes-generators', [
      { instruction: 'Choose Generate, then Cover letter', act: showMe },
      { instruction: 'Click Generate draft', act: async (p) => { await p.getByTestId('gen-start').click(); await expect(p.getByTestId('gen-progress')).toBeVisible(); await shot(p, 'resumes-generators-progress'); } },
      {
        instruction: 'Change a word and save',
        act: async (p) => {
          await expect(p.getByTestId('gen-body')).toContainText('Demo cover letter');
          await p.getByTestId('gen-edit').click();
          await p.getByTestId('gen-edit-text').fill('Dear Demo Co team,\n\nAn edited demo cover letter.');
          await p.getByTestId('gen-edit-save').click();
        },
      },
      // Show me on a step inside the panel: the panel's inline note is the one step UI (round 12 G0),
      // and its Show me presses Approve, then the named confirm.
      { instruction: 'Click Approve, then confirm', act: (p) => p.getByTestId('generator').getByTestId('coach-inline-show').click() },
      { instruction: 'Click Regenerate', act: async (p) => { await expect(p.getByTestId('gen-status')).toContainText(/approved/i); await p.getByTestId('gen-regenerate').click(); } },
      { instruction: 'Click Replace with a new draft', act: async (p) => { await shot(p, 'resumes-generators-replace'); await p.getByTestId('gen-replace-yes').click(); } },
      { instruction: 'Click Cancel', act: (p) => p.getByTestId('gen-cancel').click() },
      {
        instruction: 'Close the panel',
        act: async (p) => {
          await expect(p.getByTestId('gen-note')).toContainText('The text was not replaced');
          await expect(p.getByTestId('gen-body')).toContainText('An edited demo cover letter');
          await p.locator('[data-tutorial="gen-close"]').click();
        },
      },
    ]);
    await expectClean(page, log);
  });
});
