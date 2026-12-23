// add-assistant tasks 6.3: the assistant's Jobs and preferences actions on the FICTIONAL Jordan
// Sample profile (tests/fixtures/apply/profile.toml, Springfield, Illinois), at 1440 and 390. Each
// width runs its own `resume serve` with the fake assistant; listings come from the local fixture
// server (tests never reach the internet).
//
// Journeys: "why am I seeing this job" for the listing whose "Why this ranks" is open, Save and
// Dismiss one listing (accepted alone) with Undo, preferences with a diff card that names the
// profile fallback, save the current search, and watch / stop watching one company.
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixturePort } from './playwright.config.js';
import { readyAccount } from './improve.helpers.js';
import { stopServer, waitForServer } from './servers.helpers.js';

const ROOT = new URL('..', import.meta.url).pathname;
const FIXTURES = `http://127.0.0.1:${fixturePort}`;
const BASE_PORT = Number(process.env.HUD_ASSISTANT_JOBS_PORT || Number(process.env.HUD_PORT || 7979) + 16);

async function start(port) {
  const ws = mkdtempSync(join(tmpdir(), 'bm-assistant-jobs-'));
  copyFileSync(join(ROOT, 'tests/fixtures/apply/profile.toml'), join(ws, 'profile.toml'));
  copyFileSync(join(ROOT, 'tests/fixtures/lexicon.txt'), join(ws, 'lexicon.txt'));
  const env = {
    ...process.env,
    RESUME_SCHEDULER: 'off',
    RESUME_FAKE_MAIL: '1',
    RESUME_NO_BROWSER_FETCH: '1',
    RESUME_ALLOW_PRIVATE_FETCH: '1',
    RESUME_FAKE_ASSISTANT: '1',
    RESUME_FAKE_ASSISTANT_DELAY_MS: '400',
    RESUME_RERANK_DEFAULT: 'off',
    RESUME_JOBSEARCH_BASE: `${FIXTURES}/search`,
    RESUME_CLAUDE_BIN: join(ROOT, 'e2e/fake-claude.sh'),
  };
  delete env.ANTHROPIC_API_KEY;
  const child = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(port), '--workspace', ws], { env, stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`;
  await waitForServer(child, url, 'assistant-jobs');
  return { url, child, ws };
}

const panel = (page) => page.getByTestId('assistant-panel');
/** The last answer's card with this title. */
const card = (page, title) => page.getByTestId('assistant-card').filter({ has: page.getByRole('heading', { name: title }) }).last();

async function send(page, text) {
  const input = page.getByTestId('assistant-input');
  // The draft may be typed at once (it is kept while the latest thread opens); Send waits until the
  // panel says it is ready: the status is in, the thread is open and no answer is coming.
  await expect(input).toBeEnabled();
  await input.fill(text);
  await expect(page.locator('hud-assistant')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('assistant-send')).toBeEnabled();
  await page.getByTestId('assistant-send').click();
  await expect(page.getByTestId('assistant-pending')).toBeVisible();
  await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
}

async function openAssistant(page) {
  if (await panel(page).isVisible()) return;
  await page.getByTestId('assistant-toggle').click();
  await expect(panel(page)).toBeVisible();
}

async function closeAssistant(page) {
  if (!(await panel(page).isVisible())) return;
  if (page.viewportSize().width >= 1024) await page.getByTestId('assistant-close').click();
  else await page.getByRole('button', { name: 'Close Assistant' }).click();
  await expect(panel(page)).toBeHidden();
}

/** Search Jobs and wait for the results. */
async function search(page, url, q = 'react') {
  await page.goto(`${url}/#jobs`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('jobs-query').fill(q);
  const answered = page.waitForResponse((r) => r.url().endsWith('/api/jobs/search') && r.request().method() === 'POST');
  await page.getByTestId('jobs-search').click();
  await answered;
  const results = page.getByTestId('jobs-results');
  await expect(results.locator('.job-row').first()).toBeVisible();
  return results;
}

