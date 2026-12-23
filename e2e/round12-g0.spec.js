// Round 12, group 0 (the tutorial engine), in Brave:
// - one step UI at a time: while a drawer or dialog shows the step itself (hud-coach-inline), the
//   floating coach card is not rendered at all (no second dialog with its own Show me);
// - the inline note has Back;
// - a different Settings tab is "away", with Take me there;
// - a tutorial started without a trigger gives focus to the stage, not the page body, on exit.
import { test, expect } from '@playwright/test';
import { coach, ensureReady } from './tutorials.helpers.js';

async function ready(page, hash = '#jobs') {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

async function startFromHub(page, id) {
  await page.getByTestId('help-menu').click();
  await page.getByRole('menuitem', { name: 'Tutorials' }).click();
  await expect(page.getByTestId('tutorials-hub')).toBeVisible();
  await page.locator(`[data-testid="tut-row"][data-id="${id}"]`).getByTestId('tut-start').click();
  await expect(coach(page)).toBeVisible();
}

const inline = (p, id = 'coach-inline') => p.locator(`[data-testid="${id}"]:visible`);

test.describe('round 12, the tutorial engine (g0)', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });

  test('the bell drawer shows the step once: no floating card behind it; Back in the note', async ({ page }) => {
    await ready(page);
    await startFromHub(page, 'bell');
    await page.getByTestId('notif-bell').click();
    await expect(inline(page, 'coach-inline-title')).toHaveText('Mark one as read');
    // Exactly one step UI: the floating card (and its Show me) is hidden (display:none, inert), not just dimmed.
    await expect(page.locator('hud-coachmark')).toBeHidden();
    await expect(page.getByTestId('coach-show')).toBeHidden();
    await expect(page.getByRole('dialog', { name: /^Tutorial:/ })).toHaveCount(0);
    await inline(page, 'coach-inline-back').click();
    await expect(inline(page, 'coach-inline-title')).toHaveText('Open the bell');
    await inline(page, 'coach-inline-exit').click();
  });

  test('the palette shows the step once', async ({ page }) => {
    await ready(page);
    await startFromHub(page, 'palette');
    await page.getByTestId('palette-open').click();
    await expect(inline(page, 'coach-inline-title')).toHaveText('Type pipeline, then press Enter');
    await expect(page.locator('hud-coachmark')).toBeHidden();
    await page.keyboard.press('Escape');
    // The palette closed: the card is back.
    await expect(coach(page)).toBeVisible();
  });

  test('another Settings tab is "away": the card names the tab and Take me there goes back', async ({ page }) => {
    await ready(page, '#settings-account');
    await startFromHub(page, 'settings-account');
    await expect(page.getByTestId('coach-title')).toHaveText('Read about Replay the tour');
    await page.locator('#stab-btn-profile').click();
    await expect(page.getByTestId('coach-away')).toContainText('This step is on Account');
    await expect(page.getByTestId('coach-waiting')).toHaveCount(0);
    await page.getByTestId('coach-take-me').click();
    await expect(page.getByTestId('coach-away')).toHaveCount(0);
    await expect(page.locator('#stab-btn-account')).toHaveAttribute('aria-selected', 'true');
    await page.getByTestId('coach-exit').click();
  });

  test('a tutorial started by event (no trigger) gives focus to the stage on Esc, not the body', async ({ page }) => {
    await ready(page);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('hud-tutorial-start', { detail: { id: 'bell' } })));
    await expect(coach(page)).toBeVisible();
    await page.getByTestId('coach-title').focus();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('coach')).toHaveCount(0);
    const at = await page.evaluate(() => {
      let a = document.activeElement;
      while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
      return a?.localName ?? null;
    });
    expect(at).not.toBe('body');
    expect(at).not.toBeNull();
  });
});
