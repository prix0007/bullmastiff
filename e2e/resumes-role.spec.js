// jd-title-headline in Brave, on a pristine server of its own (RESUME_TEST_SEED=1, the fake mail and
// assistant): one real build of the FICTIONAL tests/fixtures profile (Jordan Sample) for a pasted JD
// that came from a listing titled "Staff Frontend Engineer" at the fictional Quillfeather Labs.
// - the build's headline is the job's own title minus Staff (the profile never says Staff), and the
//   report line says "From the job title · Staff left out: not in your profile";
// - the role button beside the company: 24px, edited by keyboard (Enter, type, Enter), focus back;
// - Esc cancels with focus back on the role button; 81 characters are refused inline;
// - summary-follows-title: the summary opens with that headline (in the PDF's text layer, every later
//   word kept) and the report line says "Summary: matched to the job title";
// - at 400px the header and the summary line wrap and the page does not scroll sideways.
import { execFileSync } from 'node:child_process';
import { test, expect } from '@playwright/test';
import { useOwnServer } from './servers.helpers.js';
import { GLOBEX_JD } from './port-c.helpers.js';
import { ensureReady } from './tutorials.helpers.js';

const PORT = Number(process.env.HUD_ROLE_PORT || 9047);
useOwnServer(test, { port: PORT, name: 'resumes-role', env: { RESUME_TEST_SEED: '1' } });
test.describe.configure({ mode: 'serial' });

const SHOTS = 'test-results/resumes-role/';
const JOB = 'Quillfeather Labs Frontend';
let id;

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
  await expect(page.getByTestId('role-btn')).toBeVisible();
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000);
  await ensureReady(request);
  const res = await request.post('/api/runs', {
    data: {
      jd: GLOBEX_JD,
      job: JOB,
      source_url: 'https://jobs.example.com/quillfeather/staff-frontend-engineer',
      source_title: 'Staff Frontend Engineer',
      source_company: 'Quillfeather Labs',
    },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  const { run_id } = await res.json();
  await expect.poll(async () => (await (await request.get(`/api/runs/${run_id}`)).json()).status, { timeout: 200_000, intervals: [500] }).toBe('done');
  id = (await (await request.get(`/api/runs/${run_id}`)).json()).app_id;
});

test('a Staff listing: the headline drops Staff and the report says so', async ({ page, request }) => {
  const a = await app(request);
  expect(a.role).toBe('Staff Frontend Engineer');
  expect(a.role_by).toBe('source');
  expect(a.report.headline).toBe('Frontend Engineer');
  expect(a.report.headline_origin).toBe('jd_title');
  expect(a.report.headline_removed).toEqual(['Staff']);

  await openMission(page);
  await expect(page.getByTestId('headline-origin')).toHaveText('Headline: From the job title · Staff left out: not in your profile');
  await expect(page.getByTestId('gauge-headline')).toContainText('Frontend Engineer');
  await expect(page.getByTestId('gauge-headline')).not.toContainText('Staff');
  await page.screenshot({ path: `${SHOTS}1440-report.png` });
});

test('the summary opens with the job-title headline, in the PDF and in the report line', async ({ page, request }) => {
  const a = await app(request);
  expect(a.report.summary_origin).toBe('role_swap');
  expect(a.report.summary_note ?? null).toBeNull();
  // The PDF's text layer: the summary opens with the headline and keeps the profile's later words
  // (every fixture summary goes on "... with 5 years of experience"); no profile opening is left.
  const pdf = await request.get(`/pdf/${id}`);
  expect(pdf.ok()).toBeTruthy();
  const text = execFileSync('pdftotext', ['-', '-'], { input: await pdf.body() }).toString().replace(/\s+/g, ' ');
  expect(text).toContain('Frontend Engineer with 5 years of experience');
  for (const old of ['Data Analyst with', 'Analytics Engineer with', 'Product Analyst with']) expect(text).not.toContain(old);
  expect(text).not.toContain('Staff');

  await openMission(page);
  const line = page.getByTestId('summary-origin');
  await expect(line).toHaveText('Summary: matched to the job title');
  await expect(page.getByTestId('summary-ai')).toHaveCount(0);
  await expect(page.getByTestId('summary-refused')).toHaveCount(0);
});

