// ask-claude-improve C4, since add-assistant 7.2 through the global assistant, and since
// remove-ask-claude-entry-points with no per-item button: the profile line the user clicks or tabs
// to is the assistant's context, in Brave, against the fake assistant.
// - A bullet: click it (it is marked selected), open the assistant from the title bar; its context
//   chip and empty state name the bullet; "Improve this item" → a card with the old and new text →
//   Accept → Undo on the card restores it.
// - With no item picked, "Review my whole profile" (a suggestion) lists what to improve first.
// - No Ask Claude, Chat with Claude or Review my whole profile button is left; Tab to an item selects it.
// - 390: the assistant drawer, with no sideways scroll; Esc returns focus to the Assistant button.
import { test, expect } from '@playwright/test';
import { probe } from './audit-probe.js';
import { readyAccount } from './improve.helpers.js';

const SHOTS = 'test-results/improve/';

async function profileDoc(request) {
  return (await request.get('/api/profile/doc')).json();
}

async function openProfile(page) {
  await page.goto('/#settings-profile');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('profile-undo')).toBeVisible();
}

const item = (page, id) => page.locator(`.pitem[data-id="${id}"]`);
const input = (page) => page.getByTestId('assistant-input');

async function send(page) {
  await page.getByTestId('assistant-send').click();
  await expect(page.getByTestId('assistant-pending')).toBeVisible();
  await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
}

const chip = (page, label) => page.getByTestId('assistant-suggest').filter({ hasText: label });

async function openAssistant(page) {
  await page.getByTestId('assistant-toggle').click();
  await expect(page.getByTestId('assistant-panel')).toBeVisible();
  await expect(page.locator('hud-assistant')).toHaveAttribute('data-ready', 'true');
}

async function answered(page) {
  await expect(page.getByTestId('assistant-pending')).toBeVisible();
  await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
}

test.describe.serial('the profile and the assistant (no per-item Ask Claude)', () => {
  let original;

  test.beforeAll(async ({ request }) => {
    await readyAccount(request);
    original = await profileDoc(request);
    // The assistant opens on its latest thread: an earlier spec's thread on the shared server would
    // be on screen (E2E isolation). Start with none.
    const threads = (await (await request.get('/api/assistant/threads')).json()).threads ?? [];
    for (const t of threads) expect((await request.delete(`/api/assistant/threads/${encodeURIComponent(t.id)}`)).ok()).toBeTruthy();
  });

  // Leave the profile as found for later specs in the shard.
  test.afterAll(async ({ request }) => {
    for (let i = 0; i < 5; i++) {
      const now = await profileDoc(request);
      if (JSON.stringify(now.experience) === JSON.stringify(original.experience) && JSON.stringify(now.summaries) === JSON.stringify(original.summaries)) break;
      await request.post('/api/profile/undo');
    }
  });

  test('a bullet: click it, open the assistant; Improve this item → Accept → Undo restores it', async ({ page, request }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openProfile(page);
    const bullet = original.experience[0].bullets[0];
    const role = original.experience[0].title;
    const row = item(page, bullet.id);
    await row.locator('.ptext').click();
    await expect(row).toHaveClass(/\bselected\b/);
    await openAssistant(page);
    await expect(page.getByTestId('assistant-context')).toContainText(`Settings → Bullet 1 of ${role}`);
    await expect(page.getByTestId('assistant-empty-hint')).toContainText(`Bullet 1 of ${role}`);
    await expect(page.getByTestId('assistant-answer')).toHaveCount(0);
    await chip(page, 'Improve this item').click();
    await answered(page);
    await expect(page.getByTestId('assistant-user-msg').last()).toHaveText(`Improve bullet 1 of ${role}: make it clearer and stronger. Use only facts already in my profile.`);
    const card = page.getByTestId('assistant-card').last();
    await expect(card).toContainText('end to end');
    await expect(card.getByTestId('assistant-card-source')).toHaveText('From your profile');
    await page.screenshot({ path: `${SHOTS}1440-profile-assistant.png` });
    await card.getByTestId('assistant-accept').click();
    await expect(row.locator('.ptext')).toContainText('end to end');
    await expect(page.getByTestId('profile-undo')).toBeEnabled();
    await card.getByTestId('assistant-undo').click();
    await expect(row.locator('.ptext')).not.toContainText('end to end');
    expect((await profileDoc(request)).experience[0].bullets[0].text).toBe(bullet.text);
  });

  test('Review my whole profile is a suggestion on Profile; it lists what to improve first', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openProfile(page);
    await openAssistant(page);
    await expect(page.getByTestId('assistant-context')).toContainText('Settings → Profile');
    await expect(chip(page, 'Tighten my summary')).toBeVisible();
    await chip(page, 'Review my whole profile').click();
    await answered(page);
    await expect(page.getByTestId('assistant-answer').last()).toContainText('what to improve first');
  });

  test('no Ask Claude buttons are left; Tab to an item\'s Edit makes it the context', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openProfile(page);
    for (const id of ['pitem-ask-claude', 'profile-chat-claude', 'profile-review-claude']) await expect(page.getByTestId(id)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Ask Claude|Chat with Claude|Review my whole profile/ })).toHaveCount(0);
    const row = item(page, original.headlines[0].id);
    await row.getByTestId('pitem-edit').focus();
    await expect(row).toHaveClass(/\bselected\b/);
    await openAssistant(page);
    await expect(page.getByTestId('assistant-context')).toContainText('Settings → Headline 1');
  });

  test('390: the assistant drawer, no sideways scroll, named 24px controls; Esc returns focus to the Assistant button', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openProfile(page);
    await item(page, original.experience[0].bullets[0].id).locator('.ptext').click();
    const toggle = page.getByTestId('assistant-toggle');
    await toggle.click();
    await expect(page.locator('hud-assistant hud-drawer dialog[open]')).toBeVisible();
    await expect(chip(page, 'Improve this item')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const a = await page.evaluate(probe, 'hud-assistant');
    expect(a.nameless).toEqual([]);
    expect(a.small).toEqual([]);
    await page.screenshot({ path: `${SHOTS}390-profile-assistant.png` });
    await page.keyboard.press('Escape');
    await expect(page.locator('hud-assistant hud-drawer dialog[open]')).toHaveCount(0);
    await expect(toggle).toBeFocused();
  });
});
