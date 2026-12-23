// desktop-first-run 8 (design D9, D10, D11) in Brave, on servers of its own:
// - a NEW data folder (blank profile, account just made): each stage's empty state with its one
//   primary action (Resumes warns about the empty profile, Jobs merges Build index, Inbox offers
//   Connect Gmail, Outreach shows one card), and the offline banner with a search failing at once;
// - an EXISTING data folder (made, then reopened by a new server process, as after an update): a full
//   profile, 58 missions, Gmail connected, the tour done. It opens straight into the HUD (no wizard,
//   no setup step), keeps every setting, and never shows an empty state over its data.
// FICTIONAL data only (tests/fixtures; Jordan Sample). Fake mail, assistant and keychain.
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, hudEnv, seedWorkspace, sessionState, stopServer, waitForServer } from './servers.helpers.js';
import { GLOBEX_JD } from './port-c.helpers.js';

const PORT = Number(process.env.HUD_EMPTY_PORT || 7988);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = 'test-results/first-run-empty/';
test.describe.configure({ mode: 'serial' });
test.use({ baseURL: BASE });

let child = null;
const workspaces = [];

async function start(ws) {
  child = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(PORT), '--workspace', ws], {
    env: { ...process.env, ...hudEnv(), RESUME_FAKE_KEYCHAIN: '1', RESUME_TEST_SEED: '1', FAKE_CLAUDE_STATE_DIR: ws },
    stdio: 'ignore',
  });
  await waitForServer(child, BASE, 'first-run-empty');
}

test.afterAll(async () => {
  await stopServer(child);
  for (const ws of workspaces) rmSync(ws, { recursive: true, force: true });
});

