// gmail-ai-match, as gmail-agent-pipeline changed it, in Brave on a pristine server of its own
// (RESUME_FAKE_MAIL=1, the fake Gmail; RESUME_FAKE_ASSISTANT=1, the scripted email agent;
// RESUME_TEST_SEED=1 for FICTIONAL missions): an acknowledgment naming its company only in the body is
// moved by the agent ("Agent 86%" chip in the log, Undo); a tie at one company needs you, with the
// agent's pick pre-selected as "Suggested (72%)"; the bell shows the chip on an agent move; Settings →
// Connections has "Move at" and no Claude switch. 24px targets, keyboard, 400px.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useOwnServer, ROOT } from './servers.helpers.js';
import { GLOBEX_JD } from './port-c.helpers.js';
import { ensureReady } from './tutorials.helpers.js';

const PORT = Number(process.env.HUD_AIMATCH_PORT || 7993);
useOwnServer(test, { port: PORT, name: 'gmail-ai-match', env: { RESUME_TEST_SEED: '1' } });
test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.AIMATCH_SHOTS || 'test-results/gmail-ai-match/';
const MISSIONS = [
  { id: 'umbrella-data', job: 'Data Engineer · Umbrella Works', company: 'Umbrella Works', title: 'Data Engineer', status: 'generated' },
  { id: 'initech-ui', job: 'UI Engineer · Initech', company: 'Initech', title: 'UI Engineer', status: 'generated' },
  { id: 'acme-fe', job: 'Frontend Engineer · Acme Widgets', company: 'Acme Widgets', title: 'Frontend Engineer', status: 'generated' },
  { id: 'acme-platform', job: 'Platform Engineer · Acme Widgets', company: 'Acme Widgets', title: 'Platform Engineer', status: 'generated' },
].map((m) => ({ ...m, match_pct: 80, age_days: 1 }));

/** A fixture email with today's date (the missions were made yesterday). */
function eml(name) {
  const raw = readFileSync(join(ROOT, 'tests/fixtures/app-mail', name), 'utf8');
  return redate(raw);
}
const redate = (raw) => raw.replace(/^Date: .*$/m, `Date: ${new Date().toUTCString()}`);

/** An acknowledgment naming Initech only in its body. */
const INITECH = redate(`From: "Careers" <careers@myworkday.com>
To: jordan.sample@example.com
Subject: Application received
Date: x
Message-ID: <wd-ai-initech-0201@myworkday.com>
Content-Type: text/plain; charset=utf-8

Thank you for applying to Initech. We have received your application.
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
  for (const f of ['ai-body-ack.eml', 'tie-ack.eml']) {
    expect((await request.post('/api/test/app-mail', { data: { raw: eml(f) } })).ok()).toBeTruthy();
  }
});

test('Settings → Connections: Move at, and no Claude switch', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#settings-connections');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  const panel = page.getByTestId('gmail-tracking');
  await expect(panel.getByTestId('tracking-claude-input')).toHaveCount(0);
  const input = panel.getByTestId('tracking-threshold');
  await expect(input).toHaveValue('80');
  await expect(input).toBeEnabled();
  await expectTarget(input);
  await expect(panel.locator('hud-info-tip[label="About Move at"]')).toHaveCount(1);
  // Keyboard: a bad value is refused beside the field; a good one is saved on Enter.
  await input.focus();
  await expect(input).toBeFocused();
  await input.fill('40');
  await input.press('Enter');
  await expect(panel.getByTestId('tracking-threshold-error')).toContainText('50 to 99');
  await input.fill('90');
  await input.press('Enter');
  await expect(panel.getByTestId('tracking-threshold-error')).toHaveCount(0);
  await expect.poll(async () => (await (await page.request.get('/api/tracking')).json()).settings.ai_match_threshold).toBe(0.9);
  await input.fill('80');
  await input.press('Enter');
  await expect.poll(async () => (await (await page.request.get('/api/tracking')).json()).settings.ai_match_threshold).toBe(0.8);
  await panel.scrollIntoViewIfNeeded();
  await panel.screenshot({ path: `${SHOTS}1440-settings-threshold.png` });
});

test('Check now: the agent moves one email and suggests a mission for a tie', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#settings-connections');
  const panel = page.getByTestId('gmail-tracking');
  await panel.getByTestId('tracking-check').click();
  await expect(page.getByLabel('Messages').getByText('Gmail: 1 mission moved · 1 needs you')).toBeVisible();
  expect(await status(request, 'umbrella-data')).toBe('applied');
  expect(await status(request, 'acme-fe')).toBe('generated');
  expect(await status(request, 'acme-platform')).toBe('generated');

  await page.goto('/#inbox');
  const list = page.getByTestId('app-emails');
  const ack = list.locator('[data-testid="log-row"][data-decision="moved"]');
  await expect(ack).toContainText('Data Engineer · Umbrella Works');
  await expect(ack.getByTestId('log-agent')).toHaveText('Agent 86%');
  const tip = ack.getByTestId('log-reason-tip');
  await expect(tip).toHaveAttribute('text', /Umbrella Works/);
  // The tip is a 24px button reachable by keyboard.
  const tipButton = tip.getByRole('button');
  await expectTarget(tipButton);
  await tipButton.focus();
  await expect(tipButton).toBeFocused();
  const tie = list.locator('[data-testid="log-row"][data-decision="needs_you"]');
  const pick = tie.getByTestId('app-email-pick');
  await expect(pick.locator('option:checked')).toHaveText(/^Suggested \(72%\): .*Acme Widgets$/);
  await expectTarget(pick);
  await page.screenshot({ path: `${SHOTS}1440-inbox-ai.png`, fullPage: true });

  // Undo from the log.
  await ack.getByTestId('log-undo').click();
  await expect.poll(() => status(request, 'umbrella-data')).toBe('generated');
  await expect(list.locator('[data-testid="log-row"][data-decision="undone"]')).toContainText('We received your application');
});

test('the bell shows the chip on an agent move', async ({ page, request }) => {
  expect((await request.post('/api/test/app-mail', { data: { raw: INITECH } })).ok()).toBeTruthy();
  let r = await (await request.post('/api/tracking/check')).json();
  expect(r.moved).toBe(1);
  expect(await status(request, 'initech-ui')).toBe('applied');
  // Read once: a further check changes nothing.
  r = await (await request.post('/api/tracking/check')).json();
  expect(r.moved).toBe(0);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#inbox');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('notif-bell').click();
  const item = page.getByTestId('notif-gmail').locator('[data-testid="notif-gmail-item"]', { hasText: 'Initech' });
  await expect(item.getByTestId('notif-gmail-ai')).toHaveText('Agent 86%');
  await expectTarget(item.getByTestId('notif-gmail-undo'));
  await page.screenshot({ path: `${SHOTS}1440-bell-ai.png` });
  await page.keyboard.press('Escape');
});

test('400: the chip, the suggestion and Move at fit a phone', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 844 });
  await page.goto('/#inbox');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  const list = page.getByTestId('app-emails');
  await expect(list.getByTestId('log-agent').first()).toBeVisible();
  await noSideways(page);
  await page.screenshot({ path: `${SHOTS}400-inbox-ai.png`, fullPage: true });
  await page.goto('/#settings-connections');
  const panel = page.getByTestId('gmail-tracking');
  await expect(panel.getByTestId('tracking-threshold')).toBeVisible();
  await expectTarget(panel.getByTestId('tracking-threshold'));
  await noSideways(page);
  await panel.scrollIntoViewIfNeeded();
  await panel.screenshot({ path: `${SHOTS}400-settings-threshold.png` });
});
