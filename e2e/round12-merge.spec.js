// UI audit round 12, merge step: G1's leftover cross-owner items, measured in Brave at 1024.
// (a) A step's control is scrolled into view inside its own scroller: the window never scrolls,
//     so the top bar stays in view (jobs-search step 3 scrolled the window by 24 px).
// (b) The finished card also keeps clear of the last step's context and the Settings tab strip.
// (c) "Tutorial finished…" stays the last live text: the area nudge's tip is not said over it.
import { test, expect } from '@playwright/test';
import { coach, ensureReady, resetTutorials } from './tutorials.helpers.js';

async function ready(page, hash, width) {
  await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

async function primaryAction(page) {
  for (const id of ['coach-inline-show', 'coach-inline-next']) {
    const all = page.getByTestId(id);
    for (let i = 0; i < (await all.count()); i++) if (await all.nth(i).isVisible()) return all.nth(i);
  }
  const next = page.getByTestId('coach-next');
  return (await next.isVisible()) ? next : page.getByTestId('coach-show');
}

/** In page: the finished card, the top bar and the first visible match of each selector (through shadow roots). */
function measure(sels) {
  const all = (sel, root = document, out = []) => {
    for (const el of root.querySelectorAll(sel)) out.push(el);
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) all(sel, el.shadowRoot, out);
    return out;
  };
  const box = (el) => {
    if (!el || !el.getClientRects().length) return null;
    const r = el.getBoundingClientRect();
    return r.width && r.height ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null;
  };
  const host = all('hud-coachmark')[0];
  const keep = {};
  for (const s of sels) keep[s] = all(s).map(box).find(Boolean) ?? null;
  return { card: box(host?.shadowRoot?.querySelector('[data-testid="coach"]')), keep, topbar: box(document.querySelector('hud-app .topbar')), scrollY: window.scrollY };
}

const meets = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

test.describe('UI audit round 12, merge step: G1 leftovers', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });

  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
  });

  test('(a) jobs-search at 1024: no step scrolls the window, so the top bar stays in view', async ({ page }) => {
    test.setTimeout(4 * 60_000);
    await ready(page, '#jobs', 1024);
    await page.goto('/#tutorial/jobs-search');
    await expect(coach(page)).toBeVisible();
    for (let guard = 0; guard < 20; guard++) {
      await page.waitForTimeout(700);
      const r = await page.evaluate(measure, []);
      const progress = (await page.getByTestId('coach-progress').textContent())?.trim() ?? '';
      expect(r.scrollY, `${progress}: the window is scrolled`).toBe(0);
      expect(r.topbar?.top, `${progress}: the top bar is out of view`).toBe(0);
      if (progress === 'Finished') break;
      const moved = await (await primaryAction(page)).click({ timeout: 5_000 }).then(() => false, () => true);
      if (!moved) await expect(page.getByTestId('coach-progress')).not.toHaveText(progress, { timeout: 30_000 });
    }
    await expect(page.getByTestId('coach-progress')).toHaveText('Finished');
    await page.getByTestId('coach-done').click();
  });

  test('(b, c) jobs-portals at 1024: the finished card keeps the Settings tabs and portal rows clear, and its line is the last word', async ({ page }) => {
    test.setTimeout(4 * 60_000);
    // The area nudge for Settings → Job sources may show once the sandbox is off: its tip must not
    // replace the finished line.
    await resetTutorials(page.request);
    await ready(page, '#jobs', 1024);
    await page.goto('/#tutorial/jobs-portals');
    await expect(coach(page)).toBeVisible();
    for (let guard = 0; guard < 20; guard++) {
      const progress = (await page.getByTestId('coach-progress').textContent())?.trim() ?? '';
      if (progress === 'Finished') break;
      const moved = await (await primaryAction(page)).click({ timeout: 5_000 }).then(() => false, () => true);
      if (!moved) await expect(page.getByTestId('coach-progress')).not.toHaveText(progress, { timeout: 30_000 });
    }
    await expect(page.getByTestId('coach-progress')).toHaveText('Finished');
    await page.waitForTimeout(2500);
    const r = await page.evaluate(measure, ['[role="tablist"][aria-label="Settings"]', '[data-testid="portal-row"]']);
    expect(r.card).not.toBeNull();
    for (const [sel, b] of Object.entries(r.keep)) if (b) expect(meets(r.card, b), `the finished card ${JSON.stringify(r.card)} covers ${sel} ${JSON.stringify(b)}`).toBe(false);
    await expect(page.locator('#sr-status')).toHaveText(/^Tutorial finished/);
    await page.getByTestId('coach-done').click();
  });
});
