// pipeline-card-details in Brave, on a pristine server of its own (RESUME_FAKE_MAIL=1, the fake Gmail;
// FICTIONAL Jordan Sample): a card shows its emails and the interview date read from one, opens its
// details by click, Enter and the emails button, keeps Tab inside, gives focus back on Esc, and fits
// 1440, 1024 and 390 px with no clipped text and no sideways scroll.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useOwnServer, ROOT } from './servers.helpers.js';
import { GLOBEX_JD } from './port-c.helpers.js';
import { ensureReady } from './tutorials.helpers.js';
import { clippedText } from './audit-probe.js';

const PORT = Number(process.env.HUD_GMAIL_PORT || 7988);
useOwnServer(test, { port: PORT, name: 'pipeline-card-details', env: { RESUME_TEST_SEED: '1' } });
test.describe.configure({ mode: 'serial' });
const SHOTS = 'test-results/pipeline-card-details/';
const ID = 'northwind-fe';
const JOB = 'Senior Frontend Engineer · Northwind Labs';
const DAY = new Date(Date.now() + 5 * 86_400_000);
const written = DAY.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000);
  await ensureReady(request);
  const { run_id } = await (await request.post('/api/runs', { data: { jd: GLOBEX_JD, job: 'Globex Platform Engineer' } })).json();
  await expect.poll(async () => (await (await request.get(`/api/runs/${run_id}`)).json()).status, { timeout: 200_000, intervals: [500] }).toBe('done');
  const from = (await (await request.get(`/api/runs/${run_id}`)).json()).app_id;
  const seeded = await request.post('/api/test/missions', { data: { from, missions: [{ id: ID, job: JOB, company: 'Northwind Labs', title: 'Senior Frontend Engineer', status: 'generated', match_pct: 80, age_days: 1 }] } });
  expect(seeded.ok(), await seeded.text()).toBeTruthy();
  expect((await request.put('/api/mail/account', { data: { email: 'jordan.sample@example.com', from_name: 'Jordan Sample', app_password: 'abcd efgh ijkl mnop' } })).ok()).toBeTruthy();
  const ack = readFileSync(join(ROOT, 'tests/fixtures/app-mail/greenhouse-ack.eml'), 'utf8').replace(/^Date: .*$/m, `Date: ${new Date().toUTCString()}`);
  const raw = `${ack.trimEnd()}\n\nYour interview is scheduled for ${written} at 10:30 AM IST.\n`;
  expect((await request.post('/api/test/app-mail', { data: { raw } })).ok()).toBeTruthy();
  expect((await request.post('/api/tracking/check')).ok()).toBeTruthy();
});

const card = (page) => page.locator(`.card[data-app-id="${ID}"]`);
const dialog = (page) => page.getByRole('dialog', { name: JOB });

async function open(page, width) {
  test.setTimeout(30_000);
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto('/#pipeline');
  await expect(card(page).getByTestId('card-emails')).toBeVisible();
}

test('the card shows its email and the interview date, and Enter opens the details', async ({ page }) => {
  await open(page, 1440);
  await expect(card(page).getByTestId('card-emails')).toHaveAccessibleName(new RegExp(`^1 email, 1 unread, for ${JOB}`));
  await expect(card(page).getByTestId('card-date')).toContainText(/Interview .*10:30/);
  await card(page).focus();
  await page.keyboard.press('Enter');
  await expect(dialog(page)).toBeVisible();
  await expect(page.getByTestId('details-facts')).toContainText('Northwind Labs');
  await expect(page.getByTestId('details-dates')).toContainText('10:30 IST');
  await expect(page.getByTestId('details-email')).toHaveCount(1);
  await expect(page.getByTestId('details-email').getByRole('link', { name: /^Open in Gmail/ })).toHaveAttribute('href', /mail\.google\.com/);
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => {
      let a = document.activeElement;
      while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
      for (let n = a; n; n = n.parentNode ?? n.host) if (n.localName === 'hud-drawer') return true;
      return false;
    }), `Tab ${i + 1} stays inside`).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(card(page)).toBeFocused();
});

test('the emails button goes to Emails; a click opens the card and its own controls do not', async ({ page }) => {
  await open(page, 1440);
  await card(page).getByTestId('card-emails').click();
  await expect(page.getByRole('heading', { name: 'Emails', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await card(page).getByRole('button', { name: /^Move .* to…$/ }).click();
  await expect(dialog(page)).toBeHidden();
  await page.keyboard.press('Escape');
  await card(page).getByTestId('card-ats').click();
  await expect(dialog(page)).toBeVisible();
});

test('a move from the dialog moves the card', async ({ page, request }) => {
  await open(page, 1440);
  await card(page).getByTestId('card-details').click();
  await page.getByTestId('details-to').selectOption('offer');
  await page.getByTestId('details-move').click();
  await expect.poll(async () => (await (await request.get(`/api/applications/${ID}`)).json()).status).toBe('offer');
  await expect(page.getByTestId('details-facts')).toContainText('Offer');
  await expect(page.getByTestId('details-said')).toHaveText('Moved to Offer.');
  await expect(page.getByTestId('details-move')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('col-offer').locator(`[data-app-id="${ID}"]`)).toBeFocused();
});

for (const width of [1440, 1024, 390]) {
  test(`fits at ${width}`, async ({ page }) => {
    await open(page, width);
    await page.screenshot({ path: `${SHOTS}${width}-board.png` });
    await card(page).getByTestId('card-details').click();
    await expect(page.getByTestId('details-email')).toHaveCount(1);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}${width}-details.png` });
    const box = await dialog(page).boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    expect(await dialog(page).locator('.body').evaluate((b) => b.scrollWidth - b.clientWidth)).toBeLessThanOrEqual(1);
    expect((await page.evaluate(clippedText, 'hud-stage-pipeline')).map((f) => f.text.slice(0, 60))).toEqual([]);
    for (const b of await dialog(page).locator('button:visible, select:visible').all()) expect((await b.boundingBox()).height).toBeGreaterThanOrEqual(24);
  });
}
