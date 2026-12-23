// add-resume-rebuild and add-resume-build-options in Brave, on a pristine server of its own with two
// real builds of the FICTIONAL Jordan Sample profile (tests/fixtures): Settings → Resume defaults set
// to 1 page, "Profile changed" on both missions, Rebuild all stale one at a time (each PDF then has 1
// page, by pdfinfo), a per-resume override (Build options → 2 pages), the Rebuild button at 1440, 1024
// and 390 (in More), and the stale notice after a profile edit.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, useOwnServer } from './servers.helpers.js';

const PORT = Number(process.env.HUD_REBUILD_PORT || 7986);
useOwnServer(test, { port: PORT, name: 'rebuild' });
test.describe.configure({ mode: 'serial' });

const JD = readFileSync(join(ROOT, 'tests/fixtures/jd-frontend.txt'), 'utf8');
const JOBS = ['Northwind Data Analyst', 'Example Corp Frontend'];

const pages = (pdf) => Number(/Pages:\s+(\d+)/.exec(execFileSync('pdfinfo', [pdf]).toString())?.[1]);

async function waitRun(request, id) {
  for (let i = 0; i < 1200; i++) {
    const r = await (await request.get(`/api/runs/${id}`)).json();
    if (r.status === 'done' || r.status === 'failed') {
      expect(r.status, JSON.stringify(r)).toBe('done');
      return r;
    }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('the build never finished');
}

async function idle(request) {
  await expect.poll(async () => (await (await request.get('/api/runs')).json()).filter((r) => r.status === 'queued' || r.status === 'running').length, { timeout: 240_000 }).toBe(0);
}

const apps = async (request) => (await request.get('/api/applications')).json();

test.beforeAll(async ({ request }) => {
  expect((await request.put('/api/account', { data: { name: 'Jordan Sample', email: 'jordan.sample@example.com', setup_done: true } })).ok()).toBeTruthy();
  await request.post('/api/account/tour', { data: { done: true } });
  for (const job of JOBS) {
    const r = await (await request.post('/api/runs', { data: { jd: JD, job } })).json();
    await waitRun(request, r.run_id);
  }
});

test('Resume defaults → 1 page marks both resumes stale; Rebuild all stale rebuilds them one at a time to 1 page', async ({ page, request }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#settings-resume');
  const pagesGroup = page.getByTestId('rd-pages');
  await expect(pagesGroup).toBeVisible();
  await expect(page.getByTestId('rd-help')).toContainText('What this changes');
  await expect(page.getByTestId('rd-save')).toBeDisabled();
  await pagesGroup.locator('sl-radio-button[value="1"]').click();
  // The fixture profile is long: one page also needs Projects and Summary off (fitting only leaves
  // out lower-relevance bullets down to a floor; it never shortens lines).
  for (const k of ['projects', 'summary']) await page.getByTestId(`rd-section-${k}`).locator('[part~="control"]').click();
  await expect(page.getByTestId('rd-state')).toHaveText('Unsaved changes');
  await page.getByTestId('rd-save').click();
  await expect(page.getByTestId('rd-note')).toContainText('2 resumes built before are out of date');
  // The last content section can't be turned off.
  const flip = (k) => page.getByTestId(`rd-section-${k}`).locator('[part~="control"]').click();
  for (const k of ['skills', 'education']) await flip(k);
  await expect(page.getByTestId('rd-section-experience')).toHaveJSProperty('disabled', true);
  await expect(page.getByTestId('rd-section-experience')).toContainText('The last content section stays on');
  for (const k of ['skills', 'education']) await flip(k);
  await expect(page.getByTestId('rd-state')).toHaveText('Saved');

  await page.goto('/#resumes');
  await expect(page.getByTestId('stale-badge')).toHaveCount(2);
  await expect(page.getByTestId('stale-badge').first()).toHaveText('Defaults changed');
  const all = page.getByTestId('rebuild-all-stale');
  await expect(all).toHaveText(/Rebuild all stale \(2\)/);
  await all.click();
  await expect(page.getByTestId('rebuild-all-progress')).toContainText(/Rebuilding [12] of 2/);
  await expect(page.getByTestId('rebuild-all-cancel')).toBeVisible();
  // One at a time: never two of these rebuilds in flight.
  let most = 0;
  for (let i = 0; i < 600; i++) {
    const active = (await (await request.get('/api/runs')).json()).filter((r) => r.status === 'queued' || r.status === 'running').length;
    most = Math.max(most, active);
    if (!(await page.getByTestId('rebuild-all-progress').count())) break;
    await page.waitForTimeout(300);
  }
  expect(most).toBeLessThanOrEqual(1);
  await expect(page.getByTestId('rebuild-all-progress')).toHaveCount(0, { timeout: 240_000 });
  await expect(page.getByTestId('stale-badge')).toHaveCount(0);
  await expect(all).toHaveCount(0);
  for (const a of await apps(request)) {
    expect(a.report.page_limit, a.id).toBe(1);
    expect(pages(a.pdf), a.id).toBe(1);
  }
});

test('Build options overrides one resume: 2 pages, "Custom: 2 pages", the other keeps the defaults', async ({ page, request }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#resumes');
  const [first, second] = await apps(request);
  await page.locator(`[data-app-id="${first.id}"] [data-testid="open-btn"]`).click();
  await expect(page.getByTestId('options-label')).toHaveText('Uses your defaults');
  await page.getByTestId('build-options-btn').click();
  const dlg = page.getByTestId('build-options');
  await expect(dlg.getByTestId('opts-pages')).toBeVisible();
  await expect(dlg.getByTestId('opts-save')).toBeDisabled();
  await dlg.getByTestId('opts-pages').locator('sl-radio-button[value="2"]').click();
  await dlg.getByTestId('opts-save').click();
  await expect(page.getByTestId('options-label')).toHaveText('Custom: 2 pages', { timeout: 20_000 });
  await idle(request);
  const after = (await apps(request)).find((a) => a.id === first.id);
  expect(after.report.page_limit).toBe(2);
  const other = (await apps(request)).find((a) => a.id === second.id);
  expect(other.report.page_limit).toBe(1);
  // Back to the defaults.
  await page.getByTestId('build-options-btn').click();
  await dlg.getByTestId('opts-defaults').click();
  await expect(page.getByTestId('options-label')).toHaveText('Uses your defaults', { timeout: 20_000 });
  await idle(request);
});

for (const width of [1440, 1024, 390]) {
  test(`Rebuild at ${width}: the header keeps one row; ${width === 1440 ? 'busy while it builds' : 'Rebuild is in a menu'}`, async ({ page, request }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/#resumes');
    await page.getByTestId('open-btn').first().click();
    await expect(page.getByTestId('detail-title')).not.toHaveText('No mission open');
    const row = await page.locator('.detail-actions').boundingBox();
    expect(row.height, 'one row of header actions').toBeLessThan(44);
    if (width !== 1440) {
      // 1024: one icon menu (Rebuild, Build options) beside Full screen, New tab and Download; 390: More.
      await expect(page.getByTestId('preview-rebuild')).toHaveCount(0);
      await page.getByTestId(width === 390 ? 'preview-more' : 'preview-rebuild-menu').click();
      const item = page.locator('sl-menu-item[data-testid="more-rebuild"]');
      await expect(item).toBeVisible();
      await item.click();
    } else {
      const btn = page.getByTestId('preview-rebuild');
      await expect(btn).toBeVisible();
      const tip = page.locator('sl-tooltip:has([data-testid="preview-rebuild"])');
      await btn.click();
      // Busy: aria-disabled (not disabled), so it keeps focus and its tooltip says why (ui-components.md).
      await expect(btn).toHaveAttribute('aria-disabled', 'true');
      await expect(btn).toHaveAttribute('aria-busy', 'true');
      await expect(tip).toHaveAttribute('content', 'This resume is building');
      await expect(btn).toBeFocused();
      // A focusable button: its tooltip opens on hover (a disabled one never did).
      await btn.hover();
      await expect(tip).toHaveAttribute('open', '');
    }
    await idle(request);
    if (width === 1440) await expect(page.getByTestId('preview-rebuild')).toHaveAttribute('aria-disabled', 'false', { timeout: 20_000 });
  });
}

test('a profile edit shows the calm stale notice; its Rebuild clears it', async ({ page, request }) => {
  test.setTimeout(180_000);
  expect((await request.post('/api/profile/ops', { data: { op: 'set_text', id: 'summary/0', text: 'Frontend engineer who ships accessible React apps for demo teams.' } })).ok()).toBeTruthy();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#resumes');
  await page.getByTestId('open-btn').first().click();
  const notice = page.getByTestId('stale-notice');
  await expect(notice).toContainText('Your profile changed since this resume was built.');
  await expect(page.locator('[data-app-id] [data-testid="stale-badge"]').first()).toHaveText('Profile changed');
  await notice.getByTestId('stale-rebuild').click();
  await idle(request);
  await expect(notice).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('stale-badge')).toHaveCount(1);
  await request.post('/api/profile/undo');
});
