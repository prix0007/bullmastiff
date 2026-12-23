// track-applications-from-gmail in Brave, on a pristine server of its own (RESUME_FAKE_MAIL=1, the
// fake Gmail; RESUME_TEST_SEED=1 for FICTIONAL missions): Settings → Connections shows Mission
// updates (the switch on by default with Gmail, the interval, Check now with progress and the status
// line); a check reads every email: the agent moves an acknowledged mission forward and a rejected one
// to Rejected (gmail-agent-pipeline), and a tie needs you; Inbox → Application emails (the decision
// log) has Undo, Open in Gmail and Add to mission; the Pipeline card and
// the mission card show From Gmail; the bell lists the Gmail items; new controls are 24px targets.
// The fixture emails in tests/fixtures/app-mail are re-dated to now (they arrive after the missions).
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useOwnServer, ROOT } from './servers.helpers.js';
import { GLOBEX_JD } from './port-c.helpers.js';
import { ensureReady } from './tutorials.helpers.js';

const PORT = Number(process.env.HUD_GMAIL_PORT || 7988);
useOwnServer(test, { port: PORT, name: 'gmail-tracking', env: { RESUME_TEST_SEED: '1' } });
test.describe.configure({ mode: 'serial' });

const SHOTS = 'test-results/gmail-tracking/';
// open-app-email-and-brand: the Gmail link of greenhouse-ack.eml in the connected (fake) account.
const ACK_GMAIL = 'https://mail.google.com/mail/?authuser=jordan.sample%40example.com#search/rfc822msgid:gh-ack-0001%40us.greenhouse-mail.io';
const MISSIONS = [
  { id: 'northwind-fe', job: 'Senior Frontend Engineer · Northwind Labs', company: 'Northwind Labs', title: 'Senior Frontend Engineer', status: 'generated' },
  { id: 'stark-sre', job: 'Site Reliability Engineer · Stark Ledger', company: 'Stark Ledger', title: 'Site Reliability Engineer', status: 'applied' },
  { id: 'acme-fe', job: 'Frontend Engineer · Acme Widgets', company: 'Acme Widgets', title: 'Frontend Engineer', status: 'generated' },
  { id: 'acme-platform', job: 'Platform Engineer · Acme Widgets', company: 'Acme Widgets', title: 'Platform Engineer', status: 'generated' },
].map((m) => ({ ...m, match_pct: 80, age_days: 1 }));

/** A fixture email with today's date (the missions were made yesterday). */
function eml(name) {
  const raw = readFileSync(join(ROOT, 'tests/fixtures/app-mail', name), 'utf8');
  return raw.replace(/^Date: .*$/m, `Date: ${new Date().toUTCString()}`);
}

async function status(request, id) {
  return (await (await request.get(`/api/applications/${id}`)).json()).status;
}

async function expectTarget(locator) {
  const box = await locator.boundingBox();
  expect(box, 'visible').not.toBeNull();
  expect(box.height).toBeGreaterThanOrEqual(24);
  expect(box.width).toBeGreaterThanOrEqual(24);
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
  // The fake Gmail (nothing is sent or read for real).
  const mail = await request.put('/api/mail/account', { data: { email: 'jordan.sample@example.com', from_name: 'Jordan Sample', app_password: 'abcd efgh ijkl mnop' } });
  expect(mail.ok(), await mail.text()).toBeTruthy();
  for (const f of ['greenhouse-ack.eml', 'rejection.eml', 'tie-ack.eml', 'newsletter.eml']) {
    expect((await request.post('/api/test/app-mail', { data: { raw: eml(f) } })).ok()).toBeTruthy();
  }
  // The 3 MB mail: never downloaded.
  expect((await request.post('/api/test/app-mail', { data: { raw: eml('big.eml'), pad_bytes: 3 * 1024 * 1024 } })).ok()).toBeTruthy();
});

