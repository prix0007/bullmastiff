// job-index phase A: Settings → Job sources → Companies. The starter list (a fictional test seed,
// RESUME_COMPANY_SEED), Add company by link and by name with a confirm step, a name that is not
// found, pause, Remove with Undo, Refresh companies with progress, a failing board with Retry, and
// the Jobs search showing the stored company listings. Polite and private: every company-board
// request seen by the fixture server carries the generic feed User-Agent and no cookie or referrer.
//
// Own servers: the fixture server (tests/fixtures/jobs, fake Greenhouse / Lever / Ashby / Workable /
// SmartRecruiters boards under /search/) at HUD_INDEX_PORT + 1, and a `resume serve` on the
// fictional Jordan Sample profile at HUD_INDEX_PORT. INDEX_SHOTS=<dir> saves screenshots at 1440,
// 1280, 1024 and 400.
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stopServer, waitForServer } from './servers.helpers.js';
import { ensureReady } from './tutorials.helpers.js';

const ROOT = new URL('..', import.meta.url).pathname;
const PORT = Number(process.env.HUD_INDEX_PORT || 8730);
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
  ws = mkdtempSync(join(tmpdir(), 'bm-index-e2e-'));
  // Jordan Sample (fictional), in Bengaluru: the fixture boards' India roles are where they can work.
  writeFileSync(join(ws, 'profile.toml'), readFileSync(join(ROOT, 'tests/fixtures/apply/profile.toml'), 'utf8').replace('location = "Springfield, Illinois"', 'location = "Bengaluru"'));
  copyFileSync(join(ROOT, 'tests/fixtures/lexicon.txt'), join(ws, 'lexicon.txt'));
  hud = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(PORT), '--workspace', ws], {
    env: {
      ...process.env,
      RESUME_SCHEDULER: 'off',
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
  await waitForServer(hud, BASE, 'job-index');
  await ensureReady(request);
  await fetch(`${FIXTURES}/_requests`, { method: 'DELETE' });
});

test.afterAll(async () => {
  await stopServer(hud);
  await stopServer(fx);
  if (ws) rmSync(ws, { recursive: true, force: true });
});

async function open(page, width = 1440) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/#settings-sources');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  const panel = page.getByTestId('companies-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('company-row').first()).toBeVisible();
  return panel;
}

async function shot(page, name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const width of [1440, 1280, 1024, 400]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByTestId('companies-panel').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SHOTS, `${name}-${width}.png`), fullPage: false });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

const row = (panel, slug) => panel.locator(`[data-testid="company-row"][data-slug="${slug}"]`);

test('the starter list is grouped, searchable and filterable', async ({ page }) => {
  const panel = await open(page);
  await expect(panel.getByTestId('companies-count')).toHaveText('4 of 4 on');
  await expect(row(panel, 'nimbusdemo')).toContainText('Nimbus Demo');
  await expect(row(panel, 'nimbusdemo')).toContainText('Greenhouse');
  await expect(panel.getByRole('heading', { name: /India product/ })).toBeVisible();
  // Short visible copy; the long explanation is in the info tip.
  await expect(panel.locator('hud-info-tip').first()).toBeAttached();
  await panel.getByLabel('Find a company').fill('orbit');
  await expect(panel.getByTestId('company-row')).toHaveCount(1);
  await panel.getByLabel('Find a company').fill('');
  await expect(panel.getByTestId('company-row')).toHaveCount(4);
  await shot(page, 'companies-list');
});

test('Add company by link shows a confirm card and saves only on Add', async ({ page }) => {
  const panel = await open(page);
  const input = panel.getByLabel('Add a company');
  await input.fill('https://jobs.ashbyhq.com/lumendemo/a1b2c3d4-0000-4000-8000-000000000001');
  await input.press('Enter');
  const card = panel.getByTestId('company-confirm');
  await expect(card).toContainText('on Ashby');
  await expect(card).toContainText('2 open roles');
  await expect(row(panel, 'lumendemo')).toHaveCount(0);
  await shot(page, 'companies-confirm');
  await card.getByRole('button', { name: 'Add' }).click();
  await expect(row(panel, 'lumendemo')).toBeVisible();
  await expect(panel.getByTestId('companies-count')).toHaveText('5 of 5 on');
  await expect(input).toHaveValue('');
});

