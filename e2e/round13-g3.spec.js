// UI audit round 13, group 3 (the Welcome tour): b1-1, b1-4, b1-5, b1-6 in Brave.
import { test, expect } from '@playwright/test';
import { ensureReady } from './tutorials.helpers.js';

const SIZES = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];

async function ready(page, hash, size = SIZES[0]) {
  await page.setViewportSize(size);
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

/** In page: is the focused element (through shadow roots) inside the tour card? */
const focusInCard = () => {
  let a = document.activeElement;
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  return !!a && !!document.querySelector('[data-testid="tour-card"]')?.contains(a);
};

/** The card's box once it has stopped moving (placement runs a frame or two after a step change). */
async function settledBox(page) {
  const card = page.getByTestId('tour-card');
  let last = null;
  await expect
    .poll(async () => {
      const b = await card.boundingBox();
      const same = !!b && !!last && Math.abs(b.y - last.y) < 1 && Math.abs(b.height - last.height) < 1 && Math.abs(b.x - last.x) < 1;
      last = b;
      return same;
    }, { intervals: [150, 150, 250] })
    .toBe(true);
  return last;
}

test.describe('UI audit round 13, group 3', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });

  for (const size of SIZES) {
    test(`b1-1: every tour card is fully inside the viewport at ${size.width}`, async ({ page }) => {
      await ready(page, '#resumes', size);
      if (await page.getByTestId('tour-start').isVisible()) await page.getByTestId('tour-start').click();
      else {
        // Phone: the title-bar Tour button is hidden; start it from Help.
        await page.getByTestId('help-menu').click();
        await page.getByRole('menuitem', { name: 'Welcome tour' }).click();
      }
      const card = page.getByTestId('tour-card');
      await expect(card).toBeVisible();
      const total = Number((await page.getByTestId('tour-progress').textContent()).split(' of ')[1]);
      for (let n = 1; n <= total; n++) {
        await expect(page.getByTestId('tour-progress')).toHaveText(`Step ${n} of ${total}`);
        const b = await settledBox(page);
        const where = `step ${n} at ${size.width}: ${JSON.stringify(b)}`;
        expect.soft(b.x, where).toBeGreaterThanOrEqual(0);
        expect.soft(b.y, where).toBeGreaterThanOrEqual(0);
        expect.soft(b.x + b.width, where).toBeLessThanOrEqual(size.width + 0.5);
        expect.soft(b.y + b.height, where).toBeLessThanOrEqual(size.height + 0.5);
        // The primary action is reachable (on screen, or reachable by the card's own scroll).
        const primary = page.getByTestId(n === total ? 'tour-finish' : 'tour-next');
        await primary.scrollIntoViewIfNeeded();
        const p = await primary.boundingBox();
        expect(p.y + p.height, where).toBeLessThanOrEqual(size.height + 0.5);
        // Show me on "Paste a job" opens the JD panel, which pushes the later targets down (b1-1 at 1024).
        if ((await card.getAttribute('aria-label'))?.endsWith(': Paste a job, get a resume')) {
          await page.getByTestId('tour-show').click();
          await expect(page.getByTestId('jd-input')).toBeVisible();
        }
        if (n < total) await page.keyboard.press('ArrowRight');
      }
      await page.keyboard.press('Escape');
    });
  }

  test('b1-4: a step whose target is below the fold scrolls it into view before the card is placed', async ({ page }) => {
    await ready(page, '#resumes', SIZES[1]);
    await page.getByTestId('tour-start').click();
    const card = page.getByTestId('tour-card');
    for (let n = 0; n < 10; n++) {
      // Show me opens the JD panel (as a learner would), which pushes the ATS panel below the fold.
      if ((await card.getAttribute('aria-label'))?.endsWith(': Paste a job, get a resume')) {
        await page.getByTestId('tour-show').click();
        await expect(page.getByTestId('jd-input')).toBeVisible();
      }
      if ((await card.getAttribute('aria-label'))?.endsWith(': An honest ATS score')) break;
      await page.keyboard.press('ArrowRight');
    }
    await expect(card).toHaveAttribute('aria-label', /: An honest ATS score$/);
    await settledBox(page);
    const score = page.locator('[data-tour="score"]').first();
    await expect(score).toBeVisible();
    const s = await score.boundingBox();
    // In view: its top is on screen and it is not hidden under the bottom edge.
    expect(s.y).toBeGreaterThanOrEqual(0);
    expect(s.y).toBeLessThan(768 - 40);
    const spot = await page.getByTestId('tour-spot').boundingBox();
    expect(Math.abs(spot.y - s.y)).toBeLessThan(20);
    await page.keyboard.press('Escape');
  });

  test('b1-5: after Show me, focus stays inside the aria-modal tour card and the learner hears how to use it', async ({ page }) => {
    await ready(page, '#resumes');
    await page.getByTestId('tour-start').click();
    const card = page.getByTestId('tour-card');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(card).toHaveAttribute('aria-label', /: Paste a job, get a resume$/);
    await page.getByTestId('tour-show').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('jd-input')).toBeVisible();
    // Give the stage's command handler time to try to move focus.
    await page.waitForTimeout(400);
    expect(await page.evaluate(focusInCard)).toBe(true);
    await expect(page.locator('#sr-status')).toHaveText(/Esc/);
    // As announced, Esc closes the tour and lands in the box Show me opened.
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tour')).toBeHidden();
    await expect(page.getByTestId('jd-input')).toBeFocused();
  });

  test('b1-6: the tour started from the Help menu returns focus to the Help button on Esc', async ({ page }) => {
    await ready(page, '#jobs');
    const help = page.getByTestId('help-menu');
    // Keyboard path.
    await help.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'Welcome tour' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('tour-card')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tour')).toBeHidden();
    await expect(help).toBeFocused();
    // Pointer path, ended with Skip tour.
    await help.click();
    await page.getByRole('menuitem', { name: 'Welcome tour' }).click();
    await expect(page.getByTestId('tour-card')).toBeFocused();
    await page.getByTestId('tour-skip').click();
    await expect(page.getByTestId('tour')).toBeHidden();
    await expect(help).toBeFocused();
    // The title-bar Tour button still gets focus back (hud.spec).
    await page.getByTestId('tour-start').click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tour-start')).toBeFocused();
  });

  test('b1-6b: a real mouse click opens the Help menu after the keyboard tour path', async ({ page }) => {
    await ready(page, '#jobs');
    const help = page.getByTestId('help-menu');
    await help.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'Welcome tour' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('tour-card')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tour')).toBeHidden();
    await expect(help).toBeFocused();
    // A real pointer click at the button's centre (not a synthetic locator click).
    const box = await help.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.getByTestId('help-dropdown')).toHaveAttribute('open', '', { timeout: 10_000 });
    await expect(page.getByRole('menuitem', { name: 'Welcome tour' })).toBeVisible();
    // It stays open (no open-then-close toggle).
    await page.waitForTimeout(400);
    await expect(page.getByTestId('help-dropdown')).toHaveAttribute('open', '', { timeout: 10_000 });
    await expect(page.getByRole('menuitem', { name: 'Welcome tour' })).toBeVisible();
  });
});
