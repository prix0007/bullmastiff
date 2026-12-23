// add-assistant-auto-accept (AA1-AA5): the assistant's Auto-accept switch on the FICTIONAL Jordan
// Sample profile (tests/fixtures/apply/profile.toml), at 1440 (side panel) and 390 (drawer). Each
// width runs on its own `resume serve` with the fake assistant.
//
// Journeys: turn Auto-accept on (the badge shows) and a summary update is applied by itself, with
// Undo; a remove still asks; a blocked card stays blocked; Undo all undoes a two-change answer; the
// switch is still on after a reload. The switch is turned off at the end.
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readyAccount } from './improve.helpers.js';
import { stopServer, waitForServer } from './servers.helpers.js';

const ROOT = new URL('..', import.meta.url).pathname;
const BASE_PORT = Number(process.env.HUD_AUTO_ACCEPT_PORT || Number(process.env.HUD_PORT || 7979) + 18);
const SECOND = 'Builds dashboards in SQL, Python and Tableau that regional teams use every week';
const TWO = 'Tighten my summary. Add a role: Frontend Engineer at Demo Labs, Remote, 2016 -- 2018. Built the checkout page';

async function start(port) {
  const ws = mkdtempSync(join(tmpdir(), 'bm-auto-accept-'));
  copyFileSync(join(ROOT, 'tests/fixtures/apply/profile.toml'), join(ws, 'profile.toml'));
  copyFileSync(join(ROOT, 'tests/fixtures/lexicon.txt'), join(ws, 'lexicon.txt'));
  const env = { ...process.env, RESUME_SCHEDULER: 'off', RESUME_FAKE_MAIL: '1', RESUME_NO_BROWSER_FETCH: '1', RESUME_ALLOW_PRIVATE_FETCH: '1', RESUME_FAKE_ASSISTANT: '1', RESUME_FAKE_ASSISTANT_DELAY_MS: '600', RESUME_CLAUDE_BIN: join(ROOT, 'e2e/fake-claude.sh') };
  delete env.ANTHROPIC_API_KEY;
  const child = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(port), '--workspace', ws], { env, stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`;
  await waitForServer(child, url, 'auto-accept');
  return { url, child, ws };
}

const panel = (page) => page.getByTestId('assistant-panel');
const autoSwitch = (page) => panel(page).getByRole('switch', { name: 'Auto-accept' });
const card = (page, title) => page.getByTestId('assistant-card').filter({ has: page.getByRole('heading', { name: title }) }).last();

async function openFromProfile(page, url) {
  await page.goto(`${url}/#settings-profile`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('assistant-toggle').click();
  await expect(panel(page)).toBeVisible();
  await expect(page.locator('hud-assistant')).toHaveAttribute('data-ready', 'true');
}

