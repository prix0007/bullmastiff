// assistant-full-coverage: the assistant can do everything the UI can, on the FICTIONAL Jordan
// Sample profile with a fictional contact (Avery Example at Demo Labs), on its own `resume serve`
// with the fake assistant and the fake mailer (RESUME_FAKE_MAIL=1: nothing reaches the internet).
//
// Journeys at 1440 (side panel) and 390 (drawer):
// - Outreach: the chip "Send the follow-up to Avery Example" makes a GREEN user-gated card that
//   shows the address, subject and body; Send on the card goes through the Outreach send route with
//   the card's digest; the card says it was sent. Accept all never takes it.
// - Auto-accept on: a send card still asks ("Needs your OK: you confirm this yourself").
// - Jobs: "Search for senior frontend roles in Bengaluru" is a stage action: Run fills the Jobs
//   search and searches (the search request is stubbed in the page).
// - Letters: "Add a recommender" from the message, Accept, Undo.
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readyAccount } from './improve.helpers.js';
import { stopServer, waitForServer } from './servers.helpers.js';

const ROOT = new URL('..', import.meta.url).pathname;
const BASE_PORT = Number(process.env.HUD_ASSISTANT_ALL_PORT || Number(process.env.HUD_PORT || 7979) + 17);
const JOB = 'Demo Labs Frontend';
const JD = 'Frontend Engineer at Demo Labs. React and TypeScript for the product team.';

