// job-index phases B and E: the Jobs index status line (Build index in the Jobs empty state on an empty index,
// Refresh now with progress, the short line with its info tip), searches that read the index,
// Settings' refresh interval, and the Aggregators section (fake Adzuna and Jooble on the fixture
// server, keys in the keyring mock via RESUME_FAKE_KEYCHAIN=1: save, test, attribution on
// cards, remove). Every aggregator call carries only the words, the place and the fake key.
//
// Own servers: the fixture server at HUD_INDEX_B_PORT + 1 and a `resume serve` on the fictional
// Jordan Sample profile at HUD_INDEX_B_PORT (default 8734). INDEX_SHOTS=<dir> saves screenshots at
// 1440, 1280, 1024 and 400.
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authed, stopServer, waitForServer } from './servers.helpers.js';
import { ensureReady } from './tutorials.helpers.js';

const ROOT = new URL('..', import.meta.url).pathname;
const PORT = Number(process.env.HUD_INDEX_B_PORT || 8734);
const FIXTURE_PORT = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const FIXTURES = `http://127.0.0.1:${FIXTURE_PORT}`;
const SHOTS = process.env.INDEX_SHOTS || '';
const FEED_UA = 'resume-hud/0.1 (local job search tool; feed reader)';

test.describe.configure({ mode: 'serial' });
test.use({ baseURL: BASE });

let hud = null;
let fx = null;
let ws = null;

