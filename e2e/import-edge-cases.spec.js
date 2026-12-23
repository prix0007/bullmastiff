import { test, expect } from '@playwright/test';
import { finishSetup, getStarted } from './first-run.helpers.js';
import { stopServer, waitForServer } from './servers.helpers.js';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// left-1 part 2, real mode only: a fresh `resume serve` on the blank fictional profile and a
// fictional resume with soft hyphens, unknown headings, "Title, Company, City, ST", unusual bullet
// marks, a Projects section and a Certifications section. The wizard's review shows the projects
// (link, dates, stack, nested bullets) and the certifications; what is ticked is saved. Run at
// 1440 and at 390 wide, each on its own server and workspace.

const ROOT = new URL('..', import.meta.url).pathname;
const BASE_PORT = Number(process.env.HUD_EDGE_PORT || Number(process.env.HUD_PORT || 7979) + 7);
const RESUME = join(ROOT, 'tests/fixtures/sources/edge-cases-resume.txt');
const SHOTS = process.env.SHOTS_DIR || null;

for (const [i, width] of [1440, 390].entries()) {
  test.describe(`import edge cases at ${width}`, () => {
    const PORT = BASE_PORT + i;
    const BASE = `http://127.0.0.1:${PORT}`;
    let server = null;
    let ws = null;

    test.beforeAll(async () => {
      ws = mkdtempSync(join(tmpdir(), 'bm-import-edge-'));
      copyFileSync(join(ROOT, 'tests/fixtures/sources/blank-profile.toml'), join(ws, 'profile.toml'));
      copyFileSync(join(ROOT, 'tests/fixtures/lexicon.txt'), join(ws, 'lexicon.txt'));
      server = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(PORT), '--workspace', ws], {
        env: { ...process.env, RESUME_SCHEDULER: 'off', RESUME_FAKE_MAIL: '1', RESUME_FAKE_ASSISTANT: '1', RESUME_NO_BROWSER_FETCH: '1', RESUME_CLAUDE_BIN: join(ROOT, 'e2e/fake-claude.sh') },
        stdio: 'ignore',
      });
      await waitForServer(server, BASE, 'import-edge');
    });

    test.afterAll(async () => {
      await stopServer(server);
      if (ws) rmSync(ws, { recursive: true, force: true });
    });

    test('the review shows projects with their link and bullets, and certifications; ticked ones are saved', async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${BASE}/`);
      await expect(page.getByTestId('onboarding')).toBeVisible();
      await getStarted(page);
      await page.getByTestId('onboard-name').fill('Morgan Quill');
      await page.getByTestId('onboard-email').fill('morgan.quill@example.com');
      await page.getByTestId('onboard-save').click();
      await expect(page.getByTestId('onboard-step-title')).toHaveText('Your resume (optional)');
      await page.getByTestId('resume-file').setInputFiles(RESUME);
      await expect(page.getByTestId('resume-chip')).toBeVisible({ timeout: 30_000 });
      await page.getByTestId('onboard-next').click();
      await expect(page.getByTestId('onboard-step-title')).toHaveText('Review');

      // Soft hyphens are gone and the hyphenated line break is one word again.
      await expect(page.getByTestId('import-section-summary')).toContainText('with AI-assisted workflows, clear docs and a cached build pipeline.');
      // Unknown headings ended their sections and are named in the notes.
      const notImported = page.getByTestId('import-not-imported');
      await expect(notImported).toContainText('Not imported');
      await expect(notImported).toContainText('Core Competencies, Achievements, Languages, Volunteering');
      await expect(notImported).toContainText('add these yourself in Settings → Profile');
      // "Title, Company, City, ST" keeps the location; "Acme, Inc." is one company.
      const roles = page.getByTestId('import-section-roles');
      await expect(roles.locator('legend')).toContainText('Roles (2 found)');
      await expect(roles).toContainText('Software Developer · Acme, Inc. · Jun 2019 – Dec 2021');

      const projects = page.getByTestId('import-section-projects');
      await expect(projects.locator('legend')).toContainText('Projects (2 found)');
      const tide = projects.locator('[data-testid="import-item"]').filter({ hasText: 'Tide Tracker · 2023' }).first();
      await expect(tide.locator('[data-testid^="import-project-link-"]')).toContainText('Link: github.com/morgan-quill-demo/tide-tracker');
      const nested = tide.locator('ul.ir-bullets');
      await expect(nested).toHaveAttribute('aria-label', 'Bullets for Tide Tracker');
      await expect(nested.locator('input[type="checkbox"]')).toHaveCount(2);
      const certs = page.getByTestId('import-section-certifications');
      await expect(certs.locator('legend')).toContainText('Certifications (2 found)');
      await expect(certs.locator('input[type="checkbox"]').first()).toBeChecked();

      // Nothing in the review is wider than the page.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);

      // Newly found projects and roles start ticked with their bullets (user decisions, 2026-12-08 and 2026-12-09).
      for (const box of await roles.locator('input[type="checkbox"]').all()) await expect(box).toBeChecked();
      const projectBox = tide.locator('input[type="checkbox"]').first();
      await expect(projectBox).toBeChecked();
      for (const box of await nested.locator('input[type="checkbox"]').all()) await expect(box).toBeChecked();
      // Unticking the project unticks its bullets; ticking a bullet ticks it again.
      await projectBox.uncheck();
      await expect(nested.locator('input[type="checkbox"]').first()).not.toBeChecked();
      await nested.locator('input[type="checkbox"]').first().check();
      await expect(projectBox).toBeChecked();
      await projects.scrollIntoViewIfNeeded();
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: join(SHOTS, `import-edge-${width}.png`), fullPage: true });
      }
      await page.getByTestId('onboard-finish').click();
      await expect(page.getByTestId('onboard-saved')).toContainText(/Saved to your profile: \d+ entr/);

      const raw = readFileSync(join(ws, 'profile.toml'), 'utf8');
      expect(raw).toMatch(/\[\[projects\]\]\s*\nname = "Tide Tracker"/);
      expect(raw).toContain('link = "https://github.com/morgan-quill-demo/tide-tracker"');
      expect(raw).toContain('A sample tide chart app built with Svelte and SQLite');
      expect(raw).toContain('certifications = "Certified Kubernetes Administrator (2023) | AWS Certified Developer – Associate (2022)"');
    });
  });
}
