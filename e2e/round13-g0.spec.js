// Round 13, group 0 (the tutorial engine), in Brave:
// - focus lands on a real element after Esc (mid-tutorial and on the finished card), never the body;
// - "Done, moving on…" shows as soon as the learner's action is seen, before the demo reply;
// - a drawer left open (the bell) is closed when a tutorial starts;
// - Alt+T works while the inline note shows the step (review item).
import { test, expect } from '@playwright/test';
import { coach, ensureReady, resetTutorials } from './tutorials.helpers.js';

async function ready(page, hash = '#jobs') {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

const focused = (page) =>
  page.evaluate(() => {
    let a = document.activeElement;
    while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
    return a ? `${a.localName}${a.dataset?.tutorial ? `[${a.dataset.tutorial}]` : ''}` : null;
  });

const startByEvent = (page, id) => page.evaluate((i) => window.dispatchEvent(new CustomEvent('hud-tutorial-start', { detail: { id: i } })), id);

test.describe('round 13, the tutorial engine (g0)', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
    await resetTutorials(request);
  });

  for (const id of ['jobs-search', 'palette', 'pipeline-board']) {
    test(`Esc mid-tutorial (${id}) leaves focus on the page, not the body`, async ({ page }) => {
      await ready(page, '#resumes');
      await startByEvent(page, id);
      await expect(coach(page)).toBeVisible();
      await page.getByTestId('coach-title').focus();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('coach')).toHaveCount(0);
      // Past the sandbox stop and the stage's reload of its real data.
      await page.waitForTimeout(700);
      const at = await focused(page);
      expect(at).not.toBe('body');
      expect(at).not.toBeNull();
    });
  }

  test('Esc on the finished card leaves focus on the page', async ({ page }) => {
    await ready(page, '#settings-connections');
    await startByEvent(page, 'settings-connections');
    await expect(coach(page)).toBeVisible();
    for (let i = 0; i < 12; i++) {
      if ((await page.getByTestId('coach-progress').textContent()) === 'Finished') break;
      await page.getByTestId('coach-skip').click().catch(() => {});
      await page.waitForTimeout(250);
    }
    await expect(page.getByTestId('coach-progress')).toHaveText('Finished');
    await page.getByTestId('coach-title').focus();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('coach')).toHaveCount(0);
    await page.waitForTimeout(700);
    expect(await focused(page)).not.toBe('body');
  });

  test('"Done, moving on…" shows as soon as the field is changed, before the demo save', async ({ page }) => {
    await ready(page, '#settings-connections');
    await page.evaluate(() => (location.hash = '#tutorial/settings-connections'));
    await expect(page.getByTestId('coach-progress')).toHaveText('Step 1 of 5');
    await page.getByTestId('coach-next').click();
    await expect(page.getByTestId('coach-title')).toHaveText('Change the daily send cap');
    await page.locator('#cap').fill('9');
    await page.locator('#cap').blur();
    // The demo save takes about 1.5 s; the card says the action counted well before that.
    await expect(page.getByTestId('coach-advancing')).toBeVisible({ timeout: 400 });
    await expect(page.getByTestId('coach-advancing')).toContainText('Done, moving on');
    await expect(page.getByTestId('coach-title')).toHaveText('Change the follow-up delay');
    await page.getByTestId('coach-exit').click();
  });

  test('a drawer left open (the bell) closes when a tutorial starts', async ({ page }) => {
    await ready(page);
    await page.getByTestId('notif-bell').click();
    await expect(page.getByTestId('notif-panel')).toBeVisible();
    await startByEvent(page, 'jobs-search');
    await expect(coach(page)).toBeVisible();
    await expect(page.getByTestId('notif-panel')).toBeHidden();
    await page.getByTestId('coach-exit').click();
  });

  test('Alt+T moves between the inline note and the control (bell drawer)', async ({ page }) => {
    await ready(page);
    await startByEvent(page, 'bell');
    await expect(coach(page)).toBeVisible();
    await page.getByTestId('notif-bell').click();
    const title = page.locator('[data-testid="coach-inline-title"]:visible');
    await expect(title).toHaveText('Mark one as read');
    await expect(page.locator('[data-tutorial="notif-item-read"]').first()).toBeVisible();
    await title.focus();
    await page.keyboard.press('Alt+KeyT');
    expect(await focused(page)).not.toBe('body');
    expect(await page.evaluate(() => {
      let a = document.activeElement;
      while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
      return a?.dataset?.tutorial ?? null;
    })).toBe('notif-item-read');
    await page.keyboard.press('Alt+KeyT');
    await expect(title).toBeFocused();
    await page.locator('[data-testid="coach-inline-exit"]:visible').click();
  });
});