test.beforeAll(async ({ request }) => {
  fx = spawn('python3', [join(ROOT, 'e2e/fixture-server.py'), String(FIXTURE_PORT), join(ROOT, 'tests/fixtures/jobs')], { stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${FIXTURES}/search/remotive.json`)).ok) break;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  ws = mkdtempSync(join(tmpdir(), 'bm-index-b-e2e-'));
  // Jordan Sample (fictional), in Bengaluru: the fixture boards' India roles are where they can work.
  writeFileSync(join(ws, 'profile.toml'), readFileSync(join(ROOT, 'tests/fixtures/apply/profile.toml'), 'utf8').replace('location = "Springfield, Illinois"', 'location = "Bengaluru"'));
  copyFileSync(join(ROOT, 'tests/fixtures/lexicon.txt'), join(ws, 'lexicon.txt'));
  hud = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(PORT), '--workspace', ws], {
    env: {
      ...process.env,
      RESUME_SCHEDULER: 'off',
      RESUME_FAKE_KEYCHAIN: '1',
      RESUME_ALLOW_PRIVATE_FETCH: '1',
      RESUME_NO_BROWSER_FETCH: '1',
      RESUME_FAKE_MAIL: '1',
      RESUME_FAKE_ASSISTANT: '1',
      RESUME_RERANK_DEFAULT: 'off',
      RESUME_CLAUDE_BIN: join(ROOT, 'e2e/fake-claude.sh'),
      FAKE_CLAUDE_STATE_DIR: ws,
      RESUME_JOBSEARCH_BASE: `${FIXTURES}/search`,
      RESUME_COMPANY_SEED: join(ROOT, 'tests/fixtures/companies-seed.toml'),
    },
    stdio: 'ignore',
  });
  await waitForServer(hud, BASE, 'job-index-b');
  await ensureReady(request);
  await fetch(`${FIXTURES}/_requests`, { method: 'DELETE' });
});

test.afterAll(async () => {
  await stopServer(hud);
  await stopServer(fx);
  if (ws) rmSync(ws, { recursive: true, force: true });
});


async function go(page, hash, width = 1440) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`/#${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

async function shot(page, name, locator) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const width of [1440, 1280, 1024, 400]) {
    await page.setViewportSize({ width, height: 900 });
    await locator.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SHOTS, `${name}-${width}.png`), fullPage: false });
    const overflow = await page.evaluate(() => document.scrollingElement.scrollWidth - window.innerWidth);
    expect(overflow, `${name} at ${width}`).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

const ADZUNA = ['fake-app-id', 'fake-app-key-0123'];
const JOOBLE = 'fake-jooble-key-4567';

test('an empty index offers to build it; the refresh shows progress, then the short status line', async ({ page }) => {
  await go(page, 'jobs');
  const status = page.getByTestId('jobs-index');
  // desktop-first-run D9: the offer is merged into the Jobs empty state, as a secondary action.
  const empty = page.getByTestId('jobs-empty-start');
  const build = empty.getByRole('button', { name: 'Build index' });
  await expect(build).toBeVisible();
  await shot(page, 'jobs-index-empty', empty);
  await build.click();
  await expect(status.getByTestId('index-line')).toContainText('jobs indexed · refreshed just now', { timeout: 60_000 });
  await expect(status.locator('hud-info-tip')).toBeAttached();
  await expect(status.getByTestId('index-refresh')).toHaveClass(/info/);
  await shot(page, 'jobs-index-line', status);
});

test('a search reads the index and says so; Refresh now joins and finishes', async ({ page }) => {
  await go(page, 'jobs');
  await page.getByTestId('jobs-query').fill('frontend');
  await page.getByTestId('jobs-search').click();
  const results = page.getByTestId('jobs-results');
  await expect(results.locator('.job-row').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('jobs-status')).toContainText('from your job index');
  await expect(results).toContainText('Nimbus Demo');
  const status = page.getByTestId('jobs-index');
  await status.getByTestId('index-refresh').click();
  await expect(status.getByTestId('index-line')).toBeVisible({ timeout: 60_000 });
  await shot(page, 'jobs-index-results', page.locator('#jobs-h1'));
});

test('Settings: the refresh interval saves at once', async ({ page }) => {
  await go(page, 'settings-sources');
  const sel = page.getByTestId('index-interval');
  await expect(sel).toBeVisible();
  await sel.click();
  await page.getByRole('option', { name: '12 h' }).click();
  await expect.poll(async () => (await (await fetch(`${BASE}/api/jobs/index/settings`, authed())).json()).interval_hours).toBe(12);
});

test('Aggregators: save, test and remove keys; cards carry the attribution', async ({ page }) => {
  await fetch(`${FIXTURES}/_aggregators`, { method: 'DELETE' });
  await go(page, 'settings-sources');
  const panel = page.getByTestId('aggregators-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('agg-careerjet')).toHaveCount(0);
  const jooble = panel.getByTestId('agg-jooble');
  await expect(jooble.getByTestId('agg-status')).toContainText('Off');
  await expect(jooble.getByTestId('agg-signup')).toHaveAttribute('href', 'https://in.jooble.org/api/about');
  await expect(panel.getByTestId('agg-location')).toHaveValue('Bengaluru');
  await shot(page, 'aggregators-off', panel);

  await jooble.getByLabel('API key').fill(JOOBLE);
  await jooble.getByTestId('agg-save').click();
  await expect(jooble.getByTestId('agg-status')).toContainText('system keychain');
  await expect(jooble.getByLabel('API key')).toHaveValue('');
  await jooble.getByTestId('agg-test').click();
  await expect(jooble.getByTestId('agg-result')).toContainText('2 listings');

  const adzuna = panel.getByTestId('agg-adzuna');
  await adzuna.getByLabel('Application ID').fill(ADZUNA[0]);
  await adzuna.getByLabel('Application key').fill('wrong-key');
  await adzuna.getByTestId('agg-save').click();
  await adzuna.getByTestId('agg-test').click();
  await expect(adzuna.getByTestId('agg-error')).toContainText('rejected');
  await adzuna.getByLabel('Application ID').fill(ADZUNA[0]);
  await adzuna.getByLabel('Application key').fill(ADZUNA[1]);
  await adzuna.getByTestId('agg-save').click();
  await adzuna.getByTestId('agg-test').click();
  await expect(adzuna.getByTestId('agg-result')).toContainText('3 listings');
  await shot(page, 'aggregators-on', panel);
  // No key is ever shown or sent back.
  const body = await (await fetch(`${BASE}/api/aggregators`, authed())).text();
  expect(body).not.toContain(JOOBLE);
  expect(body).not.toContain(ADZUNA[1]);

  // Their listings are in the index, with the attribution on the card.
  await go(page, 'jobs');
  await page.getByTestId('jobs-query').fill('react');
  await page.getByTestId('jobs-search').click();
  const results = page.getByTestId('jobs-results');
  await expect(results.getByTestId('job-attribution').first()).toBeVisible({ timeout: 30_000 });
  await expect(results.getByRole('link', { name: 'Jobs by Adzuna' }).first()).toHaveAttribute('href', 'https://www.adzuna.in/');
  await shot(page, 'jobs-attribution', results.getByTestId('job-attribution').first());

  // Every aggregator call: only the words, the place and the key; the feed agent; no cookie.
  const { calls } = await (await fetch(`${FIXTURES}/_aggregators`)).json();
  expect(calls.length).toBeGreaterThanOrEqual(3);
  for (const c of calls) {
    expect(c.ua).toBe(FEED_UA);
    expect(c.cookie).toBe(false);
    if (c.path.includes('adzuna')) expect(c.params).toEqual(['app_id', 'app_key', 'results_per_page', 'what', 'where']);
    else expect(c.params).toEqual(['keywords', 'location']);
  }

  await go(page, 'settings-sources');
  const j2 = page.getByTestId('aggregators-panel').getByTestId('agg-jooble');
  await expect(j2.getByTestId('agg-remove')).toHaveClass(/danger/);
  await j2.getByTestId('agg-remove').click();
  // Remove asks first: it closes the provider's listings.
  await expect(j2.getByTestId('agg-remove-cancel')).toBeVisible();
  await shot(page, 'aggregators-remove-confirm', j2);
  await j2.getByTestId('agg-remove-confirm').click();
  await expect(j2.getByTestId('agg-status')).toContainText('Off');
});
