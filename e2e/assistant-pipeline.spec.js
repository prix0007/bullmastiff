// add-assistant tasks 6.4 (D16): the assistant on Pipeline, Outreach and Inbox, on the FICTIONAL
// Jordan Sample profile with fictional contacts (Sam Rivera, Riley Chen at Demo Labs), at 1440
// (side panel) and 390 (drawer). Each width runs on its own `resume serve` with the fake
// assistant and the fake mailer; nothing reaches the internet. Contact ids are named as stored
// (the masker exempts the app's id shapes, add-assistant D5).
//
// Journeys: what to follow up on this week (a read tool), add a note to the focused Pipeline card
// and undo it, draft a follow-up to "the recruiter at Demo Labs" (saved, never sent: the draft
// opens in Outreach with its normal Send confirm), update a contact's role and company, and an
// opened Inbox reply as the context. No assistant request ever reaches a send.
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readyAccount } from './improve.helpers.js';
import { stopServer, waitForServer } from './servers.helpers.js';

const ROOT = new URL('..', import.meta.url).pathname;
const BASE_PORT = Number(process.env.HUD_ASSISTANT_PIPELINE_PORT || Number(process.env.HUD_PORT || 7979) + 14);
const JOB = 'Demo Labs Frontend';
const JD = 'Frontend Engineer at Demo Labs. SQL, Python and Tableau dashboards for the product team.';

