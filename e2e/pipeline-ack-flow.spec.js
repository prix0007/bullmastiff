// gmail-ack-flow in Brave, on a pristine server of its own (RESUME_FAKE_MAIL=1, the fake Gmail;
// RESUME_FAKE_ASSISTANT=1, the scripted Claude; RESUME_TEST_SEED=1 for FICTIONAL missions):
// a Work at a Startup acknowledgment ("Your application to Quillfeather Labs has been received") and
// a confident rejection move their cards on Check now (gmail-agent-pipeline: the agent moves every
// confident label, and the card's mail strip is gone); an email the agent can't place is asked about:
// the bell's one "1 email needs you" row opens Inbox → Needs you, Add to mission (Confirmation) moves
// the card, and Undo in the log puts the email back to Needs you. "N waiting for you" on the sync line links to Inbox.
// 24px targets, keyboard, 400px.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useOwnServer, ROOT } from './servers.helpers.js';
import { GLOBEX_JD } from './port-c.helpers.js';
import { ensureReady } from './tutorials.helpers.js';

const PORT = Number(process.env.HUD_ACKFLOW_PORT || 9081);
useOwnServer(test, { port: PORT, name: 'pipeline-ack-flow', env: { RESUME_TEST_SEED: '1', RESUME_FAKE_ASSISTANT_DELAY_MS: '0' } });
test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.ACKFLOW_SHOTS || 'test-results/pipeline-ack-flow/';
const MISSIONS = [
  { id: 'quill-fe', job: 'Frontend Engineer · Quillfeather Labs', company: 'Quillfeather Labs', title: 'Frontend Engineer', status: 'generated' },
  { id: 'stark-sre', job: 'Site Reliability Engineer · Stark Ledger', company: 'Stark Ledger', title: 'Site Reliability Engineer', status: 'applied' },
  { id: 'spe-platform', job: 'Platform Engineer · SPE', company: 'SPE', title: 'Platform Engineer', status: 'generated' },
].map((m) => ({ ...m, match_pct: 80, age_days: 1 }));

const redate = (raw) => raw.replace(/^Date: .*$/m, `Date: ${new Date().toUTCString()}`);
const fixture = (name) => redate(readFileSync(join(ROOT, 'tests/fixtures/app-mail', name), 'utf8'));

/** Work at a Startup: the company sits inside "Your application to … has been received". */
const WAAS = redate(`From: "Work at a Startup" <noreply@workatastartup.com>
To: jordan.sample@example.com
Subject: Your application to Quillfeather Labs has been received
Date: x
Message-ID: <waas-quill-0001@workatastartup.com>
Content-Type: text/plain; charset=utf-8

Hi Jordan,

Your application to Quillfeather Labs has been received. The founders review every application personally.
`);

/** A confirmation that names no company: the rules call it other, Claude can't place it. */
const UNPLACED = redate(`From: "Careers" <no-reply@hcm.oraclecloud.com>
To: jordan.sample@example.com
Subject: Submission confirmation
Date: x
Message-ID: <oracle-unplaced-0001@hcm.oraclecloud.com>
Content-Type: text/plain; charset=utf-8

Thanks, Jordan. We confirm receipt of your submission and will be in touch.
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

async function openPipeline(page, width = 1440) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/#pipeline');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByRole('heading', { level: 1, name: 'Pipeline' })).toBeVisible();
}

const card = (page, col, id) => page.getByTestId(`col-${col}`).locator(`.card[data-app-id="${id}"]`);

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
  for (const raw of [WAAS, fixture('rejection.eml'), UNPLACED]) {
    expect((await request.post('/api/test/app-mail', { data: { raw } })).ok()).toBeTruthy();
  }
});

test('Check now: the Work at a Startup ack and the rejection move, "1 waiting for you"', async ({ page, request }) => {
  await openPipeline(page);
  await expect(card(page, 'generated', 'quill-fe')).toBeVisible();
  await page.getByTestId('gmail-sync-check').click();
  await expect(page.locator('#sr-status')).toContainText('Gmail: 2 missions moved · 1 needs you', { timeout: 30_000 });
  await expect(card(page, 'applied', 'quill-fe')).toBeVisible();
  expect(await status(request, 'quill-fe')).toBe('applied');
  // gmail-agent-pipeline: a confident rejection moves at once (Undo in the log and the bell).
  await expect(card(page, 'rejected', 'stark-sre')).toBeVisible();
  expect(await status(request, 'stark-sre')).toBe('rejected');
  // The sync line counts what waits for the user (the unplaced email) and links to Inbox.
  const waiting = page.getByTestId('gmail-sync-waiting');
  await expect(waiting).toHaveText('1 waiting for you');
  await expect(waiting).toHaveAttribute('href', '#inbox-needs-you');
  await expectTarget(waiting);
  await page.screenshot({ path: `${SHOTS}1440-pipeline-strip.png` });
});

test('the bell → Needs you → Add to mission moves the card, and Undo puts the email back', async ({ page, request }) => {
  await openPipeline(page);
  await page.getByTestId('notif-bell').click();
  const row = page.getByTestId('notif-gmail-needs');
  await expect(row).toContainText('1 email needs you');
  const open = row.getByTestId('notif-gmail-needs-open');
  await expectTarget(open);
  await open.click();
  await expect(page).toHaveURL(/#inbox-needs-you/);
  const list = page.getByTestId('app-emails');
  await expect(list.locator('[data-testid="log-filter"][data-decision="needs_you"]')).toHaveAttribute('aria-current', 'true');
  const it = list.locator('[data-testid="log-row"][data-decision="needs_you"]');
  await expect(it).toHaveCount(1);
  await expect(it).toContainText('Submission confirmation');
  await expect(it.getByTestId('log-reason')).toHaveText(/\S/);
  await it.getByTestId('app-email-search').fill('SPE');
  await it.getByTestId('app-email-pick').selectOption('spe-platform');
  await it.getByTestId('app-email-kind').selectOption('ack');
  for (const t of ['app-email-search', 'app-email-pick', 'app-email-kind', 'app-email-assign', 'app-email-not-job', 'app-email-dismiss']) await expectTarget(it.getByTestId(t));
  await page.screenshot({ path: `${SHOTS}1440-inbox-needs-you.png`, fullPage: true });
  await it.getByTestId('app-email-assign').click();
  await expect.poll(() => status(request, 'spe-platform')).toBe('applied');
  // The card moved.
  await openPipeline(page);
  await expect(card(page, 'applied', 'spe-platform')).toBeVisible();
  // Undo (in the Inbox log): the mission back to generated, the email back to Needs you.
  await page.goto('/#inbox');
  const moved = page.getByTestId('app-emails').locator('[data-testid="log-row"][data-decision="moved"]', { hasText: 'Submission confirmation' });
  await moved.getByTestId('log-undo').click();
  await expect.poll(() => status(request, 'spe-platform')).toBe('generated');
  await page.goto('/#inbox-needs-you');
  await expect(page.getByTestId('app-emails').locator('[data-testid="log-row"][data-decision="needs_you"]', { hasText: 'Submission confirmation' }).getByTestId('app-email-assign')).toBeVisible();
});

test('400: the waiting link fits without sideways scrolling', async ({ page }) => {
  await openPipeline(page, 400);
  await expect(page.getByTestId('gmail-sync-waiting')).toHaveText('1 waiting for you');
  await expectTarget(page.getByTestId('gmail-sync-waiting'));
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over).toBeLessThanOrEqual(1);
  await page.screenshot({ path: `${SHOTS}400-pipeline.png`, fullPage: true });
});