test('Add company by name probes the boards; an unknown name says what to do', async ({ page }) => {
  const panel = await open(page);
  const input = panel.getByLabel('Add a company');
  await input.fill('Monsoon Demo');
  await panel.getByRole('button', { name: 'Find' }).click();
  const card = panel.getByTestId('company-confirm');
  await expect(card).toContainText('Monsoon Demo');
  await expect(card).toContainText('SmartRecruiters');
  await card.getByRole('button', { name: 'Cancel' }).click();
  await expect(card).toHaveCount(0);
  await expect(input).toBeFocused();
  await input.fill('Nobody Demo Company');
  await input.press('Enter');
  const err = panel.getByTestId('company-add-error');
  await expect(err).toContainText('No public job board');
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await shot(page, 'companies-not-found');
  await input.fill('https://www.linkedin.com/company/acme');
  await input.press('Enter');
  await expect(err).toContainText('LinkedIn');
});

test('pause, then Remove with Undo', async ({ page }) => {
  const panel = await open(page);
  const orbit = row(panel, 'orbitdemo');
  const sw = orbit.getByTestId('company-switch');
  await sw.click();
  await expect(orbit).toContainText('Paused');
  await expect(panel.getByTestId('companies-count')).toHaveText('4 of 5 on');
  await sw.click();
  await expect(panel.getByTestId('companies-count')).toHaveText('5 of 5 on');
  // Remove is a danger button; Undo is on the toast.
  const remove = orbit.getByRole('button', { name: /Remove Orbit Demo/ });
  await expect(remove).toHaveClass(/danger/);
  await remove.click();
  await expect(row(panel, 'orbitdemo')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(row(panel, 'orbitdemo')).toBeVisible();
});

test('Refresh companies shows progress, then open roles, a failing board and Retry', async ({ page }) => {
  const panel = await open(page);
  await panel.getByRole('button', { name: 'Refresh companies' }).click();
  await expect(panel.getByTestId('companies-last-run')).toContainText('new', { timeout: 60_000 });
  await expect(row(panel, 'nimbusdemo')).toContainText('4 open roles');
  await expect(row(panel, 'lumendemo')).toContainText('2 open roles');
  const gone = row(panel, 'gonedemo');
  await expect(gone).toContainText('Failing');
  await expect(gone.getByRole('button', { name: /Retry/ })).toBeVisible();
  await shot(page, 'companies-refreshed');
  // Every company-board request was polite and private.
  const log = await (await fetch(`${FIXTURES}/_requests`)).json();
  const boards = log.requests.filter((r) => /\/search\/(greenhouse|lever|ashby|workable|smartrecruiters)-/.test(r.path));
  expect(boards.length).toBeGreaterThanOrEqual(5);
  for (const r of boards) {
    expect(r.ua).toBe(FEED_UA);
    expect(r.cookie).toBe(false);
    expect(r.referer).toBe(false);
  }
});

test('the Jobs search shows the stored company listings', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#jobs');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('jobs-query').fill('frontend');
  await page.getByTestId('jobs-search').click();
  const results = page.getByTestId('jobs-results');
  await expect(results.locator('.job-row').first()).toBeVisible({ timeout: 60_000 });
  await expect(results).toContainText('Lumen Demo');
  await expect(results).toContainText('Orbit Demo');
});

test('keyboard and narrow screens: labelled controls, no sideways scroll at 400', async ({ page }) => {
  const panel = await open(page, 400);
  const overflow = await page.evaluate(() => document.scrollingElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const input = panel.getByLabel('Add a company');
  await input.focus();
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('button', { name: 'Find' })).toBeFocused();
  // The switch (inside sl-switch) and Remove are named by the company.
  await expect(panel.getByRole('switch', { name: /Nimbus Demo/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Remove Nimbus Demo' })).toBeVisible();
});