test('Settings → Connections: Mission updates is on with Gmail, and Check now updates missions', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#settings-connections');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  const panel = page.getByTestId('gmail-tracking');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('tracking-switch-input')).toBeChecked();
  await expect(panel.getByTestId('tracking-switch')).toContainText('Update missions from Gmail');
  await expect(panel.getByTestId('tracking-interval')).toHaveValue('15');
  await expect(panel.getByTestId('tracking-status')).toHaveText('Not checked yet.');
  // An interval outside 5-60 is refused next to the field.
  await panel.getByTestId('tracking-interval').fill('3');
  await panel.getByTestId('tracking-interval').press('Enter');
  await expect(panel.getByTestId('tracking-interval-error')).toContainText('5 to 60');
  await panel.getByTestId('tracking-interval').fill('15');
  await panel.getByTestId('tracking-interval').press('Enter');
  await expect(panel.getByTestId('tracking-interval-error')).toHaveCount(0);
  for (const id of ['tracking-check', 'tracking-see-emails']) await expectTarget(panel.getByTestId(id));
  await panel.getByTestId('tracking-check').click();
  // The ack and the rejection move; the tie and the newsletter (bulk mail) need you; the 3 MB mail is skipped.
  await expect(page.getByLabel('Messages').getByText('Gmail: 2 missions moved · 2 need you')).toBeVisible();
  await expect(panel.getByTestId('tracking-status')).toHaveText(/Last checked (just now|1 min ago) · 2 missions moved/);
  await page.screenshot({ path: `${SHOTS}1440-settings.png` });
  expect(await status(request, 'northwind-fe')).toBe('applied');
  expect(await status(request, 'stark-sre')).toBe('rejected');
  expect(await status(request, 'acme-fe')).toBe('generated');
  expect(await status(request, 'acme-platform')).toBe('generated');
});

test('the bell lists the Gmail items with their actions', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#inbox');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('notif-bell')).toHaveAttribute('aria-label', /Notifications, [1-9]\d* unread/);
  await page.getByTestId('notif-bell').click();
  const gmail = page.getByTestId('notif-gmail');
  await expect(gmail).toBeVisible();
  // Each moved email has its own row with Undo; what needs the user is the grouped row, which opens
  // Inbox on Needs you. No move button: confident rejections already moved.
  await expect(gmail.getByTestId('notif-gmail-item')).toHaveCount(2);
  await expect(gmail.getByTestId('notif-gmail-needs')).toContainText('2 emails need you');
  await expect(gmail.getByTestId('notif-gmail-needs-open')).toHaveAttribute('href', '#inbox-needs-you');
  await expect(gmail.getByTestId('notif-gmail-undo')).toHaveCount(2);
  await expect(gmail.getByTestId('notif-gmail-move')).toHaveCount(0);
  await expect(gmail.locator('[data-testid="notif-gmail-item"]', { hasText: 'Stark Ledger' })).toContainText('Rejected');
  for (const u of await gmail.getByTestId('notif-gmail-undo').all()) await expectTarget(u);
  await expectTarget(gmail.getByTestId('notif-gmail-read').first());
  // Open in Gmail on each From Gmail item: a real new-tab link to that one email.
  await expect(gmail.getByTestId('notif-gmail-gmail')).toHaveCount(2);
  const ackLink = gmail.locator('[data-testid="notif-gmail-item"]', { hasText: 'Northwind Labs' }).getByTestId('notif-gmail-gmail');
  await expect(ackLink).toHaveAttribute('href', ACK_GMAIL);
  await expect(ackLink).toHaveAttribute('target', '_blank');
  await expect(ackLink).toHaveAttribute('rel', 'noopener noreferrer');
  await expectTarget(ackLink);
  await page.screenshot({ path: `${SHOTS}1440-bell.png` });
  await page.keyboard.press('Escape');
});

