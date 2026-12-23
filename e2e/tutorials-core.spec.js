// add-feature-tutorials T1: the tutorial engine in Brave. The Help menu, the hub, Learn this, the
// nudge, the palette group, deep links, resume after reload, Back/Skip/Exit/Restart, the
// reference tutorial "Search and rank jobs" by real actions (1440) and by keyboard + Show me
// (1024), the coach-mark probes on every step, and the sandbox (no risky request, nothing left).
import { test, expect } from '@playwright/test';
import { coach, ensureReady, expectCleanedUp, expectStep, probeCoach, progressOf, resetTutorials, riskyLog, walkTutorial } from './tutorials.helpers.js';

const SHOTS = 'test-results/tutorials/';
const TITLE = 'Search and rank jobs';

test.describe.serial('Tutorials (T1 core)', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
  });

  test.beforeEach(async ({ request }) => {
    await resetTutorials(request);
  });

  test('Help is an ARIA menu: Tutorials, Welcome tour, Keyboard shortcuts; Esc returns to Help', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#jobs');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    const help = page.getByTestId('help-menu');
    await help.focus();
    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu', { name: 'Help' });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem')).toHaveText(['Tutorials', 'Welcome tour', /Keyboard shortcuts/]);
    await expect(menu.getByRole('menuitem', { name: 'Tutorials' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem', { name: 'Welcome tour' })).toBeFocused();
    await page.keyboard.press('End');
    await expect(menu.getByRole('menuitem', { name: 'Keyboard shortcuts' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(help).toBeFocused();
    // Welcome tour from Help: the same modal tour as the title-bar Tour button.
    await help.click();
    await menu.getByRole('menuitem', { name: 'Welcome tour' }).click();
    await expect(page.getByTestId('tour')).toBeVisible();
    await expect(page.getByTestId('tour-progress')).toContainText(/^Step 1 of \d+$/);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tour')).toBeHidden();
  });

  test('the hub lists the tutorials by area with duration, status and one action; filter; n of 29 done', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#jobs');
    await page.getByTestId('help-menu').click();
    await page.getByRole('menuitem', { name: 'Tutorials' }).click();
    const hub = page.getByTestId('tutorials-hub');
    await expect(hub).toBeVisible();
    // Polish G9: the filter is an sl-input; its inner input has focus.
    await expect(page.getByTestId('tut-filter').locator('input')).toBeFocused();
    await expect(page.getByTestId('tut-count')).toHaveText('1 of 43 done'); // missions-filter: 43; assistant-full-coverage: 42; add-resume-build-options: 41; add-onboarding-sources D18: 32 → 34; add-documents-library D15, improve-job-search D22, ask-claude-improve D17 (2), add-auto-apply D28: 39; add-assistant D15: 40
    const welcome = hub.locator('[data-testid="tut-row"][data-id="welcome"]');
    await expect(welcome.getByTestId('tut-status')).toContainText('Done');
    await expect(welcome.getByTestId('tut-start')).toHaveText('Start again');
    const jobs = hub.locator('[data-testid="tut-row"][data-id="jobs-search"]');
    await expect(jobs).toContainText(TITLE);
    await expect(jobs.getByTestId('tut-duration')).toHaveText('~3 min');
    await expect(jobs.getByTestId('tut-status')).toHaveText('New');
    await expect(hub.getByRole('heading', { name: 'Jobs & discovery' })).toBeVisible();
    // T3: every tutorial is built, so the hub lists nothing as coming.
    await expect(page.getByTestId('tut-planned')).toHaveCount(0);
    await page.screenshot({ path: `${SHOTS}1440-hub.png` });
    await page.getByTestId('tut-filter').locator('input').fill('zzz');
    await expect(page.getByTestId('tut-empty')).toHaveAttribute('heading', /No tutorial matches/);
    await page.getByTestId('tut-filter').locator('input').fill('');
    await page.keyboard.press('Escape');
    await expect(hub).toBeHidden();
    await expect(page.getByTestId('help-menu')).toBeFocused();
  });

  test('Search and rank jobs, by the real actions at 1440: each step advances on its outcome, nothing real is touched', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const log = riskyLog(page);
    await page.goto('/#jobs');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await page.getByTestId('help-menu').click();
    await page.getByRole('menuitem', { name: 'Tutorials' }).click();
    await page.locator('[data-testid="tut-row"][data-id="jobs-search"]').getByTestId('tut-start').click();
    await expect(coach(page)).toBeVisible();
    await expect(page.getByTestId('coach-title')).toBeFocused();
    await expect(page.getByTestId('tutorial-banner')).toContainText('Tutorial · demo data');
    // Clicking somewhere else does not advance, and the page still works.
    await page.getByTestId('jobs-location').click();
    await expectStep(page, 1, 7, 'Type a job title');
    let shot = 0;
    const snap = async () => page.screenshot({ path: `${SHOTS}1440-jobs-search-step${++shot}.png` });
    await walkTutorial(page, request, 'jobs-search', [
      { instruction: 'Type a job title', act: async (p) => { await snap(); await p.getByTestId('jobs-query').fill('Demo designer'); } },
      { instruction: 'Click Search', act: async (p) => { await snap(); await p.getByTestId('jobs-search').click(); } },
      {
        instruction: 'Read the match score',
        act: async (p) => {
          await snap();
          // The demo listings carry the Tutorial chip.
          await expect(p.getByTestId('job-tutorial-chip').first()).toBeVisible();
          await p.getByTestId('coach-next').click();
        },
      },
      { instruction: 'Open Why this ranks', act: async (p) => { await snap(); await p.getByTestId('job-why-toggle').first().click(); } },
      { instruction: 'Save the first listing', act: async (p) => { await snap(); await p.getByTestId('job-shortlist').first().click(); } },
      { instruction: 'Dismiss a listing', act: async (p) => { await snap(); await p.getByTestId('job-dismiss').first().click(); } },
      { instruction: 'Undo the dismiss', act: async (p) => { await snap(); await expect(p.getByTestId('feedback-undo')).toBeFocused(); await p.getByTestId('feedback-undo').click(); } },
    ]);
    await expect(page.getByTestId('help-menu')).toBeFocused();
    await expectCleanedUp(page);
    expect(log.report()).toEqual([]);
    // Nothing reached the store: no feedback event and nothing saved.
    expect((await (await request.get('/api/feedback')).json()).events.filter((e) => String(e.job_id).startsWith('tutorial'))).toEqual([]);
    expect((await (await request.get('/api/jobs/shortlist')).json()).items.filter((l) => String(l.id).startsWith('tutorial'))).toEqual([]);
    // Remembered: the hub says Done and the Jobs nudge does not show.
    await page.reload();
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await expect(page.getByTestId('tutorial-nudge')).toHaveCount(0);
  });

  test('Search and rank jobs by keyboard and Show me only at 1024, started from Learn this; focus returns to Learn this', async ({ page, request }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const log = riskyLog(page);
    await page.goto('/#jobs');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    const learn = page.getByRole('button', { name: 'Learn this: Jobs tutorial' });
    await expect(learn).toHaveCount(1);
    await learn.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('coach-title')).toBeFocused();
    for (let n = 1; n <= 7; n++) {
      await expect(page.getByTestId('coach-progress')).toHaveText(`Step ${n} of 7`);
      await probeCoach(page);
      await page.screenshot({ path: `${SHOTS}1024-jobs-search-step${n}.png` });
      const inCoach = await page.evaluate(() => !!document.querySelector('hud-coachmark')?.shadowRoot?.activeElement);
      if (!inCoach) {
        // The Undo step leaves focus on the Undo button: Alt+T goes to the card, Alt+T back.
        await page.keyboard.press('Alt+KeyT');
        await expect(page.getByTestId('coach-title')).toBeFocused();
      }
      await page.keyboard.press('Tab');
      const primary = n === 3 ? page.getByTestId('coach-next') : page.getByTestId('coach-show');
      await expect(primary).toBeFocused();
      await page.keyboard.press('Enter');
    }
    await expect(page.getByTestId('coach-progress')).toHaveText('Finished');
    await expect(page.getByTestId('coach-title')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('coach-done')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(learn).toBeFocused();
    await expectCleanedUp(page);
    expect(log.report()).toEqual([]);
    await expect.poll(async () => (await progressOf(request, 'jobs-search'))?.status).toBe('done');
  });

  test('Back, Skip step, Esc (progress kept), Resume after a reload, Not now, and Restart', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#jobs');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await page.getByTestId('learn-this').click();
    await page.getByTestId('coach-show').click();
    await expectStep(page, 2, 7, 'Click Search');
    await expect(page.getByTestId('jobs-query')).toHaveValue('Demo designer');
    await page.getByTestId('coach-back').click();
    await expectStep(page, 1, 7, 'Type a job title');
    await page.getByTestId('coach-skip').click();
    await page.getByTestId('coach-skip').click();
    await expectStep(page, 3, 7, 'Read the match score');
    // No results (Search was skipped): the card says it is waiting instead of failing silently.
    await expect(page.getByTestId('coach-waiting')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(coach(page)).toHaveCount(0);
    await expect(page.getByTestId('learn-this')).toBeFocused();
    await expect(page.getByTestId('tutorial-banner')).toHaveCount(0);
    await expect.poll(async () => progressOf(request, 'jobs-search')).toMatchObject({ status: 'in_progress', step: 3 });

    await page.reload();
    const offer = page.locator('.toast').filter({ hasText: 'Continue the Search and rank jobs tutorial? Step 3 of 7' });
    await expect(offer).toBeVisible();
    // Not now: closing the offer starts nothing and keeps the progress.
    await offer.getByRole('button', { name: 'Dismiss notification' }).click();
    await expect(coach(page)).toHaveCount(0);
    await page.getByTestId('help-menu').click();
    await page.getByRole('menuitem', { name: 'Tutorials' }).click();
    const row = page.locator('[data-testid="tut-row"][data-id="jobs-search"]');
    await expect(row.getByTestId('tut-status')).toHaveText('In progress · step 3 of 7');
    await expect(row.getByTestId('tut-start')).toHaveText('Resume');
    await row.getByTestId('tut-start').click();
    await expectStep(page, 3, 7, 'Read the match score');

    await page.getByTestId('coach-restart').click();
    await expectStep(page, 1, 7, 'Type a job title');
    await expect.poll(async () => (await progressOf(request, 'jobs-search'))?.step).toBe(1);
    await page.getByTestId('coach-exit').click();
    await expect(coach(page)).toHaveCount(0);
  });

  test('Going to another stage mid-step: "Go back to Jobs to continue" and Take me there', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#jobs');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await page.getByTestId('learn-this').click();
    await expectStep(page, 1, 7);
    await page.getByTestId('nav-inbox').click();
    await expect(page.getByTestId('coach-away')).toContainText('Go back to Jobs to continue');
    await page.getByTestId('coach-take-me').click();
    await expect(page.getByTestId('view-jobs')).toBeVisible();
    await expect(page.getByTestId('coach-away')).toHaveCount(0);
    await probeCoach(page);
    await page.getByTestId('coach-exit').click();
  });

  test('the nudge shows once on Jobs without taking focus, and Dismiss survives a reload', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#jobs');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    const nudge = page.getByTestId('tutorial-nudge');
    await expect(nudge).toContainText(/New here\? Take the \d+-minute tutorial/);
    const focusedInNudge = await page.evaluate(() => {
      const n = (function find(root) {
        for (const el of root.querySelectorAll('*')) {
          if (el.matches('hud-tutorial-nudge')) return el;
          if (el.shadowRoot) {
            const x = find(el.shadowRoot);
            if (x) return x;
          }
        }
        return null;
      })(document);
      return !!n?.shadowRoot?.activeElement;
    });
    expect(focusedInNudge).toBe(false);
    await page.screenshot({ path: `${SHOTS}1440-jobs-nudge.png` });
    await page.getByTestId('nudge-dismiss').click();
    await expect(nudge).toHaveCount(0);
    await page.reload();
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await expect(page.getByTestId('view-jobs')).toBeVisible();
    await expect(page.getByTestId('tutorial-nudge')).toHaveCount(0);
  });

  test('every stage and Settings tab has exactly one named Learn this; areas not built yet say so', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/#jobs');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    const names = { jobs: 'Jobs', resumes: 'Resumes', pipeline: 'Pipeline', outreach: 'Outreach', inbox: 'Inbox', letters: 'Letters' };
    for (const [id, name] of Object.entries(names)) {
      await page.getByTestId(`nav-${id}`).click();
      const view = page.getByTestId(`view-${id}`);
      await expect(view.getByRole('button', { name: `Learn this: ${name} tutorial` })).toHaveCount(1);
    }
    await page.getByTestId('nav-settings').click();
    for (const [tab, name] of Object.entries({ account: 'Account', profile: 'Profile', connections: 'Connections', sources: 'Job sources', preferences: 'Preferences', saved: 'Saved searches', learning: 'Learning', privacy: 'Privacy & data' })) {
      await page.getByTestId(`stab-${tab}`).click();
      const btn = page.getByTestId('view-settings').getByRole('button', { name: `Learn this: ${name} tutorial` });
      await expect(btn).toHaveCount(1);
      // T2c built every Settings tab's tutorial, so each Learn this is on.
      await expect(btn).toHaveAttribute('aria-disabled', 'false');
    }
    await page.screenshot({ path: `${SHOTS}1024-settings-learn-this.png` });
  });

  test('⌘K: "Tutorial: Search and rank jobs" starts it; a #tutorial/<id> link does too', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await page.keyboard.press('Control+k');
    await page.getByTestId('palette-input').fill('tutorial search');
    await expect(page.getByRole('option', { name: /Tutorial: Search and rank jobs/ })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('view-jobs')).toBeVisible();
    await expectStep(page, 1, 7, 'Type a job title');
    await page.getByTestId('coach-exit').click();

    await page.goto('/#tutorial/jobs-search');
    await expect(page.getByTestId('view-jobs')).toBeVisible();
    await expectStep(page, 1, 7, 'Type a job title');
    expect(new URL(page.url()).hash).toBe('#jobs');
    await page.getByTestId('coach-exit').click();
  });

  test('the server refuses a marked risky request (defence in depth)', async ({ request }) => {
    for (const [method, path] of [['post', '/api/delete-all'], ['post', '/api/runs'], ['post', '/api/emails/x/send'], ['put', '/api/preferences']]) {
      const res = await request[method](path, { headers: { 'X-Resume-Tutorial': '1' }, data: {} });
      expect(res.status(), path).toBe(409);
      expect((await res.json()).error).toBe('tutorial_sandbox');
    }
    const ok = await request.get('/api/applications', { headers: { 'X-Resume-Tutorial': '1' } });
    expect(ok.ok()).toBeTruthy();
  });
});
