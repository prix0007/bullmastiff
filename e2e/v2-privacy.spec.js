// v2 final (openspec/changes/v2-p6-hardening T3, hud spec "Privacy and data view" and "Audit log view"):
// Settings → Privacy & data. Export everything (a download, progress, errors with Retry), the audit log
// (newest first, filter, paging, loader, empty state, Retry) and Delete everything (typed confirmation,
// a backup notice, then back to onboarding). Delete everything wipes the store, so this file runs on its
// own pristine server (HUD_PRIVACY_PORT, default HUD_PORT + 8; e2e/README.md), never the shared one.
import { test, expect } from '@playwright/test';
import { slPick } from './sl.helpers.js';
import { execFileSync } from 'node:child_process';
import { ensureAccount, a11yProbe } from './port-c.helpers.js';
import { MAIN_PORT, useOwnServer } from './servers.helpers.js';

useOwnServer(test, { port: Number(process.env.HUD_PRIVACY_PORT || MAIN_PORT + 8), name: 'privacy' });

async function openPrivacy(page) {
  await page.goto('/#settings-privacy');
  await expect(page.getByRole('tab', { name: 'Privacy & data' })).toHaveAttribute('aria-selected', 'true');
  const panel = page.getByTestId('stab-panel-privacy');
  await expect(panel).toBeVisible();
  return panel;
}

