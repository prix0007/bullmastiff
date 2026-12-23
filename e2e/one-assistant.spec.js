// remove-ask-claude-entry-points: the global assistant is the one way to talk to Claude.
// - The title bar's Assistant button: its "Assistant" label shows at 1600 (from a 1520px window, where
//   it costs no topbar stat), only the stars icon at 1440, 1024 and 390; it is named "Assistant" at every width, and its tooltip reads
//   "Assistant (⌘J)" (Ctrl J off a Mac).
// - At 1440 and 390, Profile, Letters and Resumes (a resume open) show no "Ask Claude", "Suggest
//   edits", "Chat with Claude" or "Review my whole profile" button. Screenshots of each.
import { test, expect } from '@playwright/test';
import { ensureReady } from './tutorials.helpers.js';
import { ensureApplication } from './port-c.helpers.js';

const SHOTS = 'test-results/one-assistant/';
const GONE = /Ask Claude|Suggest edits|Chat with Claude|Review my whole profile/;

async function ready(page, hash, width) {
  await page.setViewportSize({ width, height: width >= 1024 ? (width >= 1440 ? 900 : 768) : 844 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

test.describe('one assistant', () => {
  let appId;
  test.beforeAll(async ({ request }) => {
    test.setTimeout(180_000);
    await ensureReady(request);
    appId = await ensureApplication(request);
  });

  for (const [width, label] of [[1600, true], [1440, false], [1024, false], [390, false]]) {
    test(`at ${width} the Assistant button ${label ? 'shows its label' : 'is the icon'}, is named Assistant, and its tooltip reads "Assistant (⌘J)"`, async ({ page }) => {
      await ready(page, '#resumes', width);
      const toggle = page.getByTestId('assistant-toggle');
      await expect(toggle).toBeVisible();
      await expect(toggle).toHaveAccessibleName('Assistant');
      const text = toggle.locator('.assistant-label');
      if (label) await expect(text).toBeVisible();
      else await expect(text).toBeHidden();
      if (width >= 1024) {
        await toggle.hover();
        await expect(page.locator('sl-tooltip[open]').filter({ has: toggle })).toHaveAttribute('content', /^Assistant \((⌘J|Ctrl J)\)$/);
      } else {
        await expect(page.locator('sl-tooltip').filter({ has: toggle })).toHaveAttribute('content', /^Assistant \((⌘J|Ctrl J)\)$/);
      }
    });
  }

  for (const width of [1440, 390]) {
    test(`at ${width} Profile, Letters and Resumes have no Ask Claude entry points`, async ({ page }) => {
      test.setTimeout(120_000);
      await ready(page, '#settings-profile', width);
      await expect(page.getByTestId('profile-undo')).toBeVisible();
      await expect(page.getByRole('button', { name: GONE })).toHaveCount(0);
      await page.screenshot({ path: `${SHOTS}${width}-profile.png`, fullPage: false });

      await ready(page, '#letters', width);
      await expect(page.getByTestId('view-letters')).toBeVisible();
      const first = page.locator('[data-letter-id]').first();
      if (await first.count()) {
        await first.click();
        await expect(page.getByTestId('letter-body')).toBeVisible();
      }
      await expect(page.getByRole('button', { name: GONE })).toHaveCount(0);
      await page.screenshot({ path: `${SHOTS}${width}-letters.png` });

      await ready(page, '#resumes', width);
      await page.locator(`[data-app-id="${appId}"]`).getByTestId('open-btn').first().click();
      await expect(page.getByTestId('pdf-preview')).toBeAttached();
      await expect(page.getByRole('button', { name: GONE })).toHaveCount(0);
      await expect(page.getByTestId('preview-chat')).toHaveCount(0);
      await page.screenshot({ path: `${SHOTS}${width}-resumes.png` });
    });
  }
});
