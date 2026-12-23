import { test, expect } from '@playwright/test';
import { finishSetup, getStarted } from './first-run.helpers.js';
import { stopServer, waitForServer } from './servers.helpers.js';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// polish-ui-components G8 (sources, onboarding and dialogs), real mode: a fresh `resume serve` on
// the blank fictional profile, so the wizard opens.
// - The wizard and the import dialog are dialog.dlg with the shared head, close and footer (D8).
// - The light-DOM wizard gets the standard controls: input.check, details.disclosure (D4, D10).
// - w2-3: the blank profile's "Your Name" is not a value (nor a placeholder: desktop-first-run 8.1).
// - w2-4: Save links and Import from resume are the same width at 390.
// - p5-19: the import dialog's Close is an icon button centred on the title's line.

const ROOT = new URL('..', import.meta.url).pathname;
const PORT = Number(process.env.HUD_G8_PORT || Number(process.env.HUD_PORT || 7979) + 4);
const BASE = `http://127.0.0.1:${PORT}`;
const PDF = join(ROOT, 'tests/fixtures/sources/demo-resume.pdf');

let server = null;
let ws = null;

test.beforeAll(async () => {
  ws = mkdtempSync(join(tmpdir(), 'bm-polish-g8-'));
  copyFileSync(join(ROOT, 'tests/fixtures/sources/blank-profile.toml'), join(ws, 'profile.toml'));
  copyFileSync(join(ROOT, 'tests/fixtures/lexicon.txt'), join(ws, 'lexicon.txt'));
  server = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(PORT), '--workspace', ws], {
    env: { ...process.env, RESUME_SCHEDULER: 'off', RESUME_FAKE_MAIL: '1', RESUME_FAKE_ASSISTANT: '1', RESUME_NO_BROWSER_FETCH: '1', RESUME_CLAUDE_BIN: join(ROOT, 'e2e/fake-claude.sh') },
    stdio: 'ignore',
  });
  await waitForServer(server, BASE, 'polish-g8');
});

test.afterAll(async () => {
  await stopServer(server);
  if (ws) rmSync(ws, { recursive: true, force: true });
});

const box = async (loc) => {
  const b = await loc.boundingBox();
  if (!b) throw new Error('not visible');
  return b;
};

test.describe.serial('polish G8', () => {
  test('the wizard: dialog.dlg, placeholders, and the standard review controls in the light DOM', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${BASE}/`);
    const wiz = page.getByTestId('onboarding');
    await expect(wiz).toBeVisible();
    await expect(wiz).toHaveClass(/\bdlg\b/);
    await getStarted(page);
    const name = page.getByTestId('onboard-name');
    await expect(name).toHaveValue('');
    // desktop-first-run 8.1: no stand-in placeholders either (they read as filled values).
    await expect(name).not.toHaveAttribute('placeholder');
    await expect(page.getByTestId('onboard-email')).not.toHaveAttribute('placeholder');
    // The footer is the shared one.
    await expect(page.locator('dialog.dlg .dlg-foot [data-testid="onboard-save"]')).toBeVisible();
    await name.fill('Jordan Sample');
    await page.getByTestId('onboard-email').fill('jordan.sample@example.com');
    await page.getByTestId('onboard-save').click();
    await expect(page.getByTestId('onboard-step-title')).toHaveText('Your resume (optional)');
    await page.getByTestId('resume-file').setInputFiles(PDF);
    await expect(page.getByTestId('resume-chip')).toBeVisible({ timeout: 15000 });
    // p5-18: the kind is a tag, Remove is ghost with a trash icon.
    await expect(page.getByTestId('resume-chip').locator('hud-chip')).toHaveText('PDF');
    await expect(page.getByTestId('resume-remove').locator('sl-icon')).toHaveAttribute('name', 'trash3');
    await page.getByTestId('onboard-next').click();
    await expect(page.getByTestId('onboard-step-title')).toHaveText('Review');
    // The shared checkbox is drawn (appearance none) and Select all is an sl-checkbox.
    const check = page.locator('[data-testid^="import-check-p"]').first();
    expect(await check.evaluate((el) => getComputedStyle(el).appearance)).toBe('none');
    await expect(page.locator('sl-checkbox[data-testid^="import-all-"]').first()).toBeVisible();
    // The house disclosure (not an info tip's inline "More info", ui-concise-instructions).
    const sameSummary = page.locator('details.disclosure:not([data-testid="info-tip-more"]) > summary').first();
    if (await sameSummary.count()) expect(await sameSummary.evaluate((el) => getComputedStyle(el).display)).toBe('flex');
  });

  test('390: Save links and Import are the same width; the import dialog head lines up', async ({ page: first, context }) => {
    let page = first;
    await page.setViewportSize({ width: 390, height: 844 });
    // Finish the wizard on a fresh page: account only.
    await page.goto(`${BASE}/`);
    const wiz = page.getByTestId('onboarding');
    if (await wiz.isVisible()) {
      await page.evaluate(() => sessionStorage.clear());
      await page.reload();
      const title = page.getByTestId('onboard-step-title');
      if ((await title.textContent())?.includes('Welcome')) await getStarted(page);
      if ((await title.textContent())?.includes('About')) {
        await page.getByTestId('onboard-name').fill('Jordan Sample');
        await page.getByTestId('onboard-email').fill('jordan.sample@example.com');
        await page.getByTestId('onboard-save').click();
      }
      await expect(title).toHaveText('Your resume (optional)');
      await page.getByTestId('onboard-skip').click();
      const confirm = page.getByTestId('onboard-skip-confirm');
      if (await confirm.isVisible().catch(() => false)) await confirm.click();
      await expect(title).toHaveText('Review');
      await page.getByTestId('onboard-finish').click();
      await finishSetup(page);
      await expect(wiz).toBeHidden();
    }
    // No Welcome tour over the page.
    await page.request.post(`${BASE}/api/account/tour`, { data: { done: true } });
    // A new tab: the finished wizard's "start the tour" note stays in the old tab's session.
    page = await context.newPage();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/#settings-profile`);
    await expect(page.getByTestId('profile-sources')).toBeVisible();
    const save = await box(page.getByTestId('sources-save'));
    const imp = await box(page.getByTestId('sources-import'));
    expect(Math.abs(save.width - imp.width)).toBeLessThanOrEqual(1);
    await page.getByTestId('sources-import').click();
    const d = page.getByTestId('import-dialog');
    await expect(d).toBeVisible();
    await expect(d).toHaveClass(/\bdlg\b/);
    const title = await box(d.locator('.dlg-title'));
    const close = await box(page.getByTestId('import-close'));
    expect(Math.abs(title.y + title.height / 2 - (close.y + close.height / 2))).toBeLessThanOrEqual(2);
    expect(Math.abs(close.width - close.height)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.getByTestId('import-close').click();
    await expect(page.getByTestId('import-dialog')).toHaveCount(0);
    await expect(page.getByTestId('sources-import')).toBeFocused();
  });
});