for (const [i, width] of [1440, 390].entries()) {
  test.describe(`assistant Jobs actions at ${width}`, () => {
    test.describe.configure({ mode: 'serial' });
    let srv;
    test.beforeAll(async ({ request }) => {
      srv = await start(BASE_PORT + i);
      await readyAccount(request, srv.url);
    });
    test.afterAll(async () => {
      await stopServer(srv?.child);
      if (srv) rmSync(srv.ws, { recursive: true, force: true });
    });
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    });

    test('why am I seeing this job, then save it and dismiss it one at a time, with Undo', async ({ page }) => {
      const results = await search(page, srv.url);
      const row = results.locator('.job-row').first();
      const id = await row.getAttribute('data-job-id');
      const title = (await row.getByTestId('job-title-link').innerText()).trim();
      await row.getByTestId('job-why-toggle').click();
      await openAssistant(page);
      await expect(page.getByTestId('assistant-context')).toContainText(`Jobs → ${title}`);
      await page.getByTestId('assistant-suggest').filter({ hasText: 'Why am I seeing this?' }).click();
      await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
      const answer = page.getByTestId('assistant-answer').last();
      await expect(answer).toContainText(/Shown: it passes your saved preferences|Hidden by your saved preferences/);
      await expect(answer).toContainText('Where you can work');
      await expect(page.getByTestId('assistant-tools').last()).toHaveText('Checked why listings show or hide');

      // Save one listing; Undo takes it off the saved list again.
      await page.getByTestId('assistant-suggest').filter({ hasText: 'Save this job' }).click();
      await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
      const save = card(page, /^Save: /);
      await expect(save.getByTestId('assistant-card-status')).toHaveText('Safe');
      await save.getByTestId('assistant-accept').click();
      await expect(save.getByTestId('assistant-card-status')).toHaveText('Applied');
      await expect.poll(async () => (await (await page.request.get(`${srv.url}/api/jobs/shortlist`)).json()).items.some((x) => x.id === id)).toBe(true);
      await save.getByTestId('assistant-undo').click();
      await expect(save.getByTestId('assistant-accept')).toBeVisible();
      await expect.poll(async () => (await (await page.request.get(`${srv.url}/api/jobs/shortlist`)).json()).items.some((x) => x.id === id)).toBe(false);

      // Dismiss is accepted on its own (no Accept all); the results follow, and Undo brings it back.
      await page.getByTestId('assistant-suggest').filter({ hasText: 'Dismiss this job' }).click();
      await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
      const dismiss = card(page, /^Dismiss: /);
      await expect(page.getByTestId('assistant-accept-all')).toHaveCount(0);
      // UX review: the card says why Accept all leaves it out.
      await expect(dismiss.getByTestId('assistant-card-alone')).toHaveText('Accept this one on its own: one listing or company at a time.');
      await dismiss.getByTestId('assistant-accept').click();
      await expect(dismiss.getByTestId('assistant-card-status')).toHaveText('Applied');
      await closeAssistant(page);
      await expect(results.locator(`.job-row[data-job-id="${id}"]`)).toHaveCount(0);
      await expect(page.getByTestId('jobs-show-dismissed')).toBeVisible();
      await openAssistant(page);
      await dismiss.getByTestId('assistant-undo').click();
      await expect(dismiss.getByTestId('assistant-accept')).toBeVisible();
      await closeAssistant(page);
      await expect(results.locator(`.job-row[data-job-id="${id}"]`)).toHaveCount(1);
    });

    test('change preferences from a diff card that names the profile fallback, then Undo', async ({ page }) => {
      await page.goto(`${srv.url}/#jobs`);
      await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
      await openAssistant(page);
      await send(page, 'Set my locations to Berlin');
      const c = card(page, 'Change job preferences: Locations');
      await expect(c.locator('hud-diff')).toBeVisible();
      await expect(c).toContainText('Springfield, Illinois');
      await expect(c).toContainText('replace the place from your profile');
      await c.getByTestId('assistant-accept').click();
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Applied');
      const p = await (await page.request.get(`${srv.url}/api/preferences`)).json();
      expect(p.preferences.locations).toEqual(['Berlin']);
      expect(p.regions_in_use.basis).toBe('locations');
      await c.getByTestId('assistant-undo').click();
      await expect(c.getByTestId('assistant-accept')).toBeVisible();
      const back = await (await page.request.get(`${srv.url}/api/preferences`)).json();
      expect(back.saved).toBe(false);
      expect(back.regions_in_use.basis).toBe('profile_location');
    });

    test('save the current search, then Undo', async ({ page }) => {
      await search(page, srv.url, 'react');
      await openAssistant(page);
      await page.getByTestId('assistant-suggest').filter({ hasText: 'Save this search' }).click();
      await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
      const c = card(page, 'Save search: react');
      await expect(c).toContainText('From your current search');
      await c.getByTestId('assistant-accept').click();
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Applied');
      const list = async () => (await (await page.request.get(`${srv.url}/api/saved-searches`)).json()).items.map((s) => s.query.q);
      expect(await list()).toEqual(['react']);
      await c.getByTestId('assistant-undo').click();
      await expect(c.getByTestId('assistant-accept')).toBeVisible();
      expect(await list()).toEqual([]);
    });

    test('watch one company and stop watching it', async ({ page }) => {
      await page.goto(`${srv.url}/#jobs`);
      await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
      await openAssistant(page);
      await send(page, 'Watch greenhouse:demo-labs');
      const add = card(page, 'Watch company: greenhouse:demo-labs');
      await add.getByTestId('assistant-accept').click();
      await expect(add.getByTestId('assistant-card-status')).toHaveText('Applied');
      const text = async () => (await (await page.request.get(`${srv.url}/api/jobs/watchlist`)).json()).text;
      expect(await text()).toContain('greenhouse:demo-labs');
      await send(page, 'Stop watching greenhouse:demo-labs');
      const rm = card(page, 'Stop watching: greenhouse:demo-labs');
      await expect(rm.getByTestId('assistant-accept')).toHaveText(/Accept remove/);
      await rm.getByTestId('assistant-accept').click();
      await expect(rm.getByTestId('assistant-card-status')).toHaveText('Applied');
      expect(await text()).not.toContain('greenhouse:demo-labs');
      await rm.getByTestId('assistant-undo').click();
      await expect(rm.getByTestId('assistant-accept')).toBeVisible();
      expect(await text()).toContain('greenhouse:demo-labs');
    });
  });
}
