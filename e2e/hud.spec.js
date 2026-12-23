import { test, expect } from '@playwright/test';
import { finishSetup, getStarted } from './first-run.helpers.js';
import { hud } from './ui.js';
import { slPick } from './sl.helpers.js';
import { MAIN_PORT, useOwnServer } from './servers.helpers.js';

// The old-UI parity suite (p4). The old UI was retired at T1b and / serves the Lit UI; every test
// here ran against the old UI and runs unchanged against the new one (T3 restored the last ones; the
// selector swaps are listed in openspec/changes/archive/2026-12-06-v2-p4-frontend/evidence/T3.tdd.md). The tests run in
// order and share one workspace: #1 creates the account the rest use. That workspace is this file's
// own pristine server (HUD_HUDSPEC_PORT, default HUD_PORT + 7), so #1 sees the first-run welcome
// wherever the file lands in a shard (e2e/README.md).
const own = useOwnServer(test, { port: Number(process.env.HUD_HUDSPEC_PORT || MAIN_PORT + 7), name: 'hud-spec' });

const FIXTURES = `http://127.0.0.1:${process.env.HUD_FIXTURE_PORT || '7981'}`;

const JD = `Senior Frontend Engineer at Acme. You will lead our React and TypeScript web app,
drive server-side rendering (SSR) and Core Web Vitals, build a design system in Storybook,
and write Playwright end-to-end tests. Experience with Next.js, Node.js and Docker on AWS.`;