async function send(page, text) {
  const input = page.getByTestId('assistant-input');
  await expect(input).toBeEnabled();
  await input.fill(text);
  await expect(page.locator('hud-assistant')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('assistant-send').click();
  await expect(page.getByTestId('assistant-pending')).toBeVisible();
  await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
}

async function closePanel(page) {
  if (page.viewportSize().width >= 1024) await page.getByTestId('assistant-close').click();
  else await page.getByRole('button', { name: 'Close Assistant', exact: true }).click();
  await expect(panel(page)).toBeHidden();
}

async function setAuto(page, on) {
  const sw = autoSwitch(page);
  // The switch's label is its click target (the role=switch input sits under the thumb).
  if ((await sw.isChecked()) !== on) await page.getByTestId('assistant-auto-accept').locator('[part~="label"]').click();
  await expect(sw).toBeChecked({ checked: on });
  if (on) await expect(page.getByTestId('assistant-auto-badge')).toHaveText(/Auto-accept on/);
  else await expect(page.getByTestId('assistant-auto-badge')).toHaveCount(0);
}

for (const [i, width] of [1440, 390].entries()) {
  test.describe(`assistant auto-accept at ${width}`, () => {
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

    test('off by default; on, a profile update is applied by itself and Undo works', async ({ page, request }) => {
      await openFromProfile(page, srv.url);
      await expect(autoSwitch(page)).not.toBeChecked();
      await expect(panel(page)).toContainText('Removals and anything blocked still ask');
      await setAuto(page, true);
      expect((await (await request.get(`${srv.url}/api/assistant/status`)).json()).auto_accept).toBe(true);
      await send(page, 'Tighten my summary');
      const c = card(page, /Update summary/);
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Auto-accepted');
      await expect(c.getByTestId('assistant-accept')).toHaveCount(0);
      await expect(page.getByTestId('assistant-auto-summary').last()).toContainText('Applied 1 change');
      if (width >= 1024) await expect(page.locator('hud-settings-profile')).not.toContainText(SECOND);
      await c.getByTestId('assistant-undo').click();
      await expect(c.getByTestId('assistant-accept')).toBeVisible();
      await expect(page.getByTestId('assistant-auto-summary')).toHaveCount(0);
      await closePanel(page);
      await expect(page.locator('hud-settings-profile')).toContainText(SECOND);
    });

    test('a remove still asks', async ({ page }) => {
      await openFromProfile(page, srv.url);
      await expect(autoSwitch(page)).toBeChecked();
      await send(page, 'Remove the role at Sample Retail Co.');
      const c = card(page, 'Remove role: Junior Analyst at Sample Retail Co');
      await expect(c.getByTestId('assistant-card-needs-ok')).toHaveText('Needs your OK: it removes or replaces something');
      await expect(c.getByTestId('assistant-accept')).toHaveText(/Accept remove/);
      await expect(c.getByTestId('assistant-card-status')).not.toHaveText('Auto-accepted');
      await c.getByTestId('assistant-reject').click();
      await closePanel(page);
      await expect(page.locator('hud-settings-profile')).toContainText('Junior Analyst · Sample Retail Co');
    });

    test('a blocked card stays blocked', async ({ page }) => {
      await openFromProfile(page, srv.url);
      await send(page, 'Make my first role stronger FAKE_FABRICATE');
      const c = page.getByTestId('assistant-card').last();
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Blocked');
      await expect(c.getByTestId('assistant-accept')).toHaveCount(0);
      await expect(c.getByTestId('assistant-undo')).toHaveCount(0);
      await expect(page.getByTestId('assistant-answer').last().getByTestId('assistant-auto-summary')).toHaveCount(0);
    });

    test('Undo all undoes a two-change answer', async ({ page }) => {
      await openFromProfile(page, srv.url);
      await send(page, TWO);
      const line = page.getByTestId('assistant-answer').last().getByTestId('assistant-auto-summary');
      await expect(line).toContainText('Applied 2 changes');
      await expect(card(page, 'Add role: Frontend Engineer at Demo Labs').getByTestId('assistant-card-status')).toHaveText('Auto-accepted');
      if (width >= 1024) await expect(page.locator('hud-settings-profile')).toContainText('Frontend Engineer · Demo Labs');
      await line.getByTestId('assistant-undo-all').click();
      await expect(line).toHaveCount(0);
      await expect(card(page, 'Add role: Frontend Engineer at Demo Labs').getByTestId('assistant-accept')).toBeVisible();
      await closePanel(page);
      await expect(page.locator('hud-settings-profile')).not.toContainText('Frontend Engineer · Demo Labs');
      await expect(page.locator('hud-settings-profile')).toContainText(SECOND);
    });

    test('the switch is still on after a reload, and goes off', async ({ page }) => {
      await openFromProfile(page, srv.url);
      await expect(autoSwitch(page)).toBeChecked();
      await page.reload();
      await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
      if (!(await panel(page).isVisible())) await page.getByTestId('assistant-toggle').click();
      await expect(autoSwitch(page)).toBeChecked();
      await expect(page.getByTestId('assistant-auto-badge')).toHaveText(/Auto-accept on/);
      await setAuto(page, false);
    });
  });
}
