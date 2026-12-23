import { test, expect } from '@playwright/test';
import { finishSetup, getStarted } from './first-run.helpers.js';
import { stopServer, waitForServer } from './servers.helpers.js';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// wizard-w2 (round-15 audit d10), real mode only: a fresh `resume serve` on a blank fictional
// profile (tests/fixtures/sources/blank-profile.toml), the fictional Jordan Sample and the demo
// resume fixture.
// - d10-2: the name and email typed in step 1 reach profile.toml after Save, in one write; Undo
//   restores the file byte for byte.
// - d10-3: review rows: the checkbox sits on the value's first line, notes are indented under the
//   value, and long emails and URLs wrap between words (overflow-wrap: break-word).
// - d10-8: done steps show a check; only the current step is bold.

const ROOT = new URL('..', import.meta.url).pathname;
const PORT = Number(process.env.HUD_W2_PORT || Number(process.env.HUD_PORT || 7979) + 3);
const BASE = `http://127.0.0.1:${PORT}`;
const PDF = join(ROOT, 'tests/fixtures/sources/demo-resume.pdf');

let server = null;
let ws = null;

test.beforeAll(async () => {
  ws = mkdtempSync(join(tmpdir(), 'bm-wizard-w2-'));
  copyFileSync(join(ROOT, 'tests/fixtures/sources/blank-profile.toml'), join(ws, 'profile.toml'));
  copyFileSync(join(ROOT, 'tests/fixtures/lexicon.txt'), join(ws, 'lexicon.txt'));
  server = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(PORT), '--workspace', ws], {
    env: { ...process.env, RESUME_SCHEDULER: 'off', RESUME_FAKE_MAIL: '1', RESUME_FAKE_ASSISTANT: '1', RESUME_NO_BROWSER_FETCH: '1', RESUME_CLAUDE_BIN: join(ROOT, 'e2e/fake-claude.sh') },
    stdio: 'ignore',
  });
  await waitForServer(server, BASE, 'wizard-w2');
});

test.afterAll(async () => {
  await stopServer(server);
  if (ws) rmSync(ws, { recursive: true, force: true });
});

const profile = () => readFileSync(join(ws, 'profile.toml'), 'utf8');
const basic = (raw, key) => raw.match(new RegExp(`^${key} = "([^"]*)"`, 'm'))?.[1];

test('step 1 name and email reach profile.toml in the one Save; review rows line up; done steps show a check; Undo restores', async ({ page }) => {
  const before = profile();
  expect(basic(before, 'name')).toBe('Your Name');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BASE}/`);
  await expect(page.getByTestId('onboarding')).toBeVisible();
  await getStarted(page);
  await page.getByTestId('onboard-name').fill('Jordan Sample');
  await page.getByTestId('onboard-email').fill('jordan.sample@example.com');
  await page.getByTestId('onboard-save').click();
  await expect(page.getByTestId('onboard-step-title')).toHaveText('Your resume (optional)');
  // Step 1 saved the account only: the profile is not written before the final Save.
  expect(profile()).toBe(before);
  await page.getByTestId('resume-file').setInputFiles(PDF);
  await expect(page.getByTestId('resume-chip')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('onboard-next').click();
  await expect(page.getByTestId('onboard-step-title')).toHaveText('Review');

  // d10-2: From you shows the typed name and email with what they replace; the resume's are disabled.
  const typed = page.getByTestId('review-typed');
  await expect(typed).toContainText('Jordan Sample');
  // polish G8 (w2-3): the blank profile's stand-ins are not named as replaced.
  await expect(typed).not.toContainText('Replaces: Your Name');
  await expect(typed).not.toContainText('Replaces: you@example.com');
  for (const id of ['p1', 'p2']) {
    await expect(page.getByTestId(`import-check-${id}`)).toBeDisabled();
    await expect(page.getByTestId(`import-check-${id}`)).not.toBeChecked();
    await expect(page.locator(`[data-testid="import-item"][data-id="${id}"]`)).toContainText('You typed this in step 1');
  }

  // d10-3: the checkbox is centred on the value's first line; notes start under the value; emails wrap whole.
  const geo = await page.evaluate(() => {
    const item = document.querySelector('[data-testid="import-item"][data-id="p2"]');
    const box = item.querySelector('input[type="checkbox"]').getBoundingClientRect();
    const value = item.querySelector('.ir-value');
    const range = document.createRange();
    range.selectNodeContents(value);
    const line = range.getClientRects()[0];
    const note = item.querySelector('.ir-note').getBoundingClientRect();
    const dd = document.querySelector('.wiz-typed dd');
    return {
      boxMid: box.top + box.height / 2,
      lineMid: line.top + line.height / 2,
      valueLeft: value.getBoundingClientRect().left,
      noteLeft: note.left,
      wrap: getComputedStyle(value).overflowWrap,
      ddWrap: getComputedStyle(dd).overflowWrap,
      noteWrap: getComputedStyle(item.querySelector('.ir-note')).overflowWrap,
    };
  });
  expect(Math.abs(geo.boxMid - geo.lineMid)).toBeLessThanOrEqual(2);
  expect(Math.abs(geo.noteLeft - geo.valueLeft)).toBeLessThanOrEqual(1);
  expect([geo.wrap, geo.ddWrap, geo.noteWrap]).toEqual(['break-word', 'break-word', 'break-word']);

  // d10-8: done steps carry a check and normal weight; only the current step is bold. The review is
  // part of step 2 of six (desktop-first-run D1): About you done, Your resume current.
  const steps = page.getByTestId('onboard-steps').locator('li');
  await expect(steps.nth(0).locator('sl-icon[name="check2"]')).toHaveCount(1);
  await expect(steps.nth(0)).not.toHaveAttribute('aria-current', 'step');
  const weights = await steps.evaluateAll((lis) => lis.map((li) => Number(getComputedStyle(li).fontWeight)));
  expect(weights[1]).toBeGreaterThan(weights[0]);
  expect(weights[0]).toBe(weights[2]);
  await expect(steps.nth(1)).toHaveAttribute('aria-current', 'step');

  // Save: one write holds the name, first_name and email. Setup goes on to the AI step, and the
  // saved note with Undo is inside the dialog (a toast behind the modal could not be reached).
  await page.getByTestId('onboard-finish').click();
  const note = page.getByTestId('onboard-saved');
  await expect(note).toContainText(/Saved to your profile: \d+ entr/);
  await expect(page.getByTestId('onboard-step-title')).toHaveText('Choose your AI (optional)');
  const after = profile();
  expect(basic(after, 'name')).toBe('Jordan Sample');
  expect(basic(after, 'first_name')).toBe('Jordan');
  expect(basic(after, 'email')).toBe('jordan.sample@example.com');

  // Undo restores everything, byte for byte, from the keyboard.
  const undo = page.getByTestId('onboard-undo');
  await expect(undo).toBeVisible();
  await undo.focus();
  await page.keyboard.press('Enter');
  await expect(note).toContainText('Undone: your profile is as it was before setup.');
  expect(profile()).toBe(before);
  await finishSetup(page);
  // The tour never opens by itself (desktop-first-run D8).
  await expect(page.getByTestId('tour')).toBeHidden();
});