async function start(port) {
  const ws = mkdtempSync(join(tmpdir(), 'bm-assistant-pipeline-'));
  copyFileSync(join(ROOT, 'tests/fixtures/apply/profile.toml'), join(ws, 'profile.toml'));
  copyFileSync(join(ROOT, 'tests/fixtures/lexicon.txt'), join(ws, 'lexicon.txt'));
  const env = { ...process.env, RESUME_SCHEDULER: 'off', RESUME_FAKE_MAIL: '1', RESUME_NO_BROWSER_FETCH: '1', RESUME_FAKE_ASSISTANT: '1', RESUME_FAKE_ASSISTANT_DELAY_MS: '400', RESUME_CLAUDE_BIN: join(ROOT, 'e2e/fake-claude.sh') };
  delete env.ANTHROPIC_API_KEY;
  const child = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(port), '--workspace', ws], { env, stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`;
  await waitForServer(child, url, 'assistant-pipeline');
  return { url, child, ws };
}

/** One application, Sam Rivera (emailed, follow-up due) and Riley Chen (emailed, replied). */
async function seed(request, url) {
  const run = await (await request.post(`${url}/api/runs`, { data: { jd: JD, job: JOB } })).json();
  await expect.poll(async () => (await (await request.get(`${url}/api/runs/${run.run_id}`)).json()).status, { timeout: 110_000, intervals: [500] }).toBe('done');
  const app = (await (await request.get(`${url}/api/runs/${run.run_id}`)).json()).app_id;
  expect((await request.put(`${url}/api/mail/account`, { data: { email: 'jordan.sender@example.com', from_name: 'Jordan Sample', app_password: 'abcd efgh ijkl mnop' } })).ok()).toBeTruthy();
  const contacts = {};
  for (const [name, email, role] of [['Sam Rivera', 'sam.rivera@example.com', 'Recruiter'], ['Riley Chen', 'riley.chen@example.com', 'Engineering Manager']]) {
    const c = await (await request.post(`${url}/api/contacts`, { data: { app_id: app, name, email, role } })).json();
    contacts[name] = c.id;
    const d = await (await request.post(`${url}/api/emails/draft`, { data: { app_id: app, contact_id: c.id, kind: 'initial' } })).json();
    expect((await request.post(`${url}/api/emails/${d.id}/send`, { data: { confirm: true } })).ok()).toBeTruthy();
  }
  expect((await request.patch(`${url}/api/mail/settings`, { data: { follow_up_days: 0 } })).ok()).toBeTruthy();
  expect((await request.post(`${url}/api/test/inbox`, { data: { from: 'Riley Chen <riley.chen@example.com>', subject: 'Re: Frontend role', body: 'Thanks Jordan, can we set up an interview next week?', in_reply_to: 'last' } })).status()).toBe(204);
  expect((await request.post(`${url}/api/inbox/check`)).ok()).toBeTruthy();
  return { app, sam: contacts['Sam Rivera'], riley: contacts['Riley Chen'] };
}

const panel = (page) => page.getByTestId('assistant-panel');
const card = (page, title) => page.getByTestId('assistant-card').filter({ has: page.getByRole('heading', { name: title }) }).last();

async function openPanel(page) {
  await page.getByTestId('assistant-toggle').click();
  await expect(panel(page)).toBeVisible();
}

async function closePanel(page) {
  if (page.viewportSize().width >= 1024) await page.getByTestId('assistant-close').click();
  else await page.getByRole('button', { name: 'Close Assistant' }).click();
  await expect(panel(page)).toBeHidden();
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

/** Every request the page makes to a send or approve route (there must be none from the assistant). */
function watchSends(page) {
  const sends = [];
  page.on('request', (r) => {
    if (/\/api\/(emails\/[^/]+\/send|letters\/[^/]+\/(approve|send))/.test(r.url())) sends.push(r.url());
  });
  return sends;
}

for (const [i, width] of [1440, 390].entries()) {
  test.describe(`assistant on Pipeline, Outreach and Inbox at ${width}`, () => {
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

    test('what to follow up on this week, then a note on the focused card with Undo', async ({ page, request }) => {
      const sends = watchSends(page);
      await page.goto(`${srv.url}/#pipeline`);
      await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
      await openPanel(page);
      await expect(page.getByTestId('assistant-context')).toContainText('Pipeline');
      await page.getByTestId('assistant-suggest').filter({ hasText: 'What should I follow up on?' }).click();
      await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
      await expect(page.getByTestId('assistant-tools').last()).toContainText('Read your pipeline');
      const answer = page.getByTestId('assistant-answer').last();
      await expect(answer).toContainText('Sam Rivera');
      await expect(answer).not.toContainText('Riley Chen');
      await closePanel(page);

      // Focus the card: it becomes the assistant's context.
      await page.locator(`[data-app-id="${ids.app}"]`).focus();
      await openPanel(page);
      await expect(page.getByTestId('assistant-context')).toContainText(`Pipeline → ${JOB}`);
      await page.getByTestId('assistant-suggest').filter({ hasText: 'Add a note' }).click();
      await expect(page.getByTestId('assistant-input')).toHaveValue(`Add a note to application ${ids.app}: `);
      await page.getByTestId('assistant-input').pressSequentially('Recruiter call went well');
      await page.getByTestId('assistant-send').click();
      await expect(page.getByTestId('assistant-pending')).toBeHidden({ timeout: 30_000 });
      const c = card(page, `Add a note to ${JOB}`);
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Safe');
      await c.getByTestId('assistant-accept').click();
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Applied');
      expect((await (await request.get(`${srv.url}/api/applications/${ids.app}`)).json()).notes).toContain('Recruiter call went well');
      await c.getByTestId('assistant-undo').click();
      await expect(c.getByTestId('assistant-accept')).toBeVisible();
      expect((await (await request.get(`${srv.url}/api/applications/${ids.app}`)).json()).notes).toBe('');
      await closePanel(page);
      expect(sends).toEqual([]);
    });

    test('draft a follow-up to the recruiter at Demo Labs: saved, opened in Outreach, never sent', async ({ page, request }) => {
      const sends = watchSends(page);
      await page.goto(`${srv.url}/#outreach`);
      await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
      await openPanel(page);
      await send(page, 'Draft a follow-up to the recruiter at Demo Labs');
      await expect(page.getByTestId('assistant-tools').last()).toContainText('Read your contacts');
      const c = card(page, 'Draft a follow-up to Sam Rivera');
      await expect(c).toContainText('click Send yourself');
      await expect(c).toContainText('Saves a draft in Outreach');
      await expect(c.getByTestId('assistant-accept')).toHaveText(/Save draft/);
      await c.getByTestId('assistant-accept').click();
      await expect(c.getByTestId('assistant-card-done')).toContainText('Draft saved, open Outreach to review and send');
      const emails = (await (await request.get(`${srv.url}/api/outreach`)).json()).emails;
      const draft = emails.find((e) => e.status === 'draft' && e.kind === 'follow_up');
      expect(draft).toBeTruthy();
      expect(emails.filter((e) => e.status === 'sent')).toHaveLength(2);
      await c.getByTestId('assistant-card-open').click();
      if (width < 1024) await expect(panel(page)).toBeHidden();
      else await closePanel(page);
      // The normal Outreach draft, with its normal Send: one click only arms the confirm.
      await expect(page.getByTestId('draft-editor')).toBeVisible();
      await expect(page.getByTestId('draft-subject')).toHaveValue(draft.subject);
      await page.getByTestId('draft-send').click();
      await expect(page.getByTestId('draft-send-confirm')).toBeVisible();
      expect(sends).toEqual([]);
      await page.getByTestId('draft-cancel').click();
      // Undo deletes the untouched draft.
      await openPanel(page);
      await card(page, 'Draft a follow-up to Sam Rivera').getByTestId('assistant-undo').click();
      await expect(card(page, 'Draft a follow-up to Sam Rivera').getByTestId('assistant-accept')).toBeVisible();
      const after = (await (await request.get(`${srv.url}/api/outreach`)).json()).emails;
      expect(after.some((e) => e.id === draft.id)).toBe(false);
      await closePanel(page);
      expect(sends).toEqual([]);
    });

    test('update a contact\'s role and company; the address stays', async ({ page, request }) => {
      await page.goto(`${srv.url}/#outreach`);
      await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
      await openPanel(page);
      await send(page, `Update contact ${ids.sam}: role=Senior Recruiter; company=Demo Labs`);
      const c = card(page, 'Update contact: Sam Rivera');
      await expect(c).toContainText('Sam Rivera · Senior Recruiter · Demo Labs');
      await c.getByTestId('assistant-accept').click();
      await expect(c.getByTestId('assistant-card-status')).toHaveText('Applied');
      await closePanel(page);
      await expect(page.getByTestId('contacts')).toContainText('Senior Recruiter · Demo Labs');
      const sam = (await (await request.get(`${srv.url}/api/outreach`)).json()).contacts.find((x) => x.id === ids.sam);
      expect(sam.email).toBe('sam.rivera@example.com');
      await openPanel(page);
      await c.getByTestId('assistant-undo').click();
      await expect(c.getByTestId('assistant-accept')).toBeVisible();
      await closePanel(page);
      await expect(page.getByTestId('contacts')).not.toContainText('Senior Recruiter');
    });

    test('an opened Inbox reply is the context', async ({ page }) => {
      await page.goto(`${srv.url}/#inbox`);
      await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
      await page.getByTestId('replies').locator('.reply').first().click();
      await openPanel(page);
      await expect(page.getByTestId('assistant-context')).toContainText('Inbox → Riley Chen');
      await expect(page.getByTestId('assistant-suggest').filter({ hasText: 'What does this reply mean?' })).toBeVisible();
      await expect(page.getByTestId('assistant-suggest').filter({ hasText: 'Draft an answer' })).toBeVisible();
      await closePanel(page);
    });
  });
}
