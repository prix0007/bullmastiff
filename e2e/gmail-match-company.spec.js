// gmail-match-company in Brave, on a pristine server of its own (RESUME_FAKE_MAIL=1, the fake Gmail;
// RESUME_FAKE_ASSISTANT=1; RESUME_TEST_SEED=1): a mission built from a PASTED job description (no
// listing, so no company until now) gets its company from its name and JD, and an acknowledgment that
// arrived two days BEFORE the mission was made moves it to applied on Check now. The Resumes detail
// header shows the company; it is edited inline by mouse and keyboard (Enter saves, Esc cancels),
// with 24px targets and no sideways scroll at 400px. FICTIONAL data only (Northwind, Jordan Sample).
import { test, expect } from '@playwright/test';
import { useOwnServer } from './servers.helpers.js';
import { ensureReady } from './tutorials.helpers.js';

const PORT = Number(process.env.HUD_MAILCO_PORT || 9041);
useOwnServer(test, { port: PORT, name: 'gmail-match-company', env: { RESUME_TEST_SEED: '1' } });
test.describe.configure({ mode: 'serial' });

const SHOTS = 'test-results/gmail-match-company/';
const JOB = 'Northwind: Senior Frontend Engineer';
const JD = `Secure every identity.
Northwind builds sign-in for thousands of teams. We are looking for builders who ship.

Senior Frontend Engineer - Support Tooling
Build our React and TypeScript web platform, own Core Web Vitals, a Storybook design system and Playwright
end-to-end tests. Node.js and Docker on AWS.`;
let id;

/** An acknowledgment sent two days before the mission was made (the user applied first). */
function ack() {
  const date = new Date(Date.now() - 2 * 86_400_000).toUTCString();
  return `From: "Northwind Talent" <no-reply@us.greenhouse-mail.io>
To: jordan.sample@example.com
Subject: Thank you for applying to Northwind
Date: ${date}
Message-ID: <gh-mailco-northwind-0001@greenhouse-mail.io>
Content-Type: text/plain; charset=utf-8

Hi Jordan,

Thank you for applying to Northwind. We received your application and will review it soon.
`;
}

const app = async (request) => (await request.get(`/api/applications/${id}`)).json();

async function expectTarget(locator) {
  const box = await locator.boundingBox();
  expect(box, 'visible').not.toBeNull();
  expect(box.height).toBeGreaterThanOrEqual(24);
  expect(box.width).toBeGreaterThanOrEqual(24);
}

async function openMission(page, width = 1440) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/#resumes');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('mission-log').locator(`[data-app-id="${id}"]`).getByTestId('open-btn').click();
  await expect(page.getByTestId('company-btn')).toBeVisible();
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000);
  await ensureReady(request);
  const res = await request.post('/api/runs', { data: { jd: JD, job: JOB } });
  expect(res.ok()).toBeTruthy();
  const { run_id } = await res.json();
  await expect.poll(async () => (await (await request.get(`/api/runs/${run_id}`)).json()).status, { timeout: 200_000, intervals: [500] }).toBe('done');
  id = (await (await request.get(`/api/runs/${run_id}`)).json()).app_id;
  const mail = await request.put('/api/mail/account', { data: { email: 'jordan.sample@example.com', from_name: 'Jordan Sample', app_password: 'abcd efgh ijkl mnop' } });
  expect(mail.ok(), await mail.text()).toBeTruthy();
});

test('a pasted-JD mission gets its company and an earlier acknowledgment moves it on Check now', async ({ request }) => {
  const a = await app(request);
  expect(a.report.source ?? null).toBeNull();
  expect(a.company).toBe('Northwind');
  expect(a.company_by).toBe('text');
  expect(a.status).toBe('generated');
  expect((await request.post('/api/test/app-mail', { data: { raw: ack() } })).ok()).toBeTruthy();
  const r = await (await request.post('/api/tracking/check')).json();
  expect(r.moved).toBe(1);
  expect((await app(request)).status).toBe('applied');
  const items = (await (await request.get('/api/tracking')).json()).items;
  const row = items.find((i) => i.subject === 'Thank you for applying to Northwind');
  expect(row.state).toBe('moved');
  expect(row.app_id).toBe(id);
});

test('the company in the Resumes header: edit by mouse, Esc cancels', async ({ page, request }) => {
  await openMission(page);
  const btn = page.getByTestId('company-btn');
  await expect(btn).toHaveText('Northwind');
  await expect(btn).toHaveAttribute('aria-label', 'Company: Northwind. Edit');
  await expectTarget(btn);
  await btn.click();
  const input = page.getByTestId('company-input');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Northwind');
  await expect(page.locator('hud-info-tip[label="About the company"]')).toHaveCount(1);
  await expectTarget(page.getByTestId('company-save'));
  await input.fill('Nope Corp');
  await input.press('Escape');
  await expect(input).toHaveCount(0);
  await expect(btn).toHaveText('Northwind');
  await expect(btn).toBeFocused();
  await btn.click();
  await input.fill('Northwind Traders');
  await page.screenshot({ path: `${SHOTS}1440-editing.png` });
  await page.getByTestId('company-save').click();
  await expect(btn).toHaveText('Northwind Traders');
  const a = await app(request);
  expect(a.company).toBe('Northwind Traders');
  expect(a.company_by).toBe('user');
  expect(a.job).toBe(JOB);
});

test('keyboard: Tab to the company, Enter, type, Enter; a bad value is refused inline', async ({ page, request }) => {
  await openMission(page);
  const btn = page.getByTestId('company-btn');
  await btn.focus();
  await page.keyboard.press('Enter');
  const input = page.getByTestId('company-input');
  await expect(input).toBeFocused();
  await input.fill('x'.repeat(81));
  await input.press('Enter');
  await expect(page.getByTestId('company-error')).toContainText('80');
  await input.fill('Northwind');
  await input.press('Enter');
  await expect(btn).toHaveText('Northwind');
  await expect(btn).toBeFocused();
  expect((await app(request)).company).toBe('Northwind');
});

test('400px: the header wraps without sideways scroll', async ({ page }) => {
  await openMission(page, 400);
  const btn = page.getByTestId('company-btn');
  await expectTarget(btn);
  await btn.click();
  await expect(page.getByTestId('company-input')).toBeVisible();
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over).toBeLessThanOrEqual(1);
  await page.screenshot({ path: `${SHOTS}400-editing.png` });
  await page.getByTestId('company-input').press('Escape');
});
