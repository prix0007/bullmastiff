// ai-model-picker: Settings → Connections → AI, the Model and Background tasks selects against a real
// `resume serve` (its own server and workspace). The server's fake assistant stands in for a key, so
// AI is on; nothing reaches Anthropic. One refused save is played by page.route to check the revert.
import { test, expect } from '@playwright/test';
import { MAIN_PORT, useOwnServer } from './servers.helpers.js';
import { ensureReady } from './tutorials.helpers.js';

useOwnServer(test, { port: Number(process.env.HUD_AIMODEL_PORT || MAIN_PORT + 5), name: 'ai-model', env: { RESUME_FAKE_KEYCHAIN: '1' } });

const SHOTS = process.env.AIMODEL_SHOTS || '';

test.describe.serial('Choose the AI model in Settings', () => {
  test('Opus by default; Sonnet and Haiku for background are saved and kept after a reload', async ({ page }) => {
    await ensureReady(page.request);
    await page.goto('/#settings-connections');
    const card = page.getByTestId('settings-ai');
    await expect(card.getByTestId('ai-status')).toContainText('On');
    const model = card.getByLabel('Model', { exact: true });
    const bg = card.getByLabel('Background tasks');
    await expect(model).toHaveValue('claude-opus-5-5');
    await expect(model.locator('option:checked')).toHaveText('Claude Opus 5.5 · default');
    await expect(bg).toHaveValue('');
    await expect(bg.locator('option:checked')).toHaveText('Same as model');

    await model.selectOption('claude-sonnet-5-5');
    await expect(page.locator('#sr-status')).toHaveText('Model saved: Claude Sonnet 5.5.');
    await bg.selectOption('claude-haiku-5-5');
    await expect(page.locator('#sr-status')).toHaveText('Background tasks now use Claude Haiku 5.5.');
    const saved = await (await page.request.get('/api/ai/settings')).json();
    expect(saved.model).toBe('claude-sonnet-5-5');
    expect(saved.background_model).toBe('claude-haiku-5-5');

    await page.reload();
    await expect(card.getByLabel('Model', { exact: true })).toHaveValue('claude-sonnet-5-5');
    await expect(card.getByLabel('Background tasks')).toHaveValue('claude-haiku-5-5');
    if (SHOTS) {
      await page.setViewportSize({ width: 1280, height: 900 });
      await card.screenshot({ path: `${SHOTS}/ai-card-1280.png` });
    }
  });

  test('keyboard reaches the select with a visible focus ring; 24px tall; no sideways scroll at 400px', async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 900 });
    await page.goto('/#settings-connections');
    const card = page.getByTestId('settings-ai');
    const model = card.getByLabel('Model', { exact: true });
    await expect(model).toBeVisible();
    await model.focus();
    await expect(model).toBeFocused();
    const ring = await model.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { outline: cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0, shadow: cs.boxShadow !== 'none' };
    });
    expect(ring.outline || ring.shadow).toBe(true);
    for (const sel of [model, card.getByLabel('Background tasks')]) expect((await sel.boundingBox()).height).toBeGreaterThanOrEqual(24);
    const scroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(scroll).toBeLessThanOrEqual(0);
    if (SHOTS) {
      await card.screenshot({ path: `${SHOTS}/ai-card-400-focus.png` });
    }
  });

  test('a refused save says what to do and puts the select back', async ({ page }) => {
    await page.goto('/#settings-connections');
    const card = page.getByTestId('settings-ai');
    const model = card.getByLabel('Model', { exact: true });
    await expect(model).toHaveValue('claude-sonnet-5-5');
    await page.route('**/api/ai/settings', (route) =>
      route.request().method() === 'PUT' ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'disk full' }) }) : route.continue(),
    );
    await model.selectOption('claude-haiku-5-5');
    const err = card.getByTestId('ai-model-error');
    await expect(err).toBeVisible();
    await expect(err).toContainText('Not saved');
    await expect(err).toContainText('pick again');
    await expect(model).toHaveValue('claude-sonnet-5-5');
    if (SHOTS) await card.getByTestId('ai-models').screenshot({ path: `${SHOTS}/ai-models-error-1280.png` });
    await page.unroute('**/api/ai/settings');
    expect((await (await page.request.get('/api/ai/settings')).json()).model).toBe('claude-sonnet-5-5');
  });
});
