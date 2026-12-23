// The HUD shell at / (frontend/dist, Lit + Shoelace, embedded). The old UI is retired (p4 T1b):
// /next/ redirects to /, and nothing loads the old /app.js.
import { test, expect } from '@playwright/test';
import { stageLink, stageNav, watchPolicy } from './ui.js';
import { disconnectGmail, ensureApplication } from './port-c.helpers.js';
import { resetSharedState } from './tutorials.helpers.js';

// p4 T4b: Pipeline (the kanban) after Resumes.
const STAGES = ['Jobs', 'Resumes', 'Pipeline', 'Outreach', 'Inbox', 'Letters', 'Settings'];

test.describe('HUD shell (/)', () => {
  // p4 T2a: the first-run gate (onboarding) and the guided tour cover the shell until an account
  // exists and the tour is done. A standalone run starts on a fresh workspace, so set both up.
  test.beforeAll(async ({ request }) => {
    const a = await (await request.get('/api/account')).json();
    if (!a.account) expect((await request.put('/api/account', { data: { name: 'Test User', email: 'test.user@example.com', setup_done: true } })).ok()).toBeTruthy();
    expect((await request.post('/api/account/tour', { data: { done: true } })).ok()).toBeTruthy();
    // Isolation (polish merge): no tutorial toast or saved searches left by an earlier spec.
    await resetSharedState(request);
  });

  test('loads with the logo, stage nav and main region, no CSP violation and no other origin', async ({ page, baseURL }) => {
    const policy = await watchPolicy(page, baseURL);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const requested = [];
    page.on('request', (r) => requested.push(r.url()));
    await page.goto('/');
    await expect(page.getByRole('banner').getByRole('img', { name: 'Bullmastiff' })).toBeVisible();
    await expect(stageNav(page).getByRole('link')).toHaveCount(STAGES.length);
    await expect(page.getByRole('main')).toBeVisible();
    // p4 T2b (design.md D11): / opens Resumes, as the old UI did (the parity suite starts there).
    await expect(page.getByRole('heading', { level: 1, name: 'Resumes' })).toBeVisible();
    // Shoelace icons load from the local server (they are fetched: connect-src 'self').
    await expect(stageLink(page, 'Jobs').locator('sl-icon svg')).toBeAttached();
    for (const name of STAGES) {
      await stageLink(page, name).click();
      await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
      // Visited stages stay mounted for their state, but only the current one is shown.
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    }
    const r = await policy.report();
    expect(r.csp).toEqual([]);
    expect(r.external).toEqual([]);
    expect(errors).toEqual([]);
    // The old UI is gone: nothing requests its script or its vendored Motion copy.
    expect(requested.filter((u) => ['/app.js', '/vendor/motion.min.js'].includes(new URL(u).pathname))).toEqual([]);
  });

  test('the old /next/ address redirects to / and keeps the stage', async ({ page }) => {
    await page.goto('/next/#letters');
    await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/#letters$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Letters' })).toBeVisible();
    const res = await page.request.get('/app.js');
    expect(res.status()).toBe(404);
  });

  test('stage routing: hash per stage, aria-current, old-UI hashes work, unknown falls back', async ({ page }) => {
    await page.goto('/#letters');
    await expect(page.getByRole('heading', { level: 1, name: 'Letters' })).toBeVisible();
    await expect(stageLink(page, 'Letters')).toHaveAttribute('aria-current', 'page');
    await expect(stageLink(page, 'Jobs')).not.toHaveAttribute('aria-current', 'page');
    await page.goto('/#settings-connections');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    await stageLink(page, 'Inbox').click();
    await expect(page).toHaveURL(/127\.0\.0\.1:\d+\/#inbox$/);
    await page.goBack();
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    await page.goto('/#nope');
    // p4 T2b (design.md D11): an unknown hash falls back to Resumes, the stage / opens.
    await expect(page.getByRole('heading', { level: 1, name: 'Resumes' })).toBeVisible();
  });

  for (const [w, h] of [[1440, 900], [1024, 768]]) {
    test(`no horizontal shift between stages at ${w}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto('/');
      const boxes = [];
      for (const name of STAGES) {
        await stageLink(page, name).click();
        await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
        const banner = await page.getByRole('banner').boundingBox();
        const main = await page.getByRole('main').boundingBox();
        boxes.push({ name, bx: banner.x, bw: banner.width, mx: main.x, mw: main.width });
      }
      for (const b of boxes) {
        expect({ ...b, name: undefined }, b.name).toEqual({ ...boxes[0], name: undefined });
      }
      // The page never scrolls sideways.
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }

  test('keyboard: skip link, visible focus on nav links, Enter navigates', async ({ page }) => {
    await page.goto('/');
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    const resumes = stageLink(page, 'Resumes');
    await resumes.focus();
    const ring = await resumes.evaluate((el) => {
      const s = getComputedStyle(el);
      return { outline: parseFloat(s.outlineWidth) || 0, style: s.outlineStyle, shadow: s.boxShadow };
    });
    expect(ring.outline > 0 && ring.style !== 'none' || ring.shadow !== 'none', JSON.stringify(ring)).toBe(true);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Resumes' })).toBeVisible();
    // Focus moves to the stage heading so screen readers hear the new stage.
    await expect(page.getByRole('heading', { level: 1, name: 'Resumes' })).toBeFocused();
  });

  test('toasts sit bottom-right, clear of the banner and the stage command area, and time out', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/#resumes');
    await expect(page.getByRole('heading', { level: 1, name: 'Resumes' })).toBeVisible();
    await page.evaluate(() => {
      for (let i = 0; i < 3; i++) window.dispatchEvent(new CustomEvent('hud-toast', { detail: { message: `Toast ${i} with a fairly long message to wrap`, timeoutMs: 1500 } }));
    });
    const region = page.getByRole('region', { name: 'Messages' });
    await expect(region.getByRole('status')).toHaveCount(3);
    const t = await region.boundingBox();
    const banner = await page.getByRole('banner').boundingBox();
    const main = await page.getByRole('main').boundingBox();
    expect(t.x + t.width).toBeLessThanOrEqual(1024);
    expect(t.y).toBeGreaterThan(banner.y + banner.height);
    // The command row (Launch) lives in the top 240px of the stage: toasts never reach it.
    expect(t.y).toBeGreaterThan(main.y + 240);
    await expect(region.getByRole('status')).toHaveCount(0, { timeout: 5000 });
  });

  test('Activity dock opens below the content without covering it; Esc closes and returns focus', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    const toggle = page.getByRole('button', { name: /^Activity/ });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const dock = page.getByRole('region', { name: 'Build activity' });
    await expect(dock).toBeVisible();
    const d = await dock.boundingBox();
    const main = await page.getByRole('main').boundingBox();
    expect(main.y + main.height).toBeLessThanOrEqual(d.y + 1);
    // Toasts move up above the open dock: they never cover it.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('hud-toast', { detail: { message: 'Saved', timeoutMs: 5000 } })));
    const toast = await page.getByRole('region', { name: 'Messages' }).getByRole('status').boundingBox();
    expect(toast.y + toast.height).toBeLessThanOrEqual(d.y);
    // Nothing in the stage column is wider than the column (no clipped right edge).
    const overflow = await page.getByRole('main').evaluate((m) => m.scrollWidth - m.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await page.keyboard.press('Escape');
    await expect(dock).toBeHidden();
    await expect(toggle).toBeFocused();
  });

  // p4 T3 (design.md D14): after the merge every shell surface and shared form exists once in the
  // page, even with every stage visited (stage hosts stay mounted): the stats live in the topbar,
  // the build queue and log in the Activity dock, the chat entry in Resumes, the Gmail form in
  // Settings -> Connections, and the sidebar badges come from the stages' own counts.
  test('after visiting every stage, each shell surface and shared form exists once', async ({ page, request }) => {
    await disconnectGmail(request); // the Gmail form shows while Gmail is not connected
    test.setTimeout(150_000);
    await ensureApplication(request); // a resume, so the Resumes stage shows its full surface
    await page.goto('/');
    for (const name of STAGES) {
      await stageLink(page, name).click();
      await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
    }
    await page.goto('/#settings-connections');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    for (const id of ['stat-total', 'stat-avg', 'queue', 'queue-state', 'telemetry-log', 'gmail-email', 'nav-badge-outreach', 'nav-badge-inbox']) {
      await expect(page.getByTestId(id), id).toHaveCount(1);
    }
    await page.getByRole('button', { name: /^Activity/ }).click();
    await expect(page.getByRole('region', { name: 'Build activity' })).toHaveCount(1);
  });

  test('keyboard shortcuts dialog (Shoelace) traps focus and closes on Esc', async ({ page, baseURL }) => {
    const policy = await watchPolicy(page, baseURL);
    await page.goto('/');
    // Polish G1 (p0-2): the duplicate keyboard button is gone; Help → Keyboard shortcuts (or ?) opens it.
    const help = page.getByTestId('help-menu');
    await help.click();
    await page.getByRole('menuitem', { name: /Keyboard shortcuts/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(help).toBeFocused();
    const r = await policy.report();
    expect(r.csp).toEqual([]);
  });
});