test.describe.serial('Bullmastiff HUD', () => {
  test('first run: the welcome screen asks for name and email before anything else', async ({ page }) => {
    await page.goto(hud('/'));
    const welcome = page.getByTestId('onboarding');
    await expect(welcome).toBeVisible();
    // desktop-first-run: Welcome (the privacy promise), then About you.
    await getStarted(page);
    // Prefilled from the profile header; the rest of the app is blocked.
    await expect(page.getByTestId('onboard-name')).not.toHaveValue('');
    await page.getByTestId('onboard-name').fill('Test User');
    await page.getByTestId('onboard-email').fill('not-an-email');
    await page.getByTestId('onboard-save').click();
    // The error sits under the field it belongs to.
    await expect(page.locator('#onboard-email-error')).toContainText('valid email');
    await expect(page.getByTestId('onboard-email')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('onboard-email')).toBeFocused();
    await expect(welcome).toBeVisible();
    await page.getByTestId('onboard-email').fill('test.user@example.com');
    await page.getByTestId('onboard-save').click();
    // add-onboarding-sources (D1): step 1's Next saved the account; skip the optional sources and
    // finish the review. W2 (d10-2): Finish writes step 1's name and email to the profile.
    await page.getByTestId('onboard-skip').click();
    await page.getByTestId('onboard-finish').click();
    // desktop-first-run: the optional steps, then Ready; the tour opens only when asked for there.
    await finishSetup(page, 'tour');
    await expect(welcome).toBeHidden();
    const tour = page.getByTestId('tour');
    await expect(tour).toBeVisible();
    await expect(page.getByTestId('tour-card')).toContainText('Welcome');
    await expect(page.getByTestId('tour-card')).toBeFocused();
    await expect(page.getByTestId('nav-settings')).toContainText('Test User');
  });

  test('guided tour: spotlights each stage, keyboard and Show me work, finishes once, and can be replayed', async ({ page }) => {
    await page.goto(hud('/'));
    const tour = page.getByTestId('tour');
    const card = page.getByTestId('tour-card');
    // desktop-first-run D8: the tour never opens by itself on a new page; the title-bar Tour starts
    // it, and it stays open across a reload of the same tab until finished or skipped.
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await expect(tour).toBeHidden();
    await page.getByTestId('tour-start').click();
    await expect(tour).toBeVisible();
    await page.reload();
    await expect(tour).toBeVisible();
    await expect(page.getByTestId('tour-progress')).toContainText(/Step 1 of \d+/);
    // The welcome card is truly centred (not shifted by its entrance animation).
    const vp = page.viewportSize();
    await expect.poll(async () => { const b = await card.boundingBox(); return Math.round(Math.abs(b.x + b.width / 2 - vp.width / 2)); }).toBeLessThan(6);
    const total = Number((await page.getByTestId('tour-progress').textContent()).split(' of ')[1]);
    expect(total).toBeGreaterThanOrEqual(7);
    await page.getByTestId('tour-next').click();
    // Step 2 spotlights the Jobs stage and switches to it.
    await expect(card).toContainText('Find roles');
    await expect(page.getByTestId('view-jobs')).toBeVisible();
    await expect(page.getByTestId('tour-spot')).toBeVisible();
    const spot = await page.getByTestId('tour-spot').boundingBox();
    const target = await page.getByTestId('nav-jobs').boundingBox();
    expect(Math.abs(spot.x - target.x)).toBeLessThan(20);
    // Keyboard: right arrow forward, left arrow back.
    await page.keyboard.press('ArrowRight');
    await expect(card).toContainText('Paste a job');
    await page.keyboard.press('ArrowLeft');
    await expect(card).toContainText('Find roles');
    await page.keyboard.press('ArrowRight');
    // Show me opens the real thing.
    await page.getByTestId('tour-show').click();
    await expect(page.getByTestId('jd-input')).toBeVisible();
    // Walk to the end.
    for (let i = 0; i < total; i++) {
      if (await page.getByTestId('tour-finish').isVisible()) break;
      await page.getByTestId('tour-next').click();
    }
    await expect(card).toContainText('ready');
    await page.getByTestId('tour-finish').click();
    await expect(tour).toBeHidden();
    await expect(page.getByTestId('view-resumes')).toBeVisible();
    await expect(page.getByTestId('jd-input')).toBeFocused();
    // Done is remembered.
    await page.reload();
    await expect(page.getByTestId('view-resumes')).toBeVisible();
    await expect(tour).toBeHidden();
    // Replay from the title bar; Esc ends it.
    await page.getByTestId('tour-start').click();
    await expect(tour).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tour).toBeHidden();
  });

  // p4 T2a (new): the tour's own controls, independent of the stages it visits. Runs whether
  // or not the full tour journey above has finished it: Esc ends an open tour (and is remembered).
  test('tour: Esc ends it and it stays ended after a reload; the title-bar Tour replays it, arrows move, focus returns', async ({ page }) => {
    await page.goto(hud('/'));
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await page.keyboard.press('Escape');
    const tour = page.getByTestId('tour');
    await expect(tour).toBeHidden();
    await page.reload();
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await expect(tour).toBeHidden();
    const start = page.getByTestId('tour-start');
    await start.click();
    await expect(tour).toBeVisible();
    await expect(page.getByTestId('tour-card')).toBeFocused();
    await expect(page.getByTestId('tour-progress')).toContainText(/^Step 1 of \d+$/);
    await expect(page.getByTestId('tour-back')).toBeDisabled();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('tour-card')).toContainText('Find roles');
    await expect(page.getByTestId('tour-progress')).toContainText(/^Step 2 of/);
    // The step's text renders first; two frames later the tour places the ring and focuses the card
    // (showStep). Wait for the ring, so that focus cannot land on the card after the Tab below.
    await expect(page.getByTestId('tour-spot')).toBeVisible();
    // Focus stays in the card: Tab from the last button wraps to the first.
    await page.getByTestId('tour-next').focus();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('tour-skip')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(tour).toBeHidden();
    await expect(start).toBeFocused();
  });

  test('sidebar follows the pipeline and Settings holds account, profile, connections and job sources', async ({ page }) => {
    await page.goto(hud('/#resumes'));
    const order = await page.locator('.sidebar .nav-item').evaluateAll((els) => els.map((e) => e.dataset.nav));
    // p4 T4b: the Pipeline stage (kanban) joins the pipeline after Resumes.
    expect(order).toEqual(['jobs', 'resumes', 'pipeline', 'outreach', 'inbox', 'letters', 'settings']);
    await page.getByTestId('nav-settings').click();
    await expect(page.getByTestId('view-settings')).toBeVisible();
    await expect(page.getByTestId('account-name')).toHaveValue('Test User');
    await page.getByTestId('stab-connections').click();
    await expect(page.getByTestId('settings-ai')).toBeVisible();
    await expect(page.getByTestId('gmail-email')).toBeVisible();
    await expect(page.getByTestId('gmail-email')).toHaveValue('test.user@example.com');
    await page.getByTestId('stab-sources').click();
    await expect(page.getByTestId('jobs-watchlist')).toBeVisible();
    await page.getByTestId('stab-account').click();
    await page.getByTestId('account-name').fill('Boot Test');
    await page.getByTestId('account-save').click();
    await expect(page.getByTestId('nav-settings')).toContainText('Boot Test');
  });

  test('boots into the HUD with empty mission log', async ({ page }) => {
    await page.goto(hud('/'));
    await expect(page).toHaveTitle(/Bullmastiff/);
    await expect(page.locator('.topbar').getByTestId('logo')).toBeVisible();
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', /^data:image\/svg\+xml/);
    await expect(page.getByTestId('stat-total')).toHaveText('0');
    await expect(page.getByTestId('mission-log')).toContainText('No missions yet');
  });

  test('live scan shows keyword chips while typing', async ({ page }) => {
    await page.goto(hud('/'));
    await page.getByTestId('jd-toggle').click();
    await page.getByTestId('jd-input').fill(JD);
    const chips = page.getByTestId('scan-chips').locator('.chip');
    await expect(chips.first()).toBeVisible();
    await expect(page.getByTestId('scan-chips')).toContainText('React');
    await expect(page.getByTestId('scan-match')).toHaveText(/\d+(\.\d)?%/);
  });

  test('launch builds a resume, streams telemetry, shows score and preview', async ({ page }) => {
    await page.goto(hud('/'));
    await page.getByTestId('jd-toggle').click();
    await page.getByTestId('jd-input').fill(JD);
    await page.getByTestId('job-input').fill('Acme Senior Frontend');
    await page.getByTestId('launch-btn').click();

    const log = page.getByTestId('telemetry-log');
    await expect(log).toContainText('Mission accepted');
    await expect(log).toContainText('Compiling LaTeX');
    await expect(log).toContainText('Mission complete', { timeout: 90_000 });

    await expect(page.getByTestId('gauge-match')).toHaveText(/\d+(\.\d)?%/);
    await expect(page.getByTestId('pdf-preview')).toHaveAttribute('src', /\/pdf\/acme-senior-frontend/);
    await expect(page.getByTestId('pdf-preview')).toBeVisible();
    await expect(page.getByText('Launch a build or open a mission')).toBeHidden();
    await expect(page.getByTestId('mission-log').locator('[data-app-id="acme-senior-frontend"]')).toBeVisible();
    await expect(page.getByTestId('stat-total')).toHaveText('1');
  });

  test('icon-only controls have accessible names and no Unicode glyph icons remain', async ({ page }) => {
    await page.goto(hud('/#resumes'));
    const card = page.locator('[data-app-id="acme-senior-frontend"]');
    await expect(card.getByTestId('download-btn')).toHaveAttribute('aria-label', /Download/);
    // p4 T3 selector swap: the old UI's `svg.icon` is the kit's `sl-icon` (as #51 at T2b).
    await expect(card.locator('sl-icon').first()).toBeVisible();
    await card.getByTestId('open-btn').click();
    await expect(page.getByTestId('fullscreen-btn')).toHaveAttribute('aria-label', 'Full screen');
    await expect(page.getByTestId('open-new-tab')).toHaveAttribute('aria-label', /new tab/);
    const glyphs = await page.evaluate(() => [...document.querySelectorAll('button, a.btn')].map((b) => b.textContent).join(' ').match(/[▶▾▴✦⛶↗⬇✕◈⚙⤢⤡✎↻↶☆★■●○]/g));
    expect(glyphs).toBeNull();
  });

  test('download is delivered with the right name and counted', async ({ page }) => {
    await page.goto(hud('/'));
    const row = page.getByTestId('mission-log').locator('[data-app-id="acme-senior-frontend"]');
    await expect(row.getByTestId('downloads')).toHaveText('0');
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      row.getByTestId('download-btn').click(),
    ]);
    // The first-run test typed "Test User": W2 (d10-2) wrote it to the profile, so the first name is Test.
    expect(download.suggestedFilename()).toBe('Test-Acme-Senior-Frontend-Resume.pdf');
    await expect(row.getByTestId('downloads')).toHaveText('1');
    await expect(page.getByTestId('stat-downloads')).toHaveText('1');
  });

  test('status changes persist across reloads', async ({ page }) => {
    await page.goto(hud('/'));
    const row = page.getByTestId('mission-log').locator('[data-app-id="acme-senior-frontend"]');
    // Audit §4: the status select is a 28px control (24px minimum target).
    expect((await row.getByTestId('status-select').boundingBox()).height).toBeGreaterThanOrEqual(28);
    // An sl-select (polish G3): open it, pick the option.
    await row.getByTestId('status-select').click();
    await row.getByTestId('status-select').locator('sl-option[value="applied"]').click();
    await expect(page.getByTestId('stat-applied')).toHaveText('1');
    await page.reload();
    await expect(
      page.getByTestId('mission-log').locator('[data-app-id="acme-senior-frontend"]').getByTestId('status-select'),
    ).toHaveJSProperty('value', 'applied');
  });

  test('selecting a mission loads its report into the HUD', async ({ page }) => {
    await page.goto(hud('/'));
    await page.getByTestId('mission-log').locator('[data-app-id="acme-senior-frontend"]').getByTestId('open-btn').click();
    await expect(page.getByTestId('gauge-match')).toHaveText(/\d+(\.\d)?%/);
    await expect(page.getByTestId('matched-chips')).toContainText('React');
    await expect(page.getByTestId('pdf-preview')).toHaveAttribute('src', /\/pdf\/acme-senior-frontend/);
  });

  test('notes being typed survive a background refresh and persist', async ({ page }) => {
    await page.goto(hud('/'));
    const notes = () => page.getByTestId('mission-log').locator('[data-app-id="acme-senior-frontend"] input.notes');
    await notes().click();
    await notes().pressSequentially('recruiter call fri', { delay: 10 });
    await page.evaluate(() => window.dispatchEvent(new Event('hud:refresh')));
    await page.waitForTimeout(500);
    await expect(notes()).toHaveValue('recruiter call fri');
    await expect(notes()).toBeFocused();
    await notes().press('Tab');
    await page.waitForTimeout(300);
    await page.reload();
    await expect(notes()).toHaveValue('recruiter call fri');
  });

  test('a job link is fetched, evaluated, built with re-eval rounds, and tracked', async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto(hud('/'));
    await page.getByTestId('url-input').fill(`${FIXTURES}/jsonld.html`);
    await page.getByTestId('launch-btn').click();

    const log = page.getByTestId('telemetry-log');
    await expect(log).toContainText('Extraction eval [json-ld]');
    await expect(log).toContainText('Round 1');
    await expect(log).toContainText('Re-eval round');
    await expect(log).toContainText('Mission complete', { timeout: 150_000 });

    await expect(page.getByTestId('source-info')).toContainText('json-ld');
    await expect(page.getByTestId('source-info')).toContainText('quality');
    await expect(page.getByTestId('confidence-list').locator('.conf').first()).toBeVisible();
    await expect(page.getByTestId('confidence-score')).toHaveText(/\d+%/);
    await expect(page.getByTestId('rounds')).toContainText('best');
    const row = page.getByTestId('mission-log').locator('[data-app-id="senior-frontend-engineer-nova-labs"]');
    await expect(row).toBeVisible();
    await expect(row.getByTestId('source-link')).toHaveAttribute('href', `${FIXTURES}/jsonld.html`);
  });

  test('a .txt of job links becomes a selectable batch; selected links queue and build in parallel', async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto(hud('/'));
    const F = FIXTURES;
    const txt = `${F}/jsonld.html, ${F}/readable.html,\n${F}/jsonld2.html , not-a-link, ${F}/jsonld.html`;
    await page.getByTestId('batch-toggle').click();
    await page.getByTestId('batch-file').setInputFiles({ name: 'jobs.txt', mimeType: 'text/plain', buffer: Buffer.from(txt) });

    const items = page.getByTestId('batch-list').locator('.batch-item');
    await expect(items).toHaveCount(3);
    await expect(page.getByTestId('batch-count')).toContainText('3 links');
    await expect(page.getByTestId('batch-count')).toContainText('1 invalid');
    await expect(page.getByTestId('batch-count')).toContainText('1 duplicate');
    await expect(page.getByTestId('batch-process-all')).toBeVisible();

    // Deselect the first (already built) listing; process the other two.
    await items.nth(0).locator('input[type=checkbox]').uncheck();
    const [batchReq] = await Promise.all([
      page.waitForRequest((r) => r.url().endsWith('/api/batch') && r.method() === 'POST'),
      page.getByTestId('batch-process-selected').click(),
    ]);
    expect(JSON.parse(batchReq.postData()).urls).toHaveLength(2);

    const queue = page.getByTestId('queue');
    await expect(queue.locator('.qitem')).toHaveCount(2);
    await expect(queue.locator('.qitem[data-status="done"]')).toHaveCount(2, { timeout: 200_000 });
    const log = page.getByTestId('mission-log');
    await expect(log.locator('[data-app-id="frontend-engineer-quanta"]')).toBeVisible();
    await expect(log.locator('[data-app-id="full-stack-engineer-helix-data"]')).toBeVisible();
  });

  test('process all queues every valid link', async ({ page }) => {
    await page.goto(hud('/'));
    const F = FIXTURES;
    await page.getByTestId('batch-toggle').click();
    await page.getByTestId('batch-file').setInputFiles({ name: 'jobs.txt', mimeType: 'text/plain', buffer: Buffer.from(`${F}/jsonld.html,${F}/jsonld2.html`) });
    await expect(page.getByTestId('batch-list').locator('.batch-item')).toHaveCount(2);
    await page.getByTestId('batch-process-all').click();
    const queue = page.getByTestId('queue');
    await expect(queue.locator('.qitem')).toHaveCount(2);
    await expect(queue.locator('.qitem').first()).toHaveAttribute('data-status', /queued|running|done/);
    await expect(queue.locator('.qitem[data-status="done"]')).toHaveCount(2, { timeout: 200_000 });
  });

  // ---------------------------------------------------------------- UX overhaul
  test('missions sit above the fold and the open mission fills a large detail pane', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(hud('/'));
    const row = page.getByTestId('mission-log').locator('[data-app-id="acme-senior-frontend"]');
    // missions-filter: the list scrolls on its own and ends above the fold; a mission further down is
    // brought into view by scrolling the list, never the page.
    await row.evaluate((el) => el.scrollIntoView({ block: 'nearest' }));
    expect(await page.locator('main').evaluate((el) => el.scrollTop)).toBe(0);
    const rowBox = await row.boundingBox();
    expect(rowBox.y + rowBox.height).toBeLessThan(900);
    await row.getByTestId('open-btn').click();
    await expect(page.getByTestId('detail-title')).toHaveText('Acme Senior Frontend');
    const frame = page.getByTestId('pdf-preview');
    await expect(frame).toHaveAttribute('src', /\/pdf\/acme-senior-frontend.*#view=FitH/);
    const box = await frame.boundingBox();
    expect(box.width).toBeGreaterThan(600);
    expect(box.height).toBeGreaterThan(600);
  });

  test('the resume opens full screen and in a new tab', async ({ page, context }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(hud('/'));
    await page.getByTestId('mission-log').locator('[data-app-id="acme-senior-frontend"]').getByTestId('open-btn').click();
    await page.getByTestId('fullscreen-btn').click();
    const viewer = page.getByTestId('viewer');
    await expect(viewer).toBeVisible();
    await expect(viewer.locator('iframe')).toHaveAttribute('src', /\/pdf\/acme-senior-frontend/);
    const vb = await viewer.locator('iframe').boundingBox();
    expect(vb.height).toBeGreaterThan(900 * 0.85);
    await page.keyboard.press('Escape');
    await expect(viewer).toBeHidden();
    const [tab] = await Promise.all([context.waitForEvent('page'), page.getByTestId('open-new-tab').click()]);
    await tab.waitForLoadState();
    expect(tab.url()).toMatch(/\/pdf\/acme-senior-frontend/);
    await tab.close();
  });

  test('keyboard: / focuses the job link, f opens the viewer, Esc closes it', async ({ page }) => {
    await page.goto(hud('/'));
    await page.getByTestId('mission-log').locator('[data-app-id="acme-senior-frontend"]').getByTestId('open-btn').click();
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('/');
    await expect(page.getByTestId('url-input')).toBeFocused();
    await page.keyboard.press('Escape');
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('f');
    await expect(page.getByTestId('viewer')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('viewer')).toBeHidden();
  });

  test('the activity dock stays out of the way during a build and opens from the in-flight card', async ({ page }) => {
    await page.goto(hud('/'));
    const dock = page.getByTestId('activity');
    await expect(dock).toHaveAttribute('data-open', 'false');
    await page.getByTestId('url-input').fill(`${FIXTURES}/jsonld2.html`);
    await page.getByTestId('launch-btn').click();
    // Progress shows on the mission card; the dock only opens when asked.
    const card = page.getByTestId('mission-inflight').first();
    await expect(card).toBeVisible();
    await expect(dock).toHaveAttribute('data-open', 'false');
    await card.click();
    await expect(dock).toHaveAttribute('data-open', 'true');
    await expect(page.getByTestId('queue').locator('.qitem')).toHaveCount(1);
    await expect(page.getByTestId('queue').locator('.qitem[data-status="done"]')).toHaveCount(1, { timeout: 150_000 });
    await page.getByTestId('activity-toggle').click();
    await expect(dock).toHaveAttribute('data-open', 'false');
  });

  test('animations use the vendored Motion library and honor reduced motion', async ({ page }) => {
    await page.goto(hud('/'));
    expect(await page.evaluate(() => typeof window.Motion?.animate)).toBe('function');
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'full');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced');
  });

  test('keyboard focus is always visible', async ({ page }) => {
    await page.goto(hud('/'));
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    const outline = await page.evaluate(() => {
      const cs = getComputedStyle(document.activeElement);
      return `${cs.outlineStyle} ${cs.outlineWidth}`;
    });
    expect(outline).not.toMatch(/^none|\b0px/);
  });

  // ---------------------------------------------------------------- Outreach + Inbox (fake mail)
  test('sidebar switches between the Resumes, Outreach and Inbox stages', async ({ page }) => {
    await page.goto(hud('/'));
    await expect(page.getByTestId('view-resumes')).toBeVisible();
    await page.getByTestId('nav-outreach').click();
    await expect(page.getByTestId('view-outreach')).toBeVisible();
    await expect(page.getByTestId('view-resumes')).toBeHidden();
    await expect(page).toHaveURL(/#outreach$/);
    await page.getByTestId('nav-inbox').click();
    await expect(page.getByTestId('view-inbox')).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('view-inbox')).toBeVisible();
    await expect(page.getByTestId('nav-inbox')).toHaveAttribute('aria-current', 'page');
    await page.getByTestId('nav-resumes').click();
    await expect(page.getByTestId('view-resumes')).toBeVisible();
  });

  test('outreach: connect Gmail, add a contact, draft, edit and send with the resume attached', async ({ page }) => {
    await page.goto(hud('/#settings-connections'));
    await page.getByTestId('gmail-email').fill('jordan.sample@example.com');
    await page.getByTestId('gmail-name').fill('Jordan Sample');
    await page.getByTestId('gmail-password').fill('abcd efgh ijkl mnop');
    await page.getByTestId('gmail-connect').click();
    await expect(page.getByTestId('gmail-status')).toContainText('Connected as jordan.sample@example.com');
    await expect(page.getByTestId('gmail-password')).toBeHidden();

    await page.goto(hud('/#outreach'));
    await slPick(page, 'outreach-app', 'acme-senior-frontend');
    await page.getByTestId('contact-name').fill('Jane Doe');
    await page.getByTestId('contact-email').fill('jane@acme.example');
    await page.getByTestId('contact-role').fill('Recruiter');
    await page.getByTestId('contact-add').click();
    const contacts = page.getByTestId('contacts');
    await expect(contacts).toContainText('jane@acme.example');

    await contacts.getByTestId('draft-btn').first().click();
    // jd-title-headline: a mission with no role says "This role at Acme", never the mission name.
    await expect(page.getByTestId('draft-subject')).toHaveValue(/This role at Acme/);
    await expect(page.getByTestId('draft-subject')).not.toHaveValue(/Acme Senior Frontend/);
    await expect(page.getByTestId('draft-body')).toHaveValue(/Hi Jane,/);
    await expect(page.getByTestId('draft-attach')).toBeChecked();
    await page.getByTestId('draft-subject').fill('Hello Jane: Acme Senior Frontend');
    await page.getByTestId('draft-save').click();
    await expect(page.getByTestId('draft-state')).toContainText('Saved');

    await page.getByTestId('draft-send').click();
    await page.getByTestId('draft-send-confirm').click();
    await expect(page.getByTestId('send-log')).toContainText('Hello Jane: Acme Senior Frontend');
    await expect(page.getByTestId('send-log')).toContainText('Sent');
    await page.getByTestId('nav-resumes').click();
    await expect
      .poll(() => page.getByTestId('mission-log').locator('[data-app-id="acme-senior-frontend"]').getByTestId('status-select').evaluate((el) => el.value))
      .toMatch(/applied|interview/);
  });

  test('inbox: a reply appears with sentiment, badges the sidebar and moves the mission to interview', async ({ page }) => {
    await page.goto(hud('/#inbox'));
    const res = await page.request.post('/api/test/inbox', {
      data: { from: 'Jane Doe <jane@acme.example>', subject: 'Re: Hello Jane', body: 'Thanks Jordan! Are you available for a 30 minute call next week?', in_reply_to: 'last' },
    });
    expect(res.status()).toBe(204);
    await page.getByTestId('inbox-check').click();
    const replies = page.getByTestId('replies');
    await expect(replies.locator('.reply')).toHaveCount(1);
    await expect(replies.locator('.reply .sent-label').first()).toHaveText(/interview/i);
    await expect(page.getByTestId('nav-badge-inbox')).toHaveText('1');
    await expect(page.getByTestId('sentiment-summary')).toContainText('1 of 1 replied');
    await replies.locator('.reply').first().click();
    await expect(page.getByTestId('nav-badge-inbox')).toBeHidden();
    await page.getByTestId('nav-resumes').click();
    await expect(
      page.getByTestId('mission-log').locator('[data-app-id="acme-senior-frontend"]').getByTestId('status-select'),
    ).toHaveJSProperty('value', 'interview');
  });

  // ---------------------------------------------------------------- Letters of recommendation
  test('letters: Draft letter is disabled and explains why until a recommender exists', async ({ page }) => {
    await page.goto(hud('/#letters'));
    await expect(page.getByTestId('letter-generate')).toBeDisabled();
    await expect(page.getByTestId('letter-generate')).toHaveAttribute('title', /Add a recommender first/);
  });

  test('letters: add a recommender with evidence, draft for a mission, preview the DRAFT, then approve', async ({ page }) => {
    await page.goto(hud('/#letters'));
    await expect(page.getByTestId('view-letters')).toBeVisible();
    await page.getByTestId('rec-name').fill('Alex Kim');
    await page.getByTestId('rec-title').fill('Engineering Manager');
    await page.getByTestId('rec-org').fill('Northwind Analytics');
    await page.getByTestId('rec-email').fill('alex@northwind.example');
    await page.getByTestId('rec-relationship').fill("Jordan's engineering manager on the Ledgerline team");
    await page.getByTestId('rec-since').fill('2023');
    await page.getByTestId('rec-notes').fill('He mentored two new hires and ran our hiring loop.');
    const evidence = page.getByTestId('evidence').locator('input[type=checkbox]');
    await expect(evidence.first()).toBeVisible();
    await evidence.nth(0).check();
    await evidence.nth(1).check();
    await page.getByTestId('rec-save').click();
    await expect(page.getByTestId('recommenders')).toContainText('Alex Kim');

    await slPick(page, 'letter-rec', { label: 'Alex Kim' });
    await slPick(page, 'letter-app', 'acme-senior-frontend');
    await page.getByTestId('letter-generate').click();
    const body = page.getByTestId('letter-body');
    // jd-title-headline: the mission's role and company, never the mission name.
    await expect(body).toHaveValue(/role at Acme/);
    await expect(body).not.toHaveValue(/Acme Senior Frontend/);
    await expect(body).toHaveValue(/He mentored two new hires/);
    await body.fill((await body.inputValue()).replace('I recommend', 'I strongly recommend'));
    await page.getByTestId('letter-save').click();
    await expect(page.getByTestId('letter-state')).toContainText('Saved');

    await page.getByTestId('letter-render').click();
    await expect(page.getByTestId('letter-preview')).toHaveAttribute('src', /\/letters\/lor-[0-9-]+\/pdf/, { timeout: 60_000 });
    await expect(page.getByTestId('letter-state')).toContainText('DRAFT');

    await page.getByTestId('letter-approve').click();
    await page.getByTestId('letter-approve-confirm').click();
    await expect(page.getByTestId('letter-status')).toHaveText('Approved');
    await expect(page.getByTestId('letter-state')).toContainText('final', { timeout: 60_000 });
  });

  // ---------------------------------------------------------------- Editor + chat
  async function openAcme(page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(hud('/#resumes'));
    await page.getByTestId('mission-log').locator('[data-app-id="acme-senior-frontend"]').getByTestId('open-btn').click();
  }

  test('edit tab: click a line, save it for this resume only, and the rebuilt resume shows it', async ({ page }) => {
    test.setTimeout(180_000);
    await openAcme(page);
    await page.getByTestId('doc-tab-edit').click();
    const lines = page.getByTestId('doc-lines');
    const first = lines.locator('.doc-line[data-line-id^="exp/0/"]').first();
    const id = await first.getAttribute('data-line-id');
    await first.click();
    await page.getByTestId('line-text').fill('Edited only for the Acme resume');
    await page.getByTestId('line-save-resume').click();
    const updated = lines.locator(`.doc-line[data-line-id="${id}"]`);
    await expect(updated).toContainText('Edited only for the Acme resume', { timeout: 150_000 });
    await expect(updated).toHaveClass(/overridden/);
    await page.getByTestId('doc-tab-pdf').click();
    await expect(page.getByTestId('pdf-preview')).toBeVisible();
  });

  test('profile stage: edit a bullet everywhere, then undo it', async ({ page }) => {
    await page.goto(hud('/#profile'));
    await expect(page.getByTestId('view-profile')).toBeVisible();
    // Profile **bold** renders as bold, never as literal asterisks.
    await expect(page.locator('.pitem .ptext b').first()).toBeVisible();
    await expect(page.locator('.pitem .ptext').first()).not.toContainText('**');
    const item = page.locator('.pitem[data-id="exp/1/b/0"]');
    const original = (await item.locator('.ptext').innerText()).trim();
    await item.getByTestId('pitem-edit').click();
    await page.getByTestId('pitem-text').fill('Profile-wide edited bullet');
    await page.getByTestId('pitem-save').click();
    await expect(item.locator('.ptext')).toHaveText('Profile-wide edited bullet');
    await page.getByTestId('profile-undo').click();
    await expect(item.locator('.ptext')).toHaveText(original);
  });

  // add-assistant 7.1: the global assistant is about the open resume (opened from the title bar,
  // remove-ask-claude-entry-points); the chat's line proposals are mission cards there.
  test('chat: ask for a punchier bullet, apply it to this resume; untrue requests are blocked', async ({ page }) => {
    test.setTimeout(180_000);
    await openAcme(page);
    await page.getByTestId('assistant-toggle').click();
    const chat = page.getByTestId('assistant-panel');
    await expect(chat).toBeVisible();
    await expect(page.getByTestId('assistant-context')).toContainText('Acme Senior Frontend');
    await page.getByTestId('assistant-input').fill('Make my top bullet punchier');
    await page.getByTestId('assistant-send').click();
    await expect(page.getByTestId('assistant-answer').last()).toContainText('sharper', { timeout: 30_000 });
    // A reply that only uses profile facts carries no note.
    await expect(page.getByTestId('assistant-answer').last().getByTestId('assistant-unverified')).toHaveCount(0);
    const prop = page.getByTestId('assistant-card').last();
    await expect(prop).toContainText('(sharpened)');
    await expect(prop.getByTestId('assistant-card-status')).toHaveText('Safe');
    await prop.getByTestId('assistant-accept').click();
    await expect(prop.getByTestId('assistant-card-status')).toHaveText('Applied');
    await page.getByTestId('doc-tab-edit').click();
    await expect(page.getByTestId('doc-lines')).toContainText('(sharpened)', { timeout: 150_000 });

    await page.getByTestId('assistant-input').fill('Say I used Kubernetes there');
    await page.getByTestId('assistant-send').click();
    await expect(page.getByTestId('assistant-answer').last()).toContainText('Added Kubernetes as asked.', { timeout: 30_000 });
    const blocked = page.getByTestId('assistant-card').last();
    await expect(blocked).toContainText('Kubernetes');
    await expect(blocked.getByTestId('assistant-card-status')).toHaveText('Blocked');
    await expect(blocked.getByTestId('assistant-card-blocked')).toContainText('Kubernetes');
    await expect(blocked.getByTestId('assistant-accept')).toHaveCount(0);
    // The reply text is fact-checked too: it is kept, with a note naming the fact the profile lacks.
    const last = page.getByTestId('assistant-answer').last();
    const note = last.getByTestId('assistant-unverified');
    await expect(note).toHaveAttribute('role', 'note');
    await expect(note).toContainText("This reply mentions facts that aren't in your profile: Kubernetes.");
  });

  test('describe resume: build from a brief and the mission is tagged', async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto(hud('/'));
    await page.getByTestId('brief-toggle').click();
    await expect(page.getByTestId('jd-input')).toHaveAttribute('placeholder', /Describe/);
    await page.getByTestId('jd-input').fill('Backend-leaning resume for platform roles: emphasize Node.js, GraphQL and Docker.');
    await expect(page.getByTestId('scan-chips')).toContainText('Docker');
    await page.getByTestId('job-input').fill('Brief Platform Role');
    await page.getByTestId('launch-btn').click();
    const card = page.locator('[data-app-id="brief-platform-role"]');
    await expect(card).toBeVisible({ timeout: 150_000 });
    await expect(card.getByTestId('brief-tag')).toBeVisible();
  });

  // desktop-ai-provider 8.2: the Claude card became Settings → Connections → AI (a provider radio
  // group switched through /api/ai/provider); its journey is e2e/ai-provider.spec.js, and the
  // subscription connect itself is tests/chat_provider.rs.

  test('chat UX: prominent entry, progress while waiting, stop, retry', async ({ page }) => {
    await openAcme(page);
    // The title bar's Assistant button opens the assistant about this resume.
    await page.getByTestId('assistant-toggle').click();
    const chat = page.getByTestId('assistant-panel');
    await expect(chat).toBeVisible();
    await expect(page.getByTestId('assistant-input')).toBeFocused();
    await expect.poll(async () => (await chat.boundingBox()).width).toBeGreaterThanOrEqual(400);

    // Progress while waiting: typing indicator + elapsed time + Stop; then the answer replaces it.
    await page.getByTestId('assistant-input').fill('Review this resume please');
    await page.getByTestId('assistant-send').click();
    const pending = page.getByTestId('assistant-pending');
    await expect(pending).toBeVisible();
    await expect(pending.locator('.typing')).toBeVisible();
    await expect(pending).toContainText(/\d+ s/);
    await expect(page.getByTestId('assistant-stop')).toBeVisible();
    await expect(pending).toBeHidden({ timeout: 15_000 });
    await expect(page.getByTestId('assistant-answer').last()).toContainText('Review this resume please');
    await expect(page.getByTestId('assistant-stop')).toBeHidden();

    // Stop cancels the wait and lets you ask again.
    await page.getByTestId('assistant-input').fill('Another question');
    await page.getByTestId('assistant-send').click();
    await page.getByTestId('assistant-stop').click();
    await expect(pending).toBeHidden();
    await expect(chat).toContainText('Stopped');
    await page.getByTestId('assistant-input').fill('Another question');
    await expect(page.getByTestId('assistant-send')).toBeEnabled();

    // Failure shows Retry, which resends the same question.
    await page.getByTestId('assistant-input').fill('PLEASE_FAIL_ONCE then review');
    await page.getByTestId('assistant-send').click();
    await expect(page.getByTestId('assistant-retry')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('assistant-retry').click();
    await expect(page.getByTestId('assistant-answer').last()).not.toHaveClass(/err/, { timeout: 15_000 });
    await expect(page.getByTestId('assistant-retry')).toHaveCount(0);
  });

  test('jobs stage: search, ranked results, shortlist, and build one', async ({ page, request }) => {
    test.setTimeout(180_000);
    // hide_ineligible off (fix-d): the shared profile's current role is in Bengaluru, so the profile
    // fallback would hide Acme Robotics (Remote (US)); this journey is about search and build.
    expect((await request.put('/api/preferences', { data: { hide_ineligible: false } })).ok()).toBeTruthy();
    await page.goto(hud('/#jobs'));
    await expect(page.getByTestId('view-jobs')).toBeVisible();
    await page.getByTestId('jobs-query').fill('react');
    await page.getByTestId('jobs-search').click();
    const rows = page.locator('.job-row');
    await expect(rows.first()).toBeVisible();
    await expect(page.getByTestId('jobs-results')).toContainText('Senior React Engineer');
    await expect(page.getByTestId('jobs-results')).not.toContainText('Freelance Copywriter');
    await expect(rows.first().getByTestId('job-fit')).toHaveText(/^\d{1,3}$/); // a 0-100 match score, not a coverage percentage
    // R6: the skill labels in a row are tags (hud-chip), never buttons, and have no border.
    const skills = rows.first().getByTestId('job-skills');
    await expect(skills.locator('hud-chip').first()).toBeVisible();
    await expect(skills.getByRole('button')).toHaveCount(0);
    const border = await skills.locator('hud-chip').first().evaluate((c) => getComputedStyle(c.shadowRoot.querySelector('span')).borderTopWidth);
    expect(border).toBe('0px');
    await rows.first().getByTestId('job-shortlist').click();
    await expect(page.getByTestId('jobs-shortlist')).toContainText(await rows.first().locator('.jt').innerText());
    const hn = page.locator('.job-row', { hasText: 'Acme Robotics' });
    await hn.getByTestId('job-build').click();
    await page.goto(hud('/#resumes'));
    await expect(page.locator('[data-app-id="acme-robotics-senior-frontend-engineer"]')).toBeVisible({ timeout: 150_000 });
    expect((await request.put('/api/preferences', { data: {} })).ok()).toBeTruthy();
  });

  test('UX: a build is visible in Missions and the preview while it runs', async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(hud('/#resumes'));
    await page.getByTestId('jd-toggle').click();
    await page.getByTestId('jd-input').fill(JD);
    await page.getByTestId('job-input').fill('Visible Build Co');
    await page.getByTestId('launch-btn').click();
    const card = page.getByTestId('mission-inflight').first();
    await expect(card).toBeVisible();
    await expect(card).toContainText('Visible Build Co');
    await expect(card).toContainText(/\d+s/);
    await expect(page.getByTestId('preview-building')).toBeVisible();
    await expect(page.getByTestId('preview-building')).toContainText('Visible Build Co');
    // R10: the overlay is opaque and the empty preview under it is hidden.
    await expect(page.getByTestId('preview-empty')).toBeHidden();
    await expect(page.locator('[data-app-id="visible-build-co"]')).toBeVisible({ timeout: 150_000 });
    await expect(page.getByTestId('mission-inflight')).toHaveCount(0);
    await expect(page.getByTestId('preview-building')).toBeHidden();
  });

  test('UX: a failed link leaves a persistent, actionable error', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto(hud('/#resumes'));
    await page.getByTestId('url-input').fill(`${FIXTURES}/does-not-exist.html`);
    await page.getByTestId('launch-btn').click();
    // p4 T2b selector swap: the error is inline under the command bar (audit R1), not a toast.
    const err = page.getByTestId('launch-error');
    await expect(err).toBeVisible({ timeout: 60_000 });
    await expect(err).toHaveAttribute('role', 'alert');
    // R1: the URL is kept, marked invalid, tied to the message and focused; nothing covers Launch.
    await expect(page.getByTestId('url-input')).toHaveValue(`${FIXTURES}/does-not-exist.html`);
    await expect(page.getByTestId('url-input')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('url-input')).toHaveAttribute('aria-describedby', /launch-error/);
    await expect(page.getByTestId('url-input')).toBeFocused();
    const launchBox = await page.getByTestId('launch-btn').boundingBox();
    const covering = await page.evaluate(({ x, y }) => {
      // The topmost element at Launch's centre, through open shadow roots.
      let el = document.elementFromPoint(x, y);
      while (el && el.shadowRoot) {
        const inner = el.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === el) break;
        el = inner;
      }
      return el ? el.closest('[data-testid]')?.getAttribute('data-testid') ?? el.tagName : null;
    }, { x: launchBox.x + launchBox.width / 2, y: launchBox.y + launchBox.height / 2 });
    expect(covering).toBe('launch-btn');
    await page.waitForTimeout(6000);
    await expect(err).toBeVisible();
    await err.getByRole('button', { name: 'Paste JD instead' }).click();
    await expect(page.getByTestId('jd-input')).toBeVisible();
    await expect(page.getByTestId('jd-input')).toBeFocused();
    await expect(err).toBeHidden();
  });

  test('UX: inline validation, keyboard tabs, and disabled actions explain themselves', async ({ page }) => {
    await page.goto(hud('/#resumes'));
    await page.getByTestId('jd-toggle').click();
    await page.getByTestId('jd-input').fill(JD);
    await page.getByTestId('job-input').fill('');
    await page.getByTestId('launch-btn').click();
    await expect(page.getByTestId('job-input')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('job-input')).toBeFocused();

    await page.goto(hud('/#settings-account'));
    await page.getByTestId('stab-account').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('stab-profile')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('stab-profile')).toBeFocused();
    await expect(page.getByTestId('view-profile')).toBeVisible();
  });

  test('gap: a client-rendered job page (job data embedded as JSON) builds through the HUD', async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto(hud('/#resumes'));
    await page.getByTestId('url-input').fill(`${FIXTURES}/embedded.html`);
    await page.getByTestId('launch-btn').click();
    const card = page.locator('[data-app-id*="ui-full-stack-engineer"]');
    await expect(card).toBeVisible({ timeout: 150_000 });
    await card.getByTestId('open-btn').click();
    await expect(page.getByTestId('source-info')).toContainText('embedded-json');
  });

  // desktop-ai-provider 7.2: no login command is shown any more (a signed-out Claude Code is
  // refused with `cli_signed_out` and plain copy; tests/chat_provider.rs, e2e/ai-provider.spec.js).

  test('gap: the watchlist saves in Settings and Build selected queues several jobs', async ({ page, request }) => {
    test.setTimeout(240_000);
    // hide_ineligible off (fix-d): the profile fallback (Bengaluru) would hide WatchCo's two Web
    // Platform listings (Remote - Europe, New York); this journey is about the watchlist and batch builds.
    expect((await request.put('/api/preferences', { data: { hide_ineligible: false } })).ok()).toBeTruthy();
    await page.goto(hud('/#settings-sources'));
    await page.getByTestId('jobs-watchlist').fill('greenhouse:watchco\nnot a board');
    await page.getByTestId('jobs-watchlist-save').click();
    await expect(page.locator('#jobs-watchlist-note')).toContainText('1 company watched');
    // Polish G7 (p6-14): lines not understood are a warning of their own under the field.
    await expect(page.getByTestId('jobs-watchlist-bad')).toContainText('not understood');
    await page.goto(hud('/#jobs'));
    await page.getByTestId('jobs-query').fill('react');
    await page.getByTestId('jobs-search').click();
    const gh = page.locator('.job-row', { hasText: 'Web Platform' });
    await expect(gh.first()).toBeVisible();
    await gh.nth(0).locator('input[type=checkbox]').check();
    await gh.nth(1).locator('input[type=checkbox]').check();
    await expect(page.getByTestId('jobs-build-selected')).toHaveText(/Build selected \(2\)/);
    await page.getByTestId('jobs-build-selected').click();
    await page.goto(hud('/#resumes'));
    await expect(page.locator('[data-app-id^="watchco-frontend-engineer-web-platform"]')).toHaveCount(2, { timeout: 200_000 });
    expect((await request.put('/api/preferences', { data: {} })).ok()).toBeTruthy();
  });

  test('gap: Edit tab hide and reset, and a notice when a per-resume edit no longer applies', async ({ page, request }) => {
    test.setTimeout(300_000);
    const waitRun = async (id) => {
      for (let i = 0; i < 600; i++) {
        const r = await (await request.get(`/api/runs/${id}`)).json();
        if (r.status === 'done' || r.status === 'failed') return r;
        await new Promise((res) => setTimeout(res, 250));
      }
      throw new Error('run never finished');
    };
    await openAcme(page);
    await page.getByTestId('doc-tab-edit').click();
    const lines = page.getByTestId('doc-lines');
    // Hide a bullet on this resume only.
    const target = lines.locator('.doc-line[data-line-id^="exp/0/b/"]').last();
    const hiddenId = await target.getAttribute('data-line-id');
    const hiddenText = (await target.innerText()).trim().slice(0, 40);
    await target.click();
    await page.getByTestId('line-hide').click();
    await expect(lines).not.toContainText(hiddenText, { timeout: 150_000 });
    expect(hiddenId).toBeTruthy();
    // Reset an overridden line back to the profile text.
    const over = lines.locator('.doc-line.overridden').first();
    await expect(over).toBeVisible();
    const overId = await over.getAttribute('data-line-id');
    await over.click();
    await page.getByTestId('line-reset').click();
    await expect(lines.locator(`.doc-line[data-line-id="${overId}"]`)).not.toHaveClass(/overridden/, { timeout: 150_000 });
    // A per-resume edit made stale by a profile change is reported, not misapplied.
    const line = lines.locator('.doc-line[data-line-id^="exp/0/b/"]').first();
    const id = await line.getAttribute('data-line-id');
    let r = await request.post('/api/edits', { data: { app_id: 'acme-senior-frontend', id, text: 'Per-resume wording for the stale check', scope: 'resume', rebuild: false } });
    expect(r.ok()).toBeTruthy();
    r = await request.post('/api/profile/ops', { data: { op: 'set_text', id, text: 'Profile rewrite underneath the override' } });
    expect(r.ok()).toBeTruthy();
    const run = await (await request.post('/api/applications/acme-senior-frontend/rebuild')).json();
    await waitRun(run.run_id);
    await page.reload();
    await page.getByTestId('mission-log').locator('[data-app-id="acme-senior-frontend"]').getByTestId('open-btn').click();
    await page.getByTestId('doc-tab-edit').click();
    await expect(page.getByTestId('stale-overrides')).toContainText(id);
    // Put things back.
    await request.post('/api/profile/undo');
    await request.post('/api/edits', { data: { app_id: 'acme-senior-frontend', id, reset: true, scope: 'resume', rebuild: false } });
  });

  test('gap: double-clicking a sending button only acts once', async ({ page }) => {
    await page.goto(hud('/#outreach'));
    await slPick(page, 'outreach-app', 'acme-senior-frontend');
    const before = await page.getByTestId('contacts').locator('.item, .row, [data-contact-id]').count();
    await page.getByTestId('contact-name').fill('Double Click');
    await page.getByTestId('contact-email').fill('double.click@acme.com');
    await page.getByTestId('contact-add').dblclick();
    await expect(page.getByTestId('contacts')).toContainText('double.click@acme.com');
    await page.waitForTimeout(800);
    await expect(page.getByTestId('contacts').getByText('double.click@acme.com')).toHaveCount(1);
    expect(before).toBeGreaterThanOrEqual(0);
  });

  test('chat per resume: the assistant docks on the right and follows the open resume', async ({ page }) => {
    test.setTimeout(120_000);
    await openAcme(page);
    await page.getByTestId('assistant-toggle').click();
    const chat = page.getByTestId('assistant-panel');
    await expect(chat).toBeVisible();
    // Docked on the right edge, with the resume preview still visible to its left.
    const vw = page.viewportSize().width;
    await expect.poll(async () => { const b = await chat.boundingBox(); return Math.round(b.x + b.width); }).toBeGreaterThanOrEqual(vw - 2);
    const cb = await chat.boundingBox();
    await expect.poll(async () => { const b = await page.getByTestId('pdf-preview').boundingBox(); return Math.round(b.x + b.width); }).toBeLessThanOrEqual(Math.round(cb.x) + 2);
    expect((await page.getByTestId('pdf-preview').boundingBox()).width).toBeGreaterThan(300);
    await expect(page.getByTestId('assistant-context')).toContainText('Acme Senior Frontend');
    // Opening another resume moves the assistant's context with it.
    await page.locator('[data-app-id="visible-build-co"]').getByTestId('open-btn').click();
    await expect(page.getByTestId('detail-title')).toContainText('Visible Build Co');
    await expect(page.getByTestId('assistant-context')).toContainText('Visible Build Co');
    // The old per-resume chat badge is gone with the dock.
    await expect(page.getByTestId('mission-chat')).toHaveCount(0);
  });

  test('intel panel aggregates gaps across missions', async ({ page }) => {
    await page.goto(hud('/'));
    await expect(page.getByTestId('intel-gaps')).toBeVisible();
  });

  // ---------------------------------------------------------------- Phase 2 T1: preferences
  // hide_ineligible off (fix-d): the shared profile's current role is in Bengaluru, so with it on the
  // profile fallback would hide the US, EU and on-site fixture listings these journeys use. The test
  // about hidden listings turns it on itself.
  const DEFAULT_PREFS = { remote_ok: true, remote_only: false, locations: [], seniority_min: null, seniority_max: null, exclude_title_words: [], exclude_companies: [], salary_floor: null, hide_ineligible: false };

  test('preferences: set hard filters with the keyboard only, save, and they survive a reload', async ({ page }) => {
    await page.goto(hud('/#settings-preferences'));
    await expect(page.getByTestId('stab-preferences')).toHaveAttribute('aria-selected', 'true');
    const save = page.getByTestId('prefs-save');
    await expect(save).toBeDisabled();
    // Chips: type + Enter adds; the remove button works with Enter; Backspace in an empty field removes the last one.
    const loc = page.getByTestId('prefs-location-input');
    await loc.focus();
    await page.keyboard.type('Bengaluru');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Berlin');
    await page.keyboard.press('Enter');
    const locChips = page.getByTestId('prefs-locations').locator('[data-testid="pref-chip"]');
    await expect(locChips).toHaveText(['Bengaluru', 'Berlin']);
    await expect(loc).toBeFocused();
    await page.keyboard.press('Backspace');
    await expect(locChips).toHaveText(['Bengaluru']);
    await page.keyboard.type('Pune');
    await page.keyboard.press('Enter');
    const removePune = page.getByRole('button', { name: 'Remove location Pune' });
    await removePune.focus();
    await page.keyboard.press('Enter');
    await expect(locChips).toHaveText(['Bengaluru']);
    await expect(page.locator('#sr-status')).toContainText('Removed Pune');
    // Excluded title words and companies.
    await page.getByTestId('prefs-title-input').focus();
    await page.keyboard.type('backend');
    await page.keyboard.press('Enter');
    await page.getByTestId('prefs-company-input').focus();
    await page.keyboard.type('SellIt');
    await page.keyboard.press('Enter');
    // Remote: a radio group operated with arrow keys.
    await page.getByTestId('prefs-remote-ok').focus();
    await expect(page.getByTestId('prefs-remote-ok')).toBeChecked();
    // Seniority range and salary floor (sl-select, polish G6).
    await slPick(page, 'prefs-seniority-min', 'mid');
    await slPick(page, 'prefs-seniority-max', 'staff');
    await page.getByTestId('prefs-salary-amount').fill('2500000');
    await slPick(page, 'prefs-salary-currency', 'INR');
    // A soft weight moves with the arrow keys and shows its value as text.
    const recency = page.getByTestId('prefs-weight-recency');
    const before = await page.getByTestId('prefs-weight-recency-value').innerText();
    await recency.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('prefs-weight-recency-value')).not.toHaveText(before);
    // Unsaved changes are flagged and kept when switching tabs.
    await expect(page.getByTestId('prefs-state')).toContainText('Unsaved');
    await page.getByTestId('stab-sources').click();
    await page.getByTestId('stab-preferences').click();
    await expect(locChips).toHaveText(['Bengaluru']);
    // Save is the primary action: busy while saving, announced, then disabled until the next change.
    await expect(save).toBeEnabled();
    await expect(save).toHaveClass(/primary/);
    await save.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.toast').filter({ hasText: 'Preferences saved' })).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(page.getByTestId('prefs-state')).toContainText('Saved');
    // Reset to defaults only touches the weights; it counts as a change.
    await page.getByTestId('prefs-weights-reset').click();
    await expect(page.getByTestId('prefs-weight-recency-value')).toHaveText(before);
    await expect(save).toBeEnabled();
    await save.click();
    await expect(save).toBeDisabled();

    await page.reload();
    await expect(page.getByTestId('prefs-locations').locator('[data-testid="pref-chip"]')).toHaveText(['Bengaluru']);
    await expect(page.getByTestId('prefs-titles').locator('[data-testid="pref-chip"]')).toHaveText(['backend']);
    await expect(page.getByTestId('prefs-companies').locator('[data-testid="pref-chip"]')).toHaveText(['SellIt']);
    await expect(page.getByTestId('prefs-seniority-min')).toHaveJSProperty('value', 'mid');
    await expect(page.getByTestId('prefs-salary-amount')).toHaveValue('2500000');
    await expect(page.getByTestId('prefs-salary-currency')).toHaveJSProperty('value', 'INR');
    await expect(page.getByTestId('prefs-weight-recency-value')).toHaveText(before);
  });

  test('preferences: errors show inline next to the field; a failed save keeps the values and offers Retry', async ({ page }) => {
    await page.goto(hud('/#settings-preferences'));
    await expect(page.getByTestId('prefs-locations').locator('[data-testid="pref-chip"]')).toHaveText(['Bengaluru']);
    // An impossible seniority range is caught before saving, at the field.
    await slPick(page, 'prefs-seniority-min', 'staff');
    await slPick(page, 'prefs-seniority-max', 'junior');
    await page.getByTestId('prefs-save').click();
    await expect(page.getByTestId('prefs-seniority-min')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#prefs-seniority-error')).toContainText('above');
    await expect(page.getByTestId('prefs-seniority-min')).toBeFocused();
    await slPick(page, 'prefs-seniority-max', 'principal');
    await expect(page.getByTestId('prefs-seniority-min')).not.toHaveAttribute('aria-invalid', 'true');
    // The server refuses: the error is inline, announced, with Retry; nothing typed is lost.
    let fail = true;
    await page.route('**/api/preferences', (route) => {
      if (route.request().method() === 'PUT' && fail) return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"database is locked"}' });
      return route.fallback();
    });
    await page.getByTestId('prefs-title-input').fill('sales');
    await page.getByTestId('prefs-title-input').press('Enter');
    await page.getByTestId('prefs-save').click();
    const err = page.getByTestId('prefs-error');
    await expect(err).toBeVisible();
    await expect(err).toHaveAttribute('role', 'alert');
    await expect(err).toContainText('database is locked');
    await expect(page.getByTestId('prefs-titles').locator('[data-testid="pref-chip"]')).toHaveText(['backend', 'sales']);
    fail = false;
    await err.getByRole('button', { name: 'Retry' }).click();
    await expect(err).toBeHidden();
    await expect(page.getByTestId('prefs-save')).toBeDisabled();
    await page.reload();
    await expect(page.getByTestId('prefs-titles').locator('[data-testid="pref-chip"]')).toHaveText(['backend', 'sales']);
    await expect(page.getByTestId('prefs-seniority-max')).toHaveJSProperty('value', 'principal');
  });

  test('jobs: listings that break a preference are hidden, counted, and revealed with the reason', async ({ page, request }) => {
    const put = async (p) => {
      const r = await request.put('/api/preferences', { data: { ...DEFAULT_PREFS, hide_ineligible: true, ...p } });
      expect(r.ok()).toBeTruthy();
    };
    await put({ locations: ['Bengaluru'], remote_ok: true, exclude_title_words: ['backend'] });
    await page.goto(hud('/#jobs'));
    await page.getByTestId('jobs-query').fill('react');
    await page.getByTestId('jobs-search').click();
    const results = page.getByTestId('jobs-results');
    await expect(results).toContainText('Senior React Engineer');
    await expect(results).not.toContainText('Quanta GmbH');
    await expect(results).not.toContainText('Backend Engineer (Java)');
    const bar = page.getByTestId('jobs-filtered');
    await expect(bar).toContainText(/\d+ hidden by your preferences/);
    const toggle = page.getByTestId('jobs-show-hidden');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const hidden = page.getByTestId('jobs-hidden');
    await expect(hidden).toBeVisible();
    const quanta = hidden.locator('.job-row', { hasText: 'Quanta GmbH' });
    await expect(quanta.getByTestId('job-hidden-reason')).toContainText('Berlin');
    const java = hidden.locator('.job-row', { hasText: 'Backend Engineer (Java)' });
    await expect(java.getByTestId('job-hidden-reason')).toContainText('title contains backend');
    await toggle.click();
    await expect(hidden).toBeHidden();
    // Everything hidden: the empty state names the filters and links to Preferences.
    await put({ remote_only: true, exclude_title_words: ['engineer', 'developer'] });
    await page.getByTestId('jobs-search').click();
    const empty = results.locator('.empty');
    // fix-job-search-visa: the all-hidden state counts the listings and names each filter.
    await expect(empty).toContainText(/All \d+ listings were hidden by your filters/);
    await expect(empty).toContainText('Title words');
    // polish G2 (p1-8): Edit preferences opens the inline Preferences drawer, not Settings.
    await empty.getByRole('button', { name: 'Edit preferences' }).click();
    await expect(page.getByTestId('jobs-prefs-drawer')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('jobs-prefs-drawer')).toBeHidden();
    await put({});
  });

  test('jobs: results are ordered by score and "Why this ranks" explains each one by keyboard', async ({ page, request }) => {
    // hide_ineligible off (fix-d): the profile fallback (Bengaluru) would hide the USA-only
    // Backend Engineer (Java) row whose gaps this test reads.
    expect((await request.put('/api/preferences', { data: { hide_ineligible: false } })).ok()).toBeTruthy();
    await page.goto(hud('/#jobs'));
    await page.getByTestId('jobs-query').fill('react');
    await page.getByTestId('jobs-search').click();
    const results = page.getByTestId('jobs-results');
    await expect(results).toContainText('Senior React Engineer');
    // Ordered by score, best first.
    const scores = (await results.getByTestId('job-fit').allInnerTexts()).map((t) => parseInt(t, 10));
    expect(scores.length).toBeGreaterThan(2);
    expect(scores.every((s, i) => i === 0 || scores[i - 1] >= s)).toBeTruthy();
    // The disclosure: a real button, collapsed, controlling a hidden region.
    const top = results.locator('.job-row').first();
    const why = top.getByTestId('job-why-toggle');
    await expect(why).toHaveText(/Why this ranks/);
    await expect(why).toHaveAttribute('aria-expanded', 'false');
    const panelId = await why.getAttribute('aria-controls');
    const panel = page.locator(`#${panelId}`);
    await expect(panel).toBeHidden();
    // Enter opens it: feature values as text, profile skills under "You match".
    await why.focus();
    await page.keyboard.press('Enter');
    await expect(why).toHaveAttribute('aria-expanded', 'true');
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('why-features').locator('li')).toHaveCount(8);
    await expect(panel.getByTestId('why-features')).toContainText('Skill coverage');
    await expect(panel.getByTestId('why-features').locator('li').first()).toContainText(/\d+%/);
    await expect(panel.getByTestId('why-matched')).toContainText('You match');
    await expect(panel.getByTestId('why-matched')).toContainText('React');
    await expect(panel).not.toContainText(/\b(null|undefined|NaN)\b/);
    // Space closes it again.
    await page.keyboard.press('Space');
    await expect(why).toHaveAttribute('aria-expanded', 'false');
    await expect(panel).toBeHidden();
    // Gaps come from the listing and are labelled as not added to the resume.
    const java = results.locator('.job-row', { hasText: 'Backend Engineer (Java)' });
    const jwhy = java.getByTestId('job-why-toggle');
    await jwhy.focus();
    await page.keyboard.press('Space');
    await expect(jwhy).toHaveAttribute('aria-expanded', 'true');
    const gaps = java.getByTestId('why-gaps');
    await expect(gaps).toContainText('Gaps (not added to your resume)');
    await expect(gaps).toContainText('Java');
    await expect(java.getByTestId('why-matched')).not.toContainText('Java');
    // Sorting by date still works and keeps the disclosure.
    // polish G2 (p1-6): Sort is a segmented radio group.
    await page.getByTestId('jobs-sort').locator('sl-radio-button[value="date"]').click();
    await expect(results.locator('.job-row').first().getByTestId('job-why-toggle')).toBeVisible();
    await page.getByTestId('jobs-sort').locator('sl-radio-button[value="fit"]').click();
    expect((await request.put('/api/preferences', { data: {} })).ok()).toBeTruthy();
  });

  test('jobs: the hint and the row describe the score as a 0-100 match, not skill coverage', async ({ page }) => {
    await page.goto(hud('/#jobs'));
    const status = page.getByTestId('jobs-status');
    await expect(status).not.toContainText('Fit =');
    await expect(status).toContainText('Why this ranks');
    await expect(page.locator('#prefs-weights-hint')).not.toContainText('until the new match score ships');
    await page.getByTestId('jobs-query').fill('react');
    await page.getByTestId('jobs-search').click();
    const fit = page.getByTestId('jobs-results').getByTestId('job-fit').first();
    await expect(fit).toHaveText(/^\d{1,3}$/);
    await expect(fit).toHaveAttribute('aria-label', /Match score \d+ out of 100/);
  });

  test('rerank: off by default, no rerank request is made and nothing says it ran', async ({ page }) => {
    const reranks = [];
    page.on('request', (r) => { if (r.url().includes('/api/jobs/rerank')) reranks.push(r.url()); });
    await page.goto(hud('/#jobs'));
    await page.getByTestId('jobs-query').fill('react');
    await page.getByTestId('jobs-search').click();
    await expect(page.getByTestId('jobs-results')).toContainText('Senior React Engineer');
    await page.waitForTimeout(500);
    expect(reranks).toEqual([]);
    await expect(page.getByTestId('jobs-rerank')).toBeHidden();
    await expect(page.getByTestId('job-reranked')).toHaveCount(0);
  });

  test('rerank: the Preferences switch explains what is sent and the usage; Jobs shows the ranking step, then the badge and reason', async ({ page, request }) => {
    // hide_ineligible off (fix-d): with the profile fallback (Bengaluru) too few react listings are
    // left to rank; this journey is about the ranking step (Save in the form keeps the value).
    expect((await request.put('/api/preferences', { data: { hide_ineligible: false } })).ok()).toBeTruthy();
    await page.goto(hud('/#settings-preferences'));
    const box = page.getByTestId('prefs-rerank-panel');
    await expect(box).toContainText('Claude ranking (optional)');
    await expect(box).toContainText('Rank results with Claude before showing them');
    await expect(box).toContainText('What is sent');
    // It names the profile fields sent (no employers) and how the guard checks the reasons.
    await expect(box).toContainText('(headlines, summary, skills, role titles)');
    await expect(box).toContainText('never your name, employers, contacts');
    await expect(box).toContainText('checked for invented facts');
    // A skill or number only the listing has must read as the listing's need, never as yours.
    await expect(box).toContainText('must read as something the listing needs');
    await expect(page.getByTestId('prefs-rerank-usage')).toContainText(/\d+ of 20/);
    // An sl-switch (polish G6): the role=switch input is inside it.
    const sw = page.getByTestId('prefs-rerank').getByRole('switch');
    await expect(sw).not.toBeChecked();
    // Keyboard: Space turns it on; Save is the primary action.
    await sw.focus();
    await page.keyboard.press('Space');
    await expect(sw).toBeChecked();
    await expect(page.getByTestId('prefs-rerank-top-n')).toHaveValue('20');
    await page.getByTestId('prefs-save').click();
    await expect(page.getByTestId('prefs-state')).toHaveText('Saved');
    const used = Number((await page.getByTestId('prefs-rerank-usage').innerText()).match(/(\d+) of/)[1]);

    await page.goto(hud('/#jobs'));
    await page.getByTestId('jobs-query').fill('react');
    await page.getByTestId('jobs-search').click();
    const results = page.getByTestId('jobs-results');
    // improve-job-search D16: the ranking step shows before any row (the Fake waits 2.5 s).
    const step = page.getByTestId('jobs-rank-step');
    await expect(step).toContainText('Ranking with Claude…');
    await expect(results.locator('.job-row')).toHaveCount(0);
    await expect(page.getByTestId('jobs-rank-step-skip')).toBeVisible();
    // Then: the rows in Claude's order, with the badge and the reason in "Why this ranks".
    await expect(page.getByTestId('jobs-rerank')).toContainText('Reranked by Claude', { timeout: 30_000 });
    await expect(step).toBeHidden();
    const after = await results.locator('.job-row .jt').allInnerTexts();
    const top = results.locator('.job-row').first();
    await expect(top.getByTestId('job-reranked')).toContainText('Reranked by Claude');
    await top.getByTestId('job-why-toggle').click();
    const why = top.getByTestId('why-rerank');
    await expect(why).toContainText('Reranked by Claude');
    await expect(why).toContainText('Fake grade');
    // The label says what the guard does, no more: it checks for invented facts.
    await expect(why).toContainText('checked for invented facts');
    await expect(why).not.toContainText('fact-checked');
    // The match-score order is one click away, and focus stays in the bar.
    await page.getByTestId('jobs-rerank-undo').click();
    await expect(page.getByTestId('jobs-rerank-redo')).toBeFocused();
    await page.getByTestId('jobs-rerank-redo').click();
    expect(await results.locator('.job-row .jt').allInnerTexts()).toEqual(after);
    await page.goto(hud('/#settings-preferences'));
    await expect(page.getByTestId('prefs-rerank-usage')).toContainText(`${used + 1} of 20`);
    expect((await request.put('/api/preferences', { data: {} })).ok()).toBeTruthy();
  });

  test('rerank: the cap shows a note, Show without Claude keeps the match-score order, and a failure offers Retry', async ({ page, request }) => {
    // DEFAULT_PREFS has hide_ineligible off (fix-d): the profile fallback would leave too few listings to rank.
    const put = async (p) => {
      const r = await request.put('/api/preferences', { data: { ...DEFAULT_PREFS, ...p } });
      expect(r.ok()).toBeTruthy();
    };
    // "engineer" brings listings the first rerank test never ranked (judgments are cached per listing).
    // "-copywriter": remotive's Freelance Copywriter ("No engineering involved") also matches
    // "engineer", and a search stores every result as a known job. The saved-search journey below
    // needs it unseen for its "1 new match" (integrate-v3: the shared state that failed it only
    // inside the full serial hud.spec run).
    // At the daily cap: a notice, no Retry, the match-score order at once.
    const used = (await (await request.get('/api/preferences')).json()).rerank_usage.used;
    await put({ rerank: { enabled: true, top_n: 20, daily_cap: Math.max(1, used) } });
    await page.goto(hud('/#jobs'));
    await page.getByTestId('jobs-query').fill('engineer -copywriter');
    await page.getByTestId('jobs-search').click();
    const results = page.getByTestId('jobs-results');
    const status = page.getByTestId('jobs-rerank');
    await expect(page.getByTestId('jobs-rank-notice')).toContainText('Daily Claude ranking limit reached');
    await expect(status).not.toContainText(/\b(null|undefined)\b/);
    await expect(page.getByTestId('jobs-rank-retry')).toHaveCount(0);
    await expect(page.getByTestId('jobs-rerank-retry')).toHaveCount(0);
    await expect(results.locator('.job-row').first()).toBeVisible();
    // The notice opens the Preferences drawer in place.
    const raise = status.getByRole('button', { name: 'Raise the limit in Preferences' });
    await expect(raise).toHaveAttribute('aria-haspopup', 'dialog');
    await raise.click();
    await expect(page.getByRole('dialog', { name: 'Preferences' })).toBeVisible();
    await expect(page).toHaveURL(/#jobs$/);
    await page.keyboard.press('Escape');
    await expect(raise).toBeFocused();
    await expect(page.getByTestId('job-reranked')).toHaveCount(0);

    // Raised: the step runs; Show without Claude by keyboard shows the rows at once, focus on the first.
    await put({ rerank: { enabled: true, top_n: 20, daily_cap: 500 } });
    await page.getByTestId('jobs-search').click();
    await page.getByTestId('jobs-rank-step-skip').focus();
    await page.keyboard.press('Enter');
    await expect(results.locator('.job-row').first()).toBeFocused();
    await expect(status).toContainText('Showing the match-score order');
    await expect(status).not.toContainText(/\b(null|undefined)\b/);
    await expect(page.getByTestId('job-reranked')).toHaveCount(0);
    // A failed rerank: an inline note with Retry, and the list stays.
    await page.route('**/api/jobs/rerank', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Claude is unavailable right now' }) }));
    await page.getByTestId('jobs-rank-with-claude').click();
    await expect(status).toContainText('Claude is unavailable right now');
    await expect(results).toContainText('Senior React Engineer');
    await page.unroute('**/api/jobs/rerank');
    // Retry joins the skipped call (or uses its saved answer).
    await page.getByTestId('jobs-rerank-retry').click();
    await expect(status).toContainText('Reranked by Claude', { timeout: 30_000 });
    await expect(results.locator('.job-row').first().getByTestId('job-reranked')).toBeVisible();
    expect((await request.put('/api/preferences', { data: {} })).ok()).toBeTruthy();
  });

  // ---------------------------------------------------------------- Phase 3 T1: feedback
  const searchJobs = async (page) => {
    await page.goto(hud('/#jobs'));
    await page.getByTestId('jobs-query').fill('react');
    // A hash-only goto keeps the previous results on screen: wait for this search's answer and
    // render, or a late response re-renders the list (and resets Show dismissed) mid-test.
    const answered = page.waitForResponse((r) => r.url().endsWith('/api/jobs/search') && r.request().method() === 'POST');
    await page.getByTestId('jobs-search').click();
    await answered;
    await expect(page.getByTestId('jobs-search')).not.toHaveAttribute('aria-busy', 'true');
    await expect(page.getByTestId('jobs-results').locator('.job-row').first()).toBeVisible();
    return page.getByTestId('jobs-results');
  };
  // A result nobody saved or dismissed yet (earlier journeys saved the top one).
  const freshRow = (results) => results.locator('.job-row').filter({ has: results.page().locator('[data-testid="job-shortlist"][aria-pressed="false"]') }).first();

  test('feedback: Save marks a result saved, adds it to Saved, and survives a reload', async ({ page, request }) => {
    expect((await request.put('/api/preferences', { data: DEFAULT_PREFS })).ok()).toBeTruthy();
    const results = await searchJobs(page);
    const title = await freshRow(results).locator('.jt').innerText();
    // Pinned by title: the "fresh" filter would move on to another row once this one is saved.
    const row = results.locator('.job-row', { has: page.locator('.jt', { hasText: title }) });
    const save = row.getByTestId('job-shortlist');
    // Icon plus a text label, and a pressed state.
    await expect(save).toHaveText(/^\s*Save\s*$/);
    await expect(save.locator('sl-icon')).toHaveCount(1); // p4 T2b swap: svg.icon -> the kit's sl-icon
    await save.click();
    // A toggle keeps its name ("Save"); the pressed state is announced instead.
    await expect(save).toHaveAttribute('aria-pressed', 'true');
    await expect(save).toHaveAccessibleName('Save');
    await expect(page.getByTestId('jobs-shortlist')).toContainText(title);
    // Keyboard order in a row: Build, Save, Dismiss, Why this ranks.
    const order = await row.locator('.acts button').evaluateAll((bs) => bs.map((b) => b.dataset.testid));
    expect(order.slice(0, 4)).toEqual(['job-build', 'job-shortlist', 'job-dismiss', 'job-why-toggle']);

    await page.reload();
    await expect(page.getByTestId('jobs-shortlist')).toContainText(title);
    const again = await searchJobs(page);
    const same = again.locator('.job-row', { has: page.locator('.jt', { hasText: title }) });
    await expect(same.getByTestId('job-shortlist')).toHaveAttribute('aria-pressed', 'true');
    // Unsave: the pressed state and the Saved entry go.
    await same.getByTestId('job-shortlist').click();
    await expect(same.getByTestId('job-shortlist')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('jobs-shortlist')).not.toContainText(title);
  });

  test('feedback: Dismiss and Undo by keyboard only; Show dismissed reveals and restores it', async ({ page }) => {
    const results = await searchJobs(page);
    const titles = await results.locator('.job-row .jt').allInnerTexts();
    const title = await freshRow(results).locator('.jt').innerText();
    const index = titles.indexOf(title);
    const rowOf = (t) => results.locator('.job-row', { has: page.locator('.jt', { hasText: t }) });
    const row = rowOf(title);
    // Keyboard only from the Save button: Tab to Dismiss, Enter.
    await row.getByTestId('job-shortlist').focus();
    await page.keyboard.press('Tab');
    await expect(row.getByTestId('job-dismiss')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(rowOf(title)).toHaveCount(0);
    // An announced toast whose Undo has focus.
    const toastEl = page.getByTestId('feedback-toast');
    await expect(toastEl).toBeVisible();
    await expect(toastEl).toHaveAttribute('role', 'status');
    await expect(toastEl).toContainText('Dismissed');
    await expect(page.getByTestId('feedback-undo')).toBeFocused();
    await page.keyboard.press('Enter');
    // Back in its place, focus on its Dismiss button.
    await expect(rowOf(title)).toHaveCount(1);
    expect((await results.locator('.job-row .jt').allInnerTexts()).indexOf(title)).toBe(index);
    await expect(rowOf(title).getByTestId('job-dismiss')).toBeFocused();
    await expect(rowOf(title).getByTestId('job-dismiss')).toHaveAttribute('aria-pressed', 'false');

    // Dismiss again: the toast stays reachable for at least 8 s.
    await page.keyboard.press('Enter');
    await expect(rowOf(title)).toHaveCount(0);
    await page.waitForTimeout(8500);
    await expect(page.getByTestId('feedback-undo')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(toastEl).toBeHidden();

    // A new search keeps it hidden; Show dismissed reveals it, pressed, and restores it.
    await searchJobs(page);
    await expect(rowOf(title)).toHaveCount(0);
    const toggle = page.getByTestId('jobs-show-dismissed');
    await expect(toggle).toContainText('1');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const box = page.getByTestId('jobs-dismissed');
    await expect(box).toContainText(title);
    const restore = box.locator('.job-row', { has: page.locator('.jt', { hasText: title }) }).getByTestId('job-dismiss');
    await expect(restore).toHaveAttribute('aria-pressed', 'true');
    await restore.focus();
    await page.keyboard.press('Enter');
    await expect(rowOf(title)).toHaveCount(1);
    await expect(box).not.toContainText(title);
    await expect(page.getByTestId('jobs-show-dismissed')).toHaveCount(0);
  });

  test('feedback: a failed request keeps the previous state with an inline error and Retry', async ({ page }) => {
    const results = await searchJobs(page);
    const title = await freshRow(results).locator('.jt').innerText();
    const rowOf = (t) => results.locator('.job-row', { has: page.locator('.jt', { hasText: t }) });
    await page.route('**/api/feedback', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'the database is busy' }) }));
    // Save fails: not pressed, an inline alert in the row with Retry.
    await rowOf(title).getByTestId('job-shortlist').click();
    const err = rowOf(title).getByTestId('job-feedback-error');
    await expect(err).toBeVisible();
    await expect(err).toHaveAttribute('role', 'alert');
    await expect(err).toContainText('the database is busy');
    await expect(rowOf(title).getByTestId('job-shortlist')).toHaveAttribute('aria-pressed', 'false');
    // Dismiss fails: the row comes back with the error.
    await rowOf(title).getByTestId('job-dismiss').click();
    await expect(rowOf(title)).toHaveCount(1);
    await expect(rowOf(title).getByTestId('job-feedback-error')).toContainText('the database is busy');
    await expect(rowOf(title).getByTestId('job-dismiss')).toHaveAttribute('aria-pressed', 'false');
    await page.unroute('**/api/feedback');
    // Retry repeats the failed action (the dismiss) and succeeds.
    await rowOf(title).getByTestId('job-feedback-retry').click();
    await expect(rowOf(title)).toHaveCount(0);
    await page.getByTestId('feedback-undo').click();
    await expect(rowOf(title)).toHaveCount(1);
    await expect(rowOf(title).getByTestId('job-feedback-error')).toHaveCount(0);
  });

  test('feedback: Dismiss on a saved result replaces the Save, and Undo brings both back', async ({ page }) => {
    const results = await searchJobs(page);
    const title = await freshRow(results).locator('.jt').innerText();
    const rowOf = (t) => results.locator('.job-row', { has: page.locator('.jt', { hasText: t }) });
    const saved = page.getByTestId('jobs-shortlist');
    await rowOf(title).getByTestId('job-shortlist').click();
    await expect(rowOf(title).getByTestId('job-shortlist')).toHaveAttribute('aria-pressed', 'true');
    await expect(saved).toContainText(title);
    // Dismiss: one choice stands, so it leaves Saved and is not shown as saved any more.
    await rowOf(title).getByTestId('job-dismiss').click();
    await expect(rowOf(title)).toHaveCount(0);
    await expect(saved).not.toContainText(title);
    // Undo puts it back as it was: in the results and saved.
    await page.getByTestId('feedback-undo').click();
    await expect(rowOf(title)).toHaveCount(1);
    await expect(rowOf(title).getByTestId('job-shortlist')).toHaveAttribute('aria-pressed', 'true');
    await expect(rowOf(title).getByTestId('job-dismiss')).toHaveAttribute('aria-pressed', 'false');
    await expect(saved).toContainText(title);
    // Dismiss again and let it stand; Show dismissed shows it unsaved; Save there brings it back.
    await rowOf(title).getByTestId('job-dismiss').click();
    await expect(rowOf(title)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.getByTestId('jobs-show-dismissed').click();
    const box = page.getByTestId('jobs-dismissed');
    const drow = box.locator('.job-row', { has: page.locator('.jt', { hasText: title }) });
    await expect(drow.getByTestId('job-shortlist')).toHaveAttribute('aria-pressed', 'false');
    await expect(drow.getByTestId('job-dismiss')).toHaveAttribute('aria-pressed', 'true');
    await drow.getByTestId('job-shortlist').click();
    await expect(rowOf(title)).toHaveCount(1);
    await expect(rowOf(title).getByTestId('job-shortlist')).toHaveAttribute('aria-pressed', 'true');
    await expect(rowOf(title).getByTestId('job-dismiss')).toHaveAttribute('aria-pressed', 'false');
    await expect(saved).toContainText(title);
    // Leave it unsaved for later journeys.
    await rowOf(title).getByTestId('job-shortlist').click();
    await expect(saved).not.toContainText(title);
  });

  test('feedback: a listing saved before feedback events leaves Saved on Dismiss and Undo brings it back', async ({ page, request }) => {
    const results = await searchJobs(page);
    const title = await freshRow(results).locator('.jt').innerText();
    const rowOf = (t) => results.locator('.job-row', { has: page.locator('.jt', { hasText: t }) });
    const saved = page.getByTestId('jobs-shortlist');
    // Saved the pre-T1 way (no Save event), after these results were shown.
    const api = await (await request.post('/api/jobs/search', { data: { q: 'react' } })).json();
    const listing = api.results.find((l) => l.title === title);
    expect((await request.post('/api/jobs/shortlist', { data: { listing } })).ok()).toBeTruthy();
    // Leaving Jobs and coming back reloads Saved; the results stay.
    await page.getByTestId('nav-resumes').click();
    await page.getByTestId('nav-jobs').click();
    await expect(saved).toContainText(title);
    // Dismiss: it leaves Saved straight away, as the server did.
    await rowOf(title).getByTestId('job-dismiss').click();
    await expect(rowOf(title)).toHaveCount(0);
    await expect(saved).not.toContainText(title);
    // Undo brings it back to the results and to Saved, shown as saved.
    await page.getByTestId('feedback-undo').click();
    await expect(rowOf(title)).toHaveCount(1);
    await expect(saved).toContainText(title);
    await expect(rowOf(title).getByTestId('job-shortlist')).toHaveAttribute('aria-pressed', 'true');
    // Leave it unsaved for later journeys.
    await rowOf(title).getByTestId('job-shortlist').click();
    await expect(saved).not.toContainText(title);
  });

  test('feedback: a search shows a listing saved before feedback events as saved', async ({ page, request }) => {
    const api = await (await request.post('/api/jobs/search', { data: { q: 'react' } })).json();
    const before = await (await request.get('/api/jobs/shortlist')).json();
    const kept = new Set(before.items.map((l) => l.id));
    const listing = api.results.find((l) => !kept.has(l.id) && !(api.feedback[l.id] || {}).dismiss);
    expect((await request.post('/api/jobs/shortlist', { data: { listing } })).ok()).toBeTruthy();
    const results = await searchJobs(page);
    const row = results.locator('.job-row', { has: page.locator('.jt', { hasText: listing.title }) });
    await expect(row.getByTestId('job-shortlist')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('jobs-shortlist')).toContainText(listing.title);
    // Unsave from the row: it leaves Saved.
    await row.getByTestId('job-shortlist').click();
    await expect(row.getByTestId('job-shortlist')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('jobs-shortlist')).not.toContainText(listing.title);
  });

  test('feedback: a failed Undo shows its error and Retry with focus on Retry', async ({ page }) => {
    const results = await searchJobs(page);
    const title = await freshRow(results).locator('.jt').innerText();
    const rowOf = (t) => results.locator('.job-row', { has: page.locator('.jt', { hasText: t }) });
    await page.route('**/api/feedback/*', (route) => (route.request().method() === 'DELETE'
      ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'the database is busy' }) })
      : route.continue()));
    await rowOf(title).getByTestId('job-dismiss').click();
    await expect(rowOf(title)).toHaveCount(0);
    await page.getByTestId('feedback-undo').press('Enter');
    // Still dismissed, but the row, its error and Retry are visible and Retry has focus.
    const box = page.getByTestId('jobs-dismissed');
    await expect(box).toBeVisible();
    const drow = box.locator('.job-row', { has: page.locator('.jt', { hasText: title }) });
    await expect(drow.getByTestId('job-feedback-error')).toBeVisible();
    await expect(drow.getByTestId('job-feedback-error')).toContainText('Restore failed');
    await expect(drow.getByTestId('job-feedback-error')).toContainText('the database is busy');
    await expect(drow.getByTestId('job-feedback-retry')).toBeFocused();
    await expect(page.getByTestId('jobs-show-dismissed')).toHaveAttribute('aria-expanded', 'true');
    // Retry by keyboard once the server is back restores it.
    await page.unroute('**/api/feedback/*');
    await page.keyboard.press('Enter');
    await expect(rowOf(title)).toHaveCount(1);
    await expect(rowOf(title).getByTestId('job-feedback-error')).toHaveCount(0);
    await expect(rowOf(title).getByTestId('job-dismiss')).toBeFocused();
  });

  // ---------------------------------------------------------------- Phase 3 T2: learning
  const learningStatus = (over = {}) => ({
    total: 42, labelled: 42, positives: 20, negatives: 22, needed: 0, min_events: 30, rejects: 0, without_features: 0,
    use_learned: true, in_use: 'hand', decision: null, min_gain: 0.03, retraining: false, ...over,
  });
  // A fresh time on every call: the spec file loads minutes before this journey runs.
  const usedDecision = () => ({
    id: 7, trained_ms: Date.now(), used: true, refusal: null, reason: 'Learned ranking in use: AUC 0.81 vs 0.74 for your weights.',
    auc_learned: 0.81, auc_hand: 0.74, auc_delta: 0.07, n_events: 42, n_train: 29, n_held: 13, positives: 20, negatives: 22,
    model: { weights: [0.4, 0.2, 0.1, 0.3, 1.2, 0.8, 0.0, -0.5], bias: -0.6 }, iterations: 900,
  });

  test('learning: Preferences shows the events towards 30 and "Your weights"; Jobs labels its results', async ({ page, request }) => {
    expect((await request.put('/api/preferences', { data: DEFAULT_PREFS })).ok()).toBeTruthy();
    const st = await (await request.get('/api/learning/status')).json();
    expect(st.labelled).toBeLessThan(30);
    await page.goto(hud('/#settings-preferences'));
    const panel = page.getByTestId('learning-panel');
    await expect(panel.getByRole('heading', { name: 'Learning from your feedback' })).toBeVisible();
    await expect(page.getByTestId('learning-signals')).toHaveText(`Learned from ${st.labelled} event${st.labelled === 1 ? '' : 's'}`);
    await expect(page.getByTestId('learning-count')).toHaveText(`${st.labelled} of 30 events`);
    const bar = page.getByTestId('learning-progress');
    await expect(bar).toHaveAttribute('role', 'progressbar');
    await expect(bar).toHaveAccessibleName('Labelled events towards a learned model');
    await expect(bar).toHaveAttribute('aria-valuenow', String(st.labelled));
    await expect(bar).toHaveAttribute('aria-valuemax', '30');
    await expect(bar).toHaveAttribute('aria-valuetext', `${st.labelled} of 30 events`);
    await expect(page.getByTestId('learning-state')).toHaveText('Not enough events yet');
    await expect(page.getByTestId('learning-decision')).toContainText('Not retrained yet');
    // An sl-switch (polish G6): the role=switch input is inside it.
    const sw = page.getByTestId('learning-use').getByRole('switch');
    await expect(sw).toBeChecked();
    await expect(page.getByTestId('learning-retrain')).toHaveText(/Retrain now/);

    await page.goto(hud('/#jobs'));
    await page.getByTestId('jobs-query').fill('react');
    await page.getByTestId('jobs-search').click();
    await expect(page.getByTestId('jobs-results').locator('.job-row').first()).toBeVisible();
    await expect(page.getByTestId('jobs-ranking')).toHaveText('Your weights');
  });

  test('learning: Retrain now shows progress with elapsed time, then "Learned ranking in use" with both AUCs, announced', async ({ page }) => {
    let retrained = false;
    await page.route('**/api/learning/status', (route) => route.fulfill({ json: learningStatus(retrained ? { in_use: 'learned', decision: usedDecision() } : {}) }));
    await page.route('**/api/learning/retrain', async (route) => {
      await new Promise((r) => setTimeout(r, 2200));
      retrained = true;
      await route.fulfill({ json: learningStatus({ in_use: 'learned', decision: usedDecision() }) });
    });
    await page.goto(hud('/#settings-preferences'));
    await expect(page.getByTestId('learning-signals')).toHaveText('Learned from 42 events');
    // Past the floor it reads as a count, not "42 of 30".
    await expect(page.getByTestId('learning-count')).toHaveText('42 events (30 needed)');
    await expect(page.getByTestId('learning-progress')).toHaveAttribute('aria-valuetext', '42 events (30 needed)');
    await expect(page.getByTestId('learning-state')).toHaveText('Using your weights');
    const btn = page.getByTestId('learning-retrain');
    // Keyboard: Enter starts it.
    await btn.focus();
    await page.keyboard.press('Enter');
    await expect(btn).toHaveAttribute('aria-busy', 'true');
    await expect(btn).toBeDisabled();
    await expect(btn).toContainText(/Retraining… \d+s/);
    await expect(page.getByTestId('learning-cancel')).toBeVisible();
    await expect(page.getByTestId('learning-state')).toHaveText('Using your learned taste', { timeout: 15_000 });
    await expect(btn).not.toHaveAttribute('aria-busy', 'true');
    await expect(page.getByTestId('learning-cancel')).toBeHidden();
    const decision = page.getByTestId('learning-decision');
    await expect(decision).toContainText('Learned ranking in use: AUC 0.81 vs 0.74 for your weights.');
    await expect(decision).toContainText('Last retrain just now');
    await expect(page.getByTestId('learning-live')).toContainText('Learned ranking in use');
    await page.unroute('**/api/learning/status');
    await page.unroute('**/api/learning/retrain');
  });

  test('learning: Jobs says "Learned ranking" and Why this ranks names the learned weights', async ({ page }) => {
    await page.route('**/api/jobs/search', async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      body.ranking = 'learned';
      for (const l of body.results) if (l.explanation) l.explanation.ranking = 'learned';
      await route.fulfill({ response: res, json: body });
    });
    await page.goto(hud('/#jobs'));
    await page.getByTestId('jobs-query').fill('react');
    await page.getByTestId('jobs-search').click();
    await expect(page.getByTestId('jobs-results').locator('.job-row').first()).toBeVisible();
    const label = page.getByTestId('jobs-ranking');
    await expect(label).toHaveText('Learned ranking');
    await expect(label).toHaveAttribute('title', /learned from your feedback/);
    const top = page.getByTestId('jobs-results').locator('.job-row').first();
    await top.getByTestId('job-why-toggle').click();
    await expect(top.getByTestId('job-why')).toContainText('Learned from your feedback');
    await expect(top.getByTestId('why-features')).toHaveAttribute('aria-label', /learned weight/);
    await page.unroute('**/api/jobs/search');
  });

  test('learning: switching "Use learned ranking" off by keyboard returns to "Your weights" and survives a reload', async ({ page }) => {
    await page.goto(hud('/#settings-preferences'));
    const sw = page.getByTestId('learning-use').getByRole('switch');
    await expect(sw).toBeChecked();
    await sw.focus();
    await page.keyboard.press('Space');
    await expect(sw).not.toBeChecked();
    await expect(page.getByTestId('learning-live')).toContainText('Your weights will rank your next searches');
    await expect(page.getByTestId('learning-state')).not.toHaveText('Using your learned taste');
    await page.reload();
    await expect(page.getByTestId('learning-use').getByRole('switch')).not.toBeChecked();
    await page.goto(hud('/#jobs'));
    await page.getByTestId('jobs-query').fill('react');
    await page.getByTestId('jobs-search').click();
    await expect(page.getByTestId('jobs-ranking')).toHaveText('Your weights');
    // A failed save puts the switch back with an inline error and Retry.
    await page.goto(hud('/#settings-preferences'));
    await page.route('**/api/learning/settings', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'the database is busy' }) }));
    // A mouse user clicks the switch's label.
    await page.getByTestId('learning-use').locator('[part~="label"]').click();
    const err = page.getByTestId('learning-error');
    await expect(err).toBeVisible();
    await expect(err).toHaveAttribute('role', 'alert');
    await expect(err).toContainText('the database is busy');
    await expect(page.getByTestId('learning-use').getByRole('switch')).not.toBeChecked();
    await page.unroute('**/api/learning/settings');
    await page.getByTestId('learning-error-retry').click();
    await expect(page.getByTestId('learning-use').getByRole('switch')).toBeChecked();
    await expect(err).toBeHidden();
  });

  test('learning: a failed retrain shows an inline error with Retry, and Cancel returns to idle', async ({ page }) => {
    await page.route('**/api/learning/retrain', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'retraining failed: the database is locked' }) }));
    await page.goto(hud('/#settings-preferences'));
    await page.getByTestId('learning-retrain').click();
    const err = page.getByTestId('learning-error');
    await expect(err).toBeVisible();
    await expect(err).toHaveAttribute('role', 'alert');
    await expect(err).toContainText('the database is locked');
    await expect(page.getByTestId('learning-error-retry')).toBeFocused();
    await page.unroute('**/api/learning/retrain');
    // Retry runs the real retrain: too few events, so the hand weights stay with the reason.
    await page.getByTestId('learning-error-retry').click();
    await expect(err).toBeHidden();
    await expect(page.getByTestId('learning-decision')).toContainText(/Your weights kept: \d+ of 30 labelled events; \d+ more events? needed/);
    await expect(page.getByTestId('learning-decision')).toContainText('Last retrain just now');

    await page.route('**/api/learning/retrain', async (route) => { await new Promise((r) => setTimeout(r, 8000)); await route.fulfill({ json: learningStatus() }).catch(() => {}); });
    await page.getByTestId('learning-retrain').click();
    await expect(page.getByTestId('learning-cancel')).toBeVisible();
    await page.getByTestId('learning-cancel').press('Enter');
    await expect(page.getByTestId('learning-retrain')).not.toHaveAttribute('aria-busy', 'true');
    await expect(page.getByTestId('learning-note')).toContainText('Retrain cancelled');
    await expect(page.getByTestId('learning-retrain')).toBeFocused();
    await page.unroute('**/api/learning/retrain');
  });

  // ---------------------------------------------------------------- Phase 3 T3: saved searches and notifications
  // The fixture watchlist: lever:orbitworks has two Svelte roles; lever:offline-co has no board, so it fails.
  const WATCH = 'lever:orbitworks\nlever:offline-co';
  const bellLabel = async (page) => (await page.getByTestId('notif-bell').getAttribute('aria-label'));
  const unreadOf = async (request) => (await (await request.get('/api/notifications')).json()).unread;
  const savedRow = (page, q) => page.getByTestId('saved-row').filter({ has: page.locator('.saved-q', { hasText: q }) });

  test('saved searches: the bell starts empty and explains how to save a search', async ({ page, request }) => {
    expect((await request.put('/api/preferences', { data: DEFAULT_PREFS })).ok()).toBeTruthy();
    expect((await request.put('/api/jobs/watchlist', { data: { text: WATCH } })).ok()).toBeTruthy();
    await page.goto(hud('/#jobs'));
    const bell = page.getByTestId('notif-bell');
    await expect(bell).toHaveAttribute('aria-label', 'Notifications, 0 unread');
    await expect(page.getByTestId('notif-count')).toBeHidden();
    await bell.focus();
    await page.keyboard.press('Enter');
    const panel = page.getByTestId('notif-panel');
    await expect(panel).toBeVisible();
    await expect(bell).toHaveAttribute('aria-expanded', 'true');
    await expect(panel).toContainText('No notifications yet');
    await expect(panel).toContainText('Save this search');
    // Round 8 V7: nothing to mark read, so no Mark all read.
    await expect(page.getByTestId('notif-read-all')).toHaveCount(0);
    // Escape closes it and focus returns to the bell.
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(bell).toBeFocused();
    await expect(bell).toHaveAttribute('aria-expanded', 'false');
  });

  test('saved searches: "Save this search" opens a dialog that traps focus, Escape closes it, and Save shows progress then confirms', async ({ page }) => {
    await page.goto(hud('/#jobs'));
    const trigger = page.getByTestId('jobs-save-search');
    await expect(trigger).toHaveText(/Save this search/);
    // With no query it says what to do instead of opening.
    await page.getByTestId('jobs-query').fill('');
    await trigger.click();
    await expect(page.getByTestId('save-search-dialog')).toBeHidden();
    await expect(page.getByTestId('jobs-query')).toBeFocused();

    await page.getByTestId('jobs-query').fill('svelte');
    await trigger.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByTestId('save-search-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('role', 'dialog');
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    await expect(dialog).toContainText('svelte');
    await expect(page.getByTestId('ss-interval')).toBeFocused();
    // polish G2: the interval is an sl-select; dialog.dlg puts Close first and the primary Save last.
    await expect(page.getByTestId('ss-interval')).toHaveJSProperty('value', '24');
    await expect(page.getByTestId('ss-min')).toHaveValue('60');
    // Focus is trapped: Shift+Tab from the first control lands on the last, Tab wraps back.
    // ui-concise-instructions: the description's "More info" disclosure is a tab stop between Close
    // and the first field (a disclosure, not a tooltip, inside the dialog).
    const more = dialog.locator('hud-info-tip').getByText('More info');
    await page.keyboard.press('Shift+Tab');
    await expect(more).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByTestId('ss-close')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByTestId('ss-save')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('ss-close')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(more).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('ss-interval')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();

    // A failed save keeps the dialog open with an inline error; Retry saves.
    await page.route('**/api/saved-searches', (route) => (route.request().method() === 'POST'
      ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'the database is busy' }) })
      : route.continue()));
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await page.getByTestId('ss-interval').locator('[part~="combobox"]').click();
    await page.getByTestId('ss-interval').locator('sl-option[value="12"]').click();
    await expect(page.getByTestId('ss-interval')).toHaveJSProperty('value', '12');
    await page.getByTestId('ss-min').fill('0');
    await page.getByTestId('ss-save').click();
    const err = page.getByTestId('ss-error');
    await expect(err).toBeVisible();
    await expect(err).toHaveAttribute('role', 'alert');
    await expect(err).toContainText('the database is busy');
    await expect(page.getByTestId('ss-retry')).toBeFocused();
    await page.unroute('**/api/saved-searches');
    await page.route('**/api/saved-searches', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await new Promise((r) => setTimeout(r, 900));
      await route.continue();
    });
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('ss-save')).toHaveAttribute('aria-busy', 'true');
    await expect(page.getByTestId('ss-save')).toBeDisabled();
    await expect(dialog).toBeHidden();
    await expect(page.locator('#toasts')).toContainText('Saved “svelte”');
    await expect(trigger).toBeFocused();
    await page.unroute('**/api/saved-searches');

    // Listed in Settings → Saved searches with its next run.
    await page.goto(hud('/#settings-saved'));
    await expect(page.getByTestId('stab-saved')).toHaveAttribute('aria-selected', 'true');
    const row = savedRow(page, 'svelte');
    await expect(row).toHaveCount(1);
    await expect(row.getByTestId('saved-meta')).toContainText('Every 12 hours');
    await expect(row.getByTestId('saved-meta')).toContainText('new matches scoring 0+');
    // Round 11 (Y9): with automatic runs off (this suite's server), no next-run time is promised.
    await expect(row.getByTestId('saved-next')).toHaveText('Runs only with Run now.');
    await expect(row.getByTestId('saved-last')).toContainText('Not run yet');
    // Saving the same query again says so.
    await page.goto(hud('/#jobs'));
    await page.getByTestId('jobs-query').fill('svelte');
    await page.getByTestId('jobs-save-search').click();
    await page.getByTestId('ss-save').click();
    await expect(page.getByTestId('ss-error')).toContainText('already saved');
    await page.keyboard.press('Escape');
  });

  test('saved searches: Run now shows progress, then a notification with the right count that opens that run in Jobs', async ({ page, request }) => {
    const before = await unreadOf(request);
    await page.goto(hud('/#settings-saved'));
    const row = savedRow(page, 'svelte');
    // Slow the answer down a little so the progress is visible.
    await page.route('**/api/saved-searches/*/run', async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
    const run = row.getByTestId('saved-run');
    await run.focus();
    await page.keyboard.press('Enter');
    await expect(run).toHaveAttribute('aria-busy', 'true');
    await expect(run).toContainText(/Running… \d+s/);
    await expect(row.getByTestId('saved-run-cancel')).toBeVisible();
    await expect(row.getByTestId('saved-last')).toContainText('2 new matches', { timeout: 15_000 });
    await expect(run).not.toHaveAttribute('aria-busy', 'true');
    await expect(row.getByTestId('saved-run-cancel')).toBeHidden();
    await page.unroute('**/api/saved-searches/*/run');
    // The bell counts it and announces it politely, without taking focus.
    const bell = page.getByTestId('notif-bell');
    await expect(bell).toHaveAttribute('aria-label', `Notifications, ${before + 1} unread`);
    await expect(page.getByTestId('notif-count')).toHaveText(String(before + 1));
    await expect(page.getByTestId('notif-live')).toContainText('2 new matches for “svelte”');
    await expect(bell).not.toBeFocused();

    // Open it by keyboard: Jobs shows that run's two results, marked new; the count goes down.
    await bell.focus();
    await page.keyboard.press('Enter');
    const item = page.getByTestId('notif-item').first();
    await expect(item).toContainText('2 new matches for “svelte”');
    await expect(item).toContainText('orbitworks');
    await expect(item).toHaveAttribute('aria-describedby', /.+/);
    await expect(item).toBeFocused();
    await page.keyboard.press('Enter');
    // p4 T3 (from the T2a stand-in in port-a.spec.js): the notification opens that run's route.
    await expect(page).toHaveURL(/#\/jobs\/run\/[^/]+$/);
    await expect(page.getByTestId('view-jobs')).toBeVisible();
    await expect(page.getByTestId('notif-panel')).toBeHidden();
    const results = page.getByTestId('jobs-results');
    await expect(results.locator('.job-row')).toHaveCount(2);
    await expect(results.getByTestId('job-new')).toHaveCount(2);
    await expect(results).toContainText('Svelte');
    await expect(page.getByTestId('jobs-status')).toContainText('svelte');
    await expect(page.getByTestId('jobs-query')).toHaveValue('svelte');
    await expect(bell).toHaveAttribute('aria-label', `Notifications, ${before} unread`);

    // A second run with the same listings creates no notification.
    await page.goto(hud('/#settings-saved'));
    await savedRow(page, 'svelte').getByTestId('saved-run').click();
    await expect(savedRow(page, 'svelte').getByTestId('saved-last')).toContainText('no new matches');
    expect(await unreadOf(request)).toBe(before);
    await expect(bell).toHaveAttribute('aria-label', `Notifications, ${before} unread`);
  });

  test('saved searches: a failing source shows its backoff while the results from the others still appear', async ({ page }) => {
    await page.goto(hud('/#settings-saved'));
    const row = savedRow(page, 'svelte');
    const backoff = row.getByTestId('saved-backoff');
    await expect(backoff).toBeVisible();
    await expect(backoff).toContainText('lever:offline-co');
    await expect(backoff).toContainText(/tried again/);
    await expect(backoff).toContainText(/failed 2 times/);
    // The others still answered: the last run found the two listings.
    await expect(row.getByTestId('saved-last')).toContainText('2 listings');
  });

  test('saved searches: Cancel on Run now returns to idle with a note', async ({ page }) => {
    await page.route('**/api/saved-searches/*/run', async (route) => { await new Promise((r) => setTimeout(r, 8000)); await route.fulfill({ json: {} }).catch(() => {}); });
    await page.goto(hud('/#settings-saved'));
    const row = savedRow(page, 'svelte');
    await row.getByTestId('saved-run').click();
    const cancel = row.getByTestId('saved-run-cancel');
    await expect(cancel).toBeVisible();
    await cancel.focus();
    await page.keyboard.press('Enter');
    await expect(row.getByTestId('saved-run')).not.toHaveAttribute('aria-busy', 'true');
    await expect(row.getByTestId('saved-note')).toContainText('Run cancelled');
    await expect(row.getByTestId('saved-run')).toBeFocused();
    await page.unroute('**/api/saved-searches/*/run');
  });

  test('saved searches: edit, pause and delete (with confirm) by keyboard; Mark all read clears the badge', async ({ page, request }) => {
    // One more unread notification to clear: a listing no earlier journey stored (remotive's copywriter;
    // the rerank journey's "engineer" search excludes it, see there).
    const made = await (await request.post('/api/saved-searches', { data: { q: 'copywriter', min_score: 0 } })).json();
    await page.goto(hud('/#settings-saved'));
    const row = savedRow(page, 'copywriter');
    await row.getByTestId('saved-run').click();
    await expect(row.getByTestId('saved-last')).toContainText('1 new match');

    // Edit by keyboard.
    await row.getByTestId('saved-edit').focus();
    await page.keyboard.press('Enter');
    const interval = row.getByTestId('saved-edit-interval');
    await expect(interval).toBeFocused();
    // Polish G7: the interval is an sl-select.
    await interval.click();
    await interval.locator('sl-option[value="6"]').click();
    await row.getByTestId('saved-edit-min').fill('75');
    await row.getByTestId('saved-edit-save').focus();
    await page.keyboard.press('Enter');
    await expect(row.getByTestId('saved-meta')).toContainText('Every 6 hours');
    await expect(row.getByTestId('saved-meta')).toContainText('75+');
    await expect(row.getByTestId('saved-edit')).toBeFocused();
    // An out-of-range score is caught before it is sent (polish G7, p6-9).
    await row.getByTestId('saved-edit').click();
    await row.getByTestId('saved-edit-min').fill('101');
    await row.getByTestId('saved-edit-save').click();
    await expect(row.getByTestId('saved-edit-min-error')).toContainText('0 to 100');
    await expect(row.getByTestId('saved-edit-min')).toBeFocused();
    await row.getByTestId('saved-edit-cancel').click();

    // Pause it with the switch; it survives a reload.
    const sw = row.getByTestId('saved-enabled').getByRole('switch');
    await expect(sw).toHaveAttribute('role', 'switch');
    await expect(sw).toBeChecked();
    await sw.focus();
    await page.keyboard.press('Space');
    await expect(sw).not.toBeChecked();
    await expect(row.getByTestId('saved-next')).toContainText('Paused');
    await page.reload();
    await expect(savedRow(page, 'copywriter').getByTestId('saved-enabled').getByRole('switch')).not.toBeChecked();

    // Delete is the two-step hud-confirm-delete (polish G7, p6-10); Escape backs out.
    const r2 = savedRow(page, 'copywriter');
    await r2.getByTestId('saved-delete').focus();
    await page.keyboard.press('Enter');
    await expect(r2.getByTestId('saved-delete-confirm')).toBeFocused();
    await expect(r2).toContainText('Its past notifications stay');
    await page.keyboard.press('Escape');
    await expect(r2.getByTestId('saved-delete')).toBeFocused();
    await r2.getByTestId('saved-delete').press('Enter');
    await r2.getByTestId('saved-delete-confirm').press('Enter');
    await expect(savedRow(page, 'copywriter')).toHaveCount(0);
    await expect(page.getByTestId('saved-live')).toContainText('Deleted');
    expect((await request.get('/api/saved-searches')).ok()).toBeTruthy();
    expect((await (await request.get('/api/saved-searches')).json()).items.some((i) => i.id === made.id)).toBe(false);

    // Mark all read by keyboard: the badge goes.
    expect(await unreadOf(request)).toBeGreaterThan(0);
    const bell = page.getByTestId('notif-bell');
    await bell.focus();
    await page.keyboard.press('Enter');
    await page.getByTestId('notif-read-all').press('Enter');
    await expect(page.getByTestId('notif-count')).toBeHidden();
    await expect(bell).toHaveAttribute('aria-label', 'Notifications, 0 unread');
    expect(await unreadOf(request)).toBe(0);
    await expect(page.getByTestId('notif-item').first()).not.toHaveClass(/unread/);
  });

  test('saved searches: the empty state explains how to save a search', async ({ page, request }) => {
    const items = (await (await request.get('/api/saved-searches')).json()).items;
    for (const i of items) expect((await request.delete(`/api/saved-searches/${i.id}`)).status()).toBe(204);
    await page.goto(hud('/#settings-saved'));
    const list = page.getByTestId('saved-list');
    await expect(list).toContainText('No saved searches yet');
    await expect(list).toContainText('Save this search');
    await list.getByRole('link', { name: 'Go to Jobs' }).click();
    await expect(page.getByTestId('view-jobs')).toBeVisible();
  });

  // Phase 3 T4: the job portals catalogue. The fixture server stands in for every feed portal
  // (remoteok.json, weworkremotely.rss, himalayas.json, python-jobs.rss); search links are never
  // followed to the real site (the popup is answered by a stub).
  test('job portals: filter the catalogue, switch a portal by keyboard, failed switch retries, survives a reload', async ({ page, request }) => {
    // The fixture profile names Python, so Python.org is on by default (and earlier searches may have
    // fetched it): start from it switched off.
    expect((await request.put('/api/portals/python-jobs', { data: { enabled: false } })).ok()).toBeTruthy();
    await page.goto(hud('/#settings-sources'));
    const panel = page.getByTestId('portals-panel');
    await expect(panel).toBeVisible();
    await expect(page.getByTestId('portals-count')).toContainText(/\d+ of \d+ on/);
    // Grouped by category, with a heading per group.
    await expect(panel.getByRole('heading', { name: /Remote/ }).first()).toBeVisible();
    const row = (id) => page.locator(`[data-testid="portal-row"][data-portal-id="${id}"]`);
    // Search narrows the list.
    await page.getByTestId('portals-search').fill('python');
    await expect(row('python-jobs')).toBeVisible();
    await expect(row('linkedin')).toBeHidden();
    await expect(row('python-jobs').getByTestId('portal-access')).toContainText('Feed');
    await expect(row('python-jobs').getByTestId('portal-status')).toContainText(/Not fetched yet|Last fetch/);
    // The site link opens in a new tab without an opener.
    const site = row('python-jobs').getByRole('link', { name: /python\.org/i });
    await expect(site).toHaveAttribute('target', '_blank');
    await expect(site).toHaveAttribute('rel', /noopener/);
    // Switch on by keyboard: announced, and the count goes up.
    const before = Number((await page.getByTestId('portals-count').innerText()).match(/(\d+) of/)[1]);
    const sw = row('python-jobs').getByRole('switch', { name: /Python\.org Job Board/ });
    await expect(sw).not.toBeChecked();
    await sw.focus();
    await page.keyboard.press('Space');
    await expect(sw).toBeChecked();
    await expect(page.getByTestId('portals-live')).toContainText('Python.org Job Board is on');
    await expect(page.getByTestId('portals-count')).toContainText(`${before + 1} of`);
    // Category and on/off filters.
    await page.getByTestId('portals-search').fill('');
    await page.getByTestId('portals-category').click();
    await page.getByTestId('portals-category').locator('sl-option[value="security"]').click();
    await expect(row('isecjobs')).toBeVisible();
    await expect(row('python-jobs')).toBeHidden();
    await expect(row('isecjobs').getByTestId('portal-access')).toContainText('Link');
    // A failed switch goes back, says why, and Retry saves it.
    await page.route('**/api/portals/isecjobs', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'the store is busy' }) }), { times: 1 });
    const isec = row('isecjobs').getByRole('switch');
    await row('isecjobs').getByTestId('portal-switch').click();
    await expect(row('isecjobs').getByTestId('portal-error')).toContainText('the store is busy');
    await expect(isec).not.toBeChecked();
    await row('isecjobs').getByTestId('portal-retry').click();
    await expect(isec).toBeChecked();
    await expect(row('isecjobs').getByTestId('portal-error')).toHaveCount(0);
    await page.getByTestId('portals-category').click();
    await page.getByTestId('portals-category').locator('sl-option[value="all"]').click();
    await page.getByTestId('portals-show-on').click();
    await expect(row('isecjobs')).toBeVisible();
    await expect(row('indeed')).toBeHidden();
    // Survives a reload.
    await page.reload();
    await page.getByTestId('portals-search').fill('python');
    await expect(row('python-jobs').getByRole('switch')).toBeChecked();
    expect((await request.put('/api/portals/isecjobs', { data: { enabled: false } })).ok()).toBeTruthy();
  });

  test('job portals: a search includes a fixture feed portal, shows its last fetch, and Also search on opens a search link', async ({ page, context, request }) => {
    expect((await request.put('/api/portals/python-jobs', { data: { enabled: true } })).ok()).toBeTruthy();
    await page.goto(hud('/#jobs'));
    await page.getByTestId('jobs-query').fill('django');
    await page.getByTestId('jobs-search').click();
    const hit = page.locator('.job-row', { hasText: 'Django Developer' });
    await expect(hit).toBeVisible();
    await expect(hit).toContainText('via Python.org Job Board');
    // Also search on: the enabled portals that are not fetched, with the query filled in.
    const also = page.getByTestId('jobs-also');
    await expect(also).toBeVisible();
    const li = also.getByRole('link', { name: /LinkedIn Jobs/ });
    await expect(li).toHaveAttribute('href', /keywords=django/);
    await expect(li).toHaveAttribute('target', '_blank');
    await expect(li).toHaveAttribute('rel', /noopener/);
    await expect(also.getByRole('link', { name: /Python\.org/ })).toHaveCount(0);
    await context.route('https://www.linkedin.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>stub</title>' }));
    const [popup] = await Promise.all([context.waitForEvent('page'), li.click()]);
    await expect(popup).toHaveURL(/linkedin\.com\/jobs\/search\/\?keywords=django/);
    await popup.close();
    // Settings shows the feed's last fetch.
    await page.goto(hud('/#settings-sources'));
    await page.getByTestId('portals-search').fill('python');
    await expect(page.locator('[data-testid="portal-row"][data-portal-id="python-jobs"]').getByTestId('portal-status')).toContainText('2 listings');
    expect((await request.put('/api/portals/python-jobs', { data: { enabled: false } })).ok()).toBeTruthy();
  });

  test('job portals: a portal held back by the app\'s own rate limit says when to try again and is not "unavailable"', async ({ page }) => {
    // The fixture server has no limits, so the answer is the real one plus a waiting portal.
    await page.route('**/api/jobs/search', async (route) => {
      const resp = await route.fetch();
      const json = await resp.json();
      json.waiting = [{ source: 'remotive', error: 'remotive: rate limit of 2 requests a minute reached; try again in 40 s' }];
      json.searched = (json.searched || []).filter((s) => s !== 'remotive');
      json.errors = (json.errors || []).filter((e) => e.source !== 'remotive');
      await route.fulfill({ response: resp, json });
    });
    await page.goto(hud('/#jobs'));
    await page.getByTestId('jobs-query').fill('svelte');
    await page.getByTestId('jobs-search').click();
    const status = page.getByTestId('jobs-status');
    await expect(status).toContainText('listing');
    await expect(status).toContainText('Remotive: rate limit reached, try again in 40 s');
    await expect(status).not.toContainText('unavailable: Remotive');
    await page.unroute('**/api/jobs/search');
  });
});
