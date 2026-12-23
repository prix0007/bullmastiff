import { test, expect } from '@playwright/test';
import { stopServer, waitForServer } from './servers.helpers.js';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STUB, installSourcesStub } from './stubs/onboarding-sources.stub.js';
import { ensureReady, progressOf } from './tutorials.helpers.js';
import { finishSetup, getStarted } from './first-run.helpers.js';

// add-onboarding-sources (D25): the first-run wizard, Settings → Profile → Your links and resume,
// and the two sandboxed tutorials, end to end in Brave.
//
// Two modes:
// - ONBOARDING_STUB=1 (Track B, before the merge): page.route answers /api/account,
//   /api/profile/sources and /api/profile/imports** from the contract examples
//   (e2e/stubs/onboarding-sources); everything else reaches the main HUD server.
// - The default, real mode (Track C): the first-run tests start their own `resume serve` on
//   HUD_ONBOARD_PORT (default HUD_PORT + 2) with a fresh workspace seeded from tests/fixtures, and
//   upload tests/fixtures/sources/demo-resume.{pdf,docx}. The Settings tests use the main server.
//
// SHOTS=1 also saves the layout screenshots to docs/ux-audits/shots/onboarding-sources.

const ROOT = new URL('..', import.meta.url).pathname;
const MAIN_PORT = Number(process.env.HUD_PORT || 7979);
const ONBOARD_PORT = Number(process.env.HUD_ONBOARD_PORT || MAIN_PORT + 2);
const SHOTS = process.env.SHOTS === '1' ? join(ROOT, 'docs/ux-audits/shots/onboarding-sources') : null;
const TMP = mkdtempSync(join(tmpdir(), 'bm-onboarding-e2e-'));
const FIXTURE = (ext) => join(ROOT, `tests/fixtures/sources/demo-resume.${ext}`);

/** The demo resume to upload: the fixture in real mode, a stand-in file in stub mode (never parsed). */
function resumeFile(ext) {
  if (!STUB) return FIXTURE(ext);
  const p = join(TMP, `demo-resume.${ext}`);
  if (!existsSync(p)) writeFileSync(p, ext === 'pdf' ? '%PDF-1.4\n% stub\n' : 'PK\u0003\u0004 stub');
  return p;
}

let onboardServer = null;
let onboardBase = null;
/** Real mode: the workspace (= data dir) of the current first-run server. */
let onboardWs = null;

/**
 * Stop the current first-run server and wait until it has exited, so its port is free before the
 * next one binds it (polish merge F: `kill()` only sends SIGTERM; spawning at once on the same port
 * let the new server fail to bind while the old one was still shutting down).
 */
async function stopOnboardServer() {
  const child = onboardServer;
  onboardServer = null;
  onboardBase = null;
  await stopServer(child);
}

/** Real mode: a fresh first-run server (no account) per test file; stub mode: the main server. */
async function firstRunBase(baseURL) {
  if (STUB) return baseURL;
  if (onboardBase) return onboardBase;
  const ws = mkdtempSync(join(tmpdir(), 'bm-onboarding-ws-'));
  onboardWs = ws;
  for (const f of ['profile.toml', 'lexicon.txt']) copyFileSync(join(ROOT, 'tests/fixtures', f), join(ws, f));
  onboardServer = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(ONBOARD_PORT), '--workspace', ws], {
    env: { ...process.env, RESUME_SCHEDULER: 'off', RESUME_FAKE_MAIL: '1', RESUME_FAKE_ASSISTANT: '1', RESUME_NO_BROWSER_FETCH: '1', RESUME_CLAUDE_BIN: join(ROOT, 'e2e/fake-claude.sh') },
    stdio: 'ignore',
  });
  onboardBase = `http://127.0.0.1:${ONBOARD_PORT}`;
  await waitForServer(onboardServer, onboardBase, 'first-run');
  return onboardBase;
}

