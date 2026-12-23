// polish-ui-components, merge step, in Brave: the cross-owner items that need a browser.
//  - The Jobs Preferences drawer: Save, Discard and the state sit in the drawer's sticky footer (the
//    form runs with external-bar); Settings → Preferences keeps its own bar.
//  - The modal standard: a dialog title is sentence case at fs-lg; an icon-only close is 44px at 390.
//  - Inbox empty states are compact hud-states with the action inline.
import { test, expect } from '@playwright/test';
import { ensureReady, resetSharedState } from './tutorials.helpers.js';
import { ensureApplication } from './port-c.helpers.js';

const DEFAULT_PREFS = { remote_ok: true, remote_only: false, locations: [], seniority_min: null, seniority_max: null, exclude_title_words: [], exclude_companies: [], salary_floor: null };
const resetPrefs = async (request) => expect((await request.put('/api/preferences', { data: DEFAULT_PREFS })).ok()).toBeTruthy();

async function ready(page, hash, size = { width: 1440, height: 900 }) {
  await page.setViewportSize(size);
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

test.describe('polish merge', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
    await resetSharedState(request);
  });

  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    test(`Jobs Preferences at ${size.width}: Save, Discard and the state are in the drawer footer, always in view`, async ({ page, request }) => {
      await resetPrefs(request);
      await ready(page, '#jobs', size);
      await page.getByTestId('jobs-prefs-open').click();
      const drawer = page.getByRole('dialog', { name: 'Preferences' });
      await expect(drawer).toBeVisible();
      const foot = page.getByTestId('jobs-prefs-foot');
      const save = foot.getByTestId('prefs-save');
      await expect(save).toBeVisible();
      await expect(save).toBeDisabled();
      // The form renders no bar of its own in the drawer.
      await expect(page.getByTestId('jobs-prefs-drawer').locator('.prefs-bar')).toHaveCount(0);
      await expect(page.getByTestId('prefs-save')).toHaveCount(1);

      await page.getByTestId('prefs-title-input').fill('intern');
      await page.getByTestId('prefs-title-input').press('Enter');
      await expect(foot.getByTestId('prefs-state')).toHaveText('Unsaved changes');
      await expect(save).toBeEnabled();
      // The footer stays inside the viewport whatever the body scroll (sticky, outside the scroll area).
      const vp = page.viewportSize();
      const box = await save.boundingBox();
      expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
      // Primary last: Save is right of Discard.
      const discard = await foot.getByTestId('prefs-discard').boundingBox();
      expect(box.x).toBeGreaterThan(discard.x);

      await foot.getByTestId('prefs-discard').click();
      await expect(page.getByTestId('prefs-titles')).not.toContainText('intern');
      await expect(save).toBeDisabled();

      await page.getByTestId('prefs-title-input').fill('intern');
      await page.getByTestId('prefs-title-input').press('Enter');
      await save.click();
      await expect(page.getByTestId('jobs-prefs-change')).toBeVisible();
      expect((await (await request.get('/api/preferences')).json()).preferences.exclude_title_words).toContain('intern');
      await resetPrefs(request);
    });
  }

  test('Settings → Preferences keeps its own sticky bar', async ({ page }) => {
    await ready(page, '#settings-preferences');
    const bar = page.getByTestId('prefs-form').locator('.prefs-bar');
    await expect(bar).toBeVisible();
    await expect(bar.getByTestId('prefs-save')).toBeVisible();
    await expect(bar.getByTestId('prefs-state')).toBeAttached();
  });

  test('the modal standard: a sentence-case fs-lg title, and a 44px icon-only close at 390', async ({ page }) => {
    await ready(page, '#jobs', { width: 390, height: 844 });
    await page.getByTestId('jobs-prefs-open').click();
    const close = page.getByRole('dialog', { name: 'Preferences' }).getByTestId('drawer-close');
    await expect(close).toBeVisible();
    const c = await close.boundingBox();
    expect(Math.round(c.width)).toBeGreaterThanOrEqual(44);
    expect(Math.round(c.height)).toBeGreaterThanOrEqual(44);
    await page.keyboard.press('Escape');

    await ready(page, '#jobs');
    await page.getByTestId('jobs-query').fill('react');
    await page.getByTestId('jobs-search').click();
    await expect(page.getByTestId('jobs-save-search')).toBeEnabled();
    await page.getByTestId('jobs-save-search').click();
    const title = page.locator('#ss-title');
    await expect(title).toBeVisible();
    const t = await title.evaluate((el) => ({ tt: getComputedStyle(el).textTransform, fs: getComputedStyle(el).fontSize, ls: getComputedStyle(el).letterSpacing }));
    expect(t.tt).toBe('none');
    expect(t.fs).toBe('15px');
    expect(t.ls).toBe('normal');
    await page.keyboard.press('Escape');
  });

  test('Inbox empty states are one compact row with the action inline', async ({ page, request }) => {
    const mail = await (await request.get('/api/outreach')).json();
    test.skip(mail.replies?.length > 0, 'an earlier spec left replies in this workspace');
    await ready(page, '#inbox');
    // desktop-first-run D9: with Gmail not connected the Inbox is a full empty state whose one
    // primary action is Connect Gmail; the compact row is for a connected Inbox with no replies.
    const connect = page.getByTestId('replies').getByTestId('inbox-connect');
    if (await connect.isVisible()) {
      await expect(connect.locator('a.btn.primary')).toHaveCount(1);
      await expect(connect.locator('a.btn.primary')).toContainText('Connect Gmail');
      return;
    }
    const empty = page.getByTestId('replies').locator('hud-state.empty-row');
    await expect(empty).toBeVisible();
    await expect(empty).toHaveAttribute('compact', '');
    const action = empty.locator('a.btn');
    await expect(action).toBeVisible();
    const row = await empty.boundingBox();
    const a = await action.boundingBox();
    // One row at desktop: the action sits within the row's height, not under a heading block.
    expect(a.y + a.height).toBeLessThanOrEqual(row.y + row.height);
    expect(row.height).toBeLessThan(80);
  });

  // D6, the sl-tooltip hazard (G9): inside a modal a shown sl-tooltip made the dialog ignore the next
  // Esc, and a tooltip opened by the mousedown on a button that then moved swallowed the click.
  test('Esc closes every modal after hovering and focusing its close button', async ({ page, request }) => {
    test.setTimeout(240_000);
    const appId = await ensureApplication(request);
    /** Hover the close control, focus it, press Esc: the dialog closes. */
    const escAfterHover = async (dialog, close) => {
      await expect(dialog).toBeVisible();
      await close.hover();
      await close.focus();
      await page.waitForTimeout(400); // longer than a tooltip's show delay
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    };

    await ready(page, '#jobs');
    await page.getByTestId('jobs-prefs-open').click();
    await escAfterHover(page.getByRole('dialog', { name: 'Preferences' }), page.getByRole('dialog', { name: 'Preferences' }).getByTestId('drawer-close'));

    await page.getByTestId('notif-bell').click();
    await escAfterHover(page.getByRole('dialog', { name: 'Notifications' }), page.getByRole('dialog', { name: 'Notifications' }).getByTestId('drawer-close'));

    await page.getByTestId('jobs-query').fill('react');
    await page.getByTestId('jobs-search').click();
    await expect(page.getByTestId('jobs-save-search')).toBeEnabled();
    await page.getByTestId('jobs-save-search').click();
    await escAfterHover(page.getByRole('dialog', { name: 'Save this search' }), page.getByTestId('ss-close'));

    await ready(page, '#resumes');
    await page.getByTestId('mission-log').locator(`[data-app-id="${appId}"]`).getByTestId('open-btn').click();
    await page.getByTestId('fullscreen-btn').click();
    await escAfterHover(page.getByTestId('viewer'), page.getByTestId('viewer-close'));

    await page.getByTestId('generate-btn').click();
    await page.getByTestId('gen-cover_letter').click();
    const gen = page.getByTestId('generator');
    await escAfterHover(page.getByRole('dialog', { name: /Cover letter/ }), gen.getByTestId('drawer-close'));
  });

  // add-assistant 7.1: the chat's width toggle went with the old dock (the assistant has a fixed
  // width); the hover-only tooltip rule for moving buttons is checked in polish-merge-g9.test.ts.
});
