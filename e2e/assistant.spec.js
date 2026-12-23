// add-assistant (A7, D1-D15): the global assistant on the FICTIONAL Jordan Sample profile
// (tests/fixtures/apply/profile.toml), at 1440, 1024 and 390. Each width runs on its own
// `resume serve` with the fake assistant; "web pages" come from the local fixture server (tests
// never reach the internet).
//
// Journeys: add a role (and undo it), remove a role (alone) with Undo, edit the summary from a
// suggestion, import a role from a fixture link, a blocked fabricated proposal, a page that
// can't be read, the context chip, Ctrl/⌘ J and staying open across stages.
// Letters and documents (tasks 6.2, 7.2): the open letter is the assistant's context (opened from the
// title bar, remove-ask-claude-entry-points) and "Improve this letter" asks for a rewrite; it
// waits while the letter has unsaved edits, then accepts (Draft again) and undoes; a recommender
// update, a new letter draft and a document edit, each accepted and undone.
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixturePort } from './playwright.config.js';
import { openLetter, readyAccount } from './improve.helpers.js';
import { stopServer, waitForServer } from './servers.helpers.js';

const ROOT = new URL('..', import.meta.url).pathname;
const FIXTURES = `http://127.0.0.1:${fixturePort}`;
const BASE_PORT = Number(process.env.HUD_ASSISTANT_PORT || Number(process.env.HUD_PORT || 7979) + 10);
const ADD = 'Add a role: Frontend Engineer at Demo Labs, Remote, 2016 -- 2018. Built the checkout page';

async function start(port) {
  const ws = mkdtempSync(join(tmpdir(), 'bm-assistant-'));
  copyFileSync(join(ROOT, 'tests/fixtures/apply/profile.toml'), join(ws, 'profile.toml'));
  copyFileSync(join(ROOT, 'tests/fixtures/lexicon.txt'), join(ws, 'lexicon.txt'));
  const env = { ...process.env, RESUME_SCHEDULER: 'off', RESUME_FAKE_MAIL: '1', RESUME_NO_BROWSER_FETCH: '1', RESUME_ALLOW_PRIVATE_FETCH: '1', RESUME_FAKE_ASSISTANT: '1', RESUME_FAKE_ASSISTANT_DELAY_MS: '600', RESUME_CLAUDE_BIN: join(ROOT, 'e2e/fake-claude.sh') };
  delete env.ANTHROPIC_API_KEY;
  const child = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(port), '--workspace', ws], { env, stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`;
  await waitForServer(child, url, 'assistant');
  return { url, child, ws };
}

const panel = (page) => page.getByTestId('assistant-panel');

const MISSION = 'Demo Labs Analyst';
const JD = 'Data Analyst at Demo Labs. We want SQL, Python and Tableau dashboards, data cleaning and weekly reporting for regional teams.';

/** Build the "Demo Labs Analyst" resume once per server; its application id. */
async function buildResume(request, url) {
  const list = async () => (await (await request.get(`${url}/api/applications`)).json()).find((a) => a.job === MISSION);
  if (!(await list())) {
    const r = await request.post(`${url}/api/runs`, { data: { jd: JD, job: MISSION } });
    expect(r.status()).toBe(202);
    await expect.poll(async () => !!(await list()), { timeout: 150_000 }).toBe(true);
  }
  // No build of it is still running.
  await expect.poll(async () => (await (await request.get(`${url}/api/runs`)).json()).some((x) => x.status === 'running' || x.status === 'queued'), { timeout: 150_000 }).toBe(false);
  return (await list()).id;
}

/** The first experience line the resume prints. */
async function line(request, url, id) {
  const a = await (await request.get(`${url}/api/applications/${id}`)).json();
  return (a.report?.document ?? []).find((l) => l.id.startsWith('exp/'))?.text ?? '';
}

async function openFromProfile(page, url) {
  await page.goto(`${url}/#settings-profile`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('assistant-toggle').click();
  await expect(panel(page)).toBeVisible();
  await expect(page.getByTestId('assistant-context')).toContainText('Settings → Profile');
}

