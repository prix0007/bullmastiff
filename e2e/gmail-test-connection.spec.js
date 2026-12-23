// desktop-first-run task 4 (design D5): Settings → Connections → Gmail → Test connection, on the
// fake mailer. The test signs in and checks sending; nothing is sent or saved. A failure shows
// plain copy (never Gmail's raw reply), with the longer help in an info tip.
import { test, expect } from '@playwright/test';
import { ensureReady, resetTutorials } from './tutorials.helpers.js';

const RAW = 'No Response: [AUTHENTICATIONFAILED] Invalid credentials (Failure)';

test.describe('Gmail Test connection', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
    expect((await request.put('/api/mail/account', { data: { email: 'jordan.sample@example.com', from_name: 'Jordan Sample', app_password: 'abcd efgh ijkl mnop' } })).ok()).toBeTruthy();
  });
  test.afterAll(async ({ request }) => {
    await request.post('/api/test/mail-check', { data: { step: 'signing_in', raw: null } });
    await request.delete('/api/mail/account');
    await resetTutorials(request);
  });

  test('passes, then a wrong password shows plain copy with help, never the raw reply', async ({ page, request }) => {
    await page.goto('/#settings-connections');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    const btn = page.getByTestId('gmail-test');
    const status = page.getByTestId('gmail-test-status');
    await expect(status).toHaveAttribute('role', 'status');
    await btn.getByRole('button', { name: 'Test connection' }).click();
    await expect(status).toContainText('Last test passed');

    expect((await request.post('/api/test/mail-check', { data: { step: 'signing_in', raw: RAW } })).ok()).toBeTruthy();
    await btn.getByRole('button', { name: 'Test connection' }).click();
    await expect(status).toContainText('Google rejected the password. Make a new app password and paste it.');
    await expect(page.getByTestId('gmail-test-help')).toHaveAttribute('text', /App passwords/);
    await expect(page.locator('body')).not.toContainText('AUTHENTICATIONFAILED');
    // Still connected: a failed test disconnects nothing.
    await expect(page.getByTestId('gmail-status')).toContainText('Connected as jordan.sample@example.com');

    // The last result survives a reload.
    await page.reload();
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await expect(page.getByTestId('gmail-test-status')).toContainText('Last test failed');
  });

  test('a wrong password on Connect gives the same plain copy', async ({ page, request }) => {
    await request.delete('/api/mail/account');
    expect((await request.post('/api/test/mail-check', { data: { step: 'signing_in', raw: RAW } })).ok()).toBeTruthy();
    await page.goto('/#settings-connections');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await page.getByTestId('gmail-email').fill('jordan.sample@example.com');
    await page.getByTestId('gmail-password').fill('wxyz wxyz wxyz wxyz');
    await page.getByTestId('gmail-connect').click();
    await expect(page.getByTestId('gmail-password-error')).toContainText('Google rejected the password.');
    await expect(page.getByTestId('gmail-connect-help')).toHaveAttribute('text', /App passwords/);
    await expect(page.getByTestId('gmail-password')).toBeFocused();
  });
});
