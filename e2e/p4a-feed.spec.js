// p4 T4a: the jobs feed, inline Preferences and the notifications panel (new journeys 1-5 of
// openspec/changes/archive/2026-12-06-v2-p4-frontend/tasks.md, plus the empty bell's call to action and the windowed
// feed). Each test sets the preferences it needs through the API and puts the defaults back, so it
// runs after hud.spec.js on the shared workspace or on its own.
import { test, expect } from '@playwright/test';
import { watchPolicy } from './ui.js';

// hide_ineligible off (fix-d): the shared profile's current role is in Bengaluru, so with it on the
// profile fallback would hide most fixture listings; these journeys are about the feed, not eligibility.
const DEFAULT_PREFS = { remote_ok: true, remote_only: false, locations: [], seniority_min: null, seniority_max: null, exclude_title_words: [], exclude_companies: [], salary_floor: null, hide_ineligible: false };
const DAY = 86_400_000;

const resetPrefs = async (request) => expect((await request.put('/api/preferences', { data: DEFAULT_PREFS })).ok()).toBeTruthy();

/** Search Jobs for `q` and wait for that answer to render. */
async function search(page, q = 'react') {
  await page.goto('/#jobs');
  await page.getByTestId('jobs-query').fill(q);
  const answered = page.waitForResponse((r) => r.url().endsWith('/api/jobs/search') && r.request().method() === 'POST');
  await page.getByTestId('jobs-search').click();
  await answered;
  await expect(page.getByTestId('jobs-search')).not.toHaveAttribute('aria-busy', 'true');
  const results = page.getByTestId('jobs-results');
  await expect(results.locator('.job-row').first()).toBeVisible();
  return results;
}

/** A card by its listing id (titles can repeat across portals). */
const rowOf = (results, id) => results.locator(`.job-row[data-job-id="${id}"]`);
/** A row with no feedback yet (neither saved nor dismissed). */
const freshRow = (results) => results.locator('.job-row').filter({ has: results.page().locator('[data-testid="job-shortlist"][aria-pressed="false"]') }).first();