async function send(page, text) {
  const input = page.getByTestId('assistant-input');
  // The draft may be typed at once (it is kept while the latest thread opens); Send waits until the
  // panel says it is ready: the status is in, the thread is open and no answer is coming.
  await expect(input).toBeEnabled();
  await input.fill(text);
  await expect(page.locator('hud-assistant')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('assistant-send')).toBeEnabled();
  await page.getByTestId('assistant-send').click();
  await expect(page.getByTestId('assistant-pending')).toBeVisible();
  await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
}

/** The last answer's card with this title. */
const card = (page, title) => page.getByTestId('assistant-card').filter({ has: page.getByRole('heading', { name: title }) }).last();

async function closePanel(page) {
  if (page.viewportSize().width >= 1024) await page.getByTestId('assistant-close').click();
  else await page.getByRole('button', { name: 'Close Assistant', exact: true }).click();
  await expect(panel(page)).toBeHidden();
}


/** A FICTIONAL recommender who witnessed the first bullet, and an approved letter from them. */
async function approvedLetter(request, url) {
  const bullets = await (await request.get(`${url}/api/profile/bullets`)).json();
  const res = await request.post(`${url}/api/recommenders`, {
    data: { name: 'Avery Example', email: 'avery@example.org', title: 'Analytics Manager', org: 'Example Analytics', relationship: 'my manager', known_since: '2019', notes: 'Jordan mentored two new analysts.', evidence: [bullets[0].id] },
  });
  expect(res.ok(), await res.text()).toBeTruthy();
  const rec = await res.json();
  let l = await (await request.post(`${url}/api/letters/generate`, { data: { recommender_id: rec.id } })).json();
  l = await (await request.post(`${url}/api/letters/${l.id}/approve`, { data: { confirm: true, version: l.updated_ms } })).json();
  return { rec, letter: l };
}

const letterOf = async (request, url, id) => (await (await request.get(`${url}/api/letters`)).json()).letters.find((l) => l.id === id);