async function open(page, hash) {
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

/** Visible primaries in one stage (light and shadow DOM), outside closed dialogs. */
async function primariesIn(page, testid) {
  return page.getByTestId(testid).evaluate((host) => {
    const out = [];
    const walk = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (el.matches('.btn.primary, .btn.solid') && el.getClientRects().length && !el.closest('dialog:not([open]), sl-dialog:not([open]), sl-drawer:not([open])')) out.push(el.dataset.testid || el.textContent.trim());
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(host.shadowRoot ?? host);
    return out;
  });
}

test.describe('a new data folder', () => {
  test.beforeAll(async () => {
    const ws = seedWorkspace('bm-empty-new-');
    workspaces.push(ws);
    copyFileSync(join(ROOT, 'tests/fixtures/sources/blank-profile.toml'), join(ws, 'profile.toml'));
    await start(ws);
  });
  test.afterAll(async () => {
    await stopServer(child);
    child = null;
  });

  test('each stage shows its one empty state and one primary action', async ({ page, request }) => {
    expect((await (await request.get('/api/account')).json()).account).toBeFalsy();
    // The account as the setup leaves it after skipping everything (Ready finishes it, D7): the
    // empty states are what a set-up but empty folder shows, with no setup dialog over them.
    expect((await request.put('/api/account', { data: { name: 'Jordan Sample', email: 'jordan.sample@example.com', setup_done: true } })).ok()).toBeTruthy();
    await request.post('/api/account/tour', { data: { done: true } });

    await open(page, '#resumes');
    const warn = page.getByTestId('resumes-empty-profile');
    await expect(warn).toBeVisible();
    await expect(warn).toContainText('Your profile is empty');
    await expect(warn.getByRole('link', { name: 'Complete your profile' })).toHaveAttribute('href', '#settings-profile');
    expect(await primariesIn(page, 'view-resumes')).toEqual(['Complete your profile']);
    await page.screenshot({ path: `${SHOTS}resumes-empty-profile.png` });

    await open(page, '#jobs');
    const start = page.getByTestId('jobs-empty-start');
    await expect(start).toBeVisible();
    await expect(start.getByRole('button', { name: 'Build index' })).toBeVisible();
    expect(await primariesIn(page, 'view-jobs')).toEqual(['jobs-search']);
    await page.screenshot({ path: `${SHOTS}jobs-empty.png` });

    await open(page, '#inbox');
    const connect = page.getByTestId('inbox-connect');
    await expect(connect).toContainText('Connect Gmail to see replies and application emails here.');
    await expect(connect.getByRole('link', { name: 'Connect Gmail' })).toHaveAttribute('href', '#settings-connections-gmail');
    expect(await primariesIn(page, 'view-inbox')).toEqual(['Connect Gmail']);

    await open(page, '#outreach');
    await expect(page.getByTestId('outreach-empty')).toContainText('Build a resume first');
    await expect(page.getByTestId('outreach-gmail-note')).toContainText('Gmail is not connected');
    expect(await primariesIn(page, 'view-outreach')).toEqual(['Build a resume']);

    // Reflow at 390: no stage scrolls sideways, and every action is at least 24 px.
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [hash, id] of [['#resumes', 'resumes-empty-profile'], ['#jobs', 'jobs-empty-start'], ['#inbox', 'inbox-connect'], ['#outreach', 'outreach-empty']]) {
      await open(page, hash);
      await expect(page.getByTestId(id)).toBeVisible();
      expect(await page.evaluate(() => document.scrollingElement.scrollWidth - window.innerWidth), hash).toBeLessThanOrEqual(0);
      const small = await page.getByTestId(id).evaluate((st) => [...st.querySelectorAll('a, button, hud-busy-button')].map((b) => (b.shadowRoot?.querySelector('button') ?? b).getBoundingClientRect()).filter((r) => r.height < 24).length);
      expect(small, hash).toBe(0);
      await page.screenshot({ path: `${SHOTS}390-${id}.png` });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test('offline: one banner, a search fails at once with Retry; back online clears it', async ({ page, context }) => {
    await open(page, '#jobs');
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(page.getByTestId('offline-banner')).toHaveCount(0);
    await context.setOffline(true);
    const banner = page.getByTestId('offline-banner');
    await expect(banner).toContainText("You're offline. Search, AI and email are paused; your data is safe.");
    await expect(banner.getByRole('button', { name: 'Retry' })).toHaveCount(0);
    await page.getByTestId('jobs-query').fill('frontend');
    await page.getByTestId('jobs-search').click();
    const err = page.getByTestId('jobs-error');
    await expect(err).toContainText("You're offline.", { timeout: 2_000 });
    await expect(err.getByRole('button', { name: 'Retry' })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}offline.png` });
    await context.setOffline(false);
    await expect(banner).toHaveCount(0);
    await expect(page.locator('#sr-status')).toHaveText('Back online');
  });
});

test.describe('an existing data folder', () => {
  let ws;
  let before;

  test.beforeAll(async ({ playwright }) => {
    test.setTimeout(300_000);
    ws = seedWorkspace('bm-empty-owner-');
    workspaces.push(ws);
    // Made by a server, as the owner's folder was: account, tour done, Gmail, 58 missions.
    await start(ws);
    const request = await playwright.request.newContext({ baseURL: BASE, storageState: sessionState() });
    // An earlier build never wrote the setup flag: the account reads as set up (D8a).
    expect((await request.put('/api/account', { data: { name: 'Jordan Sample', email: 'jordan.sample@example.com', setup_done: true } })).ok()).toBeTruthy();
    await request.post('/api/account/tour', { data: { done: true } });
    expect((await request.put('/api/mail/account', { data: { email: 'jordan.sample@example.com', from_name: 'Jordan Sample', app_password: 'abcd efgh ijkl mnop' } })).ok()).toBeTruthy();
    const run = await (await request.post('/api/runs', { data: { jd: GLOBEX_JD, job: 'Globex Platform Engineer' } })).json();
    await expect.poll(async () => (await (await request.get(`/api/runs/${run.run_id}`)).json()).status, { timeout: 200_000, intervals: [500] }).toBe('done');
    const template = (await (await request.get(`/api/runs/${run.run_id}`)).json()).app_id;
    const missions = Array.from({ length: 57 }, (_, i) => ({ id: `owner-${String(i).padStart(2, '0')}`, job: `Frontend Engineer · Demo ${i}`, company: `Demo ${i}`, title: 'Frontend Engineer', status: ['generated', 'applied', 'interview'][i % 3], match_pct: 60, age_days: i }));
    expect((await request.post('/api/test/missions', { data: { from: template, missions } })).ok()).toBeTruthy();
    before = {
      account: (await (await request.get('/api/account')).json()).account,
      mail: (await (await request.get('/api/outreach')).json()).settings,
      apps: (await (await request.get('/api/applications')).json()).length,
    };
    await request.dispose();
    // Reopened by a new process, as after installing this change.
    await stopServer(child);
    await start(ws);
  });

  test('opens straight into the HUD with its settings kept and no empty state over its data', async ({ page, request }) => {
    expect(before.apps).toBe(58);
    const account = (await (await request.get('/api/account')).json()).account;
    expect(account).toMatchObject({ name: before.account.name, email: before.account.email, tour_done: true });
    expect((await (await request.get('/api/outreach')).json()).settings).toMatchObject({ configured: true, email: before.mail.email, from_name: before.mail.from_name });
    expect((await (await request.get('/api/applications')).json()).length).toBe(58);

    await open(page, '#resumes');
    await expect(page.getByTestId('onboarding')).toBeHidden();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(page.getByTestId('mission-log').locator('[data-app-id]').first()).toBeVisible();
    await expect(page.getByTestId('resumes-empty-profile')).toHaveCount(0);
    expect(await primariesIn(page, 'view-resumes')).toEqual(['launch-btn']);

    await open(page, '#inbox');
    await expect(page.getByTestId('replies')).toBeVisible();
    await expect(page.getByTestId('inbox-connect')).toHaveCount(0);

    await open(page, '#outreach');
    await expect(page.getByTestId('outreach-empty')).toHaveCount(0);
    await expect(page.getByTestId('outreach-gmail-note')).toContainText('Sending from jordan.sample@example.com');

    await open(page, '#letters');
    await expect(page.getByTestId('letter-generate')).toBeVisible();
    await expect(page.getByTestId('offline-banner')).toHaveCount(0);
  });
});