/** Real mode: start every first-run test from no account (Delete everything is too heavy; a new workspace per test is cheap). */
async function freshFirstRun(baseURL) {
  if (STUB) return baseURL;
  await stopOnboardServer();
  return firstRunBase(baseURL);
}

test.afterAll(async () => {
  await stopOnboardServer();
  rmSync(TMP, { recursive: true, force: true });
});

/** Every request the page makes, to check they all go to the HUD's own origin (D17). */
function requestLog(page) {
  const urls = [];
  page.on('request', (r) => {
    const u = r.url();
    if (!/^(data|blob|about|chrome|chrome-extension):/.test(u)) urls.push(u);
  });
  return {
    /** The position now: `paths(re, mark())` lists only what came after. */
    mark: () => urls.length,
    foreign: (origin) => urls.filter((u) => new URL(u).origin !== origin),
    paths: (re, from = 0) => urls.slice(from).map((u) => new URL(u)).filter((u) => re.test(u.pathname)).map((u) => u.pathname),
  };
}

async function shot(page, name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: false });
}

/** Open the HUD with no account (the wizard shows on step 1). Returns the stub state in stub mode. */
async function openWizard(page, baseURL, { width = 1440, stub = {} } = {}) {
  const heights = { 390: 844, 1024: 768, 1440: 900 };
  await page.setViewportSize({ width, height: heights[width] ?? 900 });
  const base = await firstRunBase(baseURL);
  const state = STUB ? await installSourcesStub(page, stub) : null;
  await page.goto(`${base}/`);
  await expect(page.getByTestId('onboarding')).toBeVisible();
  // desktop-first-run: Welcome first.
  await getStarted(page);
  return { base, state };
}

async function aboutYou(page, { location = '', name = 'Jordan Sample', email = 'jordan.sample@example.com' } = {}) {
  await page.getByTestId('onboard-name').fill(name);
  await page.getByTestId('onboard-email').fill(email);
  if (location) await page.getByTestId('onboard-location').fill(location);
  await page.getByTestId('onboard-save').click();
  await expect(page.getByTestId('onboard-step-title')).toHaveText('Your resume (optional)');
  // desktop-first-run: the links are folded away on Your resume.
  // (Opened without a click, so focus stays on the step's heading.)
  await page.getByTestId('onboard-links').evaluate((d) => (d.open = true));
}

async function upload(page, ext) {
  await page.getByTestId('resume-file').setInputFiles(resumeFile(ext));
  // The wizard shows the file chip; the Settings dialog goes straight to the review.
  await expect(page.getByTestId('resume-chip').or(page.getByTestId('import-apply'))).toBeVisible({ timeout: 30_000 });
}

