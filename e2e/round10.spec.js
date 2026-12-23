// UI audit round 10 (docs/ux-audits/2026-12-06-round-10.md): the tutorial findings X1-X8 and the
// round-9 leftovers W2 and W4, measured in Brave at the audit's widths. The rules and the wiring are
// frontend/test/round10.test.ts.
import { test, expect } from '@playwright/test';
import { probe } from './audit-probe.js';
import { coach, ensureReady, probeCoach, resetTutorials } from './tutorials.helpers.js';

const SHOTS = 'test-results/round10/';
const shot = (page, name) => page.screenshot({ path: `${SHOTS}${name}.png` });

async function ready(page, hash, width = 1440) {
  await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

/** The step's primary action: the modal's own step note when one shows, else the card's. */
async function primaryAction(page) {
  for (const id of ['coach-inline-show', 'coach-inline-next']) {
    const all = page.getByTestId(id);
    for (let i = 0; i < (await all.count()); i++) if (await all.nth(i).isVisible()) return all.nth(i);
  }
  const next = page.getByTestId('coach-next');
  return (await next.isVisible()) ? next : page.getByTestId('coach-show');
}

/** Run the open tutorial to its finished card by its primary actions only (Show me, Next). */
async function showMeToEnd(page) {
  for (let guard = 0; guard < 14; guard++) {
    const progress = (await page.getByTestId('coach-progress').textContent())?.trim() ?? '';
    if (progress === 'Finished') return;
    await probeCoach(page, { needTarget: false });
    await (await primaryAction(page)).click();
    await expect(page.getByTestId('coach-progress')).not.toHaveText(progress, { timeout: 30_000 });
  }
  await expect(page.getByTestId('coach-progress')).toHaveText('Finished');
}

/** In page: the focused element through shadow roots, as "tag[data-testid]". */
const focused = () => {
  let a = document.activeElement;
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  return a ? `${a.localName}[${a.getAttribute('data-testid') ?? ''}]` : 'none';
};

test.describe.serial('UI audit round 10 fixes', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });

  // Leave no tutorial in progress for the specs after this one (its resume toast would show on every load).
  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
  });

  for (const width of [1440, 1024]) {
    test(`X1: the Learn this menu stays inside the viewport and its own box; items say length and status (${width})`, async ({ page }) => {
      await ready(page, '#resumes', width);
      const view = page.getByTestId('view-resumes');
      await view.getByTestId('learn-this-more').click();
      const menu = view.getByRole('menu', { name: 'Resumes tutorials' });
      await expect(menu).toBeVisible();
      const p = await page.evaluate(probe, '[data-testid="view-resumes"]');
      expect(p.menus, 'menus past the viewport or their own box').toEqual([]);
      await expect(menu.getByRole('menuitem').first()).toHaveAccessibleName(/^Tailor your first resume, about \d+ minutes?, New, starts here$/);
      await shot(page, `${width}-x1-learn-this-menu`);
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden(); // sl-menu stays in the DOM, hidden (polish G9)
    });
  }

  test('X2: Outreach by Show me at 1024: no step\'s control is under a message', async ({ page }) => {
    test.setTimeout(5 * 60_000);
    await ready(page, '#jobs', 1024);
    await page.goto('/#tutorial/outreach');
    await expect(coach(page)).toBeVisible();
    await showMeToEnd(page);
    await page.getByTestId('coach-done').click();
    await expect(coach(page)).toHaveCount(0);
  });

  test('X3: a sandboxed tutorial never shows a demo count on the nav badges', async ({ page }) => {
    await ready(page, '#jobs');
    await expect(page.getByTestId('nav-badge-outreach')).toBeHidden();
    await page.goto('/#tutorial/jobs-search');
    await expect(page.getByTestId('tutorial-banner')).toBeVisible();
    // The demo outreach overview (one follow-up due) has been answered by now.
    await page.getByTestId('coach-show').click();
    await page.waitForTimeout(1500);
    await expect(page.getByTestId('nav-badge-outreach')).toBeHidden();
    await shot(page, '1440-x3-badge-in-tutorial');
    await page.keyboard.press('Escape');
  });

  test('X4: demo build toasts leave with the tutorial', async ({ page }) => {
    test.setTimeout(5 * 60_000);
    await ready(page, '#jobs');
    await page.goto('/#tutorial/jobs-to-resume');
    await expect(coach(page)).toBeVisible();
    const demoToast = page.locator('hud-toast-stack').getByText(/Demo Co|Queued \d+ build/);
    // Show me until a demo build is queued and its toast shows.
    for (let guard = 0; guard < 6 && !(await demoToast.count()); guard++) {
      const progress = (await page.getByTestId('coach-progress').textContent())?.trim() ?? '';
      await (await primaryAction(page)).click();
      await expect(page.getByTestId('coach-progress')).not.toHaveText(progress, { timeout: 30_000 });
    }
    await expect(demoToast.first()).toBeVisible();
    await page.getByTestId('coach-exit').click();
    await expect(coach(page)).toHaveCount(0);
    await expect(demoToast).toHaveCount(0);
    await shot(page, '1440-x4-after-exit');
  });

  test('X5: the finished card does not cover the last step\'s control', async ({ page }) => {
    test.setTimeout(5 * 60_000);
    await ready(page, '#jobs');
    await page.goto('/#tutorial/jobs-search');
    await expect(coach(page)).toBeVisible();
    await showMeToEnd(page);
    const card = page.getByTestId('coach');
    await expect(card).toHaveAttribute('aria-describedby', 'coach-finish');
    await expect(card).not.toHaveAttribute('data-side', 'centre');
    await expect(page.locator('#sr-status')).toContainText('Tutorial finished. ');
    await shot(page, '1440-x5-finished');
    await page.getByTestId('coach-done').click();
  });

  test('X6: the Tutorials hub has one primary action', async ({ page }) => {
    await ready(page, '#jobs');
    await page.getByTestId('help-menu').click();
    await page.getByRole('menuitem', { name: 'Tutorials' }).click();
    await expect(page.getByTestId('tutorials-hub')).toBeVisible();
    const p = await page.evaluate(probe, 'hud-tutorials-hub');
    expect(p.primaries, 'panels with more than one primary').toEqual([]);
    await shot(page, '1440-x6-hub');
    await page.keyboard.press('Escape');
  });

  test('X7: Show me on the bell moves focus into the drawer at once (1024)', async ({ page }) => {
    await ready(page, '#jobs', 1024);
    await page.goto('/#tutorial/bell');
    await expect(page.getByTestId('coach-progress')).toHaveText(/^Step 1 of \d+$/);
    await page.getByTestId('coach-show').click();
    await expect(page.locator('hud-bell').getByTestId('coach-inline-title')).toHaveText('Mark one as read');
    // Within a moment of the step note showing, never on the page body.
    const trace = [];
    for (let i = 0; i < 8; i++) {
      trace.push(await page.evaluate(focused));
      await page.waitForTimeout(100);
    }
    console.log(`[X7] focus ${trace.join(' > ')}`);
    expect(trace.filter((f) => /^body|^none/.test(f)), `focus ${trace.join(' > ')}`).toEqual([]);
    await shot(page, '1024-x7-bell-focus');
    await page.keyboard.press('Escape');
  });

  test('W4: one live searching line, with the elapsed time, above the skeletons', async ({ page }) => {
    await ready(page, '#jobs');
    let release;
    const held = new Promise((r) => (release = r));
    const hold = async (route) => {
      await held;
      await route.continue();
    };
    await page.route('**/api/jobs/search', hold);
    await page.getByTestId('jobs-query').fill('typescript');
    await page.getByTestId('jobs-search').click();
    const head = page.getByTestId('jobs-searching');
    await expect(head.locator('.searching-head')).toHaveText(/^Searching your job portals and watchlist…\s*\d+s$/);
    await expect(page.getByTestId('jobs-searching-elapsed')).toHaveText(/^[1-9]\d*s$/, { timeout: 5000 });
    // The status line under the bar shows nothing of its own while searching (its text is for screen readers only).
    const shown = await page.getByTestId('jobs-status').evaluate((el) => [...el.childNodes].filter((n) => !n.classList?.contains('sr')).map((n) => n.textContent).join('').trim());
    expect(shown).not.toContain('Searching');
    await expect(page.getByTestId('jobs-status')).toContainText('Searching your job portals and watchlist…');
    await shot(page, '1440-w4-searching');
    release();
    await expect(head).toHaveCount(0);
    await page.unroute('**/api/jobs/search', hold);
  });

  test('X8: Intel is not shown beside demo missions; Saved searches says scheduler-off in plain words; Help → Tutorials is announced', async ({ page }) => {
    await ready(page, '#jobs');
    await page.getByTestId('help-menu').click();
    await page.getByRole('menuitem', { name: 'Tutorials' }).click();
    await expect(page.getByTestId('tutorials-hub')).toBeVisible();
    await expect(page.locator('#sr-status')).toHaveText('Tutorials');
    await page.keyboard.press('Escape');

    await ready(page, '#settings-saved');
    await expect(page.getByTestId('saved-sched')).toBeVisible();
    await expect(page.getByTestId('saved-sched')).not.toContainText('RESUME_SCHEDULER');

    await page.goto('/#tutorial/resumes-result');
    await expect(page.getByTestId('tutorial-banner')).toBeVisible();
    await expect(page.locator('.mcard[data-app-id^="tutorial-"]').first()).toBeVisible();
    await expect(page.getByTestId('intel-sandbox')).toBeVisible();
    await expect(page.getByTestId('intel-funnel')).toHaveCount(0);
    await shot(page, '1440-x8-intel-in-tutorial');
    await page.getByTestId('coach-exit').click();
    await expect(page.getByTestId('intel-funnel')).toBeVisible();
  });
});
