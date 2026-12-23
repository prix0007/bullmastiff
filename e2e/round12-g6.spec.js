// Round 12, group 6 (Outreach): a6-1 the Send log fits its column at 1024 (Status visible, Subject
// readable), a6-2 no hidden horizontal scroll area, a6-5 the draft Delete reads as destructive at rest.
import { test, expect } from '@playwright/test';
import { connectFakeGmail, disconnectGmail, ensureAccount, ensureApplication } from './port-c.helpers.js';
import { slPick } from './sl.helpers.js';

const SHOTS = new URL('../docs/ux-audits/shots/round12/', import.meta.url).pathname;
const SUBJECT = 'Hello Gail: following up on the Globex Platform Engineer role';

/** WCAG contrast of two `rgb(...)` strings. */
function contrast(a, b) {
  const lum = (s) => {
    const [r, g, bl] = s.match(/[\d.]+/g).slice(0, 3).map((v) => {
      const c = Number(v) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

test.describe.serial('round 12 g6: Outreach', () => {
  let appId;

  // Leave Gmail as the suite found it: later specs in the same shard expect it disconnected.
  test.afterAll(async ({ request }) => {
    await disconnectGmail(request);
  });

  test.beforeAll(async ({ request }) => {
    test.setTimeout(150_000);
    await ensureAccount(request);
    appId = await ensureApplication(request);
    await connectFakeGmail(request);
    const ov = await (await request.get('/api/outreach')).json();
    let c = (ov.contacts ?? []).find((x) => x.email === 'gail.longaddress@globex.example');
    if (!c) {
      const res = await request.post('/api/contacts', { data: { app_id: appId, name: 'Gail Long', email: 'gail.longaddress@globex.example', role: 'Recruiter' } });
      expect(res.ok()).toBeTruthy();
      c = await res.json();
      c = c.contact ?? c;
    }
    if (!(ov.emails ?? []).some((m) => m.subject === SUBJECT && m.status === 'sent')) {
      const d = await (await request.post('/api/emails/draft', { data: { app_id: appId, contact_id: c.id } })).json();
      const email = d.email ?? d;
      expect((await request.patch(`/api/emails/${email.id}`, { data: { subject: SUBJECT, body: email.body, attach_pdf: true } })).ok()).toBeTruthy();
      expect((await request.post(`/api/emails/${email.id}/send`, { data: { confirm: true } })).ok()).toBeTruthy();
    }
  });

  test('a6-1 + a6-2: at 1024 the Send log shows Status and a readable Subject, with no sideways scroll', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/#outreach');
    await slPick(page, 'outreach-app', appId);
    const log = page.getByTestId('send-log');
    const row = log.locator('tbody tr', { hasText: SUBJECT });
    await expect(row).toBeVisible();
    // No hidden overflow: everything in the log fits its column (so no unnamed scroll area, a6-2).
    const [sw, cw] = await log.evaluate((el) => [el.scrollWidth, el.clientWidth]);
    expect(sw).toBeLessThanOrEqual(cw + 1);
    // Status is on screen, inside the log, next to the date (same line).
    const box = await log.boundingBox();
    const pill = row.locator('sl-badge');
    await expect(pill).toBeVisible();
    await expect(pill).toHaveText('Sent');
    const pb = await pill.boundingBox();
    expect(pb.x).toBeGreaterThanOrEqual(box.x - 1);
    expect(pb.x + pb.width).toBeLessThanOrEqual(box.x + box.width + 1);
    const when = await row.locator('td').first().boundingBox();
    expect(Math.abs(pb.y + pb.height / 2 - (when.y + when.height / 2))).toBeLessThan(pb.height);
    // The Subject is readable: at least ~20 characters per line, so a few lines at most.
    const subj = row.getByRole('button', { name: SUBJECT });
    const sb = await subj.boundingBox();
    expect(sb.width).toBeGreaterThanOrEqual(Math.min(200, box.width - 32));
    const lh = await subj.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight) || 20);
    expect(sb.height).toBeLessThanOrEqual(lh * 3 + 2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024);
    await log.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}1024-g6-send-log.png` });
  });

  test('a6-1: at 1440 the Send log stays a table with its header row visible', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#outreach');
    await slPick(page, 'outreach-app', appId);
    const log = page.getByTestId('send-log');
    await expect(log.getByRole('columnheader', { name: 'Status' })).toBeVisible();
    const [sw, cw] = await log.evaluate((el) => [el.scrollWidth, el.clientWidth]);
    expect(sw).toBeLessThanOrEqual(cw + 1);
  });

  test('a6-5: the draft Delete at rest has a visible border and red text at >= 4.5:1', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/#outreach');
    await slPick(page, 'outreach-app', appId);
    const item = page.getByTestId('contacts').locator('[data-contact-id]', { hasText: 'gail.longaddress@globex.example' });
    await item.getByTestId('draft-btn').click();
    await expect(page.getByTestId('draft-subject')).not.toHaveValue('');
    const del = page.getByTestId('draft-delete').locator('button[part="button"]');
    await expect(del).toBeVisible();
    const st = await del.evaluate((el) => {
      const cs = getComputedStyle(el);
      let bg = 'rgba(0, 0, 0, 0)';
      for (let n = el; n && /rgba\(0, 0, 0, 0\)|transparent/.test(bg); ) {
        bg = getComputedStyle(n).backgroundColor;
        n = n.parentElement ?? n.getRootNode().host;
      }
      return { color: cs.color, border: cs.borderTopColor, bad: getComputedStyle(document.documentElement).getPropertyValue('--bad').trim(), bg };
    });
    expect(st.border).not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    expect(st.color).toBe('rgb(239, 106, 106)'); // --bad (button-intents: a clearer red)
    expect(contrast(st.color, st.bg)).toBeGreaterThanOrEqual(4.5);
    // Armed it is still the filled red confirm (unchanged shared behaviour).
    await del.click();
    // Armed (polish p7-1): the question, Cancel, then the filled red action.
    await expect(page.getByTestId('draft-delete').locator('.q')).toHaveText('Delete?');
    // Polled: the button transitions its colours (--dur-fast).
    await expect.poll(() => del.evaluate((el) => getComputedStyle(el).color)).not.toBe('rgb(239, 106, 106)');
    await page.keyboard.press('Escape');
  });
});