for (const [i, width] of [1440, 1024, 390].entries()) {
  test.describe(`assistant at ${width}`, () => {
    test.describe.configure({ mode: 'serial' });
    let srv;
    test.beforeAll(async ({ request }) => {
      srv = await start(BASE_PORT + i);
      await readyAccount(request, srv.url);
    });
    test.afterAll(async () => {
      await stopServer(srv?.child);
      if (srv) rmSync(srv.ws, { recursive: true, force: true });
    });
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : width === 1024 ? 768 : 900 });
    });

    test('add a role, accept it and undo it', async ({ page }) => {
      await openFromProfile(page, srv.url);
      if (width >= 1024) await expect(page.locator('hud-app .app')).toHaveClass(/assistant-side/);
      await send(page, ADD);
      const c = card(page, 'Add role: Frontend Engineer at Demo Labs');
      await expect(c.getByTestId('assistant-card-source')).toHaveText('From your message');
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Safe');
      await c.getByTestId('assistant-accept').click();
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Applied');
      if (width >= 1024) await expect(page.locator('hud-settings-profile')).toContainText('Frontend Engineer · Demo Labs');
      await c.getByTestId('assistant-undo').click();
      await expect(c.getByTestId('assistant-accept')).toBeVisible();
      await closePanel(page);
      await expect(page.locator('hud-settings-profile')).not.toContainText('Frontend Engineer · Demo Labs');
    });

    test('remove a role on its own, then Undo', async ({ page }) => {
      await openFromProfile(page, srv.url);
      await send(page, 'Remove the role at Sample Retail Co.');
      const c = card(page, 'Remove role: Junior Analyst at Sample Retail Co');
      await expect(c.getByTestId('assistant-accept')).toHaveText(/Accept remove/);
      await expect(page.getByTestId('assistant-accept-all')).toHaveCount(0);
      await c.getByTestId('assistant-accept').click();
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Applied');
      await closePanel(page);
      await expect(page.locator('hud-settings-profile')).not.toContainText('Junior Analyst · Sample Retail Co');
      await page.getByTestId('assistant-toggle').click();
      await c.getByTestId('assistant-undo').click();
      await expect(c.getByTestId('assistant-accept')).toBeVisible();
      await closePanel(page);
      await expect(page.locator('hud-settings-profile')).toContainText('Junior Analyst · Sample Retail Co');
    });

    test('edit the summary from a suggestion', async ({ page }) => {
      await openFromProfile(page, srv.url);
      await page.getByTestId('assistant-suggest').filter({ hasText: 'Tighten my summary' }).click();
      await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
      const c = card(page, /Update summary/);
      await expect(c.locator('hud-diff')).toBeVisible();
      await c.getByTestId('assistant-accept').click();
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Applied');
      await closePanel(page);
      await expect(page.locator('hud-settings-profile')).not.toContainText('Builds dashboards in SQL, Python and Tableau that regional teams use every week');
    });

    test('import a role from a fixture link', async ({ page }) => {
      await openFromProfile(page, srv.url);
      await send(page, `Import from this link: ${FIXTURES}/profile-chat/portfolio.html`);
      await expect(page.getByTestId('assistant-web-chip').last()).toHaveText(`Read: 127.0.0.1:${fixturePort}/profile-chat/portfolio.html`);
      const c = card(page, 'Add role: Data Intern at Demo Labs');
      await expect(c.getByTestId('assistant-card-source')).toHaveText('From 127.0.0.1');
      await c.getByTestId('assistant-accept').click();
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Applied');
    });

    test('a fabricated proposal is blocked and has no Accept', async ({ page }) => {
      await openFromProfile(page, srv.url);
      await send(page, 'Make my first role stronger FAKE_FABRICATE');
      const c = page.getByTestId('assistant-card').last();
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Blocked');
      await expect(c.getByTestId('assistant-card-blocked')).toContainText('adds numbers');
      await expect(c.getByTestId('assistant-accept')).toHaveCount(0);
    });

    test('a page that can not be read says so', async ({ page }) => {
      await openFromProfile(page, srv.url);
      await send(page, `Import from this link: ${FIXTURES}/profile-chat/missing.html`);
      await expect(page.getByTestId('assistant-web-chip').last()).toContainText(`Couldn't read 127.0.0.1:${fixturePort}`);
      await expect(page.getByTestId('assistant-web-chip').last()).toContainText('Paste the text here instead');
      await expect(page.getByTestId('assistant-answer').last()).toContainText('Paste its text here');
    });

    test('letters: the open letter is the context; Improve this letter waits for unsaved edits, then accepts and undoes', async ({ page, request }) => {
      test.setTimeout(120_000);
      const { letter } = await approvedLetter(request, srv.url);
      await openLetter(page, letter, srv.url);
      await expect(page.getByTestId('letter-ask-claude')).toHaveCount(0);
      await expect(page.getByTestId('letter-suggest-edits')).toHaveCount(0);
      await page.getByTestId('assistant-toggle').click();
      await expect(panel(page)).toBeVisible();
      await expect(page.getByTestId('assistant-context')).toContainText('Letters → ');
      await expect(page.locator('hud-assistant')).toHaveAttribute('data-ready', 'true');
      await page.locator('[data-tutorial="assistant-suggest-improve"]').click();
      await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
      const c = card(page, 'Rewrite the letter from Avery Example');
      await expect(c.locator('hud-diff')).toBeVisible();
      await expect(c).toContainText('draft again');
      if (width >= 1024) {
        // Unsaved edits in the open letter hold the card: Accept would replace them.
        const body = page.getByTestId('letter-body');
        await body.fill(`${letter.body}\nMy own line.`);
        await expect(c.getByTestId('assistant-card-held')).toContainText('unsaved edits to this letter');
        await expect(c.getByTestId('assistant-accept')).toBeDisabled();
        await body.fill(letter.body);
        await expect(c.getByTestId('assistant-card-held')).toHaveCount(0);
      }
      await c.getByTestId('assistant-accept').click();
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Applied');
      const after = await letterOf(request, srv.url, letter.id);
      expect(after).toMatchObject({ status: 'draft', approved_ms: null });
      expect(after.body).toContain('without reservation');
      expect(after.body).toContain('avery@example.org');
      if (width >= 1024) {
        await expect(page.getByTestId('letter-body')).toHaveValue(/without reservation/);
        await expect(page.getByTestId('letter-status')).toHaveText('Draft');
      }
      await c.getByTestId('assistant-undo').click();
      await expect(c.getByTestId('assistant-accept')).toBeVisible();
      expect(await letterOf(request, srv.url, letter.id)).toMatchObject({ body: letter.body, status: 'draft' });
    });

    test('letters: a rewrite accepted after a hand save is refused, and the save is kept', async ({ page, request }) => {
      test.skip(width !== 1440, 'one width is enough for the server rule');
      const { letter } = await approvedLetter(request, srv.url);
      await openLetter(page, letter, srv.url);
      await page.getByTestId('assistant-toggle').click();
      await expect(page.locator('hud-assistant')).toHaveAttribute('data-ready', 'true');
      await page.locator('[data-tutorial="assistant-suggest-improve"]').click();
      await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
      const c = card(page, 'Rewrite the letter from Avery Example');
      const mine = `${letter.body}\nP.S. Saved by hand.`;
      await page.getByTestId('letter-body').fill(mine);
      await page.getByTestId('letter-save').click();
      await expect(c.getByTestId('assistant-card-held')).toHaveCount(0);
      await c.getByTestId('assistant-accept').click();
      await expect(page.getByTestId('assistant-inline-error')).toContainText('changed since Claude answered');
      expect((await letterOf(request, srv.url, letter.id)).body).toBe(mine);
    });

    test('letters: update a recommender, draft a new letter, edit a document; each undone', async ({ page, request }) => {
      test.skip(width !== 1440, 'one width is enough for these cards');
      test.setTimeout(150_000);
      const { rec } = await approvedLetter(request, srv.url);
      await page.goto(`${srv.url}/#letters`);
      await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
      await page.keyboard.press('ControlOrMeta+j');
      await expect(panel(page)).toBeVisible();

      await send(page, `Set recommender ${rec.id} title to "Director of Analytics"`);
      let c = card(page, 'Update recommender: Avery Example');
      await expect(c).toContainText('Director of Analytics');
      await expect(c).toContainText('The email stays as it is');
      await c.getByTestId('assistant-accept').click();
      await expect(page.getByTestId('recommenders')).toContainText('Director of Analytics');
      await c.getByTestId('assistant-undo').click();
      await expect(page.getByTestId('recommenders')).not.toContainText('Director of Analytics');

      const count = async () => (await (await request.get(`${srv.url}/api/letters`)).json()).letters.length;
      const before = await count();
      await send(page, `Draft a letter from recommender ${rec.id}`);
      c = card(page, 'Draft a letter from Avery Example');
      await expect(c).toContainText('Nothing is sent');
      await c.getByTestId('assistant-accept').click();
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Applied');
      expect(await count()).toBe(before + 1);
      await c.getByTestId('assistant-undo').click();
      await expect(c.getByTestId('assistant-accept')).toBeVisible();
      expect(await count()).toBe(before);

      // A document: interview prep made without a mission, edited, then undone; never approved.
      const gen = await (await request.post(`${srv.url}/api/generate/interview-prep`, { data: { jd: 'Data Analyst at Demo Labs. SQL, Python and weekly dashboards.' } })).json();
      let job = null;
      await expect.poll(async () => (job = await (await request.get(`${srv.url}/api/generate/jobs/${gen.job_id}`)).json()).state, { timeout: 60_000 }).toBe('done');
      const doc = job.document;
      expect(doc.body).toContain(' the ');
      await send(page, `In document ${doc.id}, replace " the " with " this "`);
      c = card(page, /^Edit the interview prep/);
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Safe');
      await c.getByTestId('assistant-accept').click();
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Applied');
      let now = await (await request.get(`${srv.url}/api/documents/${doc.id}`)).json();
      expect(now.status).toBe('draft');
      expect(now.body).not.toBe(doc.body);
      await c.getByTestId('assistant-undo').click();
      await expect(c.getByTestId('assistant-accept')).toBeVisible();
      now = await (await request.get(`${srv.url}/api/documents/${doc.id}`)).json();
      expect(now).toMatchObject({ body: doc.body, status: 'draft' });
    });

    test('opens with the shortcut, stays open across stages and keeps the thread', async ({ page }) => {
      await page.goto(`${srv.url}/#jobs`);
      await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
      await page.keyboard.press('ControlOrMeta+j');
      await expect(panel(page)).toBeVisible();
      await expect(page.getByTestId('assistant-context')).toContainText('Jobs');
      await expect(page.getByTestId('assistant-user-msg').first()).toBeVisible();
      if (width >= 1024) {
        await page.getByTestId('nav-pipeline').click();
        await expect(panel(page)).toBeVisible();
        await expect(page.getByTestId('assistant-context')).toContainText('Pipeline');
        // Esc closes the side panel from inside it (it is not modal: the stage keeps its own Esc).
        await page.getByTestId('assistant-input').focus();
        await page.keyboard.press('Escape');
        await expect(panel(page)).toBeHidden();
        await expect(page.getByTestId('assistant-toggle')).toHaveAttribute('aria-expanded', 'false');
      }
    });

    // add-assistant 6.1 and 7.1: the Resumes chat's line edits are mission cards in the assistant,
    // whose context is the open resume (opened from the title bar, remove-ask-claude-entry-points).
    test('the assistant on a resume: edit a line on this resume, undo it, and a fabricated edit is blocked', async ({ page, request }) => {
      test.setTimeout(240_000);
      const appId = await buildResume(request, srv.url);
      await page.goto(`${srv.url}/#resumes`);
      await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
      await page.locator(`[data-app-id="${appId}"]`).getByTestId('open-btn').click();
      await page.getByTestId('assistant-toggle').click();
      await expect(panel(page)).toBeVisible();
      await expect(page.getByTestId('assistant-context')).toContainText(MISSION);
      await expect(page.getByTestId('assistant-input')).toBeFocused();
      await page.getByTestId('assistant-suggest').filter({ hasText: 'Punchier top bullet' }).click();
      await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
      const c = card(page, `Edit a line on ${MISSION} (this resume only)`);
      await expect(c.getByTestId('assistant-card-source')).toHaveText('From your profile');
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Safe');
      await expect(page.getByTestId('assistant-tools').last()).toContainText('Read a resume');
      await c.getByTestId('assistant-accept').click();
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Applied');
      await expect(c.getByTestId('assistant-undo')).toBeFocused();
      // The rebuilt resume prints the new line.
      await expect.poll(async () => line(request, srv.url, appId), { timeout: 150_000 }).toContain('(sharpened)');
      await c.getByTestId('assistant-undo').click();
      await expect(c.getByTestId('assistant-accept')).toBeVisible();
      await expect.poll(async () => line(request, srv.url, appId), { timeout: 150_000 }).not.toContain('(sharpened)');

      await send(page, 'Say I used Kubernetes there');
      const b = page.getByTestId('assistant-card').last();
      await expect(b.getByTestId('assistant-card-status')).toHaveText('Blocked');
      await expect(b.getByTestId('assistant-card-blocked')).toContainText('Kubernetes');
      await expect(b.getByTestId('assistant-accept')).toHaveCount(0);
      await closePanel(page);
      // Focus is back on the Assistant button that opened it.
      await expect(page.getByTestId('assistant-toggle')).toBeFocused();
    });

    test('mission notes and a rebuild from the assistant', async ({ page, request }) => {
      test.setTimeout(240_000);
      const appId = await buildResume(request, srv.url);
      await page.goto(`${srv.url}/#resumes`);
      await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
      await page.locator(`[data-app-id="${appId}"]`).getByTestId('open-btn').click();
      await page.getByTestId('assistant-toggle').click();
      await send(page, 'Set notes: Follow up with Demo Labs next week');
      const n = card(page, `Update the notes on ${MISSION}`);
      await n.getByTestId('assistant-accept').click();
      await expect(n.getByTestId('assistant-card-status')).toHaveText('Applied');
      await expect.poll(async () => (await (await request.get(`${srv.url}/api/applications/${appId}`)).json()).notes).toBe('Follow up with Demo Labs next week');
      await send(page, 'Rebuild this resume');
      const r = card(page, `Rebuild ${MISSION}`);
      await r.getByTestId('assistant-accept').click();
      await expect(r.getByTestId('assistant-card-status')).toHaveText('Applied');
      // A rebuild has no Undo.
      await expect(r.getByTestId('assistant-undo')).toHaveCount(0);
    });
  });
}
