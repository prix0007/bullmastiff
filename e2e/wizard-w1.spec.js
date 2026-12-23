import { test, expect } from '@playwright/test';
import { finishSetup, getStarted } from './first-run.helpers.js';
import { stopServer, waitForServer } from './servers.helpers.js';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Setup-wizard fixer W1 (add-onboarding-sources, audit d10), real mode: its own `resume serve` on
// HUD_PORT + 3 with a fresh workspace seeded from tests/fixtures (fake data only).
// - d10-1: Save links never drops focus to <body>: Retry after a failure, Save links after a success.
// - d10-4: the drop zone's error phase: the banner (text from the start) and Choose another file only.
// - d10-6: Replace leaves one upload in sources/.

const ROOT = new URL('..', import.meta.url).pathname;
const PORT = Number(process.env.HUD_W1_PORT || Number(process.env.HUD_PORT || 7979) + 3);
const FIXTURE = (name) => join(ROOT, 'tests/fixtures/sources', name);

let server = null;
let base = null;
let ws = null;

async function fresh() {
  await stopServer(server);
  if (ws) rmSync(ws, { recursive: true, force: true });
  ws = mkdtempSync(join(tmpdir(), 'bm-wizard-w1-'));
  for (const f of ['profile.toml', 'lexicon.txt']) copyFileSync(join(ROOT, 'tests/fixtures', f), join(ws, f));
  server = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(PORT), '--workspace', ws], {
    env: { ...process.env, RESUME_SCHEDULER: 'off', RESUME_FAKE_MAIL: '1', RESUME_FAKE_ASSISTANT: '1', RESUME_NO_BROWSER_FETCH: '1', RESUME_CLAUDE_BIN: join(ROOT, 'e2e/fake-claude.sh') },
    stdio: 'ignore',
  });
  base = `http://127.0.0.1:${PORT}`;
  await waitForServer(server, base, 'W1');
  return base;
}

test.afterAll(async () => {
  await stopServer(server);
  if (ws) rmSync(ws, { recursive: true, force: true });
});

const onBody = (page) => page.evaluate(() => document.activeElement === document.body);
const imports = () => readdirSync(join(ws, 'sources')).filter((f) => !f.startsWith('.'));

async function wizardStep2(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${base}/`);
  await expect(page.getByTestId('onboarding')).toBeVisible();
  await getStarted(page);
  await page.getByTestId('onboard-name').fill('Jordan Sample');
  await page.getByTestId('onboard-email').fill('jordan.sample@example.com');
  await page.getByTestId('onboard-save').click();
  await expect(page.getByTestId('onboard-step-title')).toHaveText('Your resume (optional)');
}

test.describe('setup wizard W1 (d10)', () => {
  test('d10-1: Save links keeps focus: Retry after a failure, Save links after a success', async ({ page }) => {
    await fresh();
    expect((await page.request.put(`${base}/api/account`, { data: { name: 'Jordan Sample', email: 'jordan.sample@example.com', setup_done: true } })).ok()).toBeTruthy();
    expect((await page.request.post(`${base}/api/account/tour`, { data: { done: true } })).ok()).toBeTruthy();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/#settings-profile`);
    await expect(page.getByTestId('profile-sources')).toBeVisible();
    await page.getByTestId('src-portfolio').fill('https://jordan.example.com');
    // The first save fails (the server is held, then answers 500).
    let fail = true;
    await page.route('**/api/profile/sources', async (route) => {
      if (route.request().method() !== 'PUT' || !fail) return route.continue();
      await new Promise((r) => setTimeout(r, 400));
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'The disk is full' }) });
    });
    const save = page.getByTestId('sources-save');
    await save.focus();
    await page.keyboard.press('Enter');
    await expect(save).toHaveAttribute('aria-disabled', 'true');
    await expect(save).toBeFocused();
    await expect(page.getByTestId('sources-retry')).toBeFocused();
    expect(await onBody(page)).toBe(false);
    // Retry from the keyboard: it works, focus goes back to Save links, and it is said.
    fail = false;
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('sources-error')).toHaveCount(0);
    await expect(save).toBeFocused();
    await expect(page.locator('#sr-status')).toHaveText('Links saved');
    // A plain save that works keeps focus on Save links too.
    await page.getByTestId('src-portfolio').fill('https://jordan2.example.com');
    await save.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Messages').getByText('Links saved').first()).toBeVisible();
    await expect(save).toHaveAttribute('aria-disabled', 'false');
    await expect(save).toBeFocused();
    expect(await onBody(page)).toBe(false);
  });

  test('d10-4: the error phase shows the banner (from the start) and Choose another file only', async ({ page }) => {
    await fresh();
    await wizardStep2(page);
    await page.getByTestId('resume-file').setInputFiles(FIXTURE('scanned.pdf'));
    const banner = page.getByTestId('resume-error');
    await expect(banner).toBeVisible();
    await expect(page.getByTestId('resume-retry')).toBeFocused();
    await expect(page.getByTestId('resume-other')).toBeVisible();
    await expect(page.getByTestId('resume-choose')).toHaveCount(0);
    expect(await banner.evaluate((el) => getComputedStyle(el).textAlign)).toBe('start');
    const zone = await page.getByTestId('resume-drop').boundingBox();
    const box = await banner.boundingBox();
    // The banner spans the zone (less its padding), not a centred strip.
    expect(box.width).toBeGreaterThan(zone.width * 0.8);
  });

  test('d10-6: Replace deletes the previous upload: sources/ holds one import', async ({ page }) => {
    await fresh();
    await wizardStep2(page);
    await page.getByTestId('resume-file').setInputFiles(FIXTURE('demo-resume.pdf'));
    await expect(page.getByTestId('resume-chip')).toContainText('demo-resume.pdf', { timeout: 30_000 });
    expect(imports()).toHaveLength(1);
    // Replace: the native picker opens from the button; the test sets the file on the input.
    await expect(page.getByTestId('resume-replace')).toBeVisible();
    await page.getByTestId('resume-file').setInputFiles(FIXTURE('demo-resume.docx'));
    await expect(page.getByTestId('resume-chip')).toContainText('demo-resume.docx', { timeout: 30_000 });
    await expect.poll(() => imports().length).toBe(1);
    // The wizard still goes on with the new file.
    await page.getByTestId('onboard-next').click();
    await expect(page.getByTestId('onboard-step-title')).toHaveText('Review');
    await expect(page.getByTestId('import-section-skills')).toBeVisible();
  });
});
