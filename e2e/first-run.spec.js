import { test, expect } from '@playwright/test';
import { authed, stopServer, waitForServer } from './servers.helpers.js';
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// desktop-first-run 7.1: the six-step first-run setup in a real browser on its own `resume serve`
// (HUD_FIRST_RUN_PORT, else HUD_PORT + 12) with a fresh workspace, fake mail, assistant and keychain.
// - the skip-all path: 7 clicks to Ready, with Complete your profile as its primary;
// - the full path: a resume import, an API key (the /api/ai/* mock in the page, as ai-provider.spec),
//   a Gmail test (mocked), a browser (mocked detection) and the PDF engine warm-up (mocked);
// - Run setup again from Settings → Account;
// - the tour never opens by itself, and the "New here?" nudges wait for setup;
// - a data folder from before this change opens straight into the HUD (no wizard, nothing reset).
// Fictional data only (Jordan Sample). No real Gmail, Anthropic, Keychain or browser launch.

const ROOT = new URL('..', import.meta.url).pathname;
const PORT = Number(process.env.HUD_FIRST_RUN_PORT || Number(process.env.HUD_PORT || 7979) + 12);
const BLANK = join(ROOT, 'tests/fixtures/sources/blank-profile.toml');
const GOOD = 'sk-ant-api03-e2e-fake-key-a1F2';

let server = null;
let base = null;
let ws = null;

async function fresh({ profile = BLANK, seed = null } = {}) {
  await stopServer(server);
  if (ws) rmSync(ws, { recursive: true, force: true });
  ws = mkdtempSync(join(tmpdir(), 'bm-first-run-'));
  copyFileSync(profile, join(ws, 'profile.toml'));
  copyFileSync(join(ROOT, 'tests/fixtures/lexicon.txt'), join(ws, 'lexicon.txt'));
  if (seed) seed(ws);
  server = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(PORT), '--workspace', ws], {
    env: { ...process.env, RESUME_SCHEDULER: 'off', RESUME_FAKE_MAIL: '1', RESUME_FAKE_ASSISTANT: '1', RESUME_FAKE_KEYCHAIN: '1', RESUME_NO_BROWSER_FETCH: '1' },
    stdio: 'ignore',
  });
  base = `http://127.0.0.1:${PORT}`;
  await waitForServer(server, base, 'first-run');
  return base;
}

test.afterAll(async () => {
  await stopServer(server);
  if (ws) rmSync(ws, { recursive: true, force: true });
});

const title = (page) => page.getByTestId('onboard-step-title');

function mockOthers(page, { browsers = [{ id: 'chrome', name: 'Chrome', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', version: '131.0' }] } = {}) {
  const seen = [];
  const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const ai = { provider: 'off', key: { stored: false, last4: null, source: null, unchecked: false }, cli: { found: false, signed_in: false }, state: 'ok' };
  return {
    seen,
    install: async () => {
      await page.route(/\/api\/(ai|mail\/test|apply\/browser|tools\/latex)/, async (route) => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        const body = req.postDataJSON?.() ?? null;
        seen.push(`${req.method()} ${path}`);
        if (path === '/api/ai/status') return json(route, ai);
        if (req.method() === 'PUT' && path === '/api/ai/key') {
          if (body.key !== GOOD) return json(route, { code: 'invalid_key', error: 'Anthropic rejected this key. Check you copied all of it.' }, 422);
          ai.provider = 'api';
          ai.key = { stored: true, last4: GOOD.slice(-4), source: 'keychain', unchecked: false };
          return json(route, { ok: true, code: 'ok', saved: true, unchecked: false });
        }
        if (req.method() === 'PUT' && path === '/api/ai/provider') {
          ai.provider = body.provider;
          return json(route, ai);
        }
        // The Gmail test streams one JSON line per step, then the result (fr-mail, D5).
        if (path === '/api/mail/test') {
          const lines = [{ step: 'signing_in' }, { done: true, ok: false, code: 'two_step_off', step: 'signing_in', message: 'Turn on 2-Step Verification in your Google Account, then make an app password.', at_ms: Date.now() }];
          return route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: lines.map((l) => JSON.stringify(l)).join('\n') + '\n' });
        }
        const doc = (selected) => ({ state: browsers.length ? 'selected' : 'none_found', found: browsers, selected, overridden: false, message: null });
        if (req.method() === 'GET' && path === '/api/apply/browser') return json(route, doc(null));
        if (req.method() === 'PUT' && path === '/api/apply/browser') {
          seen.push(`PUT body ${JSON.stringify(body)}`);
          const c = browsers.find((b) => b.path === body?.path);
          return c ? json(route, doc({ ...c, source: 'chosen' })) : json(route, { code: 'browser_refused', error: "That browser can't be used." }, 400);
        }
        if (path === '/api/tools/latex/warmup') return json(route, { state: 'downloading', bytes: 0, total: 0 });
        return route.continue();
      });
    },
  };
}