test('the role button: 24px, edit by keyboard, Enter saves, focus comes back', async ({ page, request }) => {
  await openMission(page);
  const btn = page.getByTestId('role-btn');
  await expect(btn).toHaveAccessibleName('Role: Staff Frontend Engineer. Edit');
  await expectTarget(btn);
  // The role sits right after the company in the tab order.
  await page.getByTestId('company-btn').focus();
  await page.keyboard.press('Tab');
  await expect(btn).toBeFocused();
  await page.keyboard.press('Enter');
  const input = page.getByTestId('role-input');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Staff Frontend Engineer');
  await expect(page.locator('hud-info-tip[label="About the role"]')).toHaveCount(1);
  await expectTarget(page.getByTestId('role-save'));
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Senior Frontend Engineer');
  await page.keyboard.press('Enter');
  await expect(input).toHaveCount(0);
  await expect(btn).toHaveAccessibleName('Role: Senior Frontend Engineer. Edit');
  await expect(btn).toBeFocused();
  await expect(page.getByTestId('role-saved')).toBeVisible();
  await expect(page.locator('#sr-status')).toContainText('Role set to Senior Frontend Engineer');
  const a = await app(request);
  expect(a.role).toBe('Senior Frontend Engineer');
  expect(a.role_by).toBe('user');
  expect(a.job).toBe(JOB);
});

test('Esc cancels: the old role stays, nothing is saved, focus is back on the role button', async ({ page, request }) => {
  await openMission(page);
  const btn = page.getByTestId('role-btn');
  await btn.focus();
  await page.keyboard.press('Enter');
  const input = page.getByTestId('role-input');
  await expect(input).toBeFocused();
  await page.keyboard.type(' (draft)');
  await page.keyboard.press('Escape');
  await expect(input).toHaveCount(0);
  await expect(btn).toBeFocused();
  await expect(btn).toHaveAccessibleName('Role: Senior Frontend Engineer. Edit');
  expect((await app(request)).role).toBe('Senior Frontend Engineer');
});

test('81 characters are refused inline and nothing changes', async ({ page, request }) => {
  await openMission(page);
  await page.getByTestId('role-btn').click();
  const input = page.getByTestId('role-input');
  await input.fill('R'.repeat(81));
  await page.keyboard.press('Enter');
  const err = page.getByTestId('role-error');
  await expect(err).toContainText('80');
  await expect(err).toHaveAttribute('role', 'alert');
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(input).toHaveAttribute('aria-describedby', 'role-error');
  await expect(input).toBeFocused();
  await page.screenshot({ path: `${SHOTS}1440-error.png` });
  // The server refuses it too.
  const res = await request.patch(`/api/applications/${id}`, { data: { role: 'R'.repeat(81) } });
  expect(res.status()).toBe(400);
  await page.keyboard.press('Escape');
  expect((await app(request)).role).toBe('Senior Frontend Engineer');
});

test('400px: role and company wrap and the page does not scroll sideways, also while editing', async ({ page }) => {
  await openMission(page, 400);
  const company = await page.getByTestId('company-btn').boundingBox();
  const role = await page.getByTestId('role-btn').boundingBox();
  expect(company && role).toBeTruthy();
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(await overflow()).toBeLessThanOrEqual(0);
  // The summary line wraps inside the report.
  const line = page.getByTestId('summary-origin');
  await expect(line).toBeVisible();
  const box = await line.boundingBox();
  expect(box.x + box.width).toBeLessThanOrEqual(400);
  await page.getByTestId('role-btn').click();
  await expect(page.getByTestId('role-input')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}400-editing.png` });
  expect(await overflow()).toBeLessThanOrEqual(0);
  await page.keyboard.press('Escape');
});