test.describe('v2 final: Settings → Privacy & data', () => {
  test.beforeAll(async ({ request }) => {
    await ensureAccount(request);
  });

  test('export: the prominent button downloads everything, says where it went, and the audit log shows it', async ({ page }) => {
    const panel = await openPrivacy(page);
    const exportBtn = panel.getByTestId('export-btn');
    const main = exportBtn.getByRole('button', { name: 'Export my data' });
    await expect(main).toHaveClass(/primary/);
    const [download] = await Promise.all([page.waitForEvent('download'), main.click()]);
    expect(download.suggestedFilename()).toMatch(/^resume-export-.*\.zip$/);
    const file = await download.path();
    const names = execFileSync('/usr/bin/unzip', ['-Z1', file], { encoding: 'utf8' }).split('\n');
    expect(names).toEqual(expect.arrayContaining(['manifest.json', 'profile.toml', 'resume.db']));
    // Secrets never leave: no password, key or token fields anywhere in the file.
    const all = execFileSync('/usr/bin/unzip', ['-p', file], { encoding: 'latin1', maxBuffer: 1 << 28 });
    expect(all).toContain('SQLite format 3');
    expect(all).not.toMatch(/"(app_password|password|api_key|access_token|refresh_token|secret)"\s*:/i);
    await expect(panel.getByTestId('export-done')).toContainText(download.suggestedFilename());
    await expect(panel.getByTestId('export-done')).toContainText('Downloads');
    const first = panel.getByTestId('audit-row').first();
    await expect(first).toContainText('Export');
    await expect(first).toContainText('Exported all data');
  });

  test('import: an export is previewed, replaces the data, and the app reloads', async ({ page }) => {
    const panel = await openPrivacy(page);
    const [download] = await Promise.all([page.waitForEvent('download'), panel.getByTestId('export-btn').getByRole('button', { name: 'Export my data' }).click()]);
    const file = await download.path();
    await panel.getByTestId('import-open').click();
    await expect(page.getByTestId('import-choose')).toBeVisible();
    await panel.getByTestId('import-file').setInputFiles({ name: 'notes.zip', mimeType: 'application/zip', buffer: Buffer.from('nope') });
    await expect(page.getByTestId('import-error')).toContainText('Nothing was imported');
    await panel.getByTestId('import-file').setInputFiles(file);
    await expect(page.getByTestId('import-preview')).toContainText('Applications');
    await page.getByTestId('import-replace').click();
    await expect(page.getByTestId('import-done')).toContainText('bullmastiff-before-import.zip');
    await page.getByTestId('import-reload').click();
    await expect(page.getByTestId('audit-row').first()).toContainText('Replaced all data with a backup');
  });

  test('export failure shows the cause with Retry, and Retry exports', async ({ page }) => {
    const panel = await openPrivacy(page);
    let fail = false;
    await page.route('**/api/export', (route) => {
      if (!fail) return route.continue();
      fail = false;
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'the export failed (disk full); nothing was written' }) });
    });
    const main = panel.getByTestId('export-btn').getByRole('button', { name: 'Export my data' });
    const [first] = await Promise.all([page.waitForEvent('download'), main.click()]);
    expect(first.suggestedFilename()).toMatch(/\.zip$/);
    await expect(panel.getByTestId('export-done')).toBeVisible();
    fail = true;
    await main.click();
    // Round 8 V3: the standard action-error banner (Retry and Dismiss), and no stale success beside it.
    const alert = panel.getByTestId('export-error');
    await expect(alert).toContainText("Couldn't export your data");
    await expect(alert).toContainText('disk full');
    await expect(panel.getByTestId('export-done')).toHaveCount(0);
    await expect(panel.getByTestId('export-btn').getByRole('alert')).toHaveCount(0);
    await expect(alert.getByRole('button', { name: 'Dismiss the error' })).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent('download'), alert.getByRole('button', { name: 'Retry' }).click()]);
    expect(download.suggestedFilename()).toMatch(/\.zip$/);
    await expect(panel.getByTestId('export-error')).toHaveCount(0);
    await expect(panel.getByTestId('export-done')).toBeVisible();
  });

  test('round 9 W1: a failed export is dropped when Settings is left; Export my data is back on return', async ({ page }) => {
    const panel = await openPrivacy(page);
    await page.route('**/api/export', (route) =>
      route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'the export failed (disk full); nothing was written' }) }),
    );
    await panel.getByTestId('export-btn').getByRole('button', { name: 'Export my data' }).click();
    await expect(panel.getByTestId('export-error')).toBeVisible();
    await page.goto('/#jobs');
    await expect(page.getByTestId('stab-panel-privacy')).toBeHidden();
    await page.goto('/#settings-privacy');
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('export-error')).toHaveCount(0);
    await expect(panel.getByTestId('export-btn').getByRole('button', { name: 'Export my data' })).toBeVisible();
  });

  test('audit log: newest first, filter by kind, Load more pages, empty state', async ({ page, request }) => {
    // 22 exports: more than one page of 20.
    for (let i = 0; i < 22; i++) expect((await request.post('/api/export')).ok()).toBeTruthy();
    const panel = await openPrivacy(page);
    const table = panel.getByRole('table', { name: 'Audit log' });
    await expect(table).toBeVisible();
    await expect(panel.getByTestId('audit-row')).toHaveCount(20);
    const times = await panel.getByTestId('audit-row').locator('time').evaluateAll((els) => els.map((e) => Date.parse(e.getAttribute('datetime'))));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    await panel.getByTestId('audit-more').click();
    await expect.poll(() => panel.getByTestId('audit-row').count()).toBeGreaterThan(20);
    // Filter: only exports, then a kind with no entries shows the empty state.
    await slPick(panel, 'audit-kind', 'export');
    await expect(panel.getByTestId('audit-row').first()).toContainText('Export');
    await expect(panel.getByTestId('audit-row').filter({ hasNotText: 'Export' })).toHaveCount(0);
    await slPick(panel, 'audit-kind', 'approval');
    await expect(panel.getByTestId('audit-empty')).toBeVisible();
    await expect(panel.getByTestId('audit-row')).toHaveCount(0);
  });

  test('audit log: a load failure shows the cause with Retry; the loader shows while fetching', async ({ page }) => {
    let calls = 0;
    await page.route('**/api/audit-log*', async (route) => {
      calls++;
      if (calls === 1) return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'the database is locked' }) });
      await new Promise((r) => setTimeout(r, 800));
      return route.continue();
    });
    const panel = await openPrivacy(page);
    const err = panel.getByTestId('audit-error');
    await expect(err).toContainText('The database is locked'); // the cause as a sentence (round 9, W3)
    await err.getByRole('button', { name: 'Retry' }).click();
    await expect(panel.getByTestId('audit-loading')).toBeVisible();
    await expect(panel.getByTestId('audit-row').first()).toBeVisible();
    await expect(panel.getByTestId('audit-loading')).toBeHidden();
  });

  test('keyboard and screen reader: every control named, 24px targets, one primary', async ({ page }) => {
    const panel = await openPrivacy(page);
    await expect(panel.getByTestId('audit-row').first()).toBeVisible();
    const probe = await a11yProbe(page, 'stab-panel-privacy');
    expect(probe.nameless).toEqual([]);
    expect(probe.small).toEqual([]);
    await expect(panel.locator('.btn.primary:visible')).toHaveCount(1);
    await expect(panel.getByRole('combobox', { name: 'Show' })).toBeVisible();
    await page.screenshot({ path: 'test-results/v2-privacy-1440.png', fullPage: true });
  });

  test('local tools: each tool shows a text status and its path, and Rescan looks again', async ({ page }) => {
    // desktop-security-hardening 7.2 and 9.1 (design D6).
    const panel = await openPrivacy(page);
    const tools = panel.getByTestId('local-tools');
    await expect(tools.getByRole('heading', { name: 'Local tools', exact: true })).toBeVisible();
    const rows = tools.getByTestId('tool-row');
    await expect(rows).toHaveCount(5);
    for (const name of ['tectonic', 'pdftotext', 'claude', 'osascript', 'open']) await expect(tools.getByRole('rowheader', { name: new RegExp(`\\(${name}\\)`) })).toBeVisible();
    // Never colour alone: every status is a word.
    for (const s of await tools.getByTestId('tool-status').allTextContents()) expect(['Found', 'Not installed', 'Blocked']).toContain(s.trim());
    // osascript and open come from /usr/bin only, as absolute paths in a keyboard-reachable cell.
    const open = rows.filter({ hasText: '(open)' }).getByTestId('tool-path');
    await expect(open).toHaveText('/usr/bin/open');
    await open.focus();
    await expect(open).toBeFocused();
    const [res] = await Promise.all([page.waitForResponse((r) => r.url().endsWith('/api/tools/rescan')), tools.getByTestId('tools-rescan').getByRole('button', { name: 'Rescan' }).click()]);
    expect(res.status()).toBe(200);
    await expect(rows).toHaveCount(5);
    const probe = await a11yProbe(page, 'local-tools');
    expect(probe.nameless).toEqual([]);
    expect(probe.small).toEqual([]);
    await tools.screenshot({ path: 'test-results/v2-privacy-local-tools.png' });
  });

  test('PDF text reader: the current reader in words, and the choice is saved', async ({ page }) => {
    // desktop-core-portable 7.2 (design D6): Automatic, pdftotext or Pdfium.
    const panel = await openPrivacy(page);
    const reader = panel.getByTestId('pdf-reader');
    await expect(reader).toBeVisible();
    const select = reader.getByRole('combobox', { name: 'PDF text reader' });
    await expect(select).toBeVisible();
    await expect(reader.getByTestId('pdf-reader-status')).toHaveText(/Reading PDFs with (pdftotext|Pdfium)\.|PDF reading isn't available\. Upload a DOCX or TXT instead\./);
    // The tools table and the install check load after the reader and push it down: pick only once
    // the panel has settled, or the open listbox moves away from the click.
    const settled = async () => {
      await expect(page.getByTestId('tools-list')).toBeVisible();
      await expect(page.getByTestId('system-loading')).toHaveCount(0);
    };
    const save = async (scope, value) => {
      await settled();
      const [res] = await Promise.all([
        page.waitForResponse((r) => r.url().endsWith('/api/tools/pdf-text') && r.request().method() === 'PUT'),
        slPick(scope, 'pdf-reader-select', value),
      ]);
      expect(res.status()).toBe(200);
      expect((await res.json()).setting).toBe(value);
      await expect(scope.getByTestId('pdf-reader-status')).not.toHaveText(/Saving/);
    };
    await save(reader, 'pdftotext');
    await page.reload();
    const again = (await openPrivacy(page)).getByTestId('pdf-reader');
    await expect(again.getByTestId('pdf-reader-select')).toHaveJSProperty('value', 'pdftotext');
    await save(again, 'auto');
    const probe = await a11yProbe(page, 'pdf-reader');
    expect(probe.nameless).toEqual([]);
    expect(probe.small).toEqual([]);
  });

  test('delete everything: typed confirmation, Escape cancels, backup notice, then back to onboarding', async ({ page, request }) => {
    const panel = await openPrivacy(page);
    const open = panel.getByTestId('delete-open');
    await open.click();
    const named = page.getByRole('dialog', { name: 'Delete everything?' });
    await expect(named).toBeVisible();
    // The dialog's content is slotted into Shoelace's panel: query it from the host.
    const dialog = page.getByTestId('delete-dialog');
    await expect(dialog.getByText('A backup is made first.')).toBeVisible();
    const phrase = dialog.getByTestId('delete-phrase');
    await expect(phrase).toBeFocused();
    const confirm = dialog.getByTestId('delete-confirm');
    await expect(confirm).toBeDisabled();
    await phrase.fill('delete');
    await expect(confirm).toBeDisabled();
    // Escape cancels and focus returns to the button that opened it; nothing was deleted.
    await page.keyboard.press('Escape');
    await expect(named).toBeHidden();
    await expect(open).toBeFocused();
    expect((await (await request.get('/api/account')).json()).account).not.toBeNull();

    await open.click();
    await expect(named).toBeVisible();
    await expect(phrase).toHaveValue('');
    // Focus stays in the dialog.
    for (let i = 0; i < 6; i++) await page.keyboard.press('Tab');
    expect(await page.evaluate(() => {
      let a = document.activeElement;
      while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
      // Up through slots and shadow roots: is the focused control inside the open sl-dialog?
      for (let n = a; n; n = n.parentNode ?? n.host ?? null) if (n.localName === 'sl-dialog') return true;
      return false;
    })).toBe(true);
    await phrase.fill('delete everything');
    await expect(confirm).toBeEnabled();
    await page.screenshot({ path: 'test-results/v2-privacy-delete-dialog.png' });
    await confirm.click();
    const done = page.getByTestId('delete-done');
    await expect(done).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Everything deleted' })).toBeVisible();
    await expect(page.getByTestId('delete-continue')).toBeFocused();
    await expect(done).toContainText('backups');
    await expect(page.locator('#sr-status')).toContainText('deleted');
    await page.screenshot({ path: 'test-results/v2-privacy-deleted.png' });
    await page.getByTestId('delete-continue').click();
    await expect(page.getByTestId('onboarding')).toBeVisible();
    const log = await (await request.get('/api/audit-log')).json();
    expect(log.entries.map((e) => e.kind)).toEqual(['delete']);
    // Leave the workspace usable for any spec after this one.
    await ensureAccount(request);
  });
});
