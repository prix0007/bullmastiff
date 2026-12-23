// gmail-agent-pipeline 2.7 in Brave, on a pristine server of its own (RESUME_FAKE_MAIL=1, the fake
// Gmail; RESUME_FAKE_ASSISTANT=1, the scripted email agent; RESUME_TEST_SEED=1 for FICTIONAL
// missions): Check now reads every inbox email; the agent's confident rejection moves the Stark
// Ledger card to Rejected at once; Inbox → Application emails logs why (Agent 92%, Applied →
// Rejected, the reason) and Undo works from the log by keyboard; the Skipped filter lists each
// skipped email with its reason; with AI off a new email waits, and the banner says so with Open AI
// settings. Keyboard only, 24px targets, 400px with no sideways scroll.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useOwnServer, ROOT } from './servers.helpers.js';
import { GLOBEX_JD } from './port-c.helpers.js';
import { ensureReady } from './tutorials.helpers.js';

const PORT = Number(process.env.HUD_AGENTLOG_PORT || 9093);
useOwnServer(test, { port: PORT, name: 'inbox-agent-log', env: { RESUME_TEST_SEED: '1', RESUME_FAKE_ASSISTANT_DELAY_MS: '0' } });
test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.AGENTLOG_SHOTS || 'test-results/inbox-agent-log/';
const MISSIONS = [
  { id: 'stark-sre', job: 'Site Reliability Engineer · Stark Ledger', company: 'Stark Ledger', title: 'Site Reliability Engineer', status: 'applied' },
  { id: 'quill-fe', job: 'Frontend Engineer · Quillfeather Labs', company: 'Quillfeather Labs', title: 'Frontend Engineer', status: 'applied' },
].map((m) => ({ ...m, match_pct: 80, age_days: 1 }));

const redate = (raw) => raw.replace(/^Date: .*$/m, `Date: ${new Date().toUTCString()}`);
const fixture = (name) => redate(readFileSync(join(ROOT, 'tests/fixtures/app-mail', name), 'utf8'));

/** Not about a job: the agent says so, and it is skipped with that reason. */
const LIBRARY = redate(`From: "City Library" <notices@library.example>
To: jordan.sample@example.com
Subject: Two books are due on Friday
Date: x
Message-ID: <library-due-0001@library.example>
Content-Type: text/plain; charset=utf-8

Hello, two books on your card are due back on Friday. You can renew them online.
`);

/** Arrives while AI is off: it waits for the agent. */
const LATER = redate(`From: "Quillfeather Labs Recruiting" <talent@quillfeather.example>
To: jordan.sample@example.com
Subject: Quillfeather Labs: next steps
Date: x
Message-ID: <quill-later-0001@quillfeather.example>
Content-Type: text/plain; charset=utf-8

Hi Jordan, thanks for your application to Quillfeather Labs. We'd like to set up an interview.
`);

async function status(request, id) {
  return (await (await request.get(`/api/applications/${id}`)).json()).status;
}

async function expectTarget(locator) {
  const box = await locator.boundingBox();
  expect(box, 'visible').not.toBeNull();
  expect(box.height).toBeGreaterThanOrEqual(24);
  expect(box.width).toBeGreaterThanOrEqual(24);
}

async function noSideways(page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over).toBeLessThanOrEqual(1);
}

async function open(page, hash, width = 1440) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

const card = (page, col, id) => page.getByTestId(`col-${col}`).locator(`.card[data-app-id="${id}"]`);
const log = (page) => page.getByTestId('app-emails');

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000);
  await ensureReady(request);
  const res = await request.post('/api/runs', { data: { jd: GLOBEX_JD, job: 'Globex Platform Engineer' } });
  expect(res.ok()).toBeTruthy();
  const { run_id } = await res.json();
  await expect.poll(async () => (await (await request.get(`/api/runs/${run_id}`)).json()).status, { timeout: 200_000, intervals: [500] }).toBe('done');
  const template = (await (await request.get(`/api/runs/${run_id}`)).json()).app_id;
  const seeded = await request.post('/api/test/missions', { data: { from: template, missions: MISSIONS } });
  expect(seeded.ok(), await seeded.text()).toBeTruthy();
  const mail = await request.put('/api/mail/account', { data: { email: 'jordan.sample@example.com', from_name: 'Jordan Sample', app_password: 'abcd efgh ijkl mnop' } });
  expect(mail.ok(), await mail.text()).toBeTruthy();
  for (const raw of [fixture('rejection.eml'), LIBRARY]) {
    expect((await request.post('/api/test/app-mail', { data: { raw } })).ok()).toBeTruthy();
  }
});

test('Check now: the agent moves the rejection card to Rejected at once', async ({ page, request }) => {
  await open(page, '#pipeline');
  await expect(card(page, 'applied', 'stark-sre')).toBeVisible();
  const check = page.getByTestId('gmail-sync-check');
  await expectTarget(check);
  // Keyboard only.
  await check.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#sr-status')).toContainText(/Gmail: 1 mission moved/, { timeout: 30_000 });
  await expect(card(page, 'rejected', 'stark-sre')).toBeVisible();
  expect(await status(request, 'stark-sre')).toBe('rejected');
  expect(await status(request, 'quill-fe')).toBe('applied');
  await page.screenshot({ path: `${SHOTS}1440-pipeline.png` });
});

