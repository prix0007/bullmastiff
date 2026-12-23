// p4 T2c: Outreach, Inbox and Letters on the Lit UI at /. Data is set up through the API (account,
// one built application, the fake Gmail), so these journeys do not depend on the order of the
// hud.spec.js journeys (#21-#25, #40 there keep their old bodies).
import { test, expect } from '@playwright/test';
import { watchPolicy } from './ui.js';
import { a11yProbe, connectFakeGmail, disconnectGmail, ensureAccount, ensureApplication } from './port-c.helpers.js';
import { slPick } from './sl.helpers.js';

const SHOTS = new URL('../docs/ux-audits/shots/p4-t2c/', import.meta.url).pathname;

test.describe.serial('Outreach, Inbox, Letters', () => {
  let appId;

  test.beforeAll(async ({ request }) => {
    test.setTimeout(150_000);
    await ensureAccount(request);
    appId = await ensureApplication(request);
  });

  // ------------------------------------------------------------------ Outreach
  test('outreach without Gmail: one notice, Send disabled and described by it, Connect opens the mail settings', async ({ page, request, baseURL }) => {
    await disconnectGmail(request);
    const policy = await watchPolicy(page, baseURL);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#outreach');
    await expect(page.getByRole('heading', { level: 1, name: 'Outreach' })).toBeVisible();
    await slPick(page, 'outreach-app', appId);

    // Add contact: plus icon, inline field errors first.
    const add = page.getByTestId('contact-add');
    await expect(add.locator('sl-icon[name="plus-lg"]')).toBeAttached();
    await add.click();
    await expect(page.getByTestId('contact-email')).toHaveAttribute('aria-invalid', 'true');
    await page.getByTestId('contact-name').fill('Rita Chen');
    await page.getByTestId('contact-email').fill('rita@globex.example');
    await page.getByTestId('contact-role').fill('Hiring manager');
    await page.getByTestId('contact-email').press('Enter');
    const contacts = page.getByTestId('contacts');
    await expect(contacts).toContainText('rita@globex.example');
    await expect(page.getByTestId('contact-email')).toHaveValue('');

    // The Draft empty state offers the next step.
    await expect(page.getByTestId('draft-empty').getByRole('button', { name: /Draft email to Rita Chen/ })).toBeVisible();
    await page.getByTestId('draft-empty').getByRole('button', { name: /Draft email to Rita Chen/ }).click();
    await expect(page.getByTestId('draft-body')).toHaveValue(/Hi Rita,/);

    // R7: one notice, Send disabled and described by it, no toast.
    await expect(page.getByText('Gmail is not connected')).toHaveCount(1);
    const send = page.getByTestId('draft-send');
    await expect(send).toBeDisabled();
    const describedBy = await send.getAttribute('aria-describedby');
    await expect(page.getByTestId('outreach-gmail-note')).toHaveAttribute('id', describedBy);
    await expect(page.getByRole('region', { name: 'Messages' }).getByText('Gmail')).toHaveCount(0);
    await page.screenshot({ path: `${SHOTS}1440-outreach-no-gmail.png`, fullPage: true });

    // Connect from the notice: the mail settings open with focus in the address field.
    await page.getByTestId('outreach-gmail-note').getByRole('button', { name: 'Connect Gmail' }).click();
    await expect(page.getByTestId('gmail-email')).toBeFocused();
    await page.keyboard.type('jordan.sample@example.com');
    await page.getByTestId('gmail-name').fill('Jordan Sample');
    await page.getByTestId('gmail-password').fill('abcd efgh ijkl mnop');
    await page.getByTestId('gmail-connect').click();
    await expect(page.getByTestId('gmail-status')).toContainText('Connected as jordan.sample@example.com');
    await expect(page.getByTestId('gmail-password')).toHaveCount(0);
    await expect(page.getByText('Gmail is not connected')).toHaveCount(0);
    await expect(send).toBeEnabled();

    const r = await policy.report();
    expect(r.csp).toEqual([]);
    expect(r.external).toEqual([]);
  });

  test('outreach: edit, save, send behind the armed confirm (own row, Cancel), send log, mission applied', async ({ page, request }) => {
    await connectFakeGmail(request);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#outreach');
    await slPick(page, 'outreach-app', appId);
    const item = page.getByTestId('contacts').locator('[data-contact-id]', { hasText: 'rita@globex.example' });
    await item.getByTestId('draft-btn').click();
    await expect(page.getByTestId('draft-subject')).toHaveValue(/Globex/);
    await expect(page.getByTestId('draft-attach')).toBeChecked();
    await page.getByTestId('draft-subject').fill('Hello Rita: Globex Platform Engineer');
    await page.getByTestId('draft-save').click();
    await expect(page.getByTestId('draft-state')).toContainText('Saved');

    const draftPanel = page.getByRole('region', { name: /^Draft/ });
    await expect(draftPanel.locator('.btn.primary:visible')).toHaveCount(1);
    await page.getByTestId('draft-send').click();
    const confirm = page.getByTestId('draft-send-confirm');
    await expect(confirm).toHaveText(/Confirm: send to rita@globex\.example with resume/);
    await expect(confirm).toBeFocused();
    await expect(draftPanel.locator('.btn.primary:visible')).toHaveCount(1);
    // The armed confirm and Cancel sit on their own row.
    const row = page.locator('.confirm-row', { has: confirm });
    await expect(row.getByRole('button')).toHaveCount(2);
    const [cBox, eBox] = [await confirm.boundingBox(), await page.getByTestId('draft-save').boundingBox()];
    expect(cBox.y).toBeGreaterThan(eBox.y + eBox.height - 1);
    await page.screenshot({ path: `${SHOTS}1440-outreach-send-confirm.png`, fullPage: true });
    // Escape (or Cancel) disarms and sends nothing.
    await page.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    await expect(page.getByTestId('send-log')).not.toContainText('Hello Rita');

    await page.getByTestId('draft-send').click();
    await page.getByTestId('draft-send-confirm').click();
    await expect(page.getByTestId('send-log')).toContainText('Hello Rita: Globex Platform Engineer');
    await expect(page.getByTestId('send-log')).toContainText('Sent');
    await expect(page.getByTestId('draft-state')).toContainText(/Sent/);
    // Round 6 T12 (round 8): the Send log row is the confirmation; no "Sent" toast covers it.
    await expect(page.locator('hud-toast-stack').getByText('Sent', { exact: true })).toHaveCount(0);
    await expect(page.getByTestId('draft-subject')).toBeDisabled();
    const app = await (await request.get(`/api/applications/${appId}`)).json();
    expect(['applied', 'interview']).toContain(app.status);

    await page.setViewportSize({ width: 1024, height: 768 });
    await page.screenshot({ path: `${SHOTS}1024-outreach-sent.png`, fullPage: true });
  });

  // ------------------------------------------------------------------ Inbox
  test('inbox: Check inbox now shows the reply with its sentiment, the unread count, and moves the mission to interview', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#inbox');
    await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
    const before = await page.getByTestId('replies').locator('.reply').count();
    const res = await request.post('/api/test/inbox', {
      data: { from: 'Rita Chen <rita@globex.example>', subject: 'Re: Hello Rita', body: 'Thanks Jordan! Are you available for a 30 minute call next week?', in_reply_to: 'last' },
    });
    expect(res.status()).toBe(204);
    const check = page.getByTestId('inbox-check');
    await expect(check.locator('sl-icon[name="arrow-clockwise"]')).toBeAttached();
    await check.click();
    const replies = page.getByTestId('replies');
    await expect(replies.locator('.reply')).toHaveCount(before + 1);
    const rita = replies.locator('.reply', { hasText: 'rita@globex.example' });
    await expect(rita.locator('.sent-label')).toHaveText(/interview/i);
    await expect(rita).toContainText('Globex Platform Engineer');
    await expect(page.getByTestId('inbox-unread')).toContainText('unread');
    await expect(page.getByTestId('sentiment-summary')).toContainText('replied');
    // Round 6 U8 (round 8): the topbar follows the move to Interview at once, not at the next poll.
    const interviews = (await (await request.get('/api/stats')).json()).by_status.interview ?? 0;
    expect(interviews).toBeGreaterThan(0);
    await expect(page.getByTestId('stat-interview')).toHaveText(String(interviews), { timeout: 5_000 });
    await page.screenshot({ path: `${SHOTS}1440-inbox-reply.png`, fullPage: true });

    // Open it by keyboard: aria-expanded, the cues, and it is no longer unread.
    const toggle = rita.getByRole('button', { name: /Rita Chen/ });
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(rita).toContainText('Sentiment cues');
    await expect.poll(async () => (await (await request.get('/api/outreach')).json()).replies.find((r) => r.from.includes('rita@')).seen).toBe(true);
    const app = await (await request.get(`/api/applications/${appId}`)).json();
    expect(app.status).toBe('interview');
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.screenshot({ path: `${SHOTS}1024-inbox.png`, fullPage: true });
    const probe = await a11yProbe(page, 'view-inbox');
    expect(probe.nameless).toEqual([]);
    expect(probe.small).toEqual([]);
  });

  // ------------------------------------------------------------------ Letters
  test('letters: recommender with evidence, draft, Open draft (no duplicate), DRAFT preview, armed approve on its own row, final', async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#letters');
    await expect(page.getByTestId('view-letters')).toBeVisible();
    await page.getByTestId('rec-name').fill('Sam Lee');
    await page.getByTestId('rec-title').fill('Engineering Manager');
    await page.getByTestId('rec-org').fill('Example Org');
    await page.getByTestId('rec-email').fill('sam@example.org');
    await page.getByTestId('rec-relationship').fill('my engineering manager');
    await page.getByTestId('rec-since').fill('2023');
    await page.getByTestId('rec-notes').fill('Sam saw the SSR migration first-hand.');
    const evidence = page.getByTestId('evidence').locator('input[type=checkbox]');
    await evidence.nth(0).check();
    await page.getByTestId('rec-save').click();
    await expect(page.getByTestId('recommenders')).toContainText('Sam Lee');
    await expect(page.getByTestId('letter-rec').locator('sl-option[aria-selected="true"]')).toContainText('Sam Lee');
    await expect(page.getByTestId('letter-rec').locator('sl-option[aria-selected="true"] [slot="suffix"]')).toHaveText('Example Org');

    const panel = page.getByRole('region', { name: /^Letter/ });
    await slPick(page, 'letter-app', appId);
    await expect(page.getByTestId('letter-generate')).toHaveText(/Draft letter/);
    await expect(panel.locator('.btn.primary:visible')).toHaveCount(1);
    await page.getByTestId('letter-generate').click();
    const body = page.getByTestId('letter-body');
    // jd-title-headline: the mission's role and company, never the mission name.
    await expect(body).toHaveValue(/role at Globex/);
    await expect(body).not.toHaveValue(/Globex Platform Engineer/);
    await expect(body).toHaveValue(/Sam saw the SSR migration first-hand/);
    // Once a draft exists for this pair, the button opens it (secondary) instead of making another.
    await expect(page.getByTestId('letter-generate')).toHaveText(/Open draft/);
    // One primary, the editor's next step (polish G5, p4-5): Preview PDF first.
    await expect(panel.locator('.btn.primary:visible')).toHaveCount(1);
    await expect(page.getByTestId('letter-render')).toHaveClass(/primary/);
    const count = await page.getByTestId('letters-list').locator('[data-letter-id]').count();
    await page.getByTestId('letter-generate').click();
    await expect(page.getByTestId('letters-list').locator('[data-letter-id]')).toHaveCount(count);

    await page.getByTestId('letter-render').click();
    await expect(page.getByTestId('letter-preview')).toHaveAttribute('src', /\/letters\/lor-[0-9-]+\/pdf/, { timeout: 90_000 });
    await expect(page.getByTestId('letter-state')).toContainText('DRAFT');

    await page.getByTestId('letter-approve').click();
    const confirm = page.getByTestId('letter-approve-confirm');
    await expect(confirm).toHaveText(/Confirm: Sam Lee reviewed and approved this exact text/);
    await expect(confirm).toBeFocused();
    // One call to action: the armed approval (button-intents: solid green), nothing else filled.
    await expect(panel.locator('.btn.primary:visible, .btn.solid:visible')).toHaveCount(1);
    await expect(confirm).toHaveClass(/success solid/);
    const row = page.locator('.confirm-row', { has: confirm });
    await expect(row.getByRole('button')).toHaveCount(2);
    const [cBox, rBox] = [await confirm.boundingBox(), await page.getByTestId('letter-send').boundingBox()];
    expect(cBox.y).toBeGreaterThan(rBox.y + rBox.height - 1);
    await page.screenshot({ path: `${SHOTS}1440-letters-approve-confirm.png`, fullPage: true });
    await page.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    await expect(page.getByTestId('letter-status')).toHaveText('Draft');

    await page.getByTestId('letter-approve').click();
    await page.getByTestId('letter-approve-confirm').click();
    await expect(page.getByTestId('letter-status')).toHaveText('Approved');
    await expect(page.getByTestId('letter-state')).toContainText('final', { timeout: 90_000 });
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.screenshot({ path: `${SHOTS}1024-letters-final.png`, fullPage: true });
    const probe = await a11yProbe(page, 'view-letters');
    expect(probe.nameless).toEqual([]);
    expect(probe.small).toEqual([]);
  });

  test('outreach: double-clicking Add contact adds one; delete asks once more by name', async ({ page }) => {
    await page.goto('/#outreach');
    await slPick(page, 'outreach-app', appId);
    await page.getByTestId('contact-name').fill('Twice Clicked');
    await page.getByTestId('contact-email').fill('twice@globex.example');
    await page.getByTestId('contact-add').dblclick();
    await expect(page.getByTestId('contacts')).toContainText('twice@globex.example');
    await page.waitForTimeout(800);
    await expect(page.getByTestId('contacts').getByText('twice@globex.example')).toHaveCount(1);

    const del = page.getByTestId('contacts').locator('[data-contact-id]', { hasText: 'twice@globex.example' }).getByRole('button', { name: /Delete contact Twice Clicked/ });
    await del.click();
    await expect(page.getByRole('button', { name: 'Confirm: delete contact Twice Clicked' })).toBeFocused();
    await page.getByRole('button', { name: 'Confirm: delete contact Twice Clicked' }).click();
    await expect(page.getByTestId('contacts')).not.toContainText('twice@globex.example');
  });

  test('outreach: a failed load shows an error with Retry, and Retry recovers', async ({ page }) => {
    await page.route('**/api/outreach', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"disk full"}' }));
    await page.goto('/#outreach');
    const alert = page.getByRole('alert').filter({ hasText: 'disk full' });
    await expect(alert).toBeVisible();
    await page.unroute('**/api/outreach');
    await alert.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByTestId('contacts')).toContainText('rita@globex.example');
  });

  test('outreach: keyboard and screen-reader basics (names, 24px targets)', async ({ page }) => {
    for (const [w, h] of [[1440, 900], [1024, 768]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto('/#outreach');
      await expect(page.getByTestId('contacts')).toContainText('rita@globex.example');
      const probe = await a11yProbe(page, 'view-outreach');
      expect(probe.nameless).toEqual([]);
      expect(probe.small).toEqual([]);
    }
  });
});