test.describe.serial('p4 T4a: jobs feed, inline Preferences, notifications panel', () => {
  test.beforeAll(async ({ request }) => {
    const a = await (await request.get('/api/account')).json();
    if (!a.account) expect((await request.put('/api/account', { data: { name: 'Test User', email: 'test.user@example.com', setup_done: true } })).ok()).toBeTruthy();
    expect((await request.post('/api/account/tour', { data: { done: true } })).ok()).toBeTruthy();
  });

  test('journey 1: the feed explains each item, j/k and Enter work, and Dismiss ("less like this") by keyboard records a dismiss with Undo', async ({ page, request, baseURL }) => {
    await resetPrefs(request);
    const policy = await watchPolicy(page, baseURL);
    const results = await search(page);
    // Every item: a score, a one-line why from the server's explanation, Build as its main action.
    const first = results.locator('.job-row').first();
    await expect(first.getByTestId('job-fit')).toHaveText(/^\d+$/);
    await expect(first.getByTestId('job-why-line')).toHaveText(/Mostly|Learned ranking|You match|Gap/);
    await expect(first.getByTestId('job-build')).toHaveClass(/cta/);
    // Round 4 (S8): Save and Dismiss are the taste feedback ("more / less like this"); no thumbs repeat them.
    await expect(first.getByTestId('job-shortlist')).toHaveAccessibleName(/Save/);
    await expect(first.getByTestId('job-dismiss')).toHaveAccessibleName(/Dismiss/);
    // polish F1 (q9-7): the hint is a hover sl-tooltip and the accessible description, not a title.
    await expect(first.getByTestId('job-shortlist')).toHaveAccessibleDescription(/[Mm]ore like this.*records a Save/);
    await expect(first.getByTestId('job-dismiss')).toHaveAccessibleDescription(/[Ll]ess like this.*records a Dismiss/);

    // j and k move between items; Enter on an item opens "Why this ranks".
    await first.focus();
    await expect(first).toBeFocused();
    await page.keyboard.press('j');
    const second = results.locator('.job-row').nth(1);
    await expect(second).toBeFocused();
    await page.keyboard.press('k');
    await expect(first).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(first.getByTestId('job-why')).toBeVisible();
    await expect(first.getByTestId('job-why-toggle')).toHaveAttribute('aria-expanded', 'true');
    // Typing j in the search field still types.
    await page.getByTestId('jobs-query').focus();
    await page.keyboard.press('End');
    await page.keyboard.type(' j');
    await expect(page.getByTestId('jobs-query')).toHaveValue('react j');
    await page.getByTestId('jobs-query').fill('react');

    // Dismiss ("less like this") by keyboard: a dismiss is recorded, the item collapses, Undo is focused.
    const fresh = freshRow(results);
    const id = await fresh.getAttribute('data-job-id');
    const title = await fresh.locator('.jt span').first().innerText();
    const before = await results.locator('.job-row').evaluateAll((rs) => rs.map((r) => r.dataset.jobId));
    const less = rowOf(results, id).getByTestId('job-dismiss');
    await less.focus();
    const sent = page.waitForRequest((r) => r.url().endsWith('/api/feedback') && r.method() === 'POST');
    await page.keyboard.press('Enter');
    expect((await sent).postDataJSON()).toMatchObject({ kind: 'dismiss' });
    await expect(rowOf(results, id)).toHaveCount(0);
    const toast = page.getByTestId('feedback-toast');
    await expect(toast).toHaveAttribute('role', 'status');
    await expect(toast).toContainText(`Dismissed: ${title}`);
    await expect(page.getByTestId('feedback-undo')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(rowOf(results, id)).toHaveCount(1);
    expect(await results.locator('.job-row').evaluateAll((rs) => rs.map((r) => r.dataset.jobId))).toEqual(before);
    await expect(rowOf(results, id).getByTestId('job-dismiss')).toBeFocused();
    await expect(rowOf(results, id).getByTestId('job-dismiss')).toHaveAttribute('aria-pressed', 'false');
    const r = await policy.report();
    expect(r.csp).toEqual([]);
    expect(r.external).toEqual([]);
  });

  test('journey 2: Save ("more like this") marks the item saved and it survives a reload', async ({ page, request }) => {
    await resetPrefs(request);
    let results = await search(page);
    const id = await freshRow(results).getAttribute('data-job-id');
    const title = await rowOf(results, id).locator('.jt span').first().innerText();
    const more = rowOf(results, id).getByTestId('job-shortlist');
    await expect(more).toHaveAttribute('aria-pressed', 'false');
    const sent = page.waitForRequest((r) => r.url().endsWith('/api/feedback') && r.method() === 'POST');
    await more.click();
    expect((await sent).postDataJSON()).toMatchObject({ kind: 'save' });
    await expect(more).toHaveAttribute('aria-pressed', 'true');
    await expect(rowOf(results, id).getByTestId('job-shortlist')).toHaveAttribute('aria-pressed', 'true');
    const saved = page.getByTestId('jobs-shortlist').locator(`[data-job-id="${id}"]`);
    await expect(saved).toHaveCount(1);
    await expect(saved).toContainText(title);
    await expect(more).toBeFocused();

    await page.reload();
    results = await search(page);
    await expect(rowOf(results, id).getByTestId('job-shortlist')).toHaveAttribute('aria-pressed', 'true');
    // Pressed again, it takes the Save back.
    await rowOf(results, id).getByTestId('job-shortlist').click();
    await expect(rowOf(results, id).getByTestId('job-shortlist')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('jobs-shortlist').locator(`[data-job-id="${id}"]`)).toHaveCount(0);
  });

  test('journey 3: inline Preferences - a hard filter set in the drawer hides a listing with its reason, without leaving Jobs', async ({ page, request }) => {
    await resetPrefs(request);
    const results = await search(page);
    await expect(results).toContainText('Quanta GmbH');
    const open = page.getByTestId('jobs-prefs-open');
    await open.focus();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog', { name: 'Preferences' });
    await expect(drawer).toBeVisible();
    const box = page.getByTestId('jobs-prefs-drawer');
    // Focus moves into the drawer, and Tab stays there.
    await expect(box.getByTestId('prefs-remote-ok')).toBeFocused();
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      const inside = await page.evaluate(() => {
        let a = document.activeElement;
        while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
        // Climb out of shadow roots: the Preferences form renders inside its own host; Save and
        // Discard are in the drawer footer (polish merge).
        for (let el = a; el; el = el.parentElement || el.getRootNode().host) {
          if (el.matches && el.matches('[data-testid="jobs-prefs-drawer"], [data-testid="jobs-prefs-foot"], [data-testid="drawer-close"]')) return true;
        }
        return false;
      });
      expect(inside).toBe(true);
    }
    // No Learning panel in the drawer: it is about filters and weights.
    await expect(box.getByTestId('learning-panel')).toHaveCount(0);
    await box.getByTestId('prefs-location-input').fill('Bengaluru');
    await box.getByTestId('prefs-location-input').press('Enter');
    await page.getByTestId('jobs-prefs-foot').getByTestId('prefs-save').click();
    const change = box.getByTestId('jobs-prefs-change');
    await expect(change).toContainText(/\d+ now hidden/);
    await expect(change).toHaveAttribute('role', 'status');
    await expect(page).toHaveURL(/#jobs$/);
    await expect(page.getByTestId('jobs-status')).toContainText(/now hidden/);
    // Esc closes the drawer and focus returns to its opener.
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(open).toBeFocused();
    await expect(results).not.toContainText('Quanta GmbH');
    await expect(page.getByTestId('jobs-filtered')).toContainText(/\d+ hidden by your preferences/);
    await page.getByTestId('jobs-show-hidden').click();
    const quanta = page.getByTestId('jobs-hidden').locator('.job-row', { hasText: 'Quanta GmbH' });
    await expect(quanta.getByTestId('job-hidden-reason')).toContainText('Berlin');
    // Settings shows the same saved values (one source of truth).
    await page.goto('/#settings-preferences');
    await expect(page.getByTestId('prefs-locations')).toContainText('Bengaluru');
    await resetPrefs(request);
  });

  test('journey 4: a failed inline Preferences save keeps the values and Retry saves them', async ({ page, request }) => {
    await resetPrefs(request);
    await search(page);
    await page.getByTestId('jobs-prefs-open').click();
    const box = page.getByTestId('jobs-prefs-drawer');
    await expect(box.getByTestId('prefs-title-input')).toBeVisible();
    let fail = true;
    await page.route('**/api/preferences', (route) =>
      route.request().method() === 'PUT' && fail ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'the database is busy' }) }) : route.continue(),
    );
    await box.getByTestId('prefs-title-input').fill('intern');
    await box.getByTestId('prefs-title-input').press('Enter');
    await page.getByTestId('jobs-prefs-foot').getByTestId('prefs-save').click();
    const err = box.getByTestId('prefs-error');
    await expect(err).toHaveAttribute('role', 'alert');
    await expect(err).toContainText('the database is busy');
    await expect(box.getByTestId('prefs-titles')).toContainText('intern');
    await expect(page.getByRole('dialog', { name: 'Preferences' })).toBeVisible();
    fail = false;
    await err.getByRole('button', { name: 'Retry' }).click();
    await expect(err).toHaveCount(0);
    await expect(box.getByTestId('jobs-prefs-change')).toBeVisible();
    expect((await (await request.get('/api/preferences')).json()).preferences.exclude_title_words).toContain('intern');
    await page.unroute('**/api/preferences');
    await resetPrefs(request);
  });

  test('journey 3b: closing the Preferences drawer keeps unsaved edits and says so; a drag that ends on the backdrop does not close it', async ({ page, request }) => {
    await resetPrefs(request);
    await search(page);
    const open = page.getByTestId('jobs-prefs-open');
    const drawer = page.getByRole('dialog', { name: 'Preferences' });
    const box = page.getByTestId('jobs-prefs-drawer');
    await open.click();
    await expect(box.getByTestId('prefs-title-input')).toBeVisible();
    await box.getByTestId('prefs-title-input').fill('intern');
    await box.getByTestId('prefs-title-input').press('Enter');
    await expect(page.getByTestId('jobs-prefs-foot').getByTestId('prefs-state')).toHaveText('Unsaved changes');

    // A text selection that starts in an input and is released over the backdrop keeps it open.
    await box.getByTestId('prefs-title-input').fill('selection');
    const r = await box.getByTestId('prefs-title-input').boundingBox();
    await page.mouse.move(r.x + r.width - 4, r.y + r.height / 2);
    await page.mouse.down();
    await page.mouse.move(8, r.y + r.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(drawer).toBeVisible();
    await box.getByTestId('prefs-title-input').fill('');

    // Esc closes it; the opener says there are unsaved changes, and nothing was saved.
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(open).toBeFocused();
    await expect(page.getByTestId('jobs-prefs-unsaved')).toBeVisible();
    await expect(open).toHaveAccessibleName(/unsaved changes/i);
    expect((await (await request.get('/api/preferences')).json()).preferences.exclude_title_words).not.toContain('intern');

    // Settings -> Preferences is one form with its own draft: the Jobs draft is not mounted twice.
    await page.goto('/#settings-preferences');
    await expect(page.getByTestId('prefs-title-input')).toHaveCount(1);
    await expect(page.getByTestId('prefs-titles')).not.toContainText('intern');
    await page.goto('/#jobs');
    await expect(page.getByTestId('jobs-prefs-unsaved')).toBeVisible();

    // Reopened: the draft is still there.
    await open.click();
    await expect(drawer).toBeVisible();
    await expect(box.getByTestId('prefs-titles')).toContainText('intern');
    await expect(page.getByTestId('jobs-prefs-foot').getByTestId('prefs-state')).toHaveText('Unsaved changes');

    // Leaving Jobs with the drawer open (browser Back) closes it like Esc: Settings is usable (the
    // page is not left inert), shows one form, and Jobs keeps the draft and its marker.
    await page.goBack();
    await expect(page).toHaveURL(/#settings-preferences$/);
    await expect(drawer).toBeHidden();
    await expect(page.getByTestId('prefs-title-input')).toHaveCount(1);
    const company = page.getByTestId('prefs-company-input');
    await company.click({ timeout: 3000 });
    await expect(company).toBeFocused();
    // A save in Settings while Jobs holds a draft: the draft is rebased, not a silent undo.
    await company.fill('Acme');
    await company.press('Enter');
    await page.getByTestId('prefs-save').click();
    await expect(page.getByTestId('prefs-state')).toHaveText('Saved');
    expect((await (await request.get('/api/preferences')).json()).preferences.exclude_companies).toEqual(['Acme']);
    await page.goto('/#jobs');
    await expect(page.getByTestId('jobs-prefs-unsaved')).toBeVisible();
    await open.click();
    await expect(drawer).toBeVisible();
    await expect(box.getByTestId('prefs-titles')).toContainText('intern');
    await expect(box.getByTestId('prefs-companies')).toContainText('Acme');
    await expect(box.getByTestId('prefs-rebased')).toContainText('saved elsewhere');
    await page.screenshot({ path: 'test-results/p4a-prefs-rebased.png' });

    // A click on the backdrop closes it and keeps the draft too.
    await page.mouse.click(8, 300);
    await expect(drawer).toBeHidden();
    await expect(page.getByTestId('jobs-prefs-unsaved')).toBeVisible();

    // Discard changes clears the draft and the marker.
    await open.click();
    await page.getByTestId('jobs-prefs-foot').getByTestId('prefs-discard').click();
    await expect(box.getByTestId('prefs-titles')).not.toContainText('intern');
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(page.getByTestId('jobs-prefs-unsaved')).toHaveCount(0);
    await expect(open).toHaveAccessibleName('Preferences');
    await resetPrefs(request);
  });

  test('journey 5: the notifications drawer groups by day, Mark all read clears the badge, an item opens its run in Jobs; arrivals are announced without taking focus', async ({ page, request }) => {
    await resetPrefs(request);
    expect((await request.put('/api/jobs/watchlist', { data: { text: 'lever:orbitworks' } })).ok()).toBeTruthy();
    // A saved search of its own (made afresh), so its first run finds new matches on any workspace.
    const old = (await (await request.get('/api/saved-searches')).json()).items.find((i) => i.query.q === 'frontend');
    if (old) await request.delete(`/api/saved-searches/${old.id}`);
    const made = await (await request.post('/api/saved-searches', { data: { q: 'frontend', interval_hours: 24, min_score: 0 } })).json();
    expect(made.id).toBeTruthy();
    // Older notifications for the day groups (read, with no run: shown, never opened here).
    await page.route('**/api/notifications', async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      const now = Date.now();
      body.items = [...body.items, { id: 'e2e-yesterday', read: true, count: 1, query: 'older', created_ms: now - DAY - 60_000, run_id: null, top: null }, { id: 'e2e-earlier', read: true, count: 3, query: 'oldest', created_ms: now - 10 * DAY, run_id: null, top: null }];
      await route.fulfill({ response: res, json: body });
    });

    await page.goto('/#jobs');
    const field = page.getByTestId('jobs-query');
    await field.fill('typing here');
    await field.focus();
    const bell = page.getByTestId('notif-bell');
    const label = await bell.getAttribute('aria-label');
    const ran = await request.post(`/api/saved-searches/${made.id}/run`);
    expect(ran.ok()).toBeTruthy();
    await page.evaluate(() => window.dispatchEvent(new Event('hud-notifications-refresh')));
    await expect(page.getByTestId('notif-live')).toContainText('for “frontend”');
    await expect(bell).not.toHaveAttribute('aria-label', label);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('typing here');

    await bell.focus();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog', { name: 'Notifications' });
    await expect(drawer).toBeVisible();
    const panel = page.getByTestId('notif-panel');
    await expect(panel.getByTestId('notif-group-heading')).toHaveText(['Today', 'Yesterday', 'Earlier']);
    const first = page.getByTestId('notif-item').first();
    await expect(first).toBeFocused();
    await expect(first).toContainText('for “frontend”');
    await expect(first).toContainText('Open in Jobs');

    await page.getByTestId('notif-read-all').click();
    await expect(page.getByTestId('notif-count')).toBeHidden();
    await expect(bell).toHaveAttribute('aria-label', 'Notifications, 0 unread');
    await expect(drawer).toBeVisible();

    await first.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#\/jobs\/run\/[^/]+$/);
    await expect(drawer).toBeHidden();
    await expect(page.getByTestId('jobs-results').locator('.job-row').first()).toBeVisible();
    await page.unroute('**/api/notifications');
    await request.delete(`/api/saved-searches/${made.id}`);
  });

  test('the empty notifications drawer offers "Save a search", which opens Jobs ready to save one', async ({ page }) => {
    await page.route('**/api/notifications', (route) => route.fulfill({ json: { items: [], unread: 0 } }));
    await page.goto('/#settings-account');
    const bell = page.getByTestId('notif-bell');
    await bell.click();
    const panel = page.getByTestId('notif-panel');
    await expect(panel).toContainText('No notifications yet');
    const cta = panel.getByTestId('notif-empty-cta');
    await expect(cta).toHaveText(/Save a search/);
    await expect(cta).toHaveClass(/primary/);
    await cta.click();
    await expect(panel).toBeHidden();
    await expect(page).toHaveURL(/#jobs$/);
    await expect(page.getByTestId('jobs-query')).toBeFocused();
    await expect(page.getByTestId('jobs-status')).toContainText('then save the search');
    await page.unroute('**/api/notifications');
  });

  test('a feed above 100 listings renders a page at a time; j past the last rendered item loads more', async ({ page }) => {
    // A learned ranking: each card carries the learned-taste indicator.
    const explanation = { score: 80, semantic: 0.3, ranking: 'learned', features: [{ label: 'skill coverage', value: 0.9, points: 1.2 }], matched: ['React'], gaps: [] };
    const many = Array.from({ length: 140 }, (_, i) => ({ id: `bulk-${i}`, title: `Bulk Role ${i}`, company: 'Bulk Co', url: `https://example.com/${i}`, source: 'remotive', fit: 90 - i * 0.5, matched: ['React'], explanation }));
    await page.route('**/api/jobs/search', (route) => route.fulfill({ json: { results: many, searched: ['remotive'], errors: [], filtered: [], feedback: {}, dismissed: [], ranking: 'learned' } }));
    const results = await search(page, 'bulk');
    await expect(results.locator('.job-row')).toHaveCount(50);
    const first = results.locator('.job-row').first();
    await expect(first.getByTestId('job-learned')).toHaveText(/Learned taste/);
    await expect(first.getByTestId('job-why-line')).toHaveText('Learned ranking leans on skill coverage · You match React');
    const more = page.getByTestId('jobs-feed-more');
    await expect(more).toContainText('Showing 50 of 140');
    await results.locator('.job-row').nth(49).focus();
    await page.keyboard.press('j');
    await expect(results.locator('.job-row')).toHaveCount(100);
    await expect(results.locator('.job-row').nth(50)).toBeFocused();
    await more.getByRole('button').click();
    await expect(results.locator('.job-row')).toHaveCount(140);
    await expect(page.getByTestId('jobs-feed-more')).toBeHidden();
    await page.unroute('**/api/jobs/search');
  });
});