async function skipAllToReady(page) {
  let clicks = 0;
  const click = async (id) => {
    clicks++;
    await page.getByTestId(id).click();
  };
  await expect(title(page)).toHaveText('Welcome');
  await click('onboard-start');
  await expect(title(page)).toHaveText('About you');
  await page.getByTestId('onboard-name').fill('Jordan Sample');
  await page.getByTestId('onboard-email').fill('jordan.sample@example.com');
  await click('onboard-save');
  await expect(title(page)).toHaveText('Your resume (optional)');
  await click('onboard-skip');
  await expect(title(page)).toHaveText('Review');
  await click('onboard-finish');
  await expect(title(page)).toHaveText('Choose your AI (optional)');
  await click('onboard-skip');
  await expect(title(page)).toHaveText('Gmail (optional)');
  await click('onboard-skip');
  await expect(title(page)).toHaveText('Auto-apply browser (optional)');
  await click('onboard-skip');
  await expect(title(page)).toHaveText('Ready');
  return clicks;
}

test.describe('first-run setup (desktop-first-run)', () => {
  test('skip-all: 7 clicks to Ready, Complete your profile first, no tour, no nudges until done', async ({ page }) => {
    await fresh();
    await mockOthers(page).install();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/`);
    await expect(page.getByTestId('onboarding')).toBeVisible();
    await expect(page.getByTestId('setup-privacy')).toContainText('Everything stays on this computer.');
    // A reload mid-setup shows no nudge behind the dialog.
    const clicks = await skipAllToReady(page);
    expect(clicks).toBe(7);
    // (AI is the server's fake assistant here, so its row reads as on; Gmail was skipped.)
    await expect(page.getByTestId('setup-row-gmail')).toHaveAttribute('data-done', 'false');
    await expect(page.getByTestId('setup-row-gmail-state')).toHaveText('Skipped: not connected');
    await expect(page.getByTestId('setup-row-gmail-action')).toHaveText('Set up');
    await expect(page.getByTestId('onboard-done')).toContainText('Complete your profile');
    await page.reload();
    await expect(title(page)).toHaveText('Ready');
    await expect(page.getByTestId('tutorial-nudge')).toHaveCount(0);
    await page.getByTestId('setup-ready-jobs').click();
    await expect(page.getByTestId('onboarding')).toBeHidden();
    // No tour opens by itself, and setup is remembered.
    await expect(page.getByTestId('tour-card')).toHaveCount(0);
    const acc = await (await page.request.get(`${base}/api/account`)).json();
    expect(acc.account.setup_done).toBe(true);
    await page.reload();
    await expect(page.getByTestId('onboarding')).toBeHidden();
  });

  test('full path: resume import, API key, Gmail test, browser and warm-up', async ({ page }) => {
    await fresh();
    const m = mockOthers(page);
    await m.install();
    await page.setViewportSize({ width: 1024, height: 800 });
    await page.goto(`${base}/`);
    await page.getByTestId('onboard-start').click();
    await page.getByTestId('onboard-name').fill('Jordan Sample');
    await page.getByTestId('onboard-email').fill('jordan.sample@gmail.com');
    await page.getByTestId('onboard-save').click();
    await expect(title(page)).toHaveText('Your resume (optional)');
    expect(m.seen).toContain('POST /api/tools/latex/warmup');
    // Import a resume (offline, read on this computer).
    await page.getByTestId('resume-file').setInputFiles(join(ROOT, 'tests/fixtures/sources/demo-resume.txt'));
    await expect(page.getByTestId('resume-chip')).toBeVisible();
    await page.getByTestId('onboard-next').click();
    await expect(title(page)).toHaveText('Review');
    await page.getByTestId('onboard-finish').click();
    await expect(title(page)).toHaveText('Choose your AI (optional)');
    // A wrong key first: the field says why; then the good one.
    await page.getByTestId('setup-ai-key').fill('sk-ant-api03-wrong');
    await page.getByTestId('onboard-next').click();
    await expect(page.getByTestId('setup-ai-key')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('setup-ai-key')).toBeFocused();
    await page.getByTestId('setup-ai-key').fill(GOOD);
    await page.getByTestId('onboard-next').click();
    await expect(title(page)).toHaveText('Gmail (optional)');
    await expect(page.getByTestId('setup-gmail-email')).toHaveValue('jordan.sample@gmail.com');
    await page.getByTestId('setup-gmail-password').fill('abcd efgh ijkl mnop');
    await page.getByTestId('setup-gmail-test').click();
    await expect(page.getByTestId('setup-gmail-result')).toContainText('Turn on 2-Step Verification in your Google Account');
    await page.getByTestId('onboard-skip').click();
    await expect(title(page)).toHaveText('Auto-apply browser (optional)');
    await expect(page.getByTestId('setup-browser-chrome')).toBeChecked();
    await expect(page.getByTestId('onboard-next')).toHaveText('Use Chrome');
    // A failed test opens the macOS steps, and the button asks for the settings page.
    if (process.platform === 'darwin') {
      await page.route('**/api/apply/browser/test', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'browser_unavailable', error: 'The browser closed.' }) }));
      await page.route('**/api/apply/browser/permission', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
      const steps = page.getByTestId('browser-permission');
      await expect(steps).not.toHaveAttribute('open');
      await page.getByTestId('setup-browser-test').click();
      await expect(steps).toHaveAttribute('open');
      await expect(steps).toContainText('App Management');
      const asked = page.waitForRequest('**/api/apply/browser/permission');
      await page.getByTestId('browser-permission-open').click();
      await asked;
      if (process.env.PERM_SHOT) await page.screenshot({ path: process.env.PERM_SHOT });
    }
    await page.getByTestId('onboard-next').click();
    await expect(title(page)).toHaveText('Ready');
    expect(m.seen).toContain(`PUT body ${JSON.stringify({ path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' })}`);
    await expect(page.getByTestId('setup-row-ai')).toHaveAttribute('data-done', 'true');
    await expect(page.getByTestId('setup-row-latex')).toBeVisible();
    await page.getByTestId('onboard-done').click();
    await expect(page.getByTestId('onboarding')).toBeHidden();
  });

  test('Run setup again from Settings → Account starts at Your resume and Esc closes it', async ({ page }) => {
    await fresh();
    await mockOthers(page).install();
    expect((await page.request.put(`${base}/api/account`, { data: { name: 'Jordan Sample', email: 'jordan.sample@example.com', setup_done: true } })).ok()).toBeTruthy();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/#settings-account`);
    await expect(page.getByTestId('setup-checklist')).toBeVisible();
    await page.getByTestId('setup-again').click();
    await expect(title(page)).toHaveText('Your resume (optional)');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('onboarding')).toBeHidden();
  });

  test('a data folder from before this change opens straight into the HUD', async ({ page }) => {
    // Seed the folder the way an earlier build left it: an account row, no first-run setting.
    await fresh({ profile: join(ROOT, 'tests/fixtures/profile.toml') });
    await stopServer(server);
    execFileSync('python3', [
      '-c',
      "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute(\"INSERT INTO account (id,name,email,tour_done) VALUES (1,'Jordan Sample','jordan.sample@example.com',1)\"); c.commit()",
      join(ws, 'resume.db'),
    ]);
    const before = execFileSync('python3', ['-c', "import sqlite3,sys; print(sorted(sqlite3.connect(sys.argv[1]).execute('SELECT key, value FROM settings').fetchall()))", join(ws, 'resume.db')]).toString();
    server = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(PORT), '--workspace', ws], {
      env: { ...process.env, RESUME_SCHEDULER: 'off', RESUME_FAKE_MAIL: '1', RESUME_FAKE_ASSISTANT: '1', RESUME_FAKE_KEYCHAIN: '1', RESUME_NO_BROWSER_FETCH: '1' },
      stdio: 'ignore',
    });
    await waitForServer(server, base, 'first-run (old folder)');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/`);
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await expect(page.getByTestId('onboarding')).toBeHidden();
    await expect(page.getByTestId('tour-card')).toHaveCount(0);
    const acc = await (await fetch(`${base}/api/account`, authed())).json();
    expect(acc.account.setup_done).toBe(true);
    // Restore refuses this folder.
    const r = await page.request.post(`${base}/api/import`, { multipart: { file: { name: 'b.zip', mimeType: 'application/zip', buffer: Buffer.from('PK') } } });
    expect(r.status()).toBe(409);
    await stopServer(server);
    const after = execFileSync('python3', ['-c', "import sqlite3,sys; print(sorted(sqlite3.connect(sys.argv[1]).execute('SELECT key, value FROM settings').fetchall()))", join(ws, 'resume.db')]).toString();
    expect(after).toBe(before);
    writeFileSync(join(ws, '.done'), '');
  });
});
