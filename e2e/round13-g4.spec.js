// Tutorials round 13, group 4: the shell and the phone layout.
//  b9-1: Inbox at 390. "Pipeline sentiment" and "Replies" stack in one column, and no button is
//        clipped (each fits its panel, its label is not cut).
//  b9-2: the phone top bar. The menu button is at least 40x40, the "Bullmastiff" word shows when the
//        bar has room for it (never overlapping the controls), and the bar never scrolls sideways.
//  b2-2: the sandbox banner is a solid, separated bar pinned to the top of the content column, and
//        the column keeps focused content clear of it (scroll-padding-top = the banner's height).
import { test, expect } from '@playwright/test';
import { ensureReady, resetSharedState, resetTutorials } from './tutorials.helpers.js';
import { ensureApplication, onlyMission } from './port-c.helpers.js';

const PHONE = { width: 390, height: 844 };

async function ready(page, hash, size = PHONE) {
  await page.setViewportSize(size);
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

test.describe('round 13 g4: shell and phone', () => {
  // Isolation (polish merge): no tutorial in progress and no saved searches from an earlier spec.
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
    await resetSharedState(request);
  });
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });
  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
  });

  test('b9-1: at 390 the Inbox panels stack and no button is clipped', async ({ page }) => {
    await ready(page, '#inbox');
    const inbox = page.getByTestId('view-inbox');
    await expect(inbox.locator('#h-sentiment')).toBeVisible();
    await expect(inbox.locator('#h-replies')).toBeVisible();
    const sentiment = await inbox.locator('section[aria-labelledby="h-sentiment"]').boundingBox();
    const replies = await inbox.locator('section[aria-labelledby="h-replies"]').boundingBox();
    // One column: the same left edge, the same width, Replies first (polish G4, p3-2).
    expect(Math.abs(sentiment.x - replies.x)).toBeLessThan(1);
    expect(Math.abs(sentiment.width - replies.width)).toBeLessThan(1);
    expect(sentiment.y).toBeGreaterThanOrEqual(replies.y + replies.height);
    // Every button and button-link fits its panel and shows its whole label.
    const clipped = await inbox.evaluate((host) =>
      [...host.shadowRoot.querySelectorAll('section.panel')].flatMap((panel) => {
        const p = panel.getBoundingClientRect();
        return [...panel.querySelectorAll('.btn')]
          .filter((b) => b.offsetParent !== null)
          .filter((b) => {
            const r = b.getBoundingClientRect();
            return r.right > p.right + 0.5 || r.left < p.left - 0.5 || b.scrollWidth > b.clientWidth + 1;
          })
          .map((b) => b.textContent.trim());
      }),
    );
    expect(clipped).toEqual([]);
  });

  test('b9-2: at 390 the menu button is a 40px target and the top bar fits', async ({ page }) => {
    await ready(page, '#resumes');
    const toggle = await page.getByTestId('nav-toggle').boundingBox();
    expect(toggle.width).toBeGreaterThanOrEqual(40);
    expect(toggle.height).toBeGreaterThanOrEqual(40);
    const bar = await page.locator('hud-app .topbar').evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
    expect(bar.sw).toBeLessThanOrEqual(bar.cw);
  });

  for (const width of [390, 480, 560]) {
    test(`b9-2: at ${width} the Bullmastiff word shows when it fits and never overlaps the controls`, async ({ page }) => {
      await ready(page, '#resumes', { width, height: 844 });
      const word = page.getByTestId('brand-word');
      const shown = await word.isVisible();
      if (width >= 480) expect(shown, `the word fits at ${width}`).toBe(true);
      if (shown) {
        await expect(word).toHaveText(/bullmastiff/i);
        const w = await word.boundingBox();
        const end = await page.locator('hud-app .bar-end').boundingBox();
        expect(w.x + w.width).toBeLessThanOrEqual(end.x);
        // The whole word is shown, never cut.
        expect(await word.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      }
    });
  }

  // open-app-email-and-brand: the brand is the logo and "Bullmastiff" only; the tab title too.
  for (const size of [{ width: 1440, height: 900 }, { width: 400, height: 844 }]) {
    test(`brand: at ${size.width} the top bar says only Bullmastiff and fits`, async ({ page }) => {
      await ready(page, '#resumes', size);
      await expect(page).toHaveTitle('Bullmastiff');
      const brand = page.locator('hud-app .topbar .brand');
      await expect(brand.getByTestId('logo')).toBeVisible();
      await expect(brand.locator('.brand-who')).toHaveCount(0);
      await expect(brand.locator('b')).toHaveCount(0);
      expect((await brand.innerText()).trim()).toMatch(size.width >= 480 ? /^bullmastiff$/i : /^(bullmastiff)?$/i);
      const bar = await page.locator('hud-app .topbar').evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth }));
      expect(bar.sw).toBeLessThanOrEqual(bar.cw);
      const b = await brand.boundingBox();
      const end = await page.locator('hud-app .bar-end').boundingBox();
      expect(b.x).toBeLessThan(end.x);
      await page.locator('hud-app .topbar').screenshot({ path: `test-results/open-app-email-and-brand/${size.width}-topbar.png` });
    });
  }

  /** The focused element, through shadow roots; "BODY" when focus was dropped. */
  const focused = (page) =>
    page.evaluate(() => {
      let a = document.activeElement;
      while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
      return { tag: a?.tagName ?? 'BODY', inNav: !!a?.closest?.('nav.sidebar') };
    });

  test('review: Enter on the current stage in the phone drawer keeps focus in the page', async ({ page }) => {
    await ready(page, '#resumes');
    await page.getByTestId('nav-toggle').click();
    await expect(page.getByTestId('nav-resumes')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('navigation', { name: 'Stages' })).toBeHidden();
    await expect.poll(() => focused(page)).toEqual({ tag: 'H1', inNav: false });
  });

  test('review: during a tutorial, Enter on another stage in the phone drawer keeps focus in the page', async ({ page }) => {
    await ready(page, '#jobs');
    await page.goto('/#tutorial/jobs-search');
    await expect(page.getByTestId('tutorial-banner')).toBeVisible();
    await page.getByTestId('nav-toggle').click();
    await page.getByTestId('nav-letters').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('view-letters')).toBeVisible();
    await expect.poll(async () => {
      const f = await focused(page);
      return f.tag !== 'BODY' && !f.inNav;
    }).toBe(true);
  });

  test('b2-2: the sandbox banner is solid, separated, pinned, and focus never lands under it', async ({ page }) => {
    await ready(page, '#jobs', { width: 1024, height: 500 });
    await page.goto('/#tutorial/jobs-search');
    const banner = page.getByTestId('tutorial-banner');
    await expect(banner).toBeVisible();
    const look = await banner.evaluate((el) => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, shadow: s.boxShadow, bottom: `${s.borderBottomStyle} ${s.borderBottomWidth}` };
    });
    // A solid background (no alpha), and a shadow or a bottom border to separate it from content.
    expect(look.bg).toMatch(/^rgb\(/);
    expect(look.shadow !== 'none' || !look.bottom.startsWith('none')).toBe(true);

    const main = page.locator('hud-app main');
    const height = await banner.evaluate((el) => el.offsetHeight);
    expect(await main.evaluate((el) => getComputedStyle(el).scrollPaddingTop)).toBe(`${height}px`);

    // Scrolled to the very bottom the banner is still exactly at the top of the column, and
    // focusing the stage heading brings it in below the banner, not under it.
    const r = await main.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      const bottom = el.scrollTop;
      const top = el.getBoundingClientRect().top;
      const b = el.querySelector('[data-testid="tutorial-banner"]').getBoundingClientRect();
      const h1 = document.querySelector('hud-stage-jobs').shadowRoot.querySelector('h1');
      h1.focus();
      return { bottom, top, bannerTop: b.top, bannerBottom: b.bottom, h1Top: h1.getBoundingClientRect().top };
    });
    expect(r.bottom).toBeGreaterThan(100);
    expect(Math.abs(r.bannerTop - r.top)).toBeLessThan(1);
    expect(r.h1Top).toBeGreaterThanOrEqual(r.bannerBottom - 0.5);
  });

  test('flake root cause (round12-g7:141): the page itself never scrolls, only the content column', async ({ page }) => {
    await ready(page, '#jobs', { width: 1024, height: 500 });
    await page.goto('/#tutorial/jobs-search');
    await expect(page.getByTestId('tutorial-banner')).toBeVisible();
    await page.locator('hud-app main').evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    // The stages' absolutely positioned sr-only lines must not grow the document past the viewport.
    const doc = await page.evaluate(() => ({ sh: document.scrollingElement.scrollHeight, ch: document.scrollingElement.clientHeight, st: document.scrollingElement.scrollTop }));
    expect(doc.sh).toBeLessThanOrEqual(doc.ch);
    expect(doc.st).toBe(0);
  });
  // add-assistant 7.1: the global assistant (a drawer at 390) replaced the old chat; since
  // remove-ask-claude-entry-points it opens from the title bar's Assistant button.
  test('b9-2 (merge): at 390 closing the assistant returns focus to the Assistant button without scrolling the heading out', async ({ page, request }) => {
    test.setTimeout(180_000);
    const appId = await ensureApplication(request);
    await onlyMission(page, appId);
    await ready(page, '#resumes');
    await page.getByTestId('mission-log').locator(`[data-app-id="${appId}"]`).getByTestId('open-btn').click();
    await expect(page.getByTestId('preview-chat')).toHaveCount(0);
    const entry = page.getByTestId('assistant-toggle');
    const main = page.locator('hud-app main');
    await main.evaluate((el) => {
      el.scrollTop = 0;
    });
    const before = await main.evaluate((el) => el.scrollTop);
    await entry.click();
    await expect(page.getByTestId('assistant-panel')).toBeVisible();
    await page.getByRole('button', { name: 'Close Assistant', exact: true }).click();
    await expect(page.getByTestId('assistant-panel')).toBeHidden();
    await expect(entry).toBeFocused();
    // Focus came back without moving the column: what was in view before the assistant still is.
    expect(await main.evaluate((el) => el.scrollTop)).toBe(before);
    // The heading is whole under the top bar, and the Assistant button is on screen.
    const h1 = await page.locator('#resumes-h1').evaluate((el) => el.getBoundingClientRect().top);
    const header = await page.locator('hud-app header.topbar').evaluate((el) => el.getBoundingClientRect().bottom);
    expect(h1).toBeGreaterThanOrEqual(header);
    await expect(entry).toBeInViewport();
  });
});
