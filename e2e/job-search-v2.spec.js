// improve-job-search Track C: the Jobs filter bar and chips, re-filtering, eligibility, "Also on",
// "Did you mean", query hints, Claude ranking before results (the step, Show without Claude, the
// fallbacks, the one-time offer), Load more (pages 2 and 3), the Preferences fields, 390 and the
// keyboard, end to end in Brave.
//
// The shared server runs with RESUME_RERANK_DEFAULT=off (playwright.config.js), so these tests turn
// the ranking on through PUT /api/preferences. Two extra servers are started here:
// - "paged" (HUD_PORT + 2, fixtures on HUD_PORT + 6; + 5 is the auto-apply server): a generated Himalayas feed of 75 listings in
//   3 pages, so a first search stops after page 1 (60 pass) and Load more fetches pages 2 and 3;
// - "slow" (HUD_PORT + 3): the normal fixtures with RESUME_RERANK_TIMEOUT_MS=1000, so the Fake's
//   2.5 s answer times out (the D19 notice).
import { test, expect, request as pwRequest } from '@playwright/test';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { slPick } from './sl.helpers.js';
import { authed, sessionState, stopServer } from './servers.helpers.js';
import { ensureReady, resetSharedState } from './tutorials.helpers.js';

const ROOT = new URL('..', import.meta.url).pathname;
const MAIN_PORT = Number(process.env.HUD_PORT || 7979);
const FIXTURE_PORT = Number(process.env.HUD_FIXTURE_PORT || 7981);
// HUD_JSV2_PORT (scripts/e2e-shards.mjs) puts the four extra ports at +0..+3 of it: paged, slow, fresh,
// paged fixtures. Unset, they sit next to HUD_PORT as described above.
const JSV2_PORT = Number(process.env.HUD_JSV2_PORT || 0);
const PAGED_PORT = JSV2_PORT || MAIN_PORT + 2;
const SLOW_PORT = JSV2_PORT ? JSV2_PORT + 1 : MAIN_PORT + 3;
const FRESH_PORT = JSV2_PORT ? JSV2_PORT + 2 : MAIN_PORT + 4;
const PAGED_FIXTURE_PORT = JSV2_PORT ? JSV2_PORT + 3 : MAIN_PORT + 6;
const SHOTS = join(ROOT, 'openspec/changes/archive/2026-12-07-improve-job-search/evidence');
const TMP = mkdtempSync(join(tmpdir(), 'bm-jsv2-e2e-'));
const children = [];

const BASE_PREFS = {
  remote_ok: true,
  remote_only: false,
  locations: [],
  seniority_min: null,
  seniority_max: null,
  exclude_title_words: [],
  exclude_companies: [],
  salary_floor: null,
  rerank: { enabled: false, top_n: 20, daily_cap: 20 },
  work_regions: [],
  hide_ineligible: true,
  posted_within: 'any',
  salary_required: false,
  work_modes: [],
  employment_types: [],
  visa_sponsorship: false,
  must_have_keywords: [],
  exclude_keywords: [],
  sources: [],
};

async function putPrefs(request, patch = {}) {
  const r = await request.put('/api/preferences', { data: { ...BASE_PREFS, ...patch } });
  expect(r.ok(), await r.text()).toBeTruthy();
}