test.describe.serial('first-run wizard (onboarding-wizard, resume-import)', () => {
  test.beforeAll(async ({ request }) => {
    // Stub mode: the real server needs an account, or its own writes (the tour) would be refused.
    if (STUB) await ensureReady(request, { resetProgress: false });
  });

  test('end to end with the PDF: About you, links and the resume, review defaults, bullet ticks its role, Save → toast → Welcome tour', async ({ page, baseURL }) => {
    const base = await freshFirstRun(baseURL);
    const log = requestLog(page);
    const { state } = await openWizard(page, base);
    // Step 1: the indicator, the name focused, the rest of the app inert.
    const steps = page.getByTestId('onboard-steps');
    await expect(steps.locator('li').first()).toHaveAttribute('aria-current', 'step');
    await expect(steps).toContainText('About you');
    await expect(steps).toContainText('Your resume (optional)');
    await expect(steps).toContainText('Choose your AI (optional)');
    await expect(page.getByTestId('onboard-step-title')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('onboarding')).toBeVisible();
    await aboutYou(page, { location: 'Springfield, Illinois' });
    await expect(page.getByTestId('onboard-step-title')).toBeFocused();
    await expect(page.locator('#sr-status')).toHaveText('Step 2 of 6: Your resume');
    // Step 2: a link and the resume.
    await page.getByTestId('src-portfolio').fill('jordan.example.com');
    await page.getByTestId('src-portfolio').blur();
    await expect(page.getByTestId('src-portfolio')).toHaveValue('https://jordan.example.com');
    await upload(page, 'pdf');
    await expect(page.locator('#sr-status')).toHaveText(/Found \d+ entr(y|ies) to review/);
    await page.getByTestId('onboard-next').click();
    // Step 3: From you, the proposals with their excerpts; new roles and their bullets start ticked.
    await expect(page.getByTestId('onboard-step-title')).toHaveText('Review');
    await expect(page.getByTestId('review-typed')).toContainText('Springfield, Illinois');
    await expect(page.getByTestId('review-typed')).toContainText('https://jordan.example.com');
    await expect(page.getByTestId('import-section-roles').locator('legend')).toContainText('Roles (2 found)');
    for (const id of ['p9', 'p10', 'p12', 'p13']) await expect(page.getByTestId(`import-check-${id}`)).toBeChecked();
    for (const id of ['p15', 'p16', 'p17']) await expect(page.getByTestId(`import-check-${id}`)).toBeChecked();
    // The excerpt marks the value it came from. (The phone: the fixture profile shares the demo
    // resume's fictional name and email, so in real mode those two are not new to the profile.)
    await expect(page.getByTestId('import-excerpt-p3').locator('mark')).toHaveText('+1 555 010 0199');
    // Typed values win (location in step 1, portfolio in step 2).
    await expect(page.getByTestId('import-check-p4')).toBeDisabled();
    await expect(page.getByTestId('import-check-p7')).toBeDisabled();
    // Unticking a role unticks its bullets; a bullet ticks its role again; unticking the role unticks it again.
    await page.getByTestId('import-check-p12').uncheck();
    await expect(page.getByTestId('import-check-p13')).not.toBeChecked();
    await expect(page.getByTestId('import-check-p14')).not.toBeChecked();
    await page.getByTestId('import-check-p13').check();
    await expect(page.getByTestId('import-check-p12')).toBeChecked();
    await expect(page.locator('#sr-status')).toHaveText('Also ticked the role Junior Analyst.');
    await page.getByTestId('import-check-p12').uncheck();
    await expect(page.getByTestId('import-check-p13')).not.toBeChecked();
    await page.getByTestId('import-check-p13').check();
    // Save: busy, then the toast; setup goes on (desktop-first-run), and the tour opens only from Ready.
    await page.getByTestId('onboard-finish').click();
    await expect(page.getByTestId('onboard-saved')).toContainText(/Saved to your profile: \d+ entr/);
    await finishSetup(page, 'tour');
    await expect(page.getByTestId('tour-card')).toContainText('Welcome');
    if (state) {
      expect(state.applies).toHaveLength(1);
      const body = state.applies[0];
      expect(body.accepted).toEqual(expect.arrayContaining(['p9', 'p10', 'p12', 'p13', 'p15', 'p16', 'p17']));
      expect(body.accepted).not.toContain('p14');
      expect(body.accepted).not.toContain('p4');
      expect(body.accepted).not.toContain('p7');
      expect(body.sources.basics).toEqual({ name: 'Jordan Sample', email: 'jordan.sample@example.com', location: 'Springfield, Illinois' });
      expect(body.accepted).not.toContain('p1');
      expect(body.accepted).not.toContain('p2');
      expect(body.sources.links.portfolio).toBe('https://jordan.example.com');
      expect(Object.keys(body).sort()).toEqual(['accepted', 'profile_rev', 'sources']);
    }
    // Reloaded: the wizard does not come back.
    await page.reload();
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await expect(page.getByTestId('onboarding')).toBeHidden();
    expect(log.foreign(new URL(base).origin)).toEqual([]);
  });

  test('a DOCX uploads the same way', async ({ page, baseURL }) => {
    const base = await freshFirstRun(baseURL);
    await openWizard(page, base);
    await aboutYou(page);
    await upload(page, 'docx');
    await page.getByTestId('onboard-next').click();
    await expect(page.getByTestId('import-section-skills')).toBeVisible();
  });

  test('link validation: aria-invalid, the message and focus; http is never upgraded', async ({ page, baseURL }) => {
    const base = await freshFirstRun(baseURL);
    await openWizard(page, base);
    await aboutYou(page);
    await page.getByTestId('src-linkedin').fill('https://www.linkedin.com/company/example');
    await page.getByTestId('onboard-next').click();
    await expect(page.getByTestId('onboard-step-title')).toHaveText('Your resume (optional)');
    await expect(page.getByTestId('src-linkedin')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByTestId('src-linkedin')).toBeFocused();
    await expect(page.getByText('Use your LinkedIn profile link, like https://www.linkedin.com/in/your-name.')).toBeVisible();
    await page.getByTestId('src-x').fill('http://x.com/demo_jsample');
    await page.getByTestId('src-x').blur();
    await expect(page.getByTestId('src-x')).toHaveValue('http://x.com/demo_jsample');
    await expect(page.getByText('Use a secure link that starts with https://.')).toBeVisible();
  });

  test('Skip with nothing goes straight on; with input it asks, Keep them keeps, Discard deletes the upload', async ({ page, baseURL }) => {
    const base = await freshFirstRun(baseURL);
    const { state } = await openWizard(page, base);
    // A name and email unlike the seeded fixture profile's (which is the fictional Jordan Sample too).
    await aboutYou(page, { name: 'Avery Demo', email: 'avery.demo@example.com' });
    await page.getByTestId('onboard-skip').click();
    await expect(page.getByTestId('review-none')).toContainText('No resume added.');
    await page.getByTestId('onboard-back').click();
    await page.getByTestId('src-portfolio').fill('https://jordan.example.com');
    await upload(page, 'pdf');
    await page.getByTestId('onboard-skip').click();
    await expect(page.getByTestId('onboard-skip-ask')).toContainText('Discard the 1 link and the resume you added?');
    await expect(page.getByTestId('onboard-skip-keep')).toBeFocused();
    await page.getByTestId('onboard-skip-keep').click();
    await expect(page.getByTestId('src-portfolio')).toHaveValue('https://jordan.example.com');
    await page.getByTestId('onboard-skip').click();
    await page.getByTestId('onboard-skip-confirm').click();
    await expect(page.getByTestId('onboard-step-title')).toHaveText('Review');
    await expect(page.getByTestId('review-none')).toBeVisible();
    if (state) expect(state.deletes).toHaveLength(1);
    // The name and email typed in step 1 differ from the profile's, so they are still to save (wizard-w2, d10-2).
    await expect(page.getByTestId('onboard-finish')).toHaveText(/Save and continue/);
    await expect(page.getByTestId('review-typed')).toContainText('Avery Demo');
  });

  test('client-side upload errors send nothing; an 11 MB file is refused; a scan shows the server message with Retry', async ({ page, baseURL }) => {
    const base = await freshFirstRun(baseURL);
    const log = requestLog(page);
    await openWizard(page, base);
    await aboutYou(page);
    const rtf = join(TMP, 'notes.rtf');
    writeFileSync(rtf, '{\\rtf1 notes}');
    await page.getByTestId('resume-file').setInputFiles(rtf);
    await expect(page.getByTestId('resume-check')).toHaveText('Use a PDF, DOCX, TXT or MD file.');
    const big = join(TMP, 'big.pdf');
    writeFileSync(big, Buffer.alloc(11 * 1024 * 1024, 0x20));
    await page.getByTestId('resume-file').setInputFiles(big);
    await expect(page.getByTestId('resume-check')).toHaveText('This file is larger than 10 MB.');
    expect(log.paths(/^\/api\/profile\/imports$/)).toEqual([]);
    const scan = join(TMP, STUB ? 'scan.pdf' : 'scanned.pdf');
    if (STUB) writeFileSync(scan, '%PDF-1.4 scan');
    else copyFileSync(join(ROOT, 'tests/fixtures/sources/scanned.pdf'), scan);
    await page.getByTestId('resume-file').setInputFiles(scan);
    await expect(page.getByTestId('resume-error')).toBeVisible();
    await expect(page.getByTestId('resume-error')).toContainText("We couldn't find any text in this file.");
    await expect(page.getByTestId('resume-other')).toBeVisible();
  });

  test('Cancel during the upload returns to idle with focus on Choose', async ({ page, baseURL }) => {
    const base = await freshFirstRun(baseURL);
    await openWizard(page, base, { stub: { uploadDelayMs: 5000 } });
    await aboutYou(page);
    // Real mode: a large text file keeps the upload going long enough to cancel it.
    const slow = join(TMP, 'slow.txt');
    writeFileSync(slow, `${'Jordan Sample resume line.\n'.repeat(350_000)}`);
    // Real mode: on loopback even a large file finishes at once, so hold the request until Cancel.
    if (!STUB) await page.route('**/api/profile/imports', (route) => setTimeout(() => route.continue().catch(() => {}), 10_000));
    await page.getByTestId('resume-file').setInputFiles(STUB ? resumeFile('pdf') : slow);
    await expect(page.getByTestId('resume-cancel')).toBeVisible();
    await page.getByTestId('resume-cancel').click();
    await expect(page.getByTestId('resume-choose')).toBeFocused();
    await expect(page.locator('#sr-status')).toHaveText('Upload cancelled');
    await expect(page.getByTestId('resume-chip')).toHaveCount(0);
  });

  test('a reload on step 3 comes back with the same ticks', async ({ page, baseURL }) => {
    const base = await freshFirstRun(baseURL);
    await openWizard(page, base);
    await aboutYou(page);
    await upload(page, 'pdf');
    await page.getByTestId('onboard-next').click();
    await page.getByTestId('import-check-p10').uncheck();
    await page.getByTestId('import-check-p3').uncheck();
    await page.reload();
    await expect(page.getByTestId('onboard-step-title')).toHaveText('Review');
    await expect(page.getByTestId('import-check-p9')).toBeChecked();
    await expect(page.getByTestId('import-check-p10')).not.toBeChecked();
    await expect(page.getByTestId('import-check-p3')).not.toBeChecked();
  });

  // Track C (D26, C2): what Privacy & data says is what the server does, end to end.
  test('Delete everything removes the uploaded resumes, as Privacy & data says; Your links and resume lists none after', async ({ page, baseURL }) => {
    test.skip(STUB, 'real mode only: it checks the data folder');
    const base = await freshFirstRun(baseURL);
    const api = (path) => `${base}${path}`;
    expect((await page.request.put(api('/api/account'), { data: { name: 'Jordan Sample', email: 'jordan.sample@example.com', setup_done: true } })).ok()).toBeTruthy();
    expect((await page.request.post(api('/api/account/tour'), { data: { done: true } })).ok()).toBeTruthy();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/#settings-profile`);
    await expect(page.getByTestId('profile-sources')).toBeVisible();
    await page.getByTestId('sources-import').click();
    await upload(page, 'pdf');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('import-dialog')).toHaveCount(0);
    await expect(page.getByTestId('sources-files')).toContainText('demo-resume');
    const sources = join(onboardWs, 'sources');
    expect(readdirSync(sources).filter((f) => !f.startsWith('.'))).toHaveLength(1);
    // Privacy & data names the uploaded resumes before, and says they went after.
    await page.goto(`${base}/#settings-privacy`);
    const panel = page.getByTestId('stab-panel-privacy');
    await panel.getByTestId('delete-open').click();
    const dialog = page.getByTestId('delete-dialog');
    await expect(dialog).toContainText('the resumes you uploaded in Settings → Profile → Your links and resume');
    await dialog.getByTestId('delete-phrase').fill('delete everything');
    await dialog.getByTestId('delete-confirm').click();
    await expect(page.getByTestId('delete-done')).toContainText('Your uploaded resumes were removed.');
    expect(existsSync(sources)).toBe(false);
    // The backup Delete everything keeps holds no copy of them.
    const backups = join(onboardWs, 'backups');
    const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? [e.name, ...walk(join(d, e.name)).map((n) => `${e.name}/${n}`)] : [e.name]));
    expect(walk(backups).filter((n) => /(^|\/)sources(\/|$)|demo-resume/.test(n))).toEqual([]);
    await page.getByTestId('delete-continue').click();
    await expect(page.getByTestId('onboarding')).toBeVisible();
    // Set up again: Your links and resume lists no stored resume.
    expect((await page.request.put(api('/api/account'), { data: { name: 'Jordan Sample', email: 'jordan.sample@example.com', setup_done: true } })).ok()).toBeTruthy();
    expect((await page.request.post(api('/api/account/tour'), { data: { done: true } })).ok()).toBeTruthy();
    await page.goto(`${base}/#settings-profile`);
    await page.reload();
    await expect(page.getByTestId('profile-sources')).toBeVisible();
    await expect(page.getByTestId('sources-files')).not.toContainText('demo-resume');
    expect((await (await page.request.get(api('/api/profile/sources'))).json()).imports).toEqual([]);
  });

  for (const width of [1440, 1024, 390]) {
    test(`layout at ${width}: every step, no horizontal scroll, one full primary`, async ({ page, baseURL }) => {
      const base = await freshFirstRun(baseURL);
      await openWizard(page, base, { width });
      const check = async (name) => {
        const box = await page.getByTestId('onboarding').boundingBox();
        const vp = page.viewportSize();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vp.width);
        const primary = await page.locator('.wiz-foot .btn.primary').boundingBox();
        expect(primary).not.toBeNull();
        expect(primary.y + primary.height).toBeLessThanOrEqual(vp.height + 1);
        if (width >= 1024) {
          // desktop-first-run D1: first run fills the window; its content stays at 720 px, centred.
          const form = await page.locator('[data-testid="onboarding"] form').boundingBox();
          expect(Math.round(box.width)).toBe(vp.width);
          expect(form.width).toBeLessThanOrEqual(721);
          expect(Math.abs(form.x + form.width / 2 - vp.width / 2)).toBeLessThan(4);
        } else {
          expect(Math.round(box.width)).toBe(vp.width);
          expect(primary.height).toBeGreaterThanOrEqual(44);
          expect(primary.width).toBeGreaterThan(vp.width - 64);
          await expect(page.locator('.wiz-count')).toHaveText(/Step \d of 6/);
        }
        await shot(page, `${width}-${name}`);
      };
      await check('step1-about');
      await aboutYou(page);
      if (width === 390) {
        await page.getByTestId('src-other-add').click();
        const label = await page.getByTestId('src-other-label-0').boundingBox();
        const url = await page.getByTestId('src-other-url-0').boundingBox();
        expect(url.y).toBeGreaterThan(label.y + label.height - 1);
        await page.getByTestId('src-other-remove-0').click();
      }
      await check('step2-sources');
      await upload(page, 'pdf');
      await check('step2-uploaded');
      await page.getByTestId('onboard-next').click();
      await expect(page.getByTestId('import-section-skills')).toBeVisible();
      await check('step3-review');
      const ex = await page.getByTestId('import-excerpt-p15').boundingBox();
      const cb = await page.getByTestId('import-check-p15').boundingBox();
      if (width >= 1024) expect(ex.x).toBeGreaterThan(cb.x + 40);
      else expect(ex.y).toBeGreaterThan(cb.y);
    });
  }
});

