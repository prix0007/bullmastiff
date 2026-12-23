// desktop-shell-macos 4.2 and 5.2: Settings → Privacy & data shows Restore from a pre-update backup
// and Diagnostics → Copy report; the Open at login switch is only in the desktop app (its bridge
// route is 404 in a browser build).
import { test, expect } from '@playwright/test';
import { ensureAccount } from './port-c.helpers.js';

test('privacy tab offers restore and a redacted diagnostics report', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await ensureAccount(page.request);
  await page.goto('/#settings-privacy');
  await expect(page.getByRole('tab', { name: 'Privacy & data' })).toHaveAttribute('aria-selected', 'true');
  const restore = page.getByTestId('restore-panel');
  await expect(restore.getByRole('heading', { name: 'Restore from a pre-update backup' })).toBeVisible();
  await expect(restore.getByTestId('restore-empty')).toHaveText('No pre-update backups yet.');
  await expect(page.getByTestId('desktop-login')).toHaveCount(0);
  const diag = page.getByTestId('diagnostics');
  await expect(diag.getByRole('heading', { name: 'Diagnostics' })).toBeVisible();
  const r = await page.request.get('/api/diagnostics/report');
  expect(r.ok()).toBeTruthy();
  const { text } = await r.json();
  expect(text).toContain('Version:');
  expect(text).not.toMatch(/\/Users\/[^~]/);
});
