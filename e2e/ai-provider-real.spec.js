// desktop-ai-provider, ai-ui review: the provider radio group against a real `resume serve` (no
// page.route mocks), so the switch the user makes really reaches the server (/api/ai/provider).
// The server's fake assistant (RESUME_FAKE_ASSISTANT=1) stands in for a developer key, and the fake
// Claude Code CLI (e2e/fake-claude.sh) for the subscription; nothing reaches Anthropic.
import { test, expect } from '@playwright/test';
import { writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { MAIN_PORT, useOwnServer } from './servers.helpers.js';
import { ensureReady } from './tutorials.helpers.js';

const own = useOwnServer(test, { port: Number(process.env.HUD_AIREAL_PORT || MAIN_PORT + 5), name: 'ai-real' });
/** The fake Claude reads its signed-out marker from this server's workspace (FAKE_CLAUDE_STATE_DIR). */
const signedOut = () => join(own.ws(), '.signed-out');

test.describe.serial('AI provider on the real server', () => {
  test('switch to Claude Code, then back to the API key', async ({ page }) => {
    await ensureReady(page.request);
    await page.goto('/#settings-connections');
    const card = page.getByTestId('settings-ai');
    const group = card.getByRole('group', { name: 'Provider' });
    await expect(card.getByTestId('ai-status')).toContainText('On · API key');
    const cc = group.getByRole('radio', { name: /^Claude Code/ });
    await cc.focus();
    await cc.check();
    await expect(card.getByTestId('ai-status')).toContainText('On · Claude Code');
    await expect(cc).toBeChecked();
    // Keyboard users keep their place in the group.
    await expect(cc).toBeFocused();
    await expect(card).not.toContainText('e2e@example.com');
    const st = await (await page.request.get('/api/chat/status')).json();
    expect(st.provider).toBe('claude-code');
    await group.getByRole('radio', { name: /^API key/ }).check();
    await expect(card.getByTestId('ai-status')).toContainText('On · API key');
    expect((await (await page.request.get('/api/chat/status')).json()).provider).toBe('api');
  });

  test('a signed-out Claude Code is refused in plain words, then connects once signed in', async ({ page }) => {
    writeFileSync(signedOut(), '');
    try {
      await page.goto('/#settings-connections');
      const card = page.getByTestId('settings-ai');
      const group = card.getByRole('group', { name: 'Provider' });
      await expect(card.getByTestId('ai-status')).toContainText('On · API key');
      await group.getByRole('radio', { name: /^Claude Code/ }).check();
      await expect(card.getByTestId('ai-provider-error')).toContainText('Claude Code is signed out');
      await expect(card).not.toContainText('claude auth login');
      await expect(group.getByRole('radio', { name: /^API key/ })).toBeChecked();
      rmSync(signedOut(), { force: true });
      await group.getByRole('radio', { name: /^Claude Code/ }).check();
      await expect(card.getByTestId('ai-status')).toContainText('On · Claude Code');
      await group.getByRole('radio', { name: /^API key/ }).check();
      await expect(card.getByTestId('ai-status')).toContainText('On · API key');
    } finally {
      rmSync(signedOut(), { force: true });
    }
  });
});
