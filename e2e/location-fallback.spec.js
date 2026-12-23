// fix-d: "in jobs, why it doesn't make sure to match my location preferences". A fresh user whose
// profile says Bengaluru, with no saved job preferences, gets listings they can apply to: US-only,
// EU-only and on-site-elsewhere listings are hidden by default (with the hidden count and a way to
// show them), the results say where the regions came from, and a saved "Where you can work" wins on
// the next search and on a refilter of the current results.
//
// Own servers (ports in the fix-d range unless HUD_LOC_PORT is set): a fixture server with one
// generated Arbeitnow feed (a fictional mix of India, remote-worldwide, US-only, EU, APAC and
// on-site listings) and a `resume serve` whose workspace has the fictional Jordan Sample profile
// with basics.location = "Bengaluru".
import { test, expect, request as pwRequest } from '@playwright/test';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { slPick } from './sl.helpers.js';
import { authed, sessionState, stopServer } from './servers.helpers.js';
import { ensureReady } from './tutorials.helpers.js';

const ROOT = new URL('..', import.meta.url).pathname;
const PORT = Number(process.env.HUD_LOC_PORT || 8947);
const FIXTURE_PORT = PORT + 1;
const TMP = mkdtempSync(join(tmpdir(), 'bm-loc-e2e-'));
const children = [];
let base = null;

/** [company, location, remote, kept for a user in India] */
const MIX = [
  ['Lotus Demo', 'Bengaluru, India', false, true],
  ['Banyan Demo', 'Bangalore', false, true],
  ['Globe Demo', 'Remote (Worldwide)', true, true],
  ['Pacific Demo', 'Remote (APAC)', true, true],
  ['Monsoon Demo', 'Remote - India, Singapore', true, true],
  ['Liberty Demo', 'Remote (US only)', true, false],
  ['Euro Demo', 'Remote (EU)', true, false],
  ['Spree Demo', 'Berlin, Germany', false, false],
];
const KEPT = MIX.filter((m) => m[3]).map((m) => m[0]);
const HIDDEN = MIX.filter((m) => !m[3]).map((m) => m[0]);

function fixtures(dir) {
  const day = Math.floor(Date.now() / 1000) - 86_400;
  const data = MIX.map(([company, location, remote], i) => ({
    slug: `loc-${i}`,
    title: 'Frontend Engineer',
    company_name: company,
    location,
    remote,
    url: `https://example.test/loc/${i}`,
    description: `<p>${company} builds React and TypeScript interfaces. Fictional listing for the location test.</p>`,
    tags: ['React'],
    job_types: ['full time'],
    created_at: day - i * 60,
  }));
  writeFileSync(join(dir, 'arbeitnow.json'), JSON.stringify({ data, links: { next: null } }));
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

async function server() {
  if (base) return base;
  const dir = mkdtempSync(join(TMP, 'feed-'));
  fixtures(dir);
  children.push(spawn('python3', [join(ROOT, 'e2e/fixture-server.py'), String(FIXTURE_PORT), dir], { stdio: 'ignore' }));
  await waitUp(`http://127.0.0.1:${FIXTURE_PORT}/arbeitnow.json`);
  const ws = mkdtempSync(join(TMP, 'ws-'));
  const profile = readFileSync(join(ROOT, 'tests/fixtures/apply/profile.toml'), 'utf8').replace('location = "Springfield, Illinois"', 'location = "Bengaluru"');
  writeFileSync(join(ws, 'profile.toml'), profile);
  copyFileSync(join(ROOT, 'tests/fixtures/lexicon.txt'), join(ws, 'lexicon.txt'));
  children.push(
    spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(PORT), '--workspace', ws], {
      env: {
        ...process.env,
        RESUME_SCHEDULER: 'off',
        RESUME_ALLOW_PRIVATE_FETCH: '1',
        RESUME_NO_BROWSER_FETCH: '1',
        RESUME_FAKE_MAIL: '1',
        RESUME_FAKE_ASSISTANT: '1',
        RESUME_RERANK_DEFAULT: 'off',
        RESUME_CLAUDE_BIN: join(ROOT, 'e2e/fake-claude.sh'),
        RESUME_JOBSEARCH_BASE: `http://127.0.0.1:${FIXTURE_PORT}`,
      },
      stdio: 'ignore',
    }),
  );
  base = `http://127.0.0.1:${PORT}`;
  await waitUp(`${base}/api/health`);
  const api = await pwRequest.newContext({ baseURL: base, storageState: sessionState() });
  await ensureReady(api);
  await api.dispose();
  return base;
}

test.afterAll(async () => {
  await Promise.all(children.map((c) => stopServer(c)));
  rmSync(TMP, { recursive: true, force: true });
});

const rows = (page) => page.getByTestId('jobs-results').locator('.job-row');

async function searchJobs(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${base}/?v=${Date.now()}#jobs`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('jobs-query').fill('frontend');
  await page.getByTestId('jobs-search').click();
  await expect(rows(page).first()).toBeVisible({ timeout: 30_000 });
}