test('the log shows why, and Undo works from the log by keyboard', async ({ page, request }) => {
  await open(page, '#inbox');
  const list = log(page);
  const moved = list.locator('[data-testid="log-row"][data-decision="moved"]');
  await expect(moved).toHaveCount(1);
  await expect(moved).toContainText('Your application to Stark Ledger');
  await expect(moved.getByTestId('log-agent')).toHaveText(/^Agent \d+%$/);
  await expect(moved.getByTestId('log-move')).toContainText('Applied → Rejected');
  await expect(moved.getByTestId('log-label')).toContainText('Rejection');
  await expect(moved.getByTestId('log-reason')).toHaveText(/.+/);
  await expect(moved.getByTestId('log-reason-tip')).toHaveAttribute('text', /Decided by the agent\./);
  // The library notice was read too, and skipped with a reason.
  await expect(list.locator('[data-testid="log-row"][data-decision="skipped"]')).toContainText('Two books are due');
  await page.screenshot({ path: `${SHOTS}1440-log.png`, fullPage: true });

  const undo = moved.getByTestId('log-undo');
  await expectTarget(undo);
  await undo.focus();
  await expect(undo).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => status(request, 'stark-sre')).toBe('applied');
  await expect(list.locator('[data-testid="log-row"][data-decision="undone"]')).toContainText('Your application to Stark Ledger');
  await expect(list.locator('[data-testid="log-row"][data-decision="undone"]').getByTestId('log-reason')).toContainText('undone by you');
  // The undone move offers no second Undo.
  await expect(list.getByTestId('log-undo')).toHaveCount(0);
});

test('the Skipped filter lists the skipped emails with their reasons', async ({ page }) => {
  await open(page, '#inbox');
  const list = log(page);
  const filters = list.getByTestId('log-filters');
  const skipped = filters.locator('[data-testid="log-filter"][data-decision="skipped"]');
  await expect(skipped).toContainText('Skipped');
  for (const f of await filters.getByTestId('log-filter').all()) await expectTarget(f);
  await skipped.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#inbox-log-skipped$/);
  await expect(skipped).toHaveAttribute('aria-current', 'true');
  const rows = list.getByTestId('log-row');
  await expect(rows).not.toHaveCount(0);
  for (const r of await rows.all()) {
    await expect(r).toHaveAttribute('data-decision', 'skipped');
    await expect(r.getByTestId('log-reason')).toHaveText(/\S/);
  }
  await expect(rows.first()).toContainText('Two books are due');
  // The link opens the same filter on a reload.
  await page.reload();
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(list.locator('[data-testid="log-filter"][data-decision="skipped"]')).toHaveAttribute('aria-current', 'true');
  await expect(list.locator('[data-testid="log-row"][data-decision="moved"]')).toHaveCount(0);
});

test('AI off: a new email waits, and the banner offers Open AI settings', async ({ page, request }) => {
  const off = await request.put('/api/ai/provider', { data: { provider: 'off' } });
  expect(off.ok(), await off.text()).toBeTruthy();
  expect((await request.post('/api/test/app-mail', { data: { raw: LATER } })).ok()).toBeTruthy();
  const r = await (await request.post('/api/tracking/check')).json();
  expect(r.waiting).toBe(1);
  expect(r.moved).toBe(0);
  const ov = await (await request.get('/api/tracking')).json();
  expect(ov.waiting).toBe(1);
  expect(ov.wait_cause).toBe('ai_off');
  expect(ov.agent_ready).toBe(false);
  expect(await status(request, 'quill-fe')).toBe('applied');

  await open(page, '#inbox');
  const banner = log(page).getByTestId('agent-waiting');
  await expect(banner).toBeVisible();
  await expect(banner.getByTestId('agent-waiting-text')).toHaveText('1 email waiting for the agent · AI is off');
  const settings = banner.getByTestId('agent-waiting-settings');
  await expect(settings).toHaveText(/Open AI settings/);
  await expectTarget(settings);
  await expect(log(page).locator('[data-testid="log-row"][data-decision="waiting"]')).toContainText('Quillfeather Labs: next steps');
  await page.screenshot({ path: `${SHOTS}1440-waiting.png`, fullPage: true });
  await settings.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#settings-connections/);
});

test('400: the log, its filters and the banner fit a phone', async ({ page }) => {
  await open(page, '#inbox', 400);
  const list = log(page);
  await expect(list.getByTestId('agent-waiting')).toBeVisible();
  await expect(list.getByTestId('log-row').first()).toBeVisible();
  await noSideways(page);
  await expectTarget(list.getByTestId('agent-waiting-settings'));
  for (const f of await list.getByTestId('log-filter').all()) await expectTarget(f);
  for (const g of await list.getByTestId('log-gmail').all()) await expectTarget(g);
  await page.screenshot({ path: `${SHOTS}400-log.png`, fullPage: true });
});