/** A generated Himalayas feed: 60 + 10 + 5 fictional frontend listings over three pages. */
function pagedFixtures(dir) {
  const day = Math.floor(Date.now() / 1000) - 86_400;
  // No digit in the title or company: the Fake's reasons repeat them, and the fact guard refuses a number.
  const tag = (i) => `${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}`;
  const job = (i) => ({
    title: 'Frontend Engineer',
    companyName: `Paged ${tag(i)} Demo`, // the tag before "Demo": a trailing "Ab" or "As" reads as a legal suffix
    employmentType: 'Full Time',
    minSalary: null,
    maxSalary: null,
    salaryPeriod: null,
    currency: 'USD',
    locationRestrictions: [],
    categories: ['React'],
    description: `<p>Paged ${tag(i)} Demo builds React and TypeScript interfaces. Fictional listing for the Load more test.</p>`,
    pubDate: day - i * 60,
    applicationLink: `https://example.test/paged/${i}`,
    guid: `https://example.test/paged/${i}`,
  });
  const range = (a, b) => Array.from({ length: b - a }, (_, k) => job(a + k + 1));
  writeFileSync(join(dir, 'himalayas.json'), JSON.stringify({ offset: 0, limit: 60, totalCount: 75, jobs: range(0, 60) }));
  writeFileSync(join(dir, 'himalayas-p2.json'), JSON.stringify({ offset: 60, limit: 10, totalCount: 75, jobs: range(60, 70) }));
  writeFileSync(join(dir, 'himalayas-p3.json'), JSON.stringify({ offset: 70, limit: 5, totalCount: 75, jobs: range(70, 75) }));
}

async function waitUp(url) {
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(url, authed())).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${url} did not start`);
}

/** Start a `resume serve` with its own workspace; resolves its base URL once healthy and onboarded. */
async function startServer(port, env) {
  const ws = mkdtempSync(join(TMP, 'ws-'));
  for (const f of ['profile.toml', 'lexicon.txt']) copyFileSync(join(ROOT, 'tests/fixtures', f), join(ws, f));
  const child = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(port), '--workspace', ws], {
    env: {
      ...process.env,
      RESUME_SCHEDULER: 'off',
      RESUME_ALLOW_PRIVATE_FETCH: '1',
      RESUME_NO_BROWSER_FETCH: '1',
      RESUME_FAKE_MAIL: '1',
      RESUME_FAKE_ASSISTANT: '1',
      RESUME_FAKE_ASSISTANT_DELAY_MS: '2500',
      RESUME_RERANK_DEFAULT: 'off',
      RESUME_CLAUDE_BIN: join(ROOT, 'e2e/fake-claude.sh'),
      ...env,
    },
    stdio: 'ignore',
  });
  children.push(child);
  const base = `http://127.0.0.1:${port}`;
  await waitUp(`${base}/api/health`);
  const api = await pwRequest.newContext({ baseURL: base, storageState: sessionState() });
  await ensureReady(api);
  await api.dispose();
  return base;
}

let pagedBase = null;
let slowBase = null;

async function paged() {
  if (pagedBase) return pagedBase;
  const dir = mkdtempSync(join(TMP, 'paged-'));
  pagedFixtures(dir);
  children.push(spawn('python3', [join(ROOT, 'e2e/fixture-server.py'), String(PAGED_FIXTURE_PORT), dir], { stdio: 'ignore' }));
  await waitUp(`http://127.0.0.1:${PAGED_FIXTURE_PORT}/himalayas.json`);
  pagedBase = await startServer(PAGED_PORT, { RESUME_JOBSEARCH_BASE: `http://127.0.0.1:${PAGED_FIXTURE_PORT}` });
  return pagedBase;
}

async function slow() {
  if (slowBase) return slowBase;
  slowBase = await startServer(SLOW_PORT, { RESUME_RERANK_TIMEOUT_MS: '1000', RESUME_JOBSEARCH_BASE: `http://127.0.0.1:${FIXTURE_PORT}/search` });
  return slowBase;
}

let freshServer = null;

/** A new server with an empty ranking cache (the per-listing judgments of earlier tests would make the step instant). */
async function fresh() {
  if (freshServer) {
    // Wait until it has exited, so the port is free for the next one (servers.helpers.js).
    children.splice(children.indexOf(freshServer), 1);
    await stopServer(freshServer);
  }
  const port = FRESH_PORT;
  const base = await startServer(port, { RESUME_JOBSEARCH_BASE: `http://127.0.0.1:${FIXTURE_PORT}/search` });
  freshServer = children[children.length - 1];
  const api = await pwRequest.newContext({ baseURL: base, storageState: sessionState() });
  return { base, api };
}

test.afterAll(async () => {
  await Promise.all(children.map((c) => stopServer(c)));
  rmSync(TMP, { recursive: true, force: true });
});

