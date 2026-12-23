// Round 12, group 4 (a4-1, a5-3) in Brave. a4-1: the tutorial's demo PDF is served frameable by the
// HUD only ('self'), so the preview iframe really renders it (not a blocked, blank frame). a5-3: a new
// draft focuses its status at the top, and Approve asks a named confirm before anything is approved.
import { test, expect } from '@playwright/test';
import { ensureReady, resetTutorials, coach, expectStep, probeCoach } from './tutorials.helpers.js';
import { ensureApplication } from './port-c.helpers.js';

const DEMO_PDF = '/tutorial/demo-resume.pdf';

test.describe.serial('Round 12 g4: the demo PDF and the generator drawer', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
  });

  test.beforeEach(async ({ request }) => {
    await resetTutorials(request);
  });

  test('a4-1: /tutorial/*.pdf may be framed by the HUD only; the HUD keeps frame-ancestors none', async ({ request }) => {
    const pdf = await request.get(DEMO_PDF);
    expect(pdf.ok()).toBeTruthy();
    expect(pdf.headers()['content-type']).toBe('application/pdf');
    const csp = pdf.headers()['content-security-policy'] ?? '';
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).not.toContain("'none'; frame-ancestors 'none'");
    expect(csp).not.toMatch(/frame-ancestors[^;]*\*/);
    const index = await request.get('/');
    expect(index.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  });

  test('a4-1: in the PDF viewer tutorial the preview iframe renders the demo PDF (not a blocked frame)', async ({ page }) => {
    const refused = [];
    page.on('console', (m) => {
      if (/Refused to (frame|display)|frame-ancestors/i.test(m.text())) refused.push(m.text());
    });
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/#tutorial/resumes-pdf');
    await expect(coach(page)).toBeVisible();
    await page.getByTestId('open-btn').first().click();
    const preview = page.getByTestId('pdf-preview');
    await expect(preview).toHaveAttribute('src', /^\/tutorial\/demo-resume\.pdf/);
    await expect(preview).toBeVisible();
    // The iframe's document is the PDF itself: a frame blocked by frame-ancestors becomes an error page.
    const frame = await (await preview.elementHandle()).contentFrame();
    await expect.poll(() => frame.url(), { timeout: 15_000 }).toMatch(/\/tutorial\/demo-resume\.pdf/);
    await page.waitForTimeout(1000);
    expect(frame.url()).not.toMatch(/^chrome-error:/);
    // Brave's PDF viewer puts an <embed> of the PDF into the frame's document; an error page has none.
    await expect.poll(async () => frame.evaluate(() => document.querySelector('embed')?.getAttribute('type') ?? document.contentType).catch(() => ''), { timeout: 15_000 }).toMatch(/pdf/);
    expect(refused).toEqual([]);
    await page.keyboard.press('Escape');
  });

  test('a5-3: a new draft focuses its status (not Approve); Approve asks a named confirm; Cancel sends nothing', async ({ page, request }) => {
    const appId = await ensureApplication(request);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    await page.getByTestId('mission-log').locator(`[data-app-id="${appId}"]`).getByTestId('open-btn').click();
    await page.getByTestId('generate-btn').click();
    await page.getByTestId('gen-cover_letter').click();
    const gen = page.getByTestId('generator');
    await expect(gen).toBeVisible();
    // The panel opens on the form (no draft yet) or on the latest draft: start a new one either way.
    await expect(gen.getByTestId('gen-start').or(gen.getByTestId('gen-doc'))).toBeVisible();
    if (await gen.getByTestId('gen-doc').isVisible()) await gen.getByTestId('gen-new').click();
    await gen.getByTestId('gen-start').click();
    const status = gen.getByTestId('gen-doc-status');
    await expect(status).toBeFocused();
    await expect(status).toBeInViewport();
    await expect(gen.getByTestId('gen-status')).toHaveText('DRAFT');
    await expect(gen.getByTestId('gen-status')).toBeInViewport();

    const approvals = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && /\/api\/documents\/[^/]+\/approve$/.test(new URL(r.url()).pathname)) approvals.push(r.url());
    });
    await gen.getByTestId('gen-approve').click();
    const confirm = gen.getByTestId('gen-approve-confirm').getByRole('button');
    await expect(confirm).toHaveText(/Confirm: I read this cover letter and approve it/);
    await expect(confirm).toBeFocused();
    await gen.getByTestId('gen-approve-cancel').click();
    await expect(gen.getByTestId('gen-approve')).toBeFocused();
    expect(approvals).toEqual([]);

    await gen.getByTestId('gen-approve').click();
    await gen.getByTestId('gen-approve-confirm').getByRole('button').click();
    await expect(gen.getByTestId('gen-status')).toHaveText('Approved');
    expect(approvals).toHaveLength(1);
  });

  test('a5-3 in the generators tutorial: the coach spot follows Approve to its confirm; a second press approves', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#tutorial/resumes-generators');
    await expect(coach(page)).toBeVisible();
    await page.getByTestId('coach-show').click();
    await expectStep(page, 2, 8, 'Click Generate draft');
    await page.getByTestId('gen-start').click();
    await expectStep(page, 3, 8, 'Change a word and save');
    // (In a tutorial the coach card takes focus on each new step; the status focus is checked above.)
    await page.getByTestId('gen-edit').click();
    await page.getByTestId('gen-edit-text').fill('Dear Demo Co team,\n\nAn edited demo cover letter.');
    await page.getByTestId('gen-edit-save').click();
    await expectStep(page, 4, 8, 'Click Approve, then confirm');
    await page.getByTestId('gen-approve').click();
    // Armed, not approved: the step waits, and its spot is now on the named confirm.
    const confirm = page.getByTestId('gen-approve-confirm').getByRole('button');
    await expect(confirm).toHaveText(/Confirm: I read this cover letter and approve it/);
    await expectStep(page, 4, 8, 'Click Approve, then confirm');
    await probeCoach(page);
    await confirm.click();
    await expectStep(page, 5, 8, 'Click Regenerate');
    await expect(page.getByTestId('gen-status')).toHaveText('Approved');
    await page.keyboard.press('Escape');
  });
});
