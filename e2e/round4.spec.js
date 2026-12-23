// p4 T5: the fixes of UI audit round 4 (docs/ux-audits/2026-12-06-round-4.md), as checks in Brave.
// Layout findings are measured on the real page (happy-dom has no layout); state and wiring
// findings are covered by Vitest (frontend/test/round4.test.ts). Runs after hud.spec.js on the
// shared workspace, or on its own: it builds the application it needs through the API.
import { test, expect } from '@playwright/test';
import { probe } from './audit-probe.js';
import { ensureAccount, ensureApplication } from './port-c.helpers.js';

const JD = 'Senior Frontend Engineer at Round Four Co. React, TypeScript, Playwright, Next.js, Node.js and Docker on AWS.';

/** Open Resumes with the given stored chat width and open a mission. */
async function openMission(page, appId, { wide = '0' } = {}) {
  await page.addInitScript((v) => {
    try {
      localStorage.setItem('chatExpanded', v);
    } catch {
      /* storage unavailable */
    }
  }, wide);
  await page.goto('/#resumes');
  await page.locator(`[data-app-id="${appId}"]`).getByTestId('open-btn').click();
  await expect(page.getByTestId('pdf-preview')).toBeVisible();
}

test.describe('p4 T5: UI audit round 4 fixes', () => {
  let appId;
  test.beforeAll(async ({ request }) => {
    test.setTimeout(150_000);
    await ensureAccount(request);
    appId = await ensureApplication(request);
  });

  // add-assistant 7.1: the chat is the global assistant, a fixed-width side panel at 1440 (no widen toggle).
  test('S1: at 1440 the assistant keeps the PDF preview above the fold and at least 440px wide', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openMission(page, appId);
    await page.getByTestId('assistant-toggle').click();
    await expect(page.getByTestId('assistant-panel')).toBeVisible();
    const preview = page.getByTestId('pdf-preview');
    await expect.poll(async () => (await preview.boundingBox())?.y ?? 9999).toBeLessThan(900);
    await expect.poll(async () => (await preview.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(440);
    // The chat sits beside the preview, never over it.
    const chat = await page.getByTestId('assistant-panel').boundingBox();
    const box = await preview.boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(chat.x + 1);
  });

  test('S1: at 1024 the assistant is a drawer under 600px wide and the job link stays usable', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await openMission(page, appId);
    await page.getByTestId('assistant-toggle').click();
    await expect(page.getByTestId('assistant-panel')).toBeVisible();
    await expect.poll(async () => (await page.getByTestId('url-input').boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(240);
    expect((await page.getByTestId('assistant-panel').boundingBox()).width).toBeLessThan(600);
  });

  test('S2: with no mission open, the build progress fills the preview panel (at least 300px tall)', async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    await expect(page.getByTestId('preview-empty')).toBeVisible();
    await page.getByTestId('jd-toggle').click();
    await page.getByTestId('jd-input').fill(JD);
    await page.getByTestId('job-input').fill('Round Four Co');
    await page.getByTestId('launch-btn').click();
    const building = page.getByTestId('preview-building');
    await expect(building).toBeVisible();
    expect((await building.boundingBox()).height).toBeGreaterThanOrEqual(300);
    // The spinner and the step text sit inside the panel.
    const panel = await page.locator('.preview-panel').boundingBox();
    const step = await building.locator('.step').boundingBox();
    expect(step.y + step.height).toBeLessThanOrEqual(panel.y + panel.height);
    await expect(page.locator('[data-app-id="round-four-co"]')).toBeVisible({ timeout: 150_000 });
  });

  test('S3: Resumes missions show a load error with Retry instead of an empty list; a failed refresh keeps the missions', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const failApps = (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'tracker locked (injected)' }) }) : route.continue());
    await page.route('**/api/applications', failApps);
    await page.goto('/#resumes');
    const log = page.getByTestId('mission-log');
    const alert = page.getByTestId('missions-error');
    await expect(alert).toBeVisible();
    await expect(alert).toHaveAttribute('role', 'alert');
    await expect(log).not.toContainText('No missions yet');
    await expect(alert).not.toContainText('loaded before');
    await page.unroute('**/api/applications', failApps);
    await alert.getByRole('button', { name: 'Retry' }).click();
    await expect(page.locator(`[data-app-id="${appId}"]`)).toBeVisible();
    await expect(alert).toHaveCount(0);
    // A refresh that fails after missions loaded: they stay, and the banner says so.
    await page.route('**/api/applications', failApps);
    await page.goto('/#pipeline');
    await page.goto('/#resumes');
    await expect(page.getByTestId('missions-error')).toContainText('Showing what was loaded before');
    await expect(page.locator(`[data-app-id="${appId}"]`)).toBeVisible();
    await page.unroute('**/api/applications', failApps);
  });

  test('S4: a failed Jobs search shows an alert with Retry and marks the old results stale; a running search says so in the results', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#jobs');
    const results = page.getByTestId('jobs-results');
    // While the search runs, the results body says it is searching (not "Search to see listings").
    let release;
    const held = new Promise((r) => (release = r));
    const hold = async (route) => {
      await held;
      await route.continue();
    };
    await page.route('**/api/jobs/search', hold);
    await page.getByTestId('jobs-query').fill('react');
    await page.getByTestId('jobs-search').click();
    await expect(page.getByTestId('jobs-searching')).toBeVisible();
    await expect(results).not.toContainText('Search to see listings');
    release();
    await expect(results.locator('.job-row').first()).toBeVisible();
    await page.unroute('**/api/jobs/search', hold);
    // A failed search: the alert, with Retry; the rows on screen are from the previous search.
    const fail = (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'portals unreachable (injected)' }) });
    await page.route('**/api/jobs/search', fail);
    await page.getByTestId('jobs-query').fill('rust');
    await page.getByTestId('jobs-search').click();
    const alert = page.getByTestId('jobs-error');
    await expect(alert).toBeVisible();
    await expect(alert).toHaveAttribute('role', 'alert');
    await expect(alert).toContainText('portals unreachable');
    await expect(results).toHaveAttribute('data-stale', 'true');
    await expect(page.getByTestId('jobs-stale')).toContainText('previous search');
    await page.unroute('**/api/jobs/search', fail);
    await alert.getByRole('button', { name: 'Retry' }).click();
    await expect(alert).toHaveCount(0);
    await expect(results).not.toHaveAttribute('data-stale', 'true');
  });

  // remove-ask-claude-entry-points: the one chat entry is the title bar's Assistant button; Resumes
  // has no entry of its own. It toggles, and says so with aria-expanded.
  test('S5 + S12: one chat entry, the title bar\'s Assistant button; it toggles the assistant', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openMission(page, appId);
    await expect(page.getByTestId('chat-toggle')).toHaveCount(0);
    await expect(page.getByTestId('preview-chat')).toHaveCount(0);
    const entry = page.getByTestId('assistant-toggle');
    await expect(entry).toHaveAttribute('aria-expanded', 'false');
    await entry.click();
    await expect(page.getByTestId('assistant-panel')).toBeVisible();
    await expect(entry).toHaveAttribute('aria-expanded', 'true');
    await entry.click();
    await expect(page.getByTestId('assistant-panel')).toBeHidden();
  });

  test('S6: at most one primary per panel on every stage and Settings tab; Run now and Retrain are not primary; a disabled primary looks default', async ({ page, request }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    // Two saved searches, so "Run now" would repeat.
    const list = await (await request.get('/api/saved-searches')).json();
    for (const q of ['svelte', 'rust']) if (!list.items.some((x) => x.query.q === q)) await request.post('/api/saved-searches', { data: { q, interval_hours: 24, min_score: 0 } });
    const views = [
      ['#jobs', 'view-jobs'],
      ['#resumes', 'view-resumes'],
      ['#pipeline', 'view-pipeline'],
      ['#outreach', 'view-outreach'],
      ['#inbox', 'view-inbox'],
      ['#letters', 'view-letters'],
      ...['account', 'profile', 'connections', 'sources', 'preferences', 'saved', 'learning', 'privacy'].map((t) => [`#settings-${t}`, 'view-settings']),
    ];
    for (const [hash, id] of views) {
      await page.goto(`/${hash}`);
      await expect(page.getByTestId(id)).toBeVisible();
      await page.waitForTimeout(300);
      const r = await page.evaluate(probe, `[data-testid="${id}"]`);
      expect(r.primaries, hash).toEqual([]);
    }
    await page.goto('/#settings-saved');
    await expect(page.getByTestId('saved-run').first()).toBeVisible();
    for (const b of await page.getByTestId('saved-run').all()) await expect(b).not.toHaveClass(/\bprimary\b/);
    await page.goto('/#settings-preferences');
    await expect(page.getByTestId('learning-retrain')).toBeVisible();
    await expect(page.getByTestId('learning-retrain')).not.toHaveClass(/\bprimary\b/);
    // Save preferences is disabled until something changes: it must not read as a dimmed primary.
    const save = page.getByTestId('prefs-save');
    await expect(save).toBeDisabled();
    const bg = await save.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
  });

  test('S7: the tour footer keeps Next on the button row, and step 3 points at the job link without covering it', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    await page.getByTestId('tour-start').click();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    const card = page.getByTestId('tour-card');
    await expect(card).toContainText('Paste a job');
    // One snapshot of the three buttons: the card re-places itself (ResizeObserver, rAF) after the
    // step changes, so three separate boundingBox() calls could straddle a move (integration run).
    const [next, back, skip] = await card.evaluate((c) =>
      ['tour-next', 'tour-back', 'tour-skip'].map((id) => c.querySelector(`[data-testid="${id}"]`).getBoundingClientRect().y),
    );
    expect(Math.abs(next - back)).toBeLessThan(4);
    expect(Math.abs(next - skip)).toBeLessThan(4);
    // "Show me" is a link in the body, not a fourth footer button.
    await expect(page.getByTestId('tour-show')).toHaveClass(/\blink\b/);
    // The spotlight is the job link, and the card is below it.
    const url = await page.getByTestId('url-input').boundingBox();
    const spot = await page.getByTestId('tour-spot').boundingBox();
    expect(Math.abs(spot.x - url.x)).toBeLessThan(20);
    await expect.poll(async () => (await card.boundingBox()).y).toBeGreaterThanOrEqual(url.y + url.height);
    await page.keyboard.press('Escape');
  });

  test('S8 + S14: a job row has at most 4 actions, no thumbs, and its title opens the listing', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#jobs');
    await page.getByTestId('jobs-query').fill('react');
    await page.getByTestId('jobs-search').click();
    const results = page.getByTestId('jobs-results');
    await expect(results.locator('.job-row').first()).toBeVisible();
    // A row with no feedback yet (other journeys may have saved some).
    const fresh = results.locator('.job-row').filter({ has: page.locator('[data-testid="job-shortlist"][aria-pressed="false"]') }).first();
    const id = await fresh.getAttribute('data-job-id');
    const row = results.locator(`.job-row[data-job-id="${id}"]`);
    await expect(row.getByTestId('job-more')).toHaveCount(0);
    await expect(row.getByTestId('job-less')).toHaveCount(0);
    expect(await row.locator('.acts').locator('button:visible, a:visible').count()).toBeLessThanOrEqual(4);
    const title = row.getByTestId('job-title-link');
    await expect(title).toHaveAttribute('href', /^https?:/);
    await expect(title).toHaveAttribute('target', '_blank');
    // Saved: the title links too, and no separate "Open listing" button wraps alone.
    await row.getByTestId('job-shortlist').click();
    const saved = page.getByTestId('jobs-shortlist').locator(`.job-row[data-job-id="${id}"]`);
    await expect(saved).toBeVisible();
    await expect(saved.getByRole('link', { name: /Open listing/ })).toHaveCount(0);
    await expect(saved.getByTestId('job-title-link')).toHaveAttribute('href', /^https?:/);
    // Leave it unsaved for later journeys.
    await row.getByTestId('job-shortlist').click();
    await expect(row.getByTestId('job-shortlist')).toHaveAttribute('aria-pressed', 'false');
  });

  test('S9 + S11: a mission title gets its own row (not cut at 12 characters), and chip counts use the type scale', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openMission(page, appId);
    const card = page.locator(`[data-app-id="${appId}"]`);
    const job = card.locator('.job');
    // Its own row: the full width of the card's content (the card has 8px padding and a border).
    const box = await job.boundingBox();
    const cardBox = await card.boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(cardBox.width - 20);
    expect(await job.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
    // The title row is the Open control; Download (with its count) is in the meta row.
    await expect(job).toHaveAttribute('data-testid', 'open-btn');
    // Polish G3 (p2-11): download moved to the notes row; the meta row is the status and the match.
    await expect(card.getByTestId('download-btn')).toBeVisible();
    // Title, meta and notes: three rows, so five missions fit above the fold at 1440x900.
    expect(cardBox.height).toBeLessThanOrEqual(112);
    const sizes = await page.getByTestId('matched-chips').locator('small').evaluateAll((els) => els.map((e) => getComputedStyle(e).fontSize));
    for (const s of sizes) expect(['11px', '12px', '13px']).toContain(s);
  });

  test('S10: the focused stage heading after navigation shows no focus ring', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    // By keyboard, so the browser treats the moved focus as :focus-visible (the audit's case).
    await page.getByRole('navigation', { name: 'Stages' }).getByRole('link', { name: 'Pipeline', exact: true }).focus();
    await page.keyboard.press('Enter');
    const h1 = page.getByRole('heading', { level: 1, name: 'Pipeline' });
    await expect(h1).toBeFocused();
    const style = await h1.evaluate((el) => ({ shadow: getComputedStyle(el).boxShadow, outline: getComputedStyle(el).outlineStyle }));
    expect(style.shadow).toBe('none');
    expect(style.outline).toBe('none');
  });

  test('S13: enabled job-source cards use the neutral border', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#settings-sources');
    const on = page.locator('[data-testid="portal-row"].on').first();
    await expect(on).toBeVisible();
    const [card, line] = await on.evaluate((el) => {
      const probeEl = document.createElement('div');
      probeEl.style.color = 'var(--line)';
      document.body.append(probeEl);
      const c = getComputedStyle(probeEl).color;
      probeEl.remove();
      return [getComputedStyle(el).borderTopColor, c];
    });
    expect(card).toBe(line);
  });

  test('S15: Letters stacks to one column at 1024', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/#letters');
    // Stacked, the panels read in task order (polish G5, p4-6): the columns dissolve into one.
    const cols = page.getByTestId('view-letters').locator('.cols section.panel');
    await expect(cols.first()).toBeVisible();
    const a = await cols.nth(0).boundingBox();
    const b = await cols.nth(1).boundingBox();
    expect(Math.abs(a.x - b.x)).toBeLessThan(2);
    expect(b.y).toBeGreaterThan(a.y);
  });
});