async function start(port) {
  const ws = mkdtempSync(join(tmpdir(), 'bm-assistant-all-'));
  copyFileSync(join(ROOT, 'tests/fixtures/apply/profile.toml'), join(ws, 'profile.toml'));
  copyFileSync(join(ROOT, 'tests/fixtures/lexicon.txt'), join(ws, 'lexicon.txt'));
  const env = { ...process.env, RESUME_SCHEDULER: 'off', RESUME_FAKE_MAIL: '1', RESUME_NO_BROWSER_FETCH: '1', RESUME_FAKE_ASSISTANT: '1', RESUME_FAKE_ASSISTANT_DELAY_MS: '300', RESUME_CLAUDE_BIN: join(ROOT, 'e2e/fake-claude.sh') };
  delete env.ANTHROPIC_API_KEY;
  const child = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(port), '--workspace', ws], { env, stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`;
  await waitForServer(child, url, 'assistant-all');
  return { url, child, ws };
}

/** One application, Avery Example and a draft to her (not sent). */
async function seed(request, url) {
  const run = await (await request.post(`${url}/api/runs`, { data: { jd: JD, job: JOB } })).json();
  await expect.poll(async () => (await (await request.get(`${url}/api/runs/${run.run_id}`)).json()).status, { timeout: 110_000, intervals: [500] }).toBe('done');
  const app = (await (await request.get(`${url}/api/runs/${run.run_id}`)).json()).app_id;
  expect((await request.put(`${url}/api/mail/account`, { data: { email: 'jordan.sender@example.com', from_name: 'Jordan Sample', app_password: 'abcd efgh ijkl mnop' } })).ok()).toBeTruthy();
  const c = await (await request.post(`${url}/api/contacts`, { data: { app_id: app, name: 'Avery Example', email: 'avery.example@example.com', role: 'Recruiter' } })).json();
  const d = await (await request.post(`${url}/api/emails/draft`, { data: { app_id: app, contact_id: c.id, kind: 'initial' } })).json();
  return { app, contact: c.id, draft: d.id, subject: d.subject };
}

const panel = (page) => page.getByTestId('assistant-panel');
const card = (page, title) => page.getByTestId('assistant-card').filter({ has: page.getByRole('heading', { name: title }) }).last();

async function openPanel(page) {
  await page.getByTestId('assistant-toggle').click();
  await expect(panel(page)).toBeVisible();
}

async function send(page, text) {
  const input = page.getByTestId('assistant-input');
  await expect(input).toBeEnabled();
  await input.fill(text);
  await expect(page.locator('hud-assistant')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('assistant-send').click();
  await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
}

for (const [i, width] of [1440, 390].entries()) {
  test.describe(`the assistant does everything at ${width}`, () => {
    test.describe.configure({ mode: 'serial' });
    let srv;
    let ids;
    test.beforeAll(async ({ request }) => {
      test.setTimeout(180_000);
      srv = await start(BASE_PORT + i);
      await readyAccount(request, srv.url);
      ids = await seed(request, srv.url);
    });
    test.afterAll(async () => {
      await stopServer(srv?.child);
      if (srv) rmSync(srv.ws, { recursive: true, force: true });
    });
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    });

    test('a user-gated send: green, the whole email, sent only by the card\'s own click', async ({ page, request }) => {
      const sends = [];
      page.on('request', (r) => {
        if (/\/api\/emails\/[^/]+\/send$/.test(new URL(r.url()).pathname)) sends.push(r.postDataJSON());
      });
      await page.goto(`${srv.url}/#/outreach/email/${ids.draft}`);
      await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
      await openPanel(page);
      await expect(page.getByTestId('assistant-context')).toContainText('Outreach → Avery Example');
      await page.getByTestId('assistant-suggest').filter({ hasText: 'Send the follow-up to Avery Example' }).click();
      await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
      const c = card(page, /^Send this email to Avery Example/);
      await expect(c.getByTestId('assistant-gate-what')).toContainText('Send this email to Avery Example');
      await expect(c.getByTestId('assistant-gate-preview')).toContainText('avery.example@example.com');
      await expect(c.getByTestId('assistant-gate-preview')).toContainText(ids.subject);
      await expect(c.getByTestId('assistant-gate-only-you')).toBeVisible();
      await expect(c.getByTestId('assistant-accept')).toHaveCount(0);
      await expect(page.getByTestId('assistant-accept-all')).toHaveCount(0);
      const confirm = c.getByTestId('assistant-gate-confirm');
      await expect(confirm).toHaveText('Send email');
      await expect(confirm).toHaveClass(/success/);
      expect(sends).toEqual([]);
      if (width === 1440) await page.screenshot({ path: 'test-results/assistant-all/1440-gated-send.png' });
      await confirm.click();
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Sent', { timeout: 15_000 });
      expect(sends).toHaveLength(1);
      expect(sends[0].confirm).toBe(true);
      expect(typeof sends[0].expect).toBe('string');
      const o = await (await request.get(`${srv.url}/api/outreach`)).json();
      expect(o.emails.find((e) => e.id === ids.draft).status).toBe('sent');
      const audit = await (await request.get(`${srv.url}/api/audit-log?limit=50`)).json();
      expect(audit.entries.some((e) => /confirmed by you/.test(e.summary))).toBe(true);
    });

    test('with Auto-accept on, a gated card still asks', async ({ page, request }) => {
      const d = await (await request.post(`${srv.url}/api/emails/draft`, { data: { app_id: ids.app, contact_id: ids.contact, kind: 'follow_up' } })).json();
      expect((await request.put(`${srv.url}/api/assistant/settings`, { data: { auto_accept: true } })).ok()).toBeTruthy();
      try {
        await page.goto(`${srv.url}/#/outreach/email/${d.id}`);
        await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
        await openPanel(page);
        await page.getByTestId('assistant-new').click();
        await send(page, 'Send the follow-up to Avery Example');
        const c = card(page, /^Send this email to Avery Example/);
        await expect(c.getByTestId('assistant-card-needs-ok')).toContainText('you confirm this yourself');
        const o = await (await request.get(`${srv.url}/api/outreach`)).json();
        expect(o.emails.find((e) => e.id === d.id).status).toBe('draft');
      } finally {
        await request.put(`${srv.url}/api/assistant/settings`, { data: { auto_accept: false } });
      }
    });

    test('a stage action: Run fills the Jobs search and searches', async ({ page }) => {
      const searched = [];
      await page.route('**/api/jobs/search', async (route) => {
        searched.push(route.request().postDataJSON());
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ search_id: 'stub', results: [], also: [], sources: [], source_errors: [], hidden: 0, counts: {} }) });
      });
      await page.goto(`${srv.url}/#jobs`);
      await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
      await openPanel(page);
      await page.getByTestId('assistant-new').click();
      await page.getByTestId('assistant-suggest').filter({ hasText: 'Search for senior frontend roles in Bengaluru' }).click();
      await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
      const c = card(page, 'Search Jobs: senior frontend in Bengaluru');
      await expect(c.getByTestId('assistant-accept')).toContainText('Run');
      await c.getByTestId('assistant-accept').click();
      await expect.poll(() => searched.length, { timeout: 15_000 }).toBe(1);
      expect(searched[0]).toMatchObject({ q: 'senior frontend', location: 'Bengaluru' });
      await expect(page.locator('#jobs-query')).toHaveValue('senior frontend');
    });

    test('a server action: add a recommender, then Undo', async ({ page, request }) => {
      await page.goto(`${srv.url}/#letters`);
      await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
      await openPanel(page);
      await page.getByTestId('assistant-new').click();
      const name = width === 1440 ? 'Alex Demo' : 'Morgan Demo';
      const email = width === 1440 ? 'alex.demo@example.com' : 'morgan.demo@example.com';
      await send(page, `Add a recommender: ${name}, ${email}, Engineering Lead at Demo Labs, my manager`);
      const c = card(page, `Add recommender: ${name}`);
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Safe');
      await c.getByTestId('assistant-accept').click();
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Applied');
      let l = await (await request.get(`${srv.url}/api/letters`)).json();
      expect(l.recommenders.some((r) => r.name === name)).toBe(true);
      await c.getByTestId('assistant-undo').click();
      await expect(c.getByTestId('assistant-accept')).toBeVisible();
      l = await (await request.get(`${srv.url}/api/letters`)).json();
      expect(l.recommenders.some((r) => r.name === name)).toBe(false);
    });
  });
}
