// ask-claude-improve C4's letter journeys, since remove-ask-claude-entry-points through the global
// assistant only (no Ask Claude or Suggest edits button on a letter), in Brave, against the fake
// assistant (RESUME_FAKE_ASSISTANT=1 on the shared server).
// - 1440: an approved letter with a PDF is open; the title bar's Assistant button opens the assistant
//   about it; "Improve this letter" → a letter.update_draft card with its diff → Accept: the letter
//   is a Draft again and its PDF link is gone → Undo on the card restores the text (still a Draft).
// - 390: the assistant is a drawer over the letter, with no sideways scroll and named 24px controls;
//   Esc closes it and focus returns to the Assistant button.
import { test, expect } from '@playwright/test';
import { probe } from './audit-probe.js';
import { ensureLetter, openLetter, readyAccount, removeImproveRec } from './improve.helpers.js';

const SHOTS = 'test-results/improve/';

async function openAssistant(page) {
  await page.getByTestId('assistant-toggle').click();
  await expect(page.getByTestId('assistant-panel')).toBeVisible();
  await expect(page.locator('hud-assistant')).toHaveAttribute('data-ready', 'true');
}

test.describe.serial('a letter rewrite through the assistant', () => {
  test.beforeAll(async ({ request }) => {
    await readyAccount(request);
  });

  test.afterAll(async ({ request }) => {
    await removeImproveRec(request);
  });

  test('1440: Improve this letter → Accept makes an approved letter a Draft (no PDF); Undo restores the text', async ({ page, request }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    let letter = await ensureLetter(request);
    const ok = await request.post(`/api/letters/${letter.id}/approve`, { data: { confirm: true, version: letter.updated_ms } });
    expect(ok.ok(), await ok.text()).toBeTruthy();
    letter = await ok.json();
    letter = letter.letter ?? letter;
    await openLetter(page, letter);
    await expect(page.getByTestId('letter-status')).toHaveText('Approved');
    await page.getByTestId('letter-render').click();
    await expect(page.getByTestId('letter-download')).toBeVisible({ timeout: 90_000 });
    // No per-letter Claude buttons are left: the assistant is the one way in.
    await expect(page.getByTestId('letter-ask-claude')).toHaveCount(0);
    await expect(page.getByTestId('letter-suggest-edits')).toHaveCount(0);
    await expect(page.locator('hud-improve-panel')).toHaveCount(0);

    await openAssistant(page);
    await expect(page.getByTestId('assistant-context')).toContainText('Letters → Alex Improve');
    const improve = page.locator('[data-tutorial="assistant-suggest-improve"]');
    await expect(improve).toHaveText('Improve this letter');
    await improve.click();
    await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
    const card = page.getByTestId('assistant-card').filter({ hasText: 'Rewrite the letter from Alex Improve' }).last();
    await expect(card.locator('hud-diff')).toBeVisible();
    await expect(card).toContainText('draft again');
    await expect(card.getByTestId('assistant-card-status')).toHaveText('Safe');
    await page.screenshot({ path: `${SHOTS}1440-letter-assistant.png` });
    const a = await page.evaluate(probe, 'hud-assistant');
    expect(a.nameless).toEqual([]);
    expect(a.small).toEqual([]);

    await card.getByTestId('assistant-accept').click();
    await expect(card.getByTestId('assistant-card-status')).toHaveText('Applied');
    await expect(page.getByTestId('letter-status')).toHaveText('Draft');
    await expect(page.getByTestId('letter-download')).toHaveCount(0);
    const after = (await (await request.get('/api/letters')).json()).letters.find((l) => l.id === letter.id);
    expect(after).toMatchObject({ status: 'draft', approved_ms: null });
    expect(after.body).not.toBe(letter.body);
    await expect(page.getByTestId('letter-body')).toHaveValue(after.body);

    await card.getByTestId('assistant-undo').click();
    await expect(card.getByTestId('assistant-accept')).toBeVisible();
    await expect(page.getByTestId('letter-body')).toHaveValue(letter.body);
    await expect(page.getByTestId('letter-status')).toHaveText('Draft');
    const undone = (await (await request.get('/api/letters')).json()).letters.find((l) => l.id === letter.id);
    expect(undone).toMatchObject({ body: letter.body, status: 'draft' });
  });

  test('390: the assistant drawer over the letter; Esc returns focus to the Assistant button', async ({ page, request }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const letter = await ensureLetter(request);
    await openLetter(page, letter);
    const toggle = page.getByTestId('assistant-toggle');
    await toggle.click();
    await expect(page.locator('hud-assistant hud-drawer dialog[open]')).toBeVisible();
    await expect(page.getByTestId('assistant-context')).toContainText('Letters → Alex Improve');
    await expect(page.locator('[data-tutorial="assistant-suggest-improve"]')).toHaveText('Improve this letter');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    const a = await page.evaluate(probe, 'hud-assistant');
    expect(a.nameless).toEqual([]);
    expect(a.small).toEqual([]);
    await page.screenshot({ path: `${SHOTS}390-letter-assistant.png` });
    await page.keyboard.press('Escape');
    await expect(page.locator('hud-assistant hud-drawer dialog[open]')).toHaveCount(0);
    await expect(toggle).toBeFocused();
  });
});
