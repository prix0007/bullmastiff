// desktop-security-hardening 2.5 (design D1): `resume serve` requires its per-launch session cookie.
// - A fresh browser context that never opened the tokenised URL sees the HUD shell with one
//   "session ended" status banner and no Retry; the API answers 401.
// - Opening the tokenised URL (`/__session?t=<token>`, servers.helpers.js) sets the cookie, lands on
//   `/` and the HUD loads normally.
// - A wrong token gets the static "session ended" page and no cookie.
// Runs on the shared HUD server; it changes nothing on it.
import { test, expect } from '@playwright/test';
import { sessionUrl } from './servers.helpers.js';

const NO_COOKIE = { cookies: [], origins: [] };
const ENDED = "This window's session ended. Reopen Bullmastiff.";

test.describe('session token', () => {
  test('a fresh context without the link sees the session-ended state', async ({ browser, baseURL }) => {
    const ctx = await browser.newContext({ baseURL, storageState: NO_COOKIE });
    const page = await ctx.newPage();
    try {
      expect((await ctx.request.get('/api/health')).status()).toBe(401);
      await page.goto('/');
      const banner = page.getByTestId('session-ended');
      await expect(banner).toBeVisible();
      await expect(banner).toHaveAttribute('role', 'status');
      await expect(banner).toContainText(ENDED);
      await expect(banner.getByRole('button', { name: /retry/i })).toHaveCount(0);
      await expect(page.getByTestId('session-ended')).toHaveCount(1);
      // The longer how-to sits behind the info tip, with an accessible name.
      await expect(banner.getByRole('button', { name: 'How to reopen' })).toBeVisible();
      await page.screenshot({ path: 'test-results/session-auth/session-ended.png' });
    } finally {
      await ctx.close();
    }
  });

  test('the tokenised URL signs the window in and lands on the HUD', async ({ browser, baseURL }) => {
    const ctx = await browser.newContext({ baseURL, storageState: NO_COOKIE });
    const page = await ctx.newPage();
    try {
      await page.goto(sessionUrl(baseURL));
      await expect(page).toHaveURL(`${baseURL}/`);
      await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
      await expect(page.getByTestId('session-ended')).toHaveCount(0);
      const cookie = (await ctx.cookies()).find((c) => c.name === 'bm_session');
      expect(cookie?.httpOnly).toBe(true);
      expect(cookie?.sameSite).toBe('Strict');
      expect((await ctx.request.get('/api/health')).status()).toBe(200);
    } finally {
      await ctx.close();
    }
  });

  test('a wrong token gets the session-ended page and no cookie', async ({ browser, baseURL }) => {
    const ctx = await browser.newContext({ baseURL, storageState: NO_COOKIE });
    const page = await ctx.newPage();
    try {
      const res = await page.goto('/__session?t=' + '0'.repeat(64));
      expect(res?.status()).toBe(401);
      await expect(page.getByRole('heading', { name: "This window's session ended" })).toBeVisible();
      expect((await ctx.cookies()).find((c) => c.name === 'bm_session')).toBeUndefined();
    } finally {
      await ctx.close();
    }
  });
});