test.describe.serial('Settings → Profile → Your links and resume (profile-sources)', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request, { resetProgress: false });
  });

  async function openSettings(page, width = 1440) {
    await page.setViewportSize({ width, height: { 390: 844, 1024: 768 }[width] ?? 900 });
    const state = STUB ? await installSourcesStub(page, { account: { name: 'Test User', email: 'test.user@example.com', tour_done: true } }) : null;
    await page.goto('/#settings-profile');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await expect(page.getByTestId('profile-sources')).toBeVisible();
    return state;
  }

  test('save links, import from the demo resume, Add to profile with Undo; every request stays on the HUD', async ({ page, baseURL }) => {
    const log = requestLog(page);
    const state = await openSettings(page);
    await shot(page, '1440-settings-section');
    await page.getByTestId('src-github').fill('https://github.com/demo-jordan-sample');
    await page.getByTestId('sources-save').click();
    await expect(page.getByLabel('Messages').getByText('Links saved')).toBeVisible();
    if (state) expect(state.puts.at(-1).links.github).toBe('https://github.com/demo-jordan-sample');
    await page.reload();
    await expect(page.getByTestId('src-github')).toHaveValue('https://github.com/demo-jordan-sample');
    // Import.
    await page.getByTestId('sources-import').click();
    await expect(page.getByTestId('import-dialog')).toBeVisible();
    await shot(page, '1440-import-dialog');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('import-dialog')).toHaveCount(0);
    await expect(page.getByTestId('sources-import')).toBeFocused();
    await page.getByTestId('sources-import').click();
    await upload(page, 'pdf');
    await expect(page.getByTestId('import-check-p16')).toBeVisible();
    await shot(page, '1440-import-review');
    // Keep only the skills merge (p16). In real mode the main server's profile already holds what
    // earlier tests saved (the GitHub link above is then `same`, collapsed with no box), so untick
    // whatever is ticked rather than a fixed list.
    const ticked = await page.locator('[data-testid^="import-check-p"]:checked').evaluateAll((els) => els.map((e) => e.dataset.testid));
    for (const id of ticked) if (id !== 'import-check-p16') await page.getByTestId(id).uncheck();
    await expect(page.locator('[data-testid^="import-check-p"]:checked')).toHaveCount(1);
    await page.getByTestId('import-apply').click();
    await expect(page.getByLabel('Messages').getByText('Added 1 entry to your profile')).toBeVisible();
    await expect(page.getByTestId('import-dialog')).toHaveCount(0);
    await expect(page.getByTestId('sources-import')).toBeFocused();
    if (state) expect(state.applies.at(-1)).toEqual({ accepted: ['p16'], profile_rev: expect.any(String) });
    await expect(page.getByTestId('sources-files')).toContainText('demo-resume');
    expect(log.foreign(new URL(baseURL).origin)).toEqual([]);
  });

  // Track C (C1): one set of link codes. The client shows the server's message before sending, and
  // the server answers the same code and message for the same row.
  test('a label with brackets: bad_label, the same on the client and the server', async ({ page, baseURL }) => {
    await openSettings(page);
    await page.getByTestId('src-other-add').click();
    await page.getByTestId('src-other-label-0').fill('My [blog]');
    await page.getByTestId('src-other-url-0').fill('https://blog.example.com');
    await page.getByTestId('sources-save').click();
    const label = page.getByTestId('src-other-label-0');
    await expect(label).toHaveAttribute('aria-invalid', 'true');
    await expect(label).toBeFocused();
    await expect(page.getByTestId('profile-sources')).toContainText('Use a label without brackets, like Blog.');
    if (STUB) return;
    const doc = await (await page.request.get(`${baseURL}/api/profile/sources`)).json();
    const res = await page.request.put(`${baseURL}/api/profile/sources`, {
      data: { links: { linkedin: null, github: null, x: null, portfolio: null, other: [{ label: 'My [blog]', url: 'https://blog.example.com' }] }, profile_rev: doc.profile_rev },
    });
    expect(res.status()).toBe(400);
    expect((await res.json()).errors).toEqual([{ field: 'links.other.0.label', code: 'bad_label', message: 'Use a label without brackets, like Blog.' }]);
  });

  for (const width of [1024, 390]) {
    test(`the section and the import dialog at ${width}`, async ({ page }) => {
      await openSettings(page, width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByTestId('profile-sources').scrollIntoViewIfNeeded();
      await shot(page, `${width}-settings-section`);
      await page.getByTestId('sources-import').click();
      await expect(page.getByTestId('import-dialog')).toBeVisible();
      await upload(page, 'pdf');
      await expect(page.getByTestId('import-apply')).toBeVisible();
      await shot(page, `${width}-import-review`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  }
});

test.describe.serial('the two tutorials make no request to the sources routes (sources-tutorials)', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
  });

  test('Your links and resume: demo sources, demo resume, Add to profile; nothing is sent', async ({ page, request }) => {
    const log = requestLog(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#settings-profile');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    const from = log.mark();
    await page.goto('/#tutorial/settings-profile-sources');
    await expect(page.getByTestId('coach-title')).toHaveText('Add your portfolio link');
    await expect(page.getByTestId('tutorial-banner')).toBeVisible();
    await page.getByTestId('src-portfolio').fill('https://jordan.example.com');
    await expect(page.getByTestId('coach-title')).toHaveText('Click Save links');
    await page.getByTestId('sources-save').click();
    await expect(page.getByTestId('coach-title')).toHaveText('Click Import from resume');
    await page.getByTestId('sources-import').click();
    await expect(page.getByTestId('coach-title')).toHaveText('Use the demo resume');
    await page.getByTestId('resume-demo').click();
    await expect(page.getByTestId('coach-title')).toHaveText('Read where each entry comes from');
    await shot(page, '1440-tutorial-sources-excerpt');
    await page.getByTestId('coach-next').click();
    await expect(page.getByTestId('coach-title')).toHaveText('Click the first role to untick it');
    await page.getByTestId('import-check-p9').uncheck();
    await expect(page.getByTestId('import-check-p10')).not.toBeChecked();
    await expect(page.getByTestId('coach-title')).toHaveText('Click Add to profile');
    await page.getByTestId('import-apply').click();
    await expect(page.getByTestId('coach-progress')).toHaveText('Finished');
    expect(log.paths(/^\/api\/profile\/(sources|imports)/, from)).toEqual([]);
    await page.getByTestId('coach-done').click();
    await expect.poll(async () => (await progressOf(request, 'settings-profile-sources'))?.status).toBe('done');
  });

  test('Replay first-run setup: the wizard on the demo person, Finish closes it, nothing is sent', async ({ page, request }) => {
    const log = requestLog(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    const from = log.mark();
    await page.goto('/#tutorial/first-run-setup');
    await expect(page.getByTestId('onboarding')).toBeVisible();
    await expect(page.getByTestId('onboard-demo-chip')).toHaveText('Tutorial · demo data');
    await expect(page.getByTestId('onboard-name')).toHaveValue('Jordan Sample');
    await expect(page.getByTestId('coach-title')).toHaveText('Read what About you asks');
    await shot(page, '1440-tutorial-replay');
    await page.getByTestId('coach-next').click();
    await page.getByTestId('onboard-save').click();
    await expect(page.getByTestId('coach-title')).toHaveText('Click Next to review');
    await page.getByTestId('onboard-next').click();
    await expect(page.getByTestId('coach-title')).toHaveText('Click Finish');
    await page.getByTestId('onboard-finish').click();
    await expect(page.getByTestId('onboarding')).toBeHidden();
    await expect(page.getByTestId('coach-progress')).toHaveText('Finished');
    await page.getByTestId('coach-done').click();
    expect(log.paths(/^\/api\/(profile\/(sources|imports)|account)/, from).filter((p) => p !== '/api/account')).toEqual([]);
    expect(await page.evaluate(() => sessionStorage.getItem('bm.onboarding.v1'))).toBeNull();
    await expect.poll(async () => (await progressOf(request, 'first-run-setup'))?.status).toBe('done');
  });
});