test('Inbox → Application emails: Open in Gmail, Undo and Add to mission', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#inbox');
  const list = page.getByTestId('app-emails');
  // Every email read is logged, the 3 MB one too (skipped, never downloaded).
  await expect(list.getByTestId('log-row')).toHaveCount(5);
  await expect(list.locator('[data-testid="log-row"][data-decision="skipped"]')).toHaveCount(1);
  await page.screenshot({ path: `${SHOTS}1440-inbox.png`, fullPage: true });

  // Open in Gmail (open-app-email-and-brand): a real new-tab link to the email, named for its subject.
  const ack = list.locator('[data-testid="log-row"]', { hasText: 'Thank you for applying to Northwind Labs' });
  const link = ack.getByRole('link', { name: 'Open in Gmail: Thank you for applying to Northwind Labs (opens in a new tab)' });
  await expect(link).toHaveAttribute('href', ACK_GMAIL);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(link).toHaveText('Open in Gmail');
  await expectTarget(link);
  // By keyboard: it takes focus, and Enter opens a new tab (stopped before it leaves the machine).
  await page.context().route('https://mail.google.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>Gmail stub</title>' }));
  await link.focus();
  await expect(link).toBeFocused();
  const [tab] = await Promise.all([page.context().waitForEvent('page'), page.keyboard.press('Enter')]);
  await expect.poll(() => tab.url()).toBe(ACK_GMAIL);
  await tab.close();
  await page.context().unroute('https://mail.google.com/**');

  // Undo the agent's move from the log.
  await expectTarget(ack.getByTestId('log-undo'));
  await ack.getByTestId('log-undo').click();
  await expect.poll(() => status(request, 'northwind-fe')).toBe('generated');
  await expect(list.locator('[data-testid="log-row"][data-decision="undone"]', { hasText: 'Northwind Labs' })).toBeVisible();

  // Add the tie to the right mission.
  const tie = list.locator('[data-testid="log-row"][data-decision="needs_you"]', { hasText: 'Thanks for applying to Acme Widgets' });
  await tie.getByTestId('app-email-pick').selectOption('acme-platform');
  await expectTarget(tie.getByTestId('app-email-assign'));
  await tie.getByTestId('app-email-assign').click();
  await expect.poll(() => status(request, 'acme-platform')).toBe('applied');
  expect(await status(request, 'acme-fe')).toBe('generated');
});

test('the Pipeline and mission cards say From Gmail with the evidence', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#pipeline');
  const card = page.locator('.card[data-app-id="acme-platform"]');
  await expect(card.getByTestId('gmail-tag')).toContainText('From Gmail');
  await expect(card.locator('hud-info-tip')).toHaveCount(1);
  // The undone mission has no tag.
  await expect(page.locator('.card[data-app-id="northwind-fe"]').getByTestId('gmail-tag')).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}1440-pipeline.png` });
  await page.goto('/#resumes');
  const m = page.locator('.mcard[data-app-id="acme-platform"]');
  await expect(m.getByTestId('gmail-tag')).toContainText('From Gmail');
});

test('390: the panels fit a phone without sideways scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const hash of ['#inbox', '#settings-connections']) {
    await page.goto(`/${hash}`);
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await expect(page.getByTestId(hash === '#inbox' ? 'app-emails' : 'gmail-tracking')).toBeVisible();
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(over).toBeLessThanOrEqual(1);
    await page.screenshot({ path: `${SHOTS}390-${hash.slice(1)}.png`, fullPage: true });
  }
});

test('400: Open in Gmail fits each row\'s action line', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 844 });
  await page.goto('/#inbox');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  const list = page.getByTestId('app-emails');
  await expect(list.getByTestId('log-gmail').first()).toBeVisible();
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over).toBeLessThanOrEqual(1);
  for (const row of await list.getByTestId('log-row').all()) {
    const link = row.getByTestId('log-gmail');
    if (!(await link.count())) continue;
    await expect(link).toHaveAttribute('href', /^https:\/\/mail\.google\.com\/mail\/\?authuser=jordan\.sample%40example\.com#search\/rfc822msgid:/);
    await expectTarget(link);
    const a = await link.boundingBox();
    const box = await row.boundingBox();
    expect(a.x).toBeGreaterThanOrEqual(box.x);
    expect(a.x + a.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
    // The label is never cut.
    expect(await link.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
  await page.screenshot({ path: `${SHOTS}400-inbox-gmail.png`, fullPage: true });
});
