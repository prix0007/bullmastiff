// polish-ui-components, final merge (F1-F3), in Brave: the sl-select reopen race.
// Shoelace 2.20's select runs open/close through one async handleOpenChange, and its stopAnimations
// only cancels the host's own animations, not the popup's (in its shadow root). A reopen during the
// close animation therefore lets the stale close finish last: `open` is true but the listbox is
// hidden (Esc, then ArrowDown at once; or a second click that lands while the list closes).
import { test, expect } from '@playwright/test';
import { ensureReady } from './tutorials.helpers.js';

test.describe('polish merge F: sl-select', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
  });

  test('a select reopened during its close animation stays open with its options shown', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#settings-preferences');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    const sel = page.getByTestId('prefs-seniority-min');
    await expect(sel).toBeVisible();
    const state = await sel.evaluate(async (el) => {
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      const listbox = () => el.shadowRoot.querySelector('[part~="listbox"]');
      await el.show();
      // Close, and reopen one frame later, while the close animation still runs.
      void el.hide();
      await frame();
      void el.show();
      // Let both the close and the open animations end.
      await new Promise((r) => setTimeout(r, 600));
      return { open: el.open, hidden: listbox().hidden, active: el.shadowRoot.querySelector('sl-popup').active };
    });
    expect(state).toEqual({ open: true, hidden: false, active: true });
    // And the reverse: open, then close during the open animation: the list ends shut.
    const shut = await sel.evaluate(async (el) => {
      const frame = () => new Promise((r) => requestAnimationFrame(r));
      await el.hide();
      void el.show();
      await frame();
      void el.hide();
      await new Promise((r) => setTimeout(r, 600));
      return { open: el.open, hidden: el.shadowRoot.querySelector('[part~="listbox"]').hidden };
    });
    expect(shut).toEqual({ open: false, hidden: true });
  });

  test('keyboard: Esc then ArrowDown at once reopens the list', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#settings-preferences');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    const sel = page.getByTestId('prefs-seniority-min');
    await sel.evaluate((el) => el.focus());
    await page.keyboard.press('ArrowDown');
    await expect(sel.locator('sl-option[value="senior"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.keyboard.press('ArrowDown');
    await expect(sel).toHaveAttribute('open', '');
    await expect(sel.locator('sl-option[value="senior"]')).toBeVisible({ timeout: 2000 });
    await page.keyboard.press('Escape');
  });

  test('Esc on the focused Welcome tour card at 390 leaves focus on the stage heading', async ({ page }) => {
    // Root cause of round14-p3 c1-4 failing after other specs: it passed only when Esc landed before
    // the card took focus. With focus on the card, the shell saw a connected element at tour end and
    // did not rescue focus; the card was then removed and focus fell to the body.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/#resumes');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('hud-tour-start')));
    const card = page.getByTestId('tour-card');
    await expect(card).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => {
        let a = document.activeElement;
        while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
        return a?.id === 'main' ? '#main' : a?.localName;
      }), { timeout: 3000 })
      .toMatch(/^(h1|#main)$/);
  });

  test('Delete everything: closing the dialog gives focus back to its opener only when focus was lost', async ({ page }) => {
    // Root cause of tutorials-t3's keyboard walk failing (settings-privacy): a Tab made during the
    // dialog's close animation reached the coach card's Done, then sl-after-hide pulled focus to
    // "Delete everything" unconditionally.
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/#settings-privacy');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    const open = page.getByTestId('delete-open');
    await open.click();
    await expect(page.getByTestId('delete-dialog')).toHaveAttribute('open', '');
    // The user moves on (to Export) while the dialog is still closing.
    const moved = await page.getByTestId('delete-dialog').evaluate(async (dlg) => {
      const after = new Promise((r) => dlg.addEventListener('sl-after-hide', r, { once: true }));
      void dlg.hide();
      const host = dlg.getRootNode().host ?? document;
      const root = host.shadowRoot ?? document;
      const exp = (root.querySelector('[data-testid="export-btn"]') ?? document.querySelector('[data-testid="export-btn"]'));
      const btn = exp?.shadowRoot?.querySelector('button') ?? exp;
      btn.focus();
      await after;
      await new Promise((r) => setTimeout(r, 100));
      let a = document.activeElement;
      while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
      return a === btn;
    });
    expect(moved).toBe(true);
    // Closed with focus lost (Keep my data): back on the opener.
    await open.click();
    await expect(page.getByTestId('delete-dialog')).toHaveAttribute('open', '');
    await page.getByTestId('delete-cancel').click();
    await expect(open).toBeFocused();
  });
});

