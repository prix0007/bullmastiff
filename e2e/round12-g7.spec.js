// Tutorials round 12, group 7: the shell layout.
//  a9-1: a phone layout below 600px. The Stages nav is a menu-button drawer (focus trap, Esc), the
//        chat is a full-width overlay, and no stage or Settings tab scrolls sideways at 390x844.
//        The layout at 1024 and 1440 is unchanged (the sidebar stays, no menu button).
//  a1-1: the sandbox banner ("Tutorial · demo data…") sticks to the top of the content column.
import { test, expect } from '@playwright/test';
import { ensureReady, resetTutorials } from './tutorials.helpers.js';
import { ensureApplication } from './port-c.helpers.js';

const STAGES = ['jobs', 'resumes', 'pipeline', 'outreach', 'inbox', 'letters', 'settings'];
const TABS = ['account', 'profile', 'connections', 'sources', 'preferences', 'saved', 'learning', 'privacy'];
const PHONE = { width: 390, height: 844 };

async function ready(page, hash, size = PHONE) {
  await page.setViewportSize(size);
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

/** The page, the body and the content column: none wider than its box (no sideways scroll). */
const overflow = () => {
  const out = {};
  for (const [name, el] of [
    ['html', document.documentElement],
    ['body', document.body],
    ['main', document.querySelector('hud-app main')],
  ])
    if (el && el.scrollWidth > el.clientWidth) out[name] = `${el.scrollWidth} > ${el.clientWidth}`;
  return out;
};

async function expectNoSideScroll(page, label) {
  // Let the stage settle (chunks, first fetches) before measuring.
  await page.waitForTimeout(400);
  expect(await page.evaluate(overflow), `${label}: sideways overflow`).toEqual({});
}

test.describe.serial('round 12 g7: the shell layout', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });
  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
  });

  test('a9-1: no stage and no Settings tab scrolls sideways at 390x844', async ({ page }) => {
    test.setTimeout(180_000);
    await ready(page, '#resumes');
    for (const id of STAGES) {
      await page.goto(`/#${id}`);
      await expect(page.getByTestId(`view-${id}`)).toBeVisible();
      await expectNoSideScroll(page, id);
    }
    for (const tab of TABS) {
      await page.goto(`/#settings-${tab}`);
      await expect(page.getByTestId('view-settings')).toBeVisible();
      await expectNoSideScroll(page, `settings-${tab}`);
    }
  });

  test('a9-1: at 390 the Stages nav is a menu-button drawer: focus trap, Esc, closes on a pick', async ({ page }) => {
    await ready(page, '#resumes');
    const toggle = page.getByTestId('nav-toggle');
    const nav = page.getByRole('navigation', { name: 'Stages' });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(nav).toBeHidden();

    // Keyboard: Enter opens it and focus moves into it.
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(nav).toBeVisible();
    const navBox = await nav.boundingBox();
    expect(navBox.x).toBeGreaterThanOrEqual(0);
    expect(navBox.x + navBox.width).toBeLessThanOrEqual(PHONE.width);
    const inNav = () => page.evaluate(() => !!document.activeElement?.closest('nav.sidebar'));
    await expect.poll(inNav).toBe(true);

    // The focus trap: Tab past the last link comes back to the first, Shift+Tab the other way.
    const links = nav.getByRole('link');
    const n = await links.count();
    await links.nth(n - 1).focus();
    await page.keyboard.press('Tab');
    await expect(links.nth(0)).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(links.nth(n - 1)).toBeFocused();

    // Esc closes it and gives focus back to the menu button.
    await page.keyboard.press('Escape');
    await expect(nav).toBeHidden();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toBeFocused();

    // Picking a stage goes there and closes the drawer.
    await toggle.click();
    await nav.getByRole('link', { name: 'Jobs', exact: true }).click();
    await expect(page).toHaveURL(/#jobs$/);
    await expect(nav).toBeHidden();
    await expect(page.getByTestId('view-jobs')).toBeVisible();

    // The scrim closes it too.
    await toggle.click();
    await expect(nav).toBeVisible();
    await page.getByTestId('nav-scrim').click({ position: { x: PHONE.width - 10, y: PHONE.height / 2 } });
    await expect(nav).toBeHidden();
  });

  for (const size of [
    { width: 1024, height: 768 },
    { width: 1440, height: 900 },
  ]) {
    test(`a9-1: at ${size.width} the sidebar layout is unchanged (no menu button, ${184}px nav)`, async ({ page }) => {
      await ready(page, '#resumes', size);
      await expect(page.getByTestId('nav-toggle')).toBeHidden();
      const nav = page.getByRole('navigation', { name: 'Stages' });
      await expect(nav).toBeVisible();
      const box = await nav.boundingBox();
      expect(box.x).toBe(0);
      expect(box.width).toBe(184);
      const main = await page.locator('hud-app main').boundingBox();
      expect(main.x).toBe(184);
      expect(main.width).toBe(size.width - 184);
    });
  }

  test('a9-1: at 390 the chat is a full-width overlay and nothing scrolls sideways', async ({ page, request }) => {
    test.setTimeout(180_000);
    const appId = await ensureApplication(request);
    await ready(page, '#resumes');
    await page.locator(`[data-app-id="${appId}"]`).getByTestId('open-btn').click();
    await page.getByTestId('assistant-toggle').click();
    // add-assistant 7.1: the title bar's Assistant button opens the global assistant, at 390 its drawer.
    await expect(page.getByTestId('assistant-panel')).toBeVisible();
    const dialogBox = () => page.locator('hud-assistant hud-drawer').evaluate((d) => d.shadowRoot.querySelector('dialog').getBoundingClientRect().toJSON());
    // The drawer slides in: measure it once it has settled.
    await expect.poll(async () => (await dialogBox()).x).toBe(0);
    const box = await dialogBox();
    expect(box.width).toBe(PHONE.width);
    await expectNoSideScroll(page, 'resumes with the chat open');
  });

  test('a1-1: the tutorial banner stays at the top of the content column while it scrolls', async ({ page }) => {
    await ready(page, '#jobs', { width: 1024, height: 500 });
    await page.goto('/#tutorial/jobs-search');
    const banner = page.getByTestId('tutorial-banner');
    await expect(banner).toBeVisible();
    const main = page.locator('hud-app main');
    const top0 = (await main.boundingBox()).y;
    // Scroll the content column down (the coach may bring its target back into view: scroll again).
    await expect
      .poll(() =>
        main.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
          return el.scrollTop;
        }),
      )
      .toBeGreaterThan(100);
    const b = await banner.boundingBox();
    expect(b.y).toBeGreaterThanOrEqual(top0);
    expect(b.y).toBeLessThan(top0 + 4);
    // A token z-index keeps it above the stage's own sticky content.
    expect(await banner.evaluate((el) => getComputedStyle(el).zIndex)).not.toBe('auto');
  });
});