async function expectShown(page, shown, gone) {
  const results = page.getByTestId('jobs-results');
  for (const c of shown) await expect(results).toContainText(c);
  for (const c of gone) await expect(results).not.toContainText(c);
}

test.describe.serial('fix-d: job location matching', () => {
  test.beforeAll(async () => {
    await server();
  });

  test('no saved preferences: the profile location (Bengaluru) hides US-only, EU-only and on-site-elsewhere listings, and says so', async ({ page }) => {
    const api = await pwRequest.newContext({ baseURL: base, storageState: sessionState() });
    const prefs = await (await api.get('/api/preferences')).json();
    expect(prefs.saved).toBe(false);
    expect(prefs.preferences.locations).toEqual([]);
    expect(prefs.preferences.work_regions).toEqual([]);
    expect(prefs.regions_in_use).toEqual({ codes: ['IN'], basis: 'profile_location', place: 'Bengaluru' });
    await api.dispose();

    await searchJobs(page);
    await expectShown(page, KEPT, HIDDEN);
    const notice = page.getByTestId('jobs-regions-notice');
    await expect(notice).toContainText('Showing jobs you can apply to from India (from your profile location, Bengaluru).');
    await expect(page.getByTestId('jobs-regions-hint')).toHaveCount(0);
    // The hidden count, and the reasons in the listing's own words.
    await expect(page.getByTestId('jobs-chip-eligibility')).toContainText('3 hidden');
    await page.getByTestId('jobs-show-hidden').click();
    const hidden = page.getByTestId('jobs-hidden');
    await expect(hidden.locator('.job-row', { hasText: 'Liberty Demo' }).getByTestId('job-hidden-reason')).toContainText('Only US');
    await expect(hidden.locator('.job-row', { hasText: 'Spree Demo' }).getByTestId('job-hidden-reason')).toContainText('On-site in Berlin, Germany');
    // Show anyway, for this search only.
    await page.getByTestId('jobs-chip-eligibility').getByTestId('jobs-chip-remove').click();
    await expectShown(page, [...KEPT, ...HIDDEN], []);
    // Change: the drawer opens at "Where you can work", which says where the regions come from.
    await searchJobs(page);
    await notice.getByRole('button', { name: 'Change' }).click();
    await expect(page.getByRole('dialog', { name: 'Preferences' })).toBeVisible();
    await expect(page.getByTestId('prefs-regions')).toBeFocused();
    await expect(page.getByTestId('prefs-regions-hint')).toContainText('From your profile location (Bengaluru): India');
  });

  test('a saved "Where you can work" wins: the drawer save searches again, and a refilter applies a later save', async ({ page }) => {
    await searchJobs(page);
    await page.getByTestId('jobs-prefs-open').click();
    const drawer = page.getByRole('dialog', { name: 'Preferences' });
    await expect(drawer).toBeVisible();
    // A multiple select: open it, pick Germany, close it (slPick is for single selects).
    const regions = page.getByTestId('prefs-regions');
    await regions.locator('[part~="combobox"]').click();
    await expect(regions).toHaveAttribute('open', '');
    await regions.locator('sl-option[value="DE"]').click();
    await expect(regions).toHaveJSProperty('value', ['DE']);
    await regions.locator('[part~="combobox"]').click();
    await expect(regions).not.toHaveAttribute('open', '');
    await page.getByTestId('jobs-prefs-foot').getByTestId('prefs-save').click();
    await expect(page.getByTestId('jobs-prefs-change')).toContainText(/\d+ now hidden/);
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    // Germany only: Berlin and the EU listing show; India and the US-only one are hidden.
    await expectShown(page, ['Spree Demo', 'Euro Demo', 'Globe Demo'], ['Lotus Demo', 'Liberty Demo']);
    await expect(page.getByTestId('jobs-regions-notice')).toHaveCount(0);
    const api = await pwRequest.newContext({ baseURL: base, storageState: sessionState() });
    expect((await (await api.get('/api/preferences')).json()).preferences.work_regions).toEqual(['DE']);

    // Saved elsewhere (Settings, another tab): the next refilter of these results uses it.
    expect((await api.put('/api/preferences', { data: { work_regions: ['IN'] } })).ok()).toBeTruthy();
    const seen = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (u.pathname.startsWith('/api/jobs/')) seen.push(`${r.method()} ${u.pathname}`);
    });
    await slPick(page, 'jobs-filter-posted', '30d');
    await expectShown(page, ['Lotus Demo', 'Pacific Demo'], ['Spree Demo', 'Euro Demo', 'Liberty Demo']);
    expect(seen).toContain('POST /api/jobs/refilter');
    expect(seen).not.toContain('POST /api/jobs/search');

    // Back to nothing saved: the profile fallback again.
    expect((await api.put('/api/preferences', { data: {} })).ok()).toBeTruthy();
    await api.dispose();
  });
});