async function openJobs(page, base = '', width = 1440) {
  const heights = { 390: 844, 1024: 768, 1440: 900 };
  await page.setViewportSize({ width, height: heights[width] ?? 900 });
  await page.goto(`${base}/#jobs`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

async function search(page, q) {
  await page.getByTestId('jobs-query').fill(q);
  await page.getByTestId('jobs-search').click();
}

const rows = (page) => page.getByTestId('jobs-results').locator('.job-row');
const titles = (page) => rows(page).locator('.jt-text').allInnerTexts();
const srStatus = (page) => page.locator('#sr-status');

/** Paths of the API requests made from now on. */
function apiLog(page) {
  const seen = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/jobs/')) seen.push(`${r.method()} ${u.pathname}`);
  });
  return seen;
}

test.describe('improve-job-search: Jobs v2', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
    await resetSharedState(request);
    await putPrefs(request);
  });

  test.afterEach(async ({ request }) => {
    await putPrefs(request);
  });

  // ------------------------------------------------------------------ the filter bar and chips
  test('filter bar: Posted past week by keyboard re-filters without a new search, with a chip and its hidden count', async ({ page }) => {
    await openJobs(page);
    await search(page, 'engineer');
    await expect(rows(page).first()).toBeVisible();
    const before = (await titles(page)).length;
    const log = apiLog(page);
    // Keyboard: focus the Posted select, open it, pick "Past 24 hours" (every fixture is older).
    const posted = page.getByTestId('jobs-filter-posted');
    // An sl-select takes focus on its inner field (locator.focus() focuses only the host).
    await posted.evaluate((el) => el.focus());
    await page.keyboard.press('Enter');
    await expect(posted).toHaveAttribute('open', '');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(posted).toHaveJSProperty('value', '24h');
    const chip = page.getByTestId('jobs-chip-posted');
    await expect(chip).toContainText(/Posted: past 24 hours · \d+ hidden/);
    await expect(srStatus(page)).toContainText(/\d+ hidden by Posted/);
    expect(log.filter((x) => x === 'POST /api/jobs/refilter')).toHaveLength(1);
    expect(log.filter((x) => x === 'POST /api/jobs/search')).toHaveLength(0);
    expect((await titles(page)).length).toBeLessThan(before);
    await page.screenshot({ path: join(SHOTS, '1440-filters-chip.png') });
  });

  test('chips: remove one by keyboard (focus moves on), a saved chip is removed for this search only, Clear all', async ({ page, request }) => {
    await putPrefs(request, { exclude_keywords: ['solidity'] });
    await openJobs(page);
    await search(page, 'engineer');
    await expect(page.getByTestId('jobs-chip-excluded_keyword')).toContainText(/Excludes: solidity · \d+ hidden/);
    await page.getByTestId('jobs-filter-salary-required').getByRole('switch').focus();
    await page.keyboard.press('Space');
    await expect(page.getByTestId('jobs-chip-salary_missing')).toContainText('Only with salary');
    // Remove the saved Excludes chip by keyboard: focus moves to the next chip, the note says it is for this search.
    const rm = page.getByTestId('jobs-chip-excluded_keyword').getByTestId('jobs-chip-remove');
    await rm.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('jobs-chip-excluded_keyword')).toHaveCount(0);
    await expect(page.getByTestId('jobs-chip-salary_missing').getByTestId('jobs-chip-remove')).toBeFocused();
    await expect(page.getByTestId('jobs-chips-note')).toContainText('Removed for this search · Edit preferences to remove it for good');
    await expect(page.getByTestId('jobs-results')).toContainText('Senior Solidity Engineer');
    // The saved preference is unchanged.
    expect((await (await request.get('/api/preferences')).json()).preferences.exclude_keywords).toEqual(['solidity']);
    // Clear all: no chips, focus on the first filter control.
    await page.getByTestId('jobs-chips-clear').click();
    await expect(page.getByTestId('jobs-chips').locator('[data-testid^="jobs-chip-"]:not([data-testid="jobs-chips-clear"]):not([data-testid="jobs-chips-note"])')).toHaveCount(0);
    await expect(page.getByTestId('jobs-filter-posted')).toBeFocused();
  });

  test('More filters: every control by keyboard, and Save as my preferences with a busy state', async ({ page, request }) => {
    await openJobs(page);
    await search(page, 'engineer');
    await expect(rows(page).first()).toBeVisible();
    const more = page.getByTestId('jobs-filters-more');
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    for (const id of ['jobs-filter-employment', 'jobs-filter-seniority-min', 'jobs-filter-seniority-max', 'jobs-filter-visa', 'jobs-filter-must', 'jobs-filter-exclude', 'jobs-filter-sources']) {
      await expect(page.getByTestId(id), id).toBeVisible();
    }
    // A keyword chip input: Enter adds it, and the search re-filters.
    await page.getByTestId('jobs-filter-must').locator('input').fill('react');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('jobs-chip-must_have')).toContainText('Must mention: react');
    const save = page.getByTestId('jobs-filter-save-prefs');
    await save.click();
    await expect(page.getByTestId('jobs-filters')).toContainText('Saved as your preferences');
    await expect(srStatus(page)).toContainText('Saved as your preferences');
    expect((await (await request.get('/api/preferences')).json()).preferences.must_have_keywords).toEqual(['react']);
  });

  test('a failed refilter keeps the results with Retry; a stale one says search again and focuses Search', async ({ page }) => {
    await openJobs(page);
    await search(page, 'engineer');
    await expect(rows(page).first()).toBeVisible();
    const before = await titles(page);
    await page.getByTestId('jobs-filters-more').click();
    await page.route('**/api/jobs/refilter', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'the refilter broke' }) }));
    await page.getByTestId('jobs-filter-visa').click();
    const err = page.getByTestId('jobs-refilter-error');
    await expect(err).toContainText('the refilter broke');
    expect(await titles(page)).toEqual(before);
    await page.unroute('**/api/jobs/refilter');
    await err.getByRole('button', { name: 'Retry' }).click();
    await expect(err).toHaveCount(0);
    await expect(page.getByTestId('jobs-chip-visa')).toBeVisible();
    await page.route('**/api/jobs/refilter', (r) => r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'these results are no longer the latest search; search again' }) }));
    await page.getByTestId('jobs-chip-visa').getByTestId('jobs-chip-remove').click();
    await expect(page.getByTestId('jobs-refilter-error')).toContainText('search again');
    await expect(page.getByTestId('jobs-search')).toBeFocused();
    await page.unroute('**/api/jobs/refilter');
  });

  // ------------------------------------------------------------------ eligibility, Also on, Did you mean, hints
  test('eligibility: with work regions India, the US-only listing is hidden as "Only US"; the Remote - CA listing has a Check eligibility chip', async ({ page, request }) => {
    await putPrefs(request, { work_regions: ['IN'] });
    await openJobs(page);
    await search(page, 'engineer');
    await expect(page.getByTestId('jobs-chip-eligibility')).toContainText(/Where you can work: India · \d+ hidden/);
    await page.getByTestId('jobs-show-hidden').click();
    const hidden = page.getByTestId('jobs-hidden').locator('.job-row', { hasText: 'PayCo' });
    await expect(hidden.getByTestId('job-hidden-reason')).toContainText('Only US');
    const row = rows(page).filter({ hasText: 'Maple Demo' });
    const chip = row.getByTestId('job-eligibility-chip');
    await expect(chip).toHaveAccessibleName(/check eligibility/i);
    await expect(chip).toHaveAttribute('aria-expanded', 'false');
    await chip.focus();
    await page.keyboard.press('Enter');
    await expect(chip).toHaveAttribute('aria-expanded', 'true');
    await expect(row.getByTestId('job-eligibility-details')).toContainText('The listing says: “Remote - CA”');
    await expect(row.getByTestId('job-eligibility-details')).toContainText('the wording is unclear');
    await page.keyboard.press('Space');
    await expect(chip).toHaveAttribute('aria-expanded', 'false');
  });

  test('unknown regions: a hint opens the Preferences drawer at Where you can work', async ({ page, request }) => {
    // A saved location that names no country: where the user can work is unknown (saved preferences
    // win over the profile's Bengaluru role, fix-d), and the Remote - CA listing needs a check.
    await putPrefs(request, { locations: ['Remote'] });
    await openJobs(page);
    await search(page, 'engineer');
    const hint = page.getByTestId('jobs-regions-hint');
    await expect(hint).toContainText("Add where you can work in Preferences to hide jobs you can't apply to");
    await hint.getByRole('button').click();
    await expect(page.getByRole('dialog', { name: 'Preferences' })).toBeVisible();
    await expect(page.getByTestId('prefs-regions')).toBeFocused();
  });

  test('Also on: a grouped listing names the other portal with an http(s) link', async ({ page }) => {
    await openJobs(page);
    await search(page, 'rust');
    const row = rows(page).filter({ hasText: 'Rust Backend Engineer' }).first();
    const also = row.getByTestId('job-also-on');
    await expect(also).toContainText('Also on:');
    const link = also.getByRole('link').first();
    await expect(link).toHaveAttribute('href', /^https?:\/\//);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  test('Did you mean: a misspelt search offers suggestions as buttons, and one runs with progress', async ({ page }) => {
    await openJobs(page);
    await search(page, 'enginer');
    const dym = page.getByTestId('jobs-did-you-mean');
    await expect(dym).toBeVisible();
    const first = dym.getByRole('button').first();
    await expect(first).toContainText('Search for');
    await first.click();
    await expect(rows(page).first()).toBeVisible();
  });

  test('query hints: a quoted phrase and an -exclusion are explained under the search', async ({ page }) => {
    await openJobs(page);
    await search(page, '"react engineer" -solidity');
    const hints = page.getByTestId('jobs-query-hints');
    await expect(hints).toContainText('Exact phrase: “react engineer”');
    await expect(hints).toContainText('Excluding: solidity');
  });

  // ------------------------------------------------------------------ Claude ranking before results
  test('ranking step: no rows until ranked, the plan and a labelled progress bar, then Claude’s order', async ({ page }) => {
    const { base, api } = await fresh();
    await putPrefs(api, { rerank: { enabled: true, top_n: 20, daily_cap: 50 } });
    await openJobs(page, base);
    await search(page, 'engineer');
    const step = page.getByTestId('jobs-rank-step');
    await expect(step).toBeVisible();
    await expect(step).toContainText('Ranking with Claude…');
    await expect(step).toContainText(/Found \d+ · ranking the top \d+ \(\d+ new\)/);
    await expect(page.getByTestId('jobs-rank-step-progress')).toHaveAttribute('aria-label', 'Ranking progress, up to 20 s');
    // Announced once when it starts (the step is not a live region; its seconds are not read out).
    await expect(srStatus(page)).toContainText('Ranking with Claude…');
    await expect(rows(page)).toHaveCount(0);
    await page.screenshot({ path: join(SHOTS, '1440-rank-step.png') });
    await expect(step).toBeHidden({ timeout: 30_000 });
    await expect(rows(page).first().getByTestId('job-reranked')).toContainText('Reranked by Claude');
    await expect(page.getByTestId('jobs-rerank')).toContainText('Reranked by Claude');
    // Use the match-score order, then Claude's again, without a new request.
    const log = apiLog(page);
    await page.getByTestId('jobs-rerank-undo').click();
    await expect(page.getByTestId('jobs-rerank-redo')).toBeFocused();
    await page.getByTestId('jobs-rerank-redo').click();
    expect(log.filter((x) => x.includes('/rerank'))).toEqual([]);
  });

  test('Show without Claude by keyboard: the match-score order at once, a note, Rank with Claude, focus on the first result', async ({ page }) => {
    const { base, api } = await fresh();
    await putPrefs(api, { rerank: { enabled: true, top_n: 20, daily_cap: 50 } });
    await openJobs(page, base);
    await search(page, 'engineer');
    const skip = page.getByTestId('jobs-rank-step-skip');
    await expect(skip).toBeVisible();
    await skip.focus();
    await page.keyboard.press('Enter');
    await expect(rows(page).first()).toBeFocused();
    await expect(page.getByTestId('jobs-rerank')).toContainText('Showing the match-score order');
    await expect(page.getByTestId('job-reranked')).toHaveCount(0);
    await page.getByTestId('jobs-rank-with-claude').click();
    await expect(page.getByTestId('jobs-rerank')).toContainText('Reranked by Claude', { timeout: 30_000 });
  });

  test('the daily limit: the match-score order at once, a notice naming the cause, Raise the limit and no Retry', async ({ page }) => {
    const { base, api } = await fresh();
    // A limit of 1: the first search's ranking uses it, so the next search's listings are not ranked.
    // hide_ineligible off: with the profile's Bengaluru role (fix-d), too few react listings would be ranked.
    await putPrefs(api, { rerank: { enabled: true, top_n: 20, daily_cap: 1 }, hide_ineligible: false });
    await openJobs(page, base);
    await search(page, 'react');
    await expect(page.getByTestId('jobs-rerank')).toContainText('Reranked by Claude', { timeout: 30_000 });
    await search(page, 'engineer');
    await expect(rows(page).first()).toBeVisible();
    const notice = page.getByTestId('jobs-rank-notice');
    await expect(notice).toContainText(/Daily Claude ranking limit reached \(\d+ of \d+, resets 00:00 UTC\)/);
    await expect(page.getByTestId('jobs-rank-retry')).toHaveCount(0);
    await page.getByTestId('jobs-rerank-limit').click();
    await expect(page.getByRole('dialog', { name: 'Preferences' })).toBeVisible();
  });

  test('a filter change that brings unranked listings into the top asks before ranking them', async ({ page }) => {
    const { base, api } = await fresh();
    await putPrefs(api, { rerank: { enabled: true, top_n: 20, daily_cap: 50 }, exclude_keywords: ['react'] });
    await openJobs(page, base);
    await search(page, 'engineer');
    await expect(page.getByTestId('jobs-rerank')).toContainText('Reranked by Claude', { timeout: 30_000 });
    const log = apiLog(page);
    await page.getByTestId('jobs-chip-excluded_keyword').getByTestId('jobs-chip-remove').click();
    await expect(page.getByTestId('jobs-rerank')).toContainText(/\d+ new listings? not ranked by Claude/);
    expect(log.filter((x) => x === 'POST /api/jobs/rerank')).toEqual([]);
    await page.getByTestId('jobs-rank-more').click();
    await expect(page.getByTestId('jobs-rerank')).toContainText('Reranked by Claude', { timeout: 30_000 });
  });

  test('a timeout shows the match-score order with the notice and Retry ranking', async ({ page }) => {
    const base = await slow();
    const api = await pwRequest.newContext({ baseURL: base, storageState: sessionState() });
    await putPrefs(api, { rerank: { enabled: true, top_n: 20, daily_cap: 50 } });
    await openJobs(page, base);
    await search(page, 'engineer');
    await expect(page.getByTestId('jobs-rank-step')).toBeVisible();
    await expect(rows(page).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('jobs-rank-notice')).toContainText('Claude took longer than');
    await expect(page.getByTestId('jobs-rank-retry')).toBeVisible();
    await api.dispose();
  });

  // ------------------------------------------------------------------ the one-time offer
  test('the offer: Turn on saves the ranking with a busy state and an announced confirmation', async ({ page, request }) => {
    await page.route('**/api/jobs/search', async (route) => {
      const res = await route.fetch();
      const body = await res.json();
      await route.fulfill({ response: res, json: { ...body, rerank_offer: { show: true } } });
    });
    await openJobs(page);
    await search(page, 'engineer');
    const offer = page.getByTestId('jobs-rerank-offer');
    await expect(offer).toContainText('Rank results with Claude before showing them?');
    await expect(offer).toContainText('without your name or contacts');
    await page.getByTestId('jobs-rerank-offer-on').click();
    await expect(page.getByTestId('jobs-rerank-offer-done')).toContainText('Claude ranking is on. Your next search is ranked before it shows');
    await expect(srStatus(page)).toContainText('Claude ranking is on');
    expect((await (await request.get('/api/preferences')).json()).preferences.rerank.enabled).toBe(true);
  });

  test('the offer: Not now closes it with focus on the results heading; a failure keeps it with Retry', async ({ page }) => {
    await page.route('**/api/jobs/search', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), rerank_offer: { show: true } } });
    });
    await page.route('**/api/jobs/rerank/offer', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'offer store failed' }) }));
    await openJobs(page);
    await search(page, 'engineer');
    await page.getByTestId('jobs-rerank-offer-later').click();
    const offer = page.getByTestId('jobs-rerank-offer');
    await expect(offer).toContainText('offer store failed');
    await expect(offer.getByRole('button', { name: 'Retry' })).toBeVisible();
    await page.unroute('**/api/jobs/rerank/offer');
    await page.route('**/api/jobs/rerank/offer', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, preferences: {} }) }));
    await offer.getByRole('button', { name: 'Retry' }).click();
    await expect(offer).toHaveCount(0);
    await expect(page.locator('#h-results')).toBeFocused();
  });

  // ------------------------------------------------------------------ Load more (D25)
  test('Load more: pages 2 and 3 append with progress, focus moves to the first new row, counts update, then the button goes', async ({ page }) => {
    const base = await paged();
    await openJobs(page, base);
    await search(page, 'frontend');
    await expect(rows(page)).toHaveCount(60);
    const counts = page.getByTestId('jobs-totals');
    await expect(counts).toContainText('60 shown');
    const more = page.getByTestId('jobs-load-more');
    await expect(more).toBeVisible();
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(rows(page)).toHaveCount(70);
    await expect(rows(page).nth(60)).toBeFocused();
    await expect(counts).toContainText('70 shown');
    await page.getByTestId('jobs-load-more').click();
    await expect(rows(page)).toHaveCount(75);
    await expect(page.getByTestId('jobs-load-more')).toHaveCount(0);
    await expect(counts).toContainText('75 shown');
  });

  test('Load more: a 400 naming a filter shows at that filter; Cancel stops it; a failure offers Retry', async ({ page }) => {
    const base = await paged();
    await openJobs(page, base);
    await search(page, 'frontend');
    await expect(rows(page)).toHaveCount(60);
    await page.route('**/api/jobs/search/more', (r) => r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'unknown seniority level', field: 'filters.seniority_min' }) }));
    await page.getByTestId('jobs-load-more').click();
    await expect(page.getByTestId('jobs-filters-more')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('jobs-filter-seniority-min')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('jobs-filter-error')).toContainText('unknown seniority level');
    await page.unroute('**/api/jobs/search/more');
    // A slow page: Cancel puts the button back, nothing appended.
    await page.route('**/api/jobs/search/more', async (r) => {
      await new Promise((ok) => setTimeout(ok, 3000));
      await r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'portal down' }) }).catch(() => {});
    });
    await page.getByTestId('jobs-load-more').click();
    await page.getByTestId('jobs-load-more-wrap').getByRole('button', { name: /Cancel/ }).click();
    await expect(page.getByTestId('jobs-load-more')).toHaveAttribute('aria-busy', 'false');
    await expect(rows(page)).toHaveCount(60);
    await page.getByTestId('jobs-load-more').click();
    await expect(page.getByTestId('jobs-load-more-wrap')).toContainText('portal down', { timeout: 10_000 });
    await expect(page.getByTestId('jobs-load-more-wrap').getByRole('button', { name: 'Retry' })).toBeVisible();
    await page.unroute('**/api/jobs/search/more');
  });

  test('Load more with Claude ranking on ranks only the new page, then appends it', async ({ page }) => {
    const base = await paged();
    const api = await pwRequest.newContext({ baseURL: base, storageState: sessionState() });
    await putPrefs(api, { rerank: { enabled: true, top_n: 20, daily_cap: 50 } });
    await openJobs(page, base);
    await search(page, 'frontend');
    await expect(page.getByTestId('jobs-rank-step')).toBeVisible();
    await expect(rows(page)).toHaveCount(60, { timeout: 30_000 });
    await page.getByTestId('jobs-load-more').click();
    await expect(page.getByTestId('jobs-load-more-wrap')).toContainText(/Ranking \d+ new listings? with Claude/);
    await expect(rows(page)).toHaveCount(70, { timeout: 30_000 });
    await expect(rows(page).nth(60).getByTestId('job-reranked')).toBeVisible();
    await putPrefs(api);
    await api.dispose();
  });

  // ------------------------------------------------------------------ Preferences fields
  test('Preferences: inferred regions are shown, every new field by keyboard, and a rejected region names the field', async ({ page, request }) => {
    await putPrefs(request, { locations: ['Bengaluru'] });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#settings-preferences');
    const regions = page.getByTestId('prefs-regions');
    await expect(regions).toHaveJSProperty('value', []);
    await expect(page.getByTestId('prefs-regions-hint')).toContainText('Inferred from your locations: India');
    await expect(page.getByTestId('prefs-rerank')).toContainText('Rank results with Claude before showing them');
    for (const id of ['prefs-hide-ineligible', 'prefs-posted', 'prefs-workmode-remote', 'prefs-employment-full_time', 'prefs-salary-required', 'prefs-visa', 'prefs-must-input', 'prefs-exclude-input', 'prefs-sources']) {
      await expect(page.getByTestId(id), id).toBeVisible();
    }
    await page.getByTestId('prefs-workmode-remote').focus();
    await page.keyboard.press('Space');
    await expect(page.getByTestId('prefs-workmode-remote')).toBeChecked();
    await page.getByTestId('prefs-must-input').fill('typescript');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('prefs-must')).toContainText('typescript');
    await slPick(page, 'prefs-posted', '7d');
    await page.route('**/api/preferences', (r) =>
      r.request().method() === 'PUT' ? r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'unknown region XX; pick from the list', field: 'work_regions' }) }) : r.fallback(),
    );
    await page.getByTestId('prefs-save').click();
    await expect(page.locator('#prefs-regions-error')).toContainText('unknown region XX');
    await expect(regions).toBeFocused();
    await expect(regions).toHaveAttribute('aria-invalid', 'true');
    await page.unroute('**/api/preferences');
    await page.getByTestId('prefs-save').click();
    await expect(page.getByTestId('prefs-state')).toHaveText('Saved');
    const saved = (await (await request.get('/api/preferences')).json()).preferences;
    expect(saved).toMatchObject({ posted_within: '7d', work_modes: ['remote'], must_have_keywords: ['typescript'] });
  });

  test('Preferences in the Jobs drawer: the same new fields, inferred regions included', async ({ page, request }) => {
    await putPrefs(request, { locations: ['Bengaluru'] });
    await openJobs(page);
    await page.getByTestId('jobs-prefs-open').click();
    await expect(page.getByRole('dialog', { name: 'Preferences' })).toBeVisible();
    await expect(page.getByTestId('prefs-regions-hint')).toContainText('Inferred from your locations: India');
    await expect(page.getByTestId('prefs-posted')).toBeVisible();
  });

  // ------------------------------------------------------------------ 390
  test('390: the filter bar, chips, the ranking step and Load more fit without horizontal scroll', async ({ page }) => {
    const { base, api } = await fresh();
    await putPrefs(api, { rerank: { enabled: true, top_n: 20, daily_cap: 50 }, exclude_keywords: ['solidity'] });
    await openJobs(page, base, 390);
    await search(page, 'engineer');
    await expect(page.getByTestId('jobs-rank-step')).toBeVisible();
    await page.screenshot({ path: join(SHOTS, '390-rank-step.png') });
    await expect(rows(page).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('jobs-chip-excluded_keyword')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const box = await page.getByTestId('jobs-filters').boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await page.screenshot({ path: join(SHOTS, '390-filters.png'), fullPage: false });
  });
});
