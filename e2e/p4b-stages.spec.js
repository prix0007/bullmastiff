import { test, expect } from '@playwright/test';
import { hud, watchPolicy } from './ui.js';
import { probe } from './audit-probe.js';
import { ensureReady } from './tutorials.helpers.js';
import { ensureApplication } from './port-c.helpers.js';

// p4 T2b: guarantees of the ported Jobs and Resumes stages that the old suite could not state:
// the strict CSP holds through their journeys, the round-3 audit's probe (names, 24px targets,
// one primary per panel) passes at 1440 and 1024, and the chat entry says what it does.
// Runs after hud.spec.js (alphabetical, one worker), so the workspace has missions and listings.

const JD = 'Senior Frontend Engineer at Acme. React, TypeScript, Playwright, Next.js, Node.js and Docker on AWS.';

test.describe.serial('p4 T2b: Jobs and Resumes on the new UI', () => {
  // Self-contained (round 12 merge): a sharded run may not run hud.spec.js first, so the onboarding
  // is done and the Acme mission is built here when the workspace has none.
  test.beforeAll(async ({ request }) => {
    test.setTimeout(150_000);
    await ensureReady(request, { resetProgress: false });
    await ensureApplication(request, 'Acme Senior Frontend', JD);
  });

  test.beforeEach(async ({ request }) => {
    const cur = await (await request.get('/api/account')).json();
    if (!cur.account) expect((await request.put('/api/account', { data: { name: 'Test User', email: 'test.user@example.com', setup_done: true } })).ok()).toBeTruthy();
  });

  test('Jobs and Resumes journeys raise no CSP violation and make no request to another origin', async ({ page, baseURL }) => {
    const policy = await watchPolicy(page, baseURL);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(hud('/#jobs'));
    await page.getByTestId('jobs-query').fill('react');
    await page.getByTestId('jobs-search').click();
    const top = page.getByTestId('jobs-results').locator('.job-row').first();
    await top.getByTestId('job-why-toggle').click();
    await expect(top.getByTestId('why-features')).toBeVisible();
    await page.goto(hud('/#resumes'));
    await page.getByTestId('mission-log').locator('[data-app-id="acme-senior-frontend"]').getByTestId('open-btn').click();
    await expect(page.getByTestId('pdf-preview')).toBeVisible();
    await page.getByTestId('assistant-toggle').click();
    await expect(page.getByTestId('assistant-panel')).toBeVisible();
    await page.getByTestId('jd-toggle').click();
    await page.getByTestId('jd-input').fill(JD);
    await expect(page.getByTestId('scan-chips').locator('.chip').first()).toBeVisible();
    const r = await policy.report();
    expect(r.csp).toEqual([]);
    // ui.js watchPolicy skips the browser's own PDF viewer (chrome://, chrome-extension://).
    expect(r.external).toEqual([]);
  });

  for (const width of [1440, 1024]) {
    test(`audit probe at ${width}: every control named, no target under 24px, one primary per panel`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(hud('/#jobs'));
      await page.getByTestId('jobs-query').fill('react');
      await page.getByTestId('jobs-search').click();
      await expect(page.getByTestId('jobs-results').locator('.job-row').first()).toBeVisible();
      await page.getByTestId('jobs-results').locator('.job-row').first().getByTestId('job-why-toggle').click();
      const jobs = await page.evaluate(probe, '[data-testid="view-jobs"]');
      expect(jobs.controls).toBeGreaterThan(10);
      expect(jobs.nameless).toEqual([]);
      expect(jobs.small).toEqual([]);
      expect(jobs.primaries).toEqual([]);

      await page.goto(hud('/#resumes'));
      await page.getByTestId('mission-log').locator('[data-app-id="acme-senior-frontend"]').getByTestId('open-btn').click();
      await page.getByTestId('jd-toggle').click();
      await page.getByTestId('assistant-toggle').click();
      await expect(page.getByTestId('assistant-panel')).toBeVisible();
      const resumes = await page.evaluate(probe, '[data-testid="view-resumes"]');
      expect(resumes.controls).toBeGreaterThan(10);
      expect(resumes.nameless).toEqual([]);
      expect(resumes.small).toEqual([]);
      expect(resumes.primaries).toEqual([]);
    });
  }

  test('a saved search run opens in Jobs at #/jobs/run/<id> (the bell links there) with its query and New badges', async ({ page, request }) => {
    // Find or create the saved search (the hud.spec.js saved-search journeys may have made it already).
    const list = await (await request.get('/api/saved-searches')).json();
    let item = list.items.find((x) => x.query.q === 'svelte');
    if (!item) item = await (await request.post('/api/saved-searches', { data: { q: 'svelte', interval_hours: 24, min_score: 0 } })).json();
    const ran = await (await request.post(`/api/saved-searches/${item.id}/run`)).json();
    expect(ran.run.id).toBeTruthy();
    const detail = await (await request.get(`/api/search-runs/${ran.run.id}`)).json();
    await page.goto(hud(`/#/jobs/run/${ran.run.id}`));
    const results = page.getByTestId('jobs-results');
    await expect(results.locator('.job-row')).toHaveCount(detail.results.length);
    await expect(results.getByTestId('job-new')).toHaveCount((detail.new || []).length);
    await expect(page.getByTestId('jobs-query')).toHaveValue('svelte');
    await expect(page.getByTestId('jobs-status')).toContainText('Saved search “svelte”');
    await expect(results).toBeFocused();
  });

  // add-assistant 7.1; remove-ask-claude-entry-points: the one entry is the title bar's Assistant
  // button, with aria-expanded while the assistant is open.
  test('the Assistant button has aria-expanded while open; at 1024 the link placeholder is shorter', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(hud('/#resumes'));
    await page.getByTestId('mission-log').locator('[data-app-id="acme-senior-frontend"]').getByTestId('open-btn').click();
    // Round 4 (S5): one entry; since remove-ask-claude-entry-points, the title bar's.
    await expect(page.getByTestId('chat-toggle')).toHaveCount(0);
    await expect(page.getByTestId('preview-chat')).toHaveCount(0);
    const entry = page.getByTestId('assistant-toggle');
    await expect(entry).toHaveAttribute('aria-expanded', 'false');
    await expect(entry).toHaveAccessibleName('Assistant');
    const long = await page.getByTestId('url-input').getAttribute('placeholder');
    await entry.click();
    await expect(page.getByTestId('assistant-panel')).toBeVisible();
    await expect(entry).toHaveAttribute('aria-expanded', 'true');
    const short = await page.getByTestId('url-input').getAttribute('placeholder');
    expect(short.length).toBeLessThan(long.length);
    // The whole placeholder fits in the input while the chat is open.
    const fits = await page.getByTestId('url-input').evaluate((el) => {
      const c = document.createElement('canvas').getContext('2d');
      c.font = getComputedStyle(el).font;
      return c.measureText(el.placeholder).width <= el.clientWidth;
    });
    expect(fits).toBeTruthy();
    // Escape closes it and focus goes back to the entry.
    await page.getByTestId('assistant-input').focus();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('assistant-panel')).toBeHidden();
    await expect(entry).toBeFocused();
    await expect(entry).toHaveAttribute('aria-expanded', 'false');
  });
});
