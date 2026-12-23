// add-feature-tutorials T2a: the Jobs & discovery tutorials in Brave. Every tutorial is walked end
// to end with the harness (the coach-mark probe on every step), with Show me on at least one step
// each; "Job portals" is exited and resumed after a reload; the Pipeline tutorial runs by keyboard
// only at 1024. Each run asserts that no risky request left the page and that nothing from the
// tutorial reached the user's data (saved searches, notifications, applications, preferences).
import { test, expect } from '@playwright/test';
import { coach, ensureReady, expectCleanedUp, expectStep, probeCoach, progressOf, resetTutorials, riskyLog, walkTutorial } from './tutorials.helpers.js';

const SHOTS = 'test-results/tutorials-jobs/';
// Writes the Jobs-area tutorials must never send (besides the harness's own list).
const JOBS_RISKY = [/^\/api\/jobs\/refilter$/, /^\/api\/jobs\/rerank\/offer$/, /^\/api\/jobs\/search\/more$/, /^\/api\/saved-searches/, /^\/api\/notifications\//, /^\/api\/preferences$/, /^\/api\/applications/, /^\/api\/portals\//, /^\/api\/learning\//];

/** The user's real Jobs-area state, to compare after a tutorial: nothing may change. */
async function realState(request) {
  const json = async (p) => (await request.get(p)).json();
  const prefs = await json('/api/preferences');
  const saved = await json('/api/saved-searches');
  const notes = await json('/api/notifications');
  const apps = await json('/api/applications');
  return { prefs: prefs.preferences, saved: saved.items, notes: notes.items, apps: apps.map((a) => [a.id, a.status]) };
}

async function openHub(page) {
  await page.getByTestId('help-menu').click();
  await page.getByRole('menuitem', { name: 'Tutorials' }).click();
  await expect(page.getByTestId('tutorials-hub')).toBeVisible();
}

async function startFromHub(page, id) {
  await openHub(page);
  await page.locator(`[data-testid="tut-row"][data-id="${id}"]`).getByTestId('tut-start').click();
  await expect(coach(page)).toBeVisible();
}

async function ready(page, hash = '#jobs', width = 1440) {
  await page.setViewportSize(width === 1440 ? { width: 1440, height: 900 } : { width: 1024, height: 768 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

const showMe = async (p) => p.getByTestId('coach-show').click();
/** Inside a modal the coach mark is hidden (top layer): the step is repeated in the modal (design T2a-5). */
const inline = (p, id = 'coach-inline') => p.locator(`[data-testid="${id}"]:visible`);
async function inlineShowMe(p, instruction) {
  await expect(inline(p, 'coach-inline-title')).toHaveText(instruction);
  await inline(p, 'coach-inline-show').click();
}

/**
 * The harness probe's "clickable" check for an icon-only target (the bell): the element at the
 * target's centre is inside the icon's own shadow root, which `contains` does not see across. This
 * is the same check, with containment through shadow roots. The rest of the probe still runs
 * (`needTarget: false` there, then this).
 */
async function expectTargetClear(page) {
  await probeCoach(page, { needTarget: false });
  const r = await page.evaluate(() => {
    const deep = (sel, root = document) => {
      const hit = root.querySelector(sel);
      if (hit) return hit;
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) {
          const inner = deep(sel, el.shadowRoot);
          if (inner) return inner;
        }
      }
      return null;
    };
    const card = document.querySelector('hud-coachmark')?.shadowRoot?.querySelector('[data-testid="coach"]');
    const target = deep(card?.getAttribute('data-target-selector') ?? '');
    if (!card || !target) return null;
    const a = card.getBoundingClientRect();
    const t = target.getBoundingClientRect();
    let at = document.elementFromPoint(t.left + t.width / 2, t.top + t.height / 2);
    while (at?.shadowRoot) {
      const inner = at.shadowRoot.elementFromPoint(t.left + t.width / 2, t.top + t.height / 2);
      if (!inner || inner === at) break;
      at = inner;
    }
    let n = at;
    while (n && n !== target) n = n.parentNode instanceof ShadowRoot ? n.parentNode.host : n.parentNode;
    const overlap = a.left < t.right && t.left < a.right && a.top < t.bottom && t.top < a.bottom;
    return { overlap, clickable: n === target };
  });
  expect(r, 'the coach mark and its target are on screen').not.toBeNull();
  expect(r.overlap, 'the coach mark covers its target').toBe(false);
  expect(r.clickable, 'the target is not covered by anything').toBe(true);
}
const shot = (page, name) => page.screenshot({ path: `${SHOTS}${name}.png` });

test.describe.serial('Tutorials: Jobs & discovery (T2a)', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
  });

  test.beforeEach(async ({ request }) => {
    await resetTutorials(request);
  });

  test('the hub lists the Jobs & discovery tutorials; Learn this on Jobs offers them all', async ({ page }) => {
    await ready(page);
    await openHub(page);
    const hub = page.getByTestId('tutorials-hub');
    for (const id of ['palette', 'jobs-search', 'jobs-feedback', 'jobs-preferences', 'jobs-rerank', 'jobs-filters', 'jobs-portals', 'jobs-save-search', 'bell', 'pipeline-board']) {
      await expect(hub.locator(`[data-testid="tut-row"][data-id="${id}"]`), id).toHaveCount(1);
    }
    await shot(page, '1440-hub');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('view-jobs').getByRole('button', { name: 'Learn this: Jobs tutorial' })).toHaveCount(1);
    await page.getByTestId('nav-pipeline').click();
    const learn = page.getByTestId('view-pipeline').getByRole('button', { name: 'Learn this: Pipeline tutorial' });
    await expect(learn).toHaveCount(1);
    await expect(learn).not.toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByTestId('view-pipeline').getByTestId('tutorial-nudge')).toContainText('Track applications on the board');
    await shot(page, '1440-pipeline-nudge');
  });

  test('Command palette: open, jump to Pipeline, open again, close (Show me on the jump)', async ({ page, request }) => {
    await ready(page);
    const log = riskyLog(page, JOBS_RISKY);
    await startFromHub(page, 'palette');
    let n = 0;
    await walkTutorial(page, request, 'palette', [
      { instruction: 'Open the palette', act: async (p) => { await shot(p, `1440-palette-${++n}`); await p.getByTestId('palette-open').click(); } },
      {
        instruction: 'Type pipeline, then press Enter',
        act: async (p) => {
          await shot(p, `1440-palette-${++n}`);
          await expect(p.getByTestId('palette-input')).toBeFocused();
          // The palette is modal: the step is repeated inside it.
          await expect(inline(p, 'coach-inline-title')).toHaveText('Type pipeline, then press Enter');
          await p.keyboard.press('Escape');
          // Show me opens the palette again, types and runs it.
          await showMe(p);
          await expect(p.getByTestId('view-pipeline')).toBeVisible();
        },
      },
      { instruction: 'Open it again with ⌘K', act: async (p) => { await shot(p, `1440-palette-${++n}`); await p.keyboard.press('Control+k'); } },
      { instruction: 'Close it with Esc', act: async (p) => { await shot(p, `1440-palette-${++n}`); await p.keyboard.press('Escape'); } },
    ]);
    await expect(page.getByTestId('palette')).toBeHidden();
    expect(log.report()).toEqual([]);
  });

  test('Save, dismiss and teach the ranking: real actions, then Learning shows the real event count', async ({ page, request }) => {
    const before = await realState(request);
    const feedbackBefore = (await (await request.get('/api/feedback')).json()).events.length;
    await ready(page);
    const log = riskyLog(page, JOBS_RISKY);
    await startFromHub(page, 'jobs-feedback');
    let n = 0;
    const snap = (p) => shot(p, `1440-jobs-feedback-${++n}`);
    await walkTutorial(page, request, 'jobs-feedback', [
      { instruction: 'Search the demo listings', act: async (p) => { await snap(p); await p.getByTestId('jobs-search').click(); } },
      { instruction: 'Save the first listing', act: async (p) => { await snap(p); await p.getByTestId('job-shortlist').first().click(); } },
      { instruction: 'Dismiss a listing', act: async (p) => { await snap(p); await p.getByTestId('job-dismiss').nth(1).click(); } },
      { instruction: 'Open Show dismissed', act: async (p) => { await snap(p); await p.getByTestId('jobs-show-dismissed').click(); } },
      { instruction: 'Press Restore to bring it back', act: async (p) => { await snap(p); await showMe(p); } },
      { instruction: 'Read how the ranking learns', act: async (p) => { await snap(p); await p.getByTestId('coach-next').click(); } },
      { instruction: 'Open what the ranking learned', act: async (p) => { await snap(p); await p.getByTestId('jobs-learning-link').click(); } },
    ]);
    await expect(page.getByTestId('learning-signals').first()).toContainText(/Learned from \d+ events?/);
    await expectCleanedUp(page);
    expect(log.report()).toEqual([]);
    expect((await (await request.get('/api/feedback')).json()).events.length).toBe(feedbackBefore);
    expect(await realState(request)).toEqual(before);
  });

  test('Preferences from Jobs: Remote only hides a listing with its reason; j moves down the feed', async ({ page, request }) => {
    const before = await realState(request);
    await ready(page);
    const log = riskyLog(page, JOBS_RISKY);
    await startFromHub(page, 'jobs-preferences');
    let n = 0;
    const snap = (p) => shot(p, `1440-jobs-preferences-${++n}`);
    await walkTutorial(page, request, 'jobs-preferences', [
      { instruction: 'Search the demo listings', act: async (p) => { await snap(p); await p.getByTestId('jobs-search').click(); } },
      {
        instruction: 'Choose Remote only in Preferences',
        act: async (p) => {
          await snap(p);
          await p.getByTestId('jobs-prefs-open').click();
          await expect(inline(p, 'coach-inline-title')).toHaveText('Choose Remote only in Preferences');
          await p.getByTestId('prefs-remote-only').check();
          await p.getByTestId('prefs-save').click();
          await expect(p.getByTestId('jobs-prefs-change')).toContainText(/hidden/);
        },
      },
      { instruction: 'Press Show results', act: async (p) => { await snap(p); await p.getByTestId('jobs-prefs-results').click(); } },
      { instruction: 'Expand the hidden listings', act: async (p) => { await snap(p); await p.getByTestId('jobs-show-hidden').click(); } },
      { instruction: 'Read why it was hidden', act: async (p) => { await snap(p); await expect(p.getByTestId('job-hidden-reason').first()).toContainText(/remote/i); await p.getByTestId('coach-next').click(); } },
      { instruction: 'Press j to move down the feed', act: async (p) => { await snap(p); await showMe(p); } },
    ]);
    await expectCleanedUp(page);
    expect(log.report()).toEqual([]);
    expect(await realState(request)).toEqual(before);
  });

  test('Exit from inside the Preferences drawer closes it and drops the demo draft; the real preferences are untouched', async ({ page, request }) => {
    const before = await realState(request);
    await ready(page);
    const log = riskyLog(page, JOBS_RISKY);
    await startFromHub(page, 'jobs-preferences');
    await page.getByTestId('jobs-search').click();
    await page.getByTestId('jobs-prefs-open').click();
    await expect(inline(page, 'coach-inline-title')).toHaveText('Choose Remote only in Preferences');
    await expect(page.getByTestId('prefs-locations')).toContainText('Demo City');
    // A demo edit left unsaved, then Exit from the step note inside the drawer.
    await page.getByTestId('prefs-remote-only').check();
    await expect(page.getByTestId('prefs-save')).toBeEnabled();
    await inline(page, 'coach-inline-exit').click();
    await expect(page.getByTestId('prefs-form')).toHaveCount(0);
    await expect(page.getByTestId('jobs-prefs-unsaved')).toHaveCount(0);
    await expect(page.getByTestId('jobs-prefs-open')).toBeFocused();
    await expectCleanedUp(page);
    // Open again: the real values, nothing to save.
    await page.getByTestId('jobs-prefs-open').click();
    await expect(page.getByTestId('prefs-form')).toBeVisible();
    await expect(page.getByTestId('prefs-locations')).not.toContainText('Demo City');
    await expect(page.getByTestId('prefs-save')).toBeDisabled();
    await shot(page, '1440-jobs-preferences-exit-in-drawer');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('prefs-form')).toHaveCount(0);
    expect(log.report()).toEqual([]);
    expect(await realState(request)).toEqual(before);
  });

  test('Rank with Claude before results (sandboxed): turn on, the step, the reason, match-score order, Show without Claude', async ({ page, request }) => {
    const before = await realState(request);
    await ready(page);
    const log = riskyLog(page, JOBS_RISKY);
    await startFromHub(page, 'jobs-rerank');
    let n = 0;
    const snap = (p) => shot(p, `1440-jobs-rerank-${++n}`);
    await walkTutorial(page, request, 'jobs-rerank', [
      {
        instruction: 'Turn on Claude ranking',
        act: async (p) => {
          await snap(p);
          await p.getByTestId('jobs-prefs-open').click();
          // The switch by keyboard (its visual track covers the box): Space turns it on.
          await p.getByTestId('prefs-rerank').getByRole('switch').focus();
          await p.keyboard.press('Space');
          await expect(p.getByTestId('prefs-rerank').getByRole('switch')).toBeChecked();
          await p.getByTestId('prefs-save').click();
        },
      },
      { instruction: 'Search the demo listings', act: async (p) => { await snap(p); await p.getByTestId('jobs-search').click(); } },
      {
        instruction: 'Watch Claude rank the results',
        act: async (p) => {
          // No demo row shows until the demo ranking is done; the step shows its progress.
          await expect(p.getByTestId('jobs-rank-step')).toBeVisible();
          await expect(p.getByTestId('jobs-results').locator('.job-row')).toHaveCount(0);
          await expect(p.getByTestId('jobs-rank-step-skip')).toBeVisible();
          await snap(p);
        },
      },
      {
        instruction: 'Read Claude’s reason',
        act: async (p) => {
          await expect(p.getByTestId('jobs-rerank')).toContainText('Reranked by Claude');
          // No stale "Preferences saved" line: the ranking's result is what shows.
          await expect(p.getByTestId('jobs-status')).not.toContainText('Preferences saved');
          await snap(p);
          await p.getByTestId('coach-next').click();
        },
      },
      { instruction: 'Use the match-score order', act: async (p) => { await snap(p); await p.getByTestId('jobs-rerank-undo').click(); } },
      {
        instruction: 'Press Show without Claude',
        act: async (p) => {
          await expect(p.getByTestId('jobs-rank-step-skip')).toBeVisible();
          await snap(p);
          await showMe(p);
          await expect(p.getByTestId('jobs-rerank')).toContainText('Showing the match-score order');
          await expect(p.getByTestId('jobs-rank-with-claude')).toBeVisible();
        },
      },
    ]);
    await expectCleanedUp(page);
    expect(log.report()).toEqual([]);
    expect(await realState(request)).toEqual(before);
  });

  test('Filter your results (sandboxed): a quick filter and its chip, Only US, Check eligibility, remove a chip, Clear all', async ({ page, request }) => {
    const before = await realState(request);
    await ready(page);
    const log = riskyLog(page, JOBS_RISKY);
    await startFromHub(page, 'jobs-filters');
    let n = 0;
    const snap = (p) => shot(p, `1440-jobs-filters-${++n}`);
    await walkTutorial(page, request, 'jobs-filters', [
      { instruction: 'Search the demo listings', act: async (p) => { await snap(p); await p.getByTestId('jobs-search').click(); } },
      {
        instruction: 'Set Posted to Past week',
        act: async (p) => {
          await snap(p);
          await showMe(p);
          await expect(p.getByTestId('jobs-chip-posted')).toContainText('Posted: past week · 1 hidden');
        },
      },
      {
        instruction: 'Open the hidden listings',
        act: async (p) => {
          await snap(p);
          await p.getByTestId('jobs-show-hidden').click();
          await expect(p.getByTestId('jobs-hidden')).toContainText('Only US');
        },
      },
      {
        instruction: 'Open Check eligibility',
        act: async (p) => {
          await snap(p);
          const chip = p.getByTestId('job-eligibility-chip').first();
          await chip.focus();
          await p.keyboard.press('Enter');
          await expect(p.getByTestId('job-eligibility-details').first()).toContainText('The listing says:');
        },
      },
      {
        instruction: 'Press × on the Posted chip',
        act: async (p) => {
          await snap(p);
          await p.getByTestId('jobs-chip-posted').getByTestId('jobs-chip-remove').click();
          await expect(p.getByTestId('jobs-chip-posted')).toHaveCount(0);
        },
      },
      { instruction: 'Press Clear all', act: async (p) => { await snap(p); await p.getByTestId('jobs-chips-clear').click(); } },
    ]);
    await expectCleanedUp(page);
    expect(log.report()).toEqual([]);
    expect(await realState(request)).toEqual(before);
  });

  test('Job portals: Also search on is shown, not followed; Exit, reload and Resume; Choose portals', async ({ page, request, context }) => {
    await ready(page);
    const log = riskyLog(page, JOBS_RISKY);
    const external = [];
    page.on('request', (r) => {
      if (!r.url().startsWith('http://127.0.0.1')) external.push(r.url());
    });
    await startFromHub(page, 'jobs-portals');
    await expectStep(page, 1, 4, 'Search the demo listings');
    await probeCoach(page);
    await showMe(page);
    await expectStep(page, 2, 4, 'See Also search on');
    await probeCoach(page);
    // A demo link is shown, but a click does not open it.
    const pages = context.pages().length;
    await page.getByTestId('jobs-also-link').first().click();
    await expect(page.locator('.toast').filter({ hasText: /demo link/i })).toBeVisible();
    expect(context.pages().length).toBe(pages);
    await shot(page, '1440-jobs-portals-2');
    await page.getByTestId('coach-next').click();
    await expectStep(page, 3, 4, 'Expand the portals to browse');
    // Exit keeps the progress; a reload offers to continue.
    await page.getByTestId('coach-exit').click();
    await expect(coach(page)).toHaveCount(0);
    await expect.poll(async () => (await progressOf(request, 'jobs-portals'))?.status).toBe('in_progress');
    await page.reload();
    const offer = page.locator('.toast').filter({ hasText: /Continue the Job portals and Also search on tutorial\? Step 3 of 4/ });
    await expect(offer).toBeVisible();
    await offer.getByRole('button', { name: 'Resume' }).click();
    await expectStep(page, 3, 4, 'Expand the portals to browse');
    await shot(page, '1440-jobs-portals-3-resumed');
    await probeCoach(page);
    await page.getByTestId('jobs-also-more').click();
    await expectStep(page, 4, 4, 'Open Choose portals');
    await probeCoach(page);
    await shot(page, '1440-jobs-portals-4');
    await page.getByTestId('jobs-also-choose').click();
    await expect(page.getByTestId('coach-progress')).toHaveText('Finished');
    await page.getByTestId('coach-done').click();
    await expect.poll(async () => (await progressOf(request, 'jobs-portals'))?.status).toBe('done');
    await expect(page.getByTestId('portal-row').first()).toBeVisible();
    await expectCleanedUp(page);
    expect(log.report()).toEqual([]);
    expect(external).toEqual([]);
  });

  test('Save this search: save, Run now, the bell, open the match in Jobs; nothing is scheduled for real', async ({ page, request }) => {
    const before = await realState(request);
    await ready(page);
    const log = riskyLog(page, JOBS_RISKY);
    await startFromHub(page, 'jobs-save-search');
    let n = 0;
    const snap = (p) => shot(p, `1440-jobs-save-search-${++n}`);
    await walkTutorial(page, request, 'jobs-save-search', [
      { instruction: 'Type a job title', act: async (p) => { await snap(p); await p.getByTestId('jobs-query').fill('Demo designer'); } },
      {
        instruction: 'Save this search',
        act: async (p) => {
          await snap(p);
          // Show me opens the dialog and saves it.
          await showMe(p);
          await expect(p.locator('.toast').filter({ hasText: /Saved “Demo designer”/ })).toBeVisible();
        },
      },
      { instruction: 'Press Run now', act: async (p) => { await snap(p); // T3: one saved-search store; the search just saved is the first row (the tab's demo searches follow).
        await p.getByTestId('saved-run').first().click(); } },
      { instruction: 'Open the bell', needTarget: false, act: async (p) => { await expectTargetClear(p); await snap(p); await p.getByTestId('notif-bell').click(); } },
      { instruction: 'Open the match in Jobs', act: async (p) => { await snap(p); await p.getByTestId('notif-item').first().click(); } },
    ]);
    await expect(page.getByTestId('view-jobs')).toBeVisible();
    await expectCleanedUp(page);
    expect(log.report()).toEqual([]);
    expect(await realState(request)).toEqual(before);
  });

  test('Notifications bell: open, Mark read, Mark all read, open a match (Show me on Mark all read)', async ({ page, request }) => {
    const before = await realState(request);
    await ready(page);
    const log = riskyLog(page, JOBS_RISKY);
    await startFromHub(page, 'bell');
    let n = 0;
    const snap = (p) => shot(p, `1440-bell-${++n}`);
    await walkTutorial(page, request, 'bell', [
      { instruction: 'Open the bell', needTarget: false, act: async (p) => { await expectTargetClear(p); await expect(p.getByTestId('notif-count')).toHaveText('2'); await snap(p); await p.getByTestId('notif-bell').click(); } },
      { instruction: 'Mark one as read', needTarget: false, act: async (p) => { await expectTargetClear(p); await expect(inline(p, 'coach-inline-title')).toHaveText('Mark one as read'); await snap(p); await p.getByTestId('notif-item-read').first().click(); } },
      { instruction: 'Mark all read', needTarget: false, act: async (p) => { await expectTargetClear(p); await snap(p); await inlineShowMe(p, 'Mark all read'); } },
      { instruction: 'Open a match in Jobs', act: async (p) => { await snap(p); await p.getByTestId('notif-item').first().click(); } },
    ]);
    await expect(page.getByTestId('notif-count')).toBeHidden();
    await expectCleanedUp(page);
    expect(log.report()).toEqual([]);
    expect(await realState(request)).toEqual(before);
  });

  test('Pipeline by keyboard only at 1024: Show me drags, Space / → / Enter move, Move to… menu', async ({ page, request }) => {
    const before = await realState(request);
    await ready(page, '#pipeline', 1024);
    const log = riskyLog(page, JOBS_RISKY);
    const learn = page.getByTestId('view-pipeline').getByRole('button', { name: 'Learn this: Pipeline tutorial' });
    await learn.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('coach-title')).toBeFocused();
    // 1: Show me does the drag (a drag needs a pointer).
    await expectStep(page, 1, 4, 'Drag a card to Applied');
    await probeCoach(page);
    await shot(page, '1024-pipeline-1');
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('coach-show')).toBeFocused();
    await page.keyboard.press('Enter');
    // 2: Alt+T goes to the card; Space picks it up.
    await expectStep(page, 2, 4, 'Press Space to pick up a card');
    await probeCoach(page);
    await shot(page, '1024-pipeline-2');
    await page.keyboard.press('Alt+KeyT');
    await expect(page.locator('[data-tutorial="pipeline-card"]').first()).toBeFocused();
    await page.keyboard.press('Space');
    // 3: focus stays on the carried card; → then Enter drops it.
    await expectStep(page, 3, 4, 'Press → then Enter to drop it');
    await probeCoach(page);
    await shot(page, '1024-pipeline-3');
    await expect(page.locator('[data-tutorial="pipeline-carried"]')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    // 4: Show me by keyboard opens Move to… and picks a column.
    await expectStep(page, 4, 4, 'Use Move to… on a card');
    await probeCoach(page);
    await shot(page, '1024-pipeline-4');
    // Focus is on the card's heading at a new step (or on the moved card, which the board focuses): Alt+T brings it back.
    if (!(await page.evaluate(() => !!document.querySelector('hud-coachmark')?.shadowRoot?.activeElement))) await page.keyboard.press('Alt+KeyT');
    await expect(page.getByTestId('coach-title')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('coach-show')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('coach-progress')).toHaveText('Finished');
    await expect(page.getByTestId('coach-title')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('coach-done')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(learn).toBeFocused();
    await expect.poll(async () => (await progressOf(request, 'pipeline-board'))?.status).toBe('done');
    await expect(page.locator('[data-app-id^="tutorial-app-"]')).toHaveCount(0);
    await expectCleanedUp(page);
    expect(log.report()).toEqual([]);
    expect(await realState(request)).toEqual(before);
  });

  test('Pipeline by pointer at 1440: drag a card to Applied for real', async ({ page, request }) => {
    await ready(page, '#pipeline');
    const log = riskyLog(page, JOBS_RISKY);
    await startFromHub(page, 'pipeline-board');
    await walkTutorial(page, request, 'pipeline-board', [
      { instruction: 'Drag a card to Applied', act: async (p) => { await shot(p, '1440-pipeline-1'); await p.locator('[data-tutorial="pipeline-card"]').first().dragTo(p.getByTestId('col-applied')); } },
      {
        instruction: 'Press Space to pick up a card',
        act: async (p) => {
          await p.locator('[data-tutorial="pipeline-card"]').first().focus();
          await p.keyboard.press('Space');
        },
      },
      {
        instruction: 'Press → then Enter to drop it',
        act: async (p) => {
          await p.keyboard.press('ArrowRight');
          await p.keyboard.press('Enter');
        },
      },
      {
        instruction: 'Use Move to… on a card',
        act: async (p) => {
          await p.locator('[data-tutorial="pipeline-move-to"]').first().click();
          await p.getByRole('menuitem', { name: 'Offer' }).click();
        },
      },
    ]);
    await expectCleanedUp(page);
    expect(log.report()).toEqual([]);
  });
});
