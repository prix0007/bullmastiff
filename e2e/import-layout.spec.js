import { test, expect } from '@playwright/test';
import { finishSetup, getStarted } from './first-run.helpers.js';
import { stopServer, waitForServer } from './servers.helpers.js';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// fix-b, real mode only: a fresh `resume serve` on the blank fictional profile, and the fictional
// resume in the layout a real 2-page PDF came out of pdftotext in (a headline under the name, a
// wrapped Summary, roles as Title / Dates / Company / Location). The wizard's review shows the
// headline and summary, the four roles with their bullets, and "Check: is this the title or the
// company?" on the one role it could not tell apart; Swap title and company is what gets saved.

const ROOT = new URL('..', import.meta.url).pathname;
const PORT = Number(process.env.HUD_LAYOUT_PORT || Number(process.env.HUD_PORT || 7979) + 6);
const BASE = `http://127.0.0.1:${PORT}`;
const RESUME = join(ROOT, 'tests/fixtures/sources/pdf-layout-resume.txt');
const SHOTS = process.env.SHOTS_DIR || null;

let server = null;
let ws = null;

test.beforeAll(async () => {
  ws = mkdtempSync(join(tmpdir(), 'bm-import-layout-'));
  copyFileSync(join(ROOT, 'tests/fixtures/sources/blank-profile.toml'), join(ws, 'profile.toml'));
  copyFileSync(join(ROOT, 'tests/fixtures/lexicon.txt'), join(ws, 'lexicon.txt'));
  server = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(PORT), '--workspace', ws], {
    env: { ...process.env, RESUME_SCHEDULER: 'off', RESUME_FAKE_MAIL: '1', RESUME_FAKE_ASSISTANT: '1', RESUME_NO_BROWSER_FETCH: '1', RESUME_CLAUDE_BIN: join(ROOT, 'e2e/fake-claude.sh') },
    stdio: 'ignore',
  });
  await waitForServer(server, BASE, 'import-layout');
});

test.afterAll(async () => {
  await stopServer(server);
  if (ws) rmSync(ws, { recursive: true, force: true });
});

const profile = () => readFileSync(join(ws, 'profile.toml'), 'utf8');

async function shot(page, name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
}

test('the review shows the headline, summary and four roles; the unclear role is flagged, swapped, and saved swapped', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BASE}/`);
  await expect(page.getByTestId('onboarding')).toBeVisible();
  await getStarted(page);
  await page.getByTestId('onboard-name').fill('Riley Fernsby');
  await page.getByTestId('onboard-email').fill('riley.fernsby@example.com');
  await page.getByTestId('onboard-save').click();
  await expect(page.getByTestId('onboard-step-title')).toHaveText('Your resume (optional)');
  await page.getByTestId('resume-file').setInputFiles(RESUME);
  await expect(page.getByTestId('resume-chip')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('onboard-next').click();
  await expect(page.getByTestId('onboard-step-title')).toHaveText('Review');

  // The headline and the summary, each ticked (they replace the blank profile's stand-ins).
  const headline = page.getByTestId('import-section-headline');
  await expect(headline).toContainText('Frontend Engineer (React, TypeScript)');
  await expect(headline.locator('input[type="checkbox"]')).toBeChecked();
  const summary = page.getByTestId('import-section-summary');
  await expect(summary).toContainText('Frontend Engineer with 6 years of experience');
  await expect(summary.locator('input[type="checkbox"]')).toBeChecked();
  // Four roles, no "Couldn't tell" note; one flagged role says what to check.
  const roles = page.getByTestId('import-section-roles');
  await expect(roles.locator('legend')).toContainText('Roles (4 found)');
  await expect(page.getByTestId('import-notes')).toContainText("Check the title and company of 1 role: we weren't sure which is which.");
  await expect(page.getByTestId('import-notes')).not.toContainText("Couldn't tell");
  const note = roles.locator('[data-testid^="import-check-note-"]');
  await expect(note).toHaveCount(1);
  await expect(note).toContainText('Check: is this the title or the company?');
  await expect(note).toContainText('Title: Open Source Program');
  const id = (await note.getAttribute('data-testid')).replace('import-check-note-', '');
  await shot(page, 'review-flagged');

  // New roles start ticked with their bullets (a user decision, 2026-12-09).
  for (const box of await roles.locator('input[type="checkbox"]').all()) await expect(box).toBeChecked();
  // Swap, then save: the role and its bullet stay ticked.
  const swap = page.getByTestId(`import-swap-${id}`);
  await expect(swap).toHaveAttribute('aria-pressed', 'false');
  await swap.click();
  await expect(swap).toHaveAttribute('aria-pressed', 'true');
  await expect(note).toContainText('Title: Kestrel Commons');
  await expect(page.locator(`[data-testid="import-item"][data-id="${id}"] .ir-value`).first()).toContainText('Kestrel Commons · Open Source Program');
  await expect(swap).toBeFocused();
  const bullet = page.locator(`[data-testid="import-item"][data-id="${id}"] ul.ir-bullets input[type="checkbox"]`).first();
  await expect(bullet).toBeChecked();
  await expect(page.getByTestId(`import-check-${id}`)).toBeChecked();
  await shot(page, 'review-swapped');
  await page.getByTestId('onboard-finish').click();
  await expect(page.getByTestId('onboard-saved')).toContainText(/Saved to your profile: \d+ entr/);

  const raw = profile();
  expect(raw).toContain('headlines = ["Frontend Engineer (React, TypeScript)"]');
  expect(raw).not.toContain('A short summary about you.');
  expect(raw).toContain('Frontend Engineer with 6 years of experience building fast, accessible web apps for data-heavy products.');
  expect(raw).toMatch(/title = "Kestrel Commons"\s*\ncompany = "Open Source Program"/);
  expect(raw).toContain('location = "Remote"');
});
