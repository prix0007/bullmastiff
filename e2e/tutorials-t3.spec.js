// add-feature-tutorials T3: after the merge of T2a, T2b and T2c.
// - The two tutorials T3 added ("From a job to a resume", "Batch builds from a file"), walked by
//   their real actions with the coach-mark probe on every step.
// - Every one of the 40 tutorials run end to end by Show me only (Next on a read step), with the
//   probe on every step and the request log: no risky request leaves the page, no demo item stays.
// - A keyboard-only run of one tutorial per area at 1024 (the card's own Tab order, Enter).
// - The coach mark inside an open modal dialog is usable (the page behind it is inert).
import { test, expect } from '@playwright/test';
import { coach, ensureReady, expectCleanedUp, expectFinishedClear, expectFinishedSaid, probeCoach, progressOf, resetTutorials, riskyLog, walkTutorial } from './tutorials.helpers.js';

const SHOTS = 'test-results/tutorials-t3/';
const shot = (page, name) => page.screenshot({ path: `${SHOTS}${name}.png` });

/** Writes no tutorial may send (on top of the harness's list). */
const EXTRA_RISKY = [/^\/api\/edits$/, /^\/api\/applications/, /^\/api\/documents/, /^\/api\/analyze$/, /^\/api\/saved-searches/, /^\/api\/notifications\//, /^\/api\/preferences$/, /^\/api\/portals\//, /^\/api\/learning\//, /^\/api\/emails/, /^\/api\/contacts/, /^\/api\/letters/, /^\/api\/recommenders/, /^\/api\/inbox/, /^\/api\/replies/, /^\/api\/mail/, /^\/api\/account$/, /^\/api\/jobs\/watchlist$/, /^\/api\/profile\//];

/** The user's real state a tutorial must leave as it was. */
async function realState(request) {
  const get = async (p) => (await request.get(p)).json();
  return {
    apps: (await get('/api/applications')).length,
    saved: (await get('/api/saved-searches')).items.length,
    prefs: (await get('/api/preferences')).preferences,
    notes: (await get('/api/notifications')).unread,
    feedback: (await get('/api/feedback')).events.length,
  };
}

async function start(page, id, width = 1440) {
  await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
  const log = riskyLog(page, EXTRA_RISKY);
  await page.goto(`/#tutorial/${id}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(coach(page)).toBeVisible();
  return log;
}

async function expectClean(page, log) {
  await expectCleanedUp(page);
  await expect(page.locator('[data-app-id^="tutorial-"]')).toHaveCount(0);
  expect(log.report()).toEqual([]);
}

async function anyVisible(loc) {
  for (let i = 0; i < (await loc.count()); i++) if (await loc.nth(i).isVisible()) return true;
  return false;
}

/** The step's primary action: Show me (Next on a read step), inside a modal's own step note if one shows. */
async function primaryAction(page) {
  for (const id of ['coach-inline-show', 'coach-inline-next']) {
    const all = page.getByTestId(id);
    for (let i = 0; i < (await all.count()); i++) if (await all.nth(i).isVisible()) return all.nth(i);
  }
  const next = page.getByTestId('coach-next');
  return (await next.isVisible()) ? next : page.getByTestId('coach-show');
}

test.describe.serial('Tutorials T3: after the merge', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
  });

  test.beforeEach(async ({ request }) => {
    await resetTutorials(request);
  });

  test('From a job to a resume: search, Build resume, select another, Build selected, open Resumes', async ({ page, request }) => {
    const before = await realState(request);
    const log = await start(page, 'jobs-to-resume');
    await walkTutorial(page, request, 'jobs-to-resume', [
      { instruction: 'Search the demo listings', act: async (p) => { await shot(p, 'jobs-to-resume-1'); await p.getByTestId('jobs-search').click(); } },
      { instruction: 'Click Build resume on a job', act: async (p) => { await shot(p, 'jobs-to-resume-2'); await p.locator('#jobs-results [data-testid="job-build"]').first().click(); } },
      { instruction: 'Select another job', act: async (p) => { await shot(p, 'jobs-to-resume-3'); await p.locator('#jobs-results input[type="checkbox"]').nth(1).check(); } },
      { instruction: 'Click Build selected', act: async (p) => { await shot(p, 'jobs-to-resume-4'); await p.getByTestId('jobs-build-selected').click(); } },
      {
        instruction: 'Open Resumes',
        act: async (p) => {
          await shot(p, 'jobs-to-resume-5');
          await p.getByTestId('nav-resumes').click();
        },
      },
    ]);
    await expect(page.getByTestId('view-resumes')).toBeVisible();
    await expectClean(page, log);
    expect(await realState(request)).toEqual(before);
  });

  test('Batch builds from a file: attach a .txt, the counts, Process all, Activity (the demo stays until Done)', async ({ page, request }) => {
    const before = await realState(request);
    const log = await start(page, 'resumes-batch');
    await walkTutorial(page, request, 'resumes-batch', [
      { instruction: 'Click Attach .txt of links', act: async (p) => { await shot(p, 'resumes-batch-1'); await p.getByTestId('batch-toggle').click(); } },
      {
        instruction: 'Choose a .txt file of links',
        act: async (p) => {
          await shot(p, 'resumes-batch-2');
          await p.getByTestId('batch-file').setInputFiles({
            name: 'my-links.txt',
            mimeType: 'text/plain',
            buffer: Buffer.from('https://jobs.demo.example.com/a-demo-role\nhttps://careers.sample.example.com/another-demo-role\nnot a link\n'),
          });
        },
      },
      {
        instruction: 'Click Process all',
        act: async (p) => {
          await expect(p.getByTestId('batch-count')).toContainText('2');
          await shot(p, 'resumes-batch-3');
          await p.getByTestId('batch-process-all').click();
        },
      },
      {
        instruction: 'Close Activity',
        act: async (p) => {
          await shot(p, 'resumes-batch-4');
          await p.getByRole('button', { name: 'Close activity' }).click();
        },
      },
    ]);
    await expectClean(page, log);
    expect(await realState(request)).toEqual(before);
  });

  test('the finished card keeps the demo on screen until Done (T3 engine)', async ({ page, request }) => {
    const log = await start(page, 'resumes-batch');
    for (let i = 0; i < 4; i++) {
      await expect(page.getByTestId('coach-progress')).toHaveText(`Step ${i + 1} of 4`);
      await page.getByTestId('coach-show').click();
    }
    await expect(page.getByTestId('coach-progress')).toHaveText('Finished');
    // The banner and the demo missions are still there behind the finished card.
    await expect(page.getByTestId('tutorial-banner')).toBeVisible();
    await expect(page.locator('[data-app-id^="tutorial-"]').first()).toBeVisible();
    await shot(page, 'finished-demo-kept');
    await page.getByTestId('coach-done').click();
    await expectClean(page, log);
    await expect.poll(async () => (await progressOf(request, 'resumes-batch'))?.status).toBe('done');
  });

  test('every tutorial runs end to end by Show me only, with the probe on every step (1440)', async ({ page, request }) => {
    test.setTimeout(30 * 60_000);
    page.setDefaultTimeout(15_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#jobs');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await page.getByTestId('help-menu').click();
    await page.getByRole('menuitem', { name: 'Tutorials' }).click();
    const all = await page.locator('[data-testid="tut-row"]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-id')));
    await page.keyboard.press('Escape');
    const list = all.filter((id) => id !== 'welcome');
    expect(list).toHaveLength(42); // missions-filter: resumes-filter; assistant-full-coverage: assistant-act; add-resume-build-options: Settings → Resume defaults; add-documents-library D15, improve-job-search D22, ask-claude-improve D17 (2), add-auto-apply D28, add-assistant D15: 40 tutorials (remove-ask-claude-entry-points swaps four for four assistant ones)
    const failures = [];
    for (const id of list) {
      console.log(`[show-me] ${id}`);
      const before = await realState(request);
      const log = riskyLog(page, EXTRA_RISKY);
      await page.goto('/#jobs');
      await page.goto(`/#tutorial/${id}`);
      await expect(coach(page)).toBeVisible();
      let finished = false;
      for (let guard = 0; guard < 14 && !finished; guard++) {
        const progress = (await page.getByTestId('coach-progress').textContent({ timeout: 10_000 }))?.trim() ?? '';
        console.log(`[show-me]   ${progress}`);
        if (progress === 'Finished') {
          finished = true;
          break;
        }
        try {
          await probeCoach(page, { needTarget: false });
        } catch (e) {
          failures.push(`${id} ${progress}: probe ${String(e).split('\n')[0]}`);
        }
        // A modal that shows the step itself (hud-coach-inline) is pressed there; else the card.
        const act = await primaryAction(page);
        try {
          await act.click({ timeout: 10_000 });
        } catch (e) {
          failures.push(`${id} ${progress}: ${String(e).split('\n')[0]}`);
          break;
        }
        await expect(page.getByTestId('coach-progress')).not.toHaveText(progress, { timeout: 30_000 }).catch(() => failures.push(`${id}: stuck at ${progress}`));
        if (failures.some((f) => f.startsWith(`${id}: stuck`))) break;
      }
      if (!finished) {
        const p = (await page.getByTestId('coach-progress').textContent({ timeout: 10_000 }))?.trim();
        if (p === 'Finished') finished = true;
      }
      if (!finished) {
        await shot(page, `all-stuck-${id}`);
        await page.keyboard.press('Escape');
        continue;
      }
      // Round 11 (Y2, Y3): the finished card meets no result, and its message is the last thing said.
      await expectFinishedClear(page).catch((e) => failures.push(`${id}: finished ${String(e).split('\n')[0]}`));
      await expectFinishedSaid(page, 1600).catch((e) => failures.push(`${id}: said ${String(e).split('\n')[0]}`));
      await page.getByTestId('coach-done').click();
      await expect(coach(page)).toHaveCount(0);
      await expect(page.getByTestId('tutorial-banner')).toHaveCount(0);
      if (log.report().length) failures.push(`${id}: risky ${log.report().join(', ')}`);
      const after = await realState(request);
      if (JSON.stringify(after) !== JSON.stringify(before)) failures.push(`${id}: real state changed ${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
      await expect.poll(async () => (await progressOf(request, id))?.status, { message: id }).toBe('done');
    }
    expect(failures).toEqual([]);
  });

  test('keyboard only at 1024: one tutorial per area, by the card\'s Tab order and Enter', async ({ page, request }) => {
    test.setTimeout(20 * 60_000);
    page.setDefaultTimeout(15_000);
    await page.setViewportSize({ width: 1024, height: 768 });
    const perArea = ['palette', 'jobs-search', 'first-resume', 'pipeline-board', 'outreach', 'inbox', 'letters', 'settings-account', 'settings-profile', 'settings-connections', 'settings-sources', 'settings-preferences', 'settings-saved', 'settings-learning', 'settings-privacy'];
    const failures = [];
    for (const id of perArea) {
      console.log(`[keyboard] ${id}`);
      const log = riskyLog(page, EXTRA_RISKY);
      await page.goto('/#jobs');
      // Activity may still be open from an earlier build tutorial: the card offers Close Activity
      // when the dock covers a step's control (checked below by keyboard too).
      await page.goto(`/#tutorial/${id}`);
      await expect(coach(page)).toBeVisible();
      for (let guard = 0; guard < 14; guard++) {
        const progress = (await page.getByTestId('coach-progress').textContent({ timeout: 10_000 }))?.trim() ?? '';
        if (progress === 'Finished') break;
        // In a modal that shows the step itself, Tab through the modal to its Show me (or Next).
        if (await anyVisible(page.getByTestId('coach-inline'))) {
          let on = '';
          for (let t = 0; t < 30 && on !== 'coach-inline-show' && on !== 'coach-inline-next'; t++) {
            await page.keyboard.press('Tab');
            on = await page.evaluate(() => {
              let a = document.activeElement;
              while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
              return a?.getAttribute('data-testid') ?? '';
            });
          }
          if (on !== 'coach-inline-show' && on !== 'coach-inline-next') {
            failures.push(`${id} ${progress}: Tab never reached the modal's Show me`);
            break;
          }
          await page.keyboard.press('Enter');
          const moved = await expect(page.getByTestId('coach-progress')).not.toHaveText(progress, { timeout: 30_000 }).then(() => true, () => false);
          if (!moved) {
            failures.push(`${id}: stuck at ${progress} (modal)`);
            break;
          }
          continue;
        }
        // Into the card (Alt+T from anywhere), onto its heading, then Tab to the primary action.
        const inCard = await page.evaluate(() => {
          let a = document.activeElement;
          while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
          return !!a && a.getAttribute('data-testid') === 'coach-title';
        });
        // Alt+T again if the card was still re-rendering for the new step when it was pressed (seen
        // once on settings-privacy step 4 in a loaded 6-shard run; it passes alone).
        if (!inCard) {
          await expect(async () => {
            // Alt+T toggles (card <-> control): press only while the card's heading is not focused.
            const on = await page.evaluate(() => {
              let a = document.activeElement;
              while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
              return a?.getAttribute('data-testid') === 'coach-title';
            });
            if (!on) await page.keyboard.press('Alt+KeyT');
            await expect(page.getByTestId('coach-title')).toBeFocused({ timeout: 2_000 });
          }).toPass({ timeout: 30_000 });
        }
        await expect(page.getByTestId('coach-title')).toBeFocused();
        await page.keyboard.press('Tab');
        const focused = await page.evaluate(() => {
          let a = document.activeElement;
          while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
          return a?.getAttribute('data-testid');
        });
        console.log(`[keyboard]   ${progress} -> ${focused}`);
        if (focused === 'coach-uncover') {
          // The Activity dock covers this step's control: Close Activity, from the card.
          await page.keyboard.press('Enter');
          await expect(page.getByTestId('coach-covered')).toHaveCount(0);
          continue;
        }
        if (focused !== 'coach-show' && focused !== 'coach-next') {
          failures.push(`${id} ${progress}: Tab from the heading reached ${focused}`);
          break;
        }
        await page.keyboard.press('Enter');
        const ok = await expect(page.getByTestId('coach-progress')).not.toHaveText(progress, { timeout: 30_000 }).then(() => true, () => false);
        if (!ok) {
          failures.push(`${id}: stuck at ${progress}`);
          break;
        }
      }
      if ((await page.getByTestId('coach-progress').textContent({ timeout: 10_000 }))?.trim() === 'Finished') {
        await expect(page.getByTestId('coach-title')).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(page.getByTestId('coach-done')).toBeFocused();
        await page.keyboard.press('Enter');
        const closed = await expect(coach(page)).toHaveCount(0, { timeout: 10_000 }).then(() => true, () => false);
        if (!closed) {
          failures.push(`${id}: Done by keyboard did not close the finished card`);
          await shot(page, `kbd-done-${id}`);
          await page.getByTestId('coach-done').click();
        }
      } else {
        await shot(page, `kbd-stuck-${id}`);
        await page.keyboard.press('Escape');
      }
      if (log.report().length) failures.push(`${id}: risky ${log.report().join(', ')}`);
    }
    expect(failures).toEqual([]);
  });
});

