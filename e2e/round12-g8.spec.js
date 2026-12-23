// UI audit round 12, group 8 (the palette, the Welcome tour and announcements): a9-2, a9-3, a9-4,
// a1-2, a1-3 in Brave. The rules and the wiring are frontend/test/round12-g8.test.ts.
import { test, expect } from '@playwright/test';
import { ensureReady } from './tutorials.helpers.js';

async function ready(page, hash, width = 1440) {
  await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

/** In page: the focused element through shadow roots, as "tag#id[data-testid]". */
const focused = () => {
  let a = document.activeElement;
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  return a ? `${a.localName}#${a.id}[${a.getAttribute('data-testid') ?? ''}]` : 'none';
};

test.describe.serial('UI audit round 12, group 8', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });

  test('a9-2, a9-3: "profile" puts the Settings tab first; the palette is aria-modal with a named field', async ({ page }) => {
    await ready(page, '#jobs');
    await page.keyboard.press('Control+k');
    const field = page.getByTestId('palette-input');
    await expect(field).toBeFocused();
    await expect(field).toHaveAttribute('aria-label', 'Search or jump');
    await expect(page.getByTestId('palette')).toHaveAttribute('aria-modal', 'true');
    await field.fill('profile');
    await expect(page.getByRole('option').first()).toHaveAttribute('data-id', 'set:profile');
    await page.keyboard.press('Escape');
  });

  test('a9-4: Ctrl+K from the page body then Esc puts focus on the stage heading, not on body', async ({ page }) => {
    await ready(page, '#jobs');
    await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
    expect(await page.evaluate(focused)).toMatch(/^body/);
    await page.keyboard.press('Control+k');
    await expect(page.getByTestId('palette-input')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('palette')).toBeHidden();
    const where = await page.evaluate(focused);
    expect(where).not.toMatch(/^body/);
    expect(where).toMatch(/^(h1|main#main)/);
  });

  // remove-ask-claude-entry-points: the tour's "Ask Claude" step is "Your assistant", which spotlights
  // the title bar's Assistant button: it is on every page, so the step never needs its fallback note.
  test('a1-2, a1-3: each tour step is in the card\'s name; Your assistant spotlights the Assistant button', async ({ page }) => {
    await ready(page, '#resumes');
    await page.getByTestId('tour-start').click();
    const card = page.getByTestId('tour-card');
    await expect(card).toBeFocused();
    const total = Number((await page.getByTestId('tour-progress').textContent()).split(' of ')[1]);
    await expect(card).toHaveAttribute('aria-label', `Guided tour, step 1 of ${total}: Welcome to Bullmastiff`);
    await expect(page.locator('#sr-status')).toHaveText(new RegExp(`^Guided tour started\\. Step 1 of ${total}: Welcome`));
    for (let n = 2; n <= total; n++) {
      await page.keyboard.press('ArrowRight');
      await expect(card).toHaveAttribute('aria-label', new RegExp(`^Guided tour, step ${n} of ${total}: `));
      await expect(page.getByTestId('tour-progress')).toHaveText(`Step ${n} of ${total}`);
      if ((await card.getAttribute('aria-label'))?.endsWith(': Your assistant')) break;
    }
    await expect(card).toHaveAttribute('aria-label', /^Guided tour, step \d+ of \d+: Your assistant$/);
    await expect(page.locator('#sr-status')).toHaveText(/^Step \d+ of \d+: Your assistant$/);
    await expect(page.getByTestId('tour-missing')).toHaveCount(0);
    // The spotlight is on the Assistant button.
    const spot = await page.getByTestId('tour-spot').boundingBox();
    const btn = await page.getByTestId('assistant-toggle').boundingBox();
    expect(spot.x).toBeLessThanOrEqual(btn.x + 1);
    expect(spot.y).toBeLessThanOrEqual(btn.y + 1);
    expect(spot.x + spot.width).toBeGreaterThanOrEqual(btn.x + btn.width - 1);
    expect(spot.y + spot.height).toBeGreaterThanOrEqual(btn.y + btn.height - 1);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tour')).toBeHidden();
  });
});
