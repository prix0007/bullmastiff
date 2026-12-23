// mission-rename in Brave, on a pristine server of its own (RESUME_TEST_SEED=1): one real build of
// the FICTIONAL tests/fixtures profile.
// - rename by mouse (the pencil, Save) and by keyboard (Tab to the pencil, Enter, type, Enter);
// - Esc cancels; a failed save keeps the typed text with an inline error and Retry;
// - the new name shows on the card, the ATS score heading and, after a reload, in Pipeline;
// - the id, the PDF route and the build history stay; the download is named after the new name.
import { test, expect } from '@playwright/test';
import { useOwnServer } from './servers.helpers.js';
import { GLOBEX_JD } from './port-c.helpers.js';
import { ensureReady } from './tutorials.helpers.js';

const PORT = Number(process.env.HUD_RENAME_PORT || 8735);
useOwnServer(test, { port: PORT, name: 'rename', env: { RESUME_TEST_SEED: '1' } });
test.describe.configure({ mode: 'serial' });

const SHOTS = 'test-results/mission-rename/';
const FIRST = 'Globex Platform Engineer';
let id;

async function openMission(page, width = 1440) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/#resumes');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  const card = page.getByTestId('mission-log').locator(`[data-app-id="${id}"]`);
  await card.getByTestId('open-btn').click();
  await expect(page.getByTestId('rename-btn')).toBeVisible();
}

const title = (page) => page.getByTestId('detail-title');
const input = (page) => page.getByTestId('rename-input');
const nameNow = async (request) => (await (await request.get(`/api/applications/${id}`)).json()).job;

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000);
  await ensureReady(request);
  const res = await request.post('/api/runs', { data: { jd: GLOBEX_JD, job: FIRST } });
  expect(res.ok()).toBeTruthy();
  const { run_id } = await res.json();
  await expect.poll(async () => (await (await request.get(`/api/runs/${run_id}`)).json()).status, { timeout: 200_000, intervals: [500] }).toBe('done');
  id = (await (await request.get(`/api/runs/${run_id}`)).json()).app_id;
});

test('rename by mouse: the pencil, type, Save; the card and the ATS heading follow', async ({ page, request }) => {
  await openMission(page);
  const before = await (await request.get(`/api/applications/${id}`)).json();
  const pencil = page.getByRole('button', { name: 'Rename mission' });
  const box = await pencil.boundingBox();
  expect(box.width).toBeGreaterThanOrEqual(24);
  expect(box.height).toBeGreaterThanOrEqual(24);
  await pencil.click();
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue(FIRST);
  await input(page).fill('Globex Staff Platform Engineer');
  await page.screenshot({ path: `${SHOTS}1440-editing.png` });
  await page.getByTestId('rename-save').click();
  await expect(title(page)).toHaveText('Globex Staff Platform Engineer');
  await expect(input(page)).toHaveCount(0);
  await expect(page.locator(`[data-app-id="${id}"] [data-testid="open-btn"]`)).toHaveText('Globex Staff Platform Engineer');
  await expect(page.getByTestId('score-job')).toHaveText('Globex Staff Platform Engineer');
  await expect(page.locator('#sr-status')).toContainText('Renamed to Globex Staff Platform Engineer');
  const after = await (await request.get(`/api/applications/${id}`)).json();
  expect(after.id).toBe(before.id);
  expect(after.pdf).toBe(before.pdf);
  expect(after.builds).toBe(before.builds);
  expect(after.events.at(-1).kind).toBe('renamed');
  const dl = await request.get(`/download/${id}`);
  expect(dl.headers()['content-disposition']).toContain('Globex-Staff-Platform-Engineer-Resume.pdf');
});

test('rename by keyboard: Tab to the pencil, Enter, type, Enter; then Esc cancels', async ({ page, request }) => {
  await openMission(page);
  // The pencil is in the tab order just before the company (gmail-match-company) and the role
  // (jd-title-headline), then the Generate menu.
  await page.getByTestId('generate-btn').focus();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('role-btn')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('company-btn')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('rename-btn')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(input(page)).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Globex Platform Lead');
  await page.keyboard.press('Enter');
  await expect(title(page)).toHaveText('Globex Platform Lead');
  expect(await nameNow(request)).toBe('Globex Platform Lead');
  // Focus comes back to the pencil, so the keyboard user can go on.
  await expect(page.getByTestId('rename-btn')).toBeFocused();

  await page.keyboard.press('Enter');
  await expect(input(page)).toBeFocused();
  await page.keyboard.type(' (draft)');
  await page.keyboard.press('Escape');
  await expect(input(page)).toHaveCount(0);
  await expect(title(page)).toHaveText('Globex Platform Lead');
  expect(await nameNow(request)).toBe('Globex Platform Lead');
});

test('a failed save keeps the text with an inline error and Retry', async ({ page, request }) => {
  await openMission(page);
  let fail = true;
  await page.route(`**/api/applications/${id}`, (route) => {
    if (route.request().method() === 'PATCH' && fail) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'The server is busy; try again.' }) });
    return route.fallback();
  });
  await page.getByTestId('rename-btn').click();
  await input(page).fill('Globex Principal Engineer');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('rename-error')).toContainText('busy');
  await expect(input(page)).toHaveValue('Globex Principal Engineer');
  await page.screenshot({ path: `${SHOTS}1440-error.png` });
  expect(await nameNow(request)).toBe('Globex Platform Lead');
  fail = false;
  await page.getByTestId('rename-retry').click();
  await expect(title(page)).toHaveText('Globex Principal Engineer');
  expect(await nameNow(request)).toBe('Globex Principal Engineer');
});

test('an invalid name says why and saves nothing', async ({ page, request }) => {
  await openMission(page);
  await page.getByTestId('rename-btn').click();
  await input(page).fill('   ');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('rename-error')).toContainText('1 to 120');
  await expect(page.getByTestId('rename-retry')).toHaveCount(0);
  await page.keyboard.press('Escape');
  expect(await nameNow(request)).toBe('Globex Principal Engineer');
});

test('Pipeline shows the new name after a reload; 400 px has no sideways scroll while editing', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#pipeline');
  await page.reload();
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('.title', { hasText: 'Globex Principal Engineer' }).first()).toBeVisible();
  await expect(page.locator('.title', { hasText: FIRST })).toHaveCount(0);

  await openMission(page, 400);
  await page.getByTestId('rename-btn').click();
  await expect(input(page)).toBeVisible();
  await page.screenshot({ path: `${SHOTS}400-editing.png` });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.keyboard.press('Escape');
});
