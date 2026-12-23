// pipeline-gmail-sync-status in Brave, on a pristine server of its own (RESUME_FAKE_MAIL=1, the
// fake Gmail; RESUME_TEST_SEED=1 for FICTIONAL missions): the Pipeline's one-line Gmail sync status
// ("Gmail synced 4m ago · next in ~11m") with Check now; the never checked, off, failed and no-Gmail
// states; 24px targets, keyboard focus, and no sideways scroll at 400px.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useOwnServer, ROOT } from './servers.helpers.js';
import { GLOBEX_JD } from './port-c.helpers.js';
import { ensureReady } from './tutorials.helpers.js';

const PORT = Number(process.env.HUD_PIPESYNC_PORT || 7990);
useOwnServer(test, { port: PORT, name: 'pipeline-gmail-sync', env: { RESUME_TEST_SEED: '1' } });
test.describe.configure({ mode: 'serial' });

const SHOTS = process.env.PIPESYNC_SHOTS || 'test-results/pipeline-gmail-sync/';
const MISSIONS = [
  { id: 'northwind-fe', job: 'Senior Frontend Engineer · Northwind Labs', company: 'Northwind Labs', title: 'Senior Frontend Engineer', status: 'generated' },
  { id: 'stark-sre', job: 'Site Reliability Engineer · Stark Ledger', company: 'Stark Ledger', title: 'Site Reliability Engineer', status: 'applied' },
].map((m) => ({ ...m, match_pct: 80, age_days: 1 }));

function eml(name) {
  const raw = readFileSync(join(ROOT, 'tests/fixtures/app-mail', name), 'utf8');
  return raw.replace(/^Date: .*$/m, `Date: ${new Date().toUTCString()}`);
}

async function expectTarget(locator) {
  const box = await locator.boundingBox();
  expect(box, 'visible').not.toBeNull();
  expect(box.height).toBeGreaterThanOrEqual(24);
  expect(box.width).toBeGreaterThanOrEqual(24);
}

/** Answer GET /api/tracking with the real overview, its settings changed by `over`. */
async function overrideSettings(page, over) {
  await page.route('**/api/tracking', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const body = await res.json();
    body.settings = { ...body.settings, ...over };
    await route.fulfill({ response: res, json: body });
  });
}

async function openPipeline(page, width = 1440) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/#pipeline');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByRole('heading', { level: 1, name: 'Pipeline' })).toBeVisible();
}

const line = (page) => page.getByTestId('gmail-sync');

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
  expect((await request.post('/api/test/app-mail', { data: { raw: eml('greenhouse-ack.eml') } })).ok()).toBeTruthy();
});

test('never checked: the line says so, with Check now as a 24px keyboard target', async ({ page }) => {
  await openPipeline(page);
  await expect(line(page)).toBeVisible();
  await expect(page.getByTestId('gmail-sync-text')).toHaveText('Gmail not checked yet');
  const check = page.getByTestId('gmail-sync-check');
  await expectTarget(check);
  await check.focus();
  await expect(check).toBeFocused();
  const outline = await check.evaluate((el) => getComputedStyle(el).outlineStyle);
  expect(outline).not.toBe('none');
});

test('Check now updates the time, reloads the board and announces the result', async ({ page }) => {
  await openPipeline(page);
  await expect(page.getByTestId('col-generated').locator('.card[data-app-id="northwind-fe"]')).toBeVisible();
  await page.getByTestId('gmail-sync-check').click();
  await expect(page.locator('#sr-status')).toContainText('Gmail: 1 mission moved', { timeout: 15_000 });
  await expect(page.getByTestId('gmail-sync-text')).toHaveText(/Gmail synced (just now|1m ago)/);
  await expect(page.getByTestId('gmail-sync-next')).toHaveText(/next in ~1[45]m/);
  await expect(page.getByTestId('gmail-sync-check')).toHaveAttribute('aria-busy', 'false');
  // The board reloaded: the acknowledged mission moved to Applied.
  await expect(page.getByTestId('col-applied').locator('.card[data-app-id="northwind-fe"]')).toBeVisible();
  // The full date and time in a tooltip on the time, by keyboard.
  const time = page.getByTestId('gmail-sync-time');
  await time.focus();
  await expect(page.locator('sl-tooltip[data-testid="gmail-sync-tip"]')).toHaveAttribute('content', /^Last checked .*\d{4}/);
  await expect(page.locator('sl-tooltip[data-testid="gmail-sync-tip"]')).toHaveAttribute('open', '');
  await page.screenshot({ path: `${SHOTS}1440-pipeline-synced.png` });
});

test('off: "Gmail tracking off" links to Settings → Connections', async ({ page, request }) => {
  expect((await request.patch('/api/tracking/settings', { data: { enabled: false } })).ok()).toBeTruthy();
  try {
    await openPipeline(page);
    await expect(page.getByTestId('gmail-sync-text')).toHaveText('Gmail tracking off');
    await expect(page.getByTestId('gmail-sync-next')).toHaveCount(0);
    const link = page.getByTestId('gmail-sync-settings');
    await expectTarget(link);
    await page.screenshot({ path: `${SHOTS}1440-pipeline-off.png` });
    await link.click();
    await expect(page).toHaveURL(/#settings-connections/);
  } finally {
    expect((await request.patch('/api/tracking/settings', { data: { enabled: true } })).ok()).toBeTruthy();
  }
});

test('a failed check shows a warning with the error in an info tip', async ({ page }) => {
  await overrideSettings(page, { last_error: 'Gmail rejected the app password' });
  await openPipeline(page);
  await expect(page.getByTestId('gmail-sync-text')).toHaveText(/Gmail check failed (just now|\d+m ago)/);
  await expect(line(page).locator('sl-icon[name="exclamation-triangle"]')).toBeVisible();
  const tip = page.getByTestId('gmail-sync-error');
  await expect(tip).toHaveAttribute('text', /Gmail rejected the app password/);
  await expectTarget(tip.locator('button'));
  await page.screenshot({ path: `${SHOTS}1440-pipeline-error.png` });
});

test('no Gmail: no line', async ({ page }) => {
  await overrideSettings(page, { gmail_connected: false, enabled: false, next_check_ms: null });
  await openPipeline(page);
  await expect(page.getByTestId('col-applied')).toBeVisible();
  await expect(line(page)).toHaveCount(0);
});

test('400: the line fits without sideways scrolling', async ({ page }) => {
  await openPipeline(page, 400);
  await expect(page.getByTestId('gmail-sync-text')).toHaveText(/Gmail synced/);
  await expectTarget(page.getByTestId('gmail-sync-check'));
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over).toBeLessThanOrEqual(1);
  const box = await line(page).boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(400);
  await page.screenshot({ path: `${SHOTS}400-pipeline-synced.png` });
});
