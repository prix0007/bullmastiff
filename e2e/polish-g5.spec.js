// Polish G5 (Outreach and Letters) in Brave: the p4 layout findings measured at 1440, 1024 and 390.
// p4-1 recommender rows wrap their actions under the text at 390 (like contact rows), p4-2 contact
// actions share one right edge, p4-4 the pickers are sl-selects, p4-6 the Letters order at 1024,
// p4-11 the 390 draft actions, p4-12 a selected letter differs from a hovered one.
import { test, expect } from '@playwright/test';
import { connectFakeGmail, ensureAccount, ensureApplication } from './port-c.helpers.js';
import { slPick } from './sl.helpers.js';

const SHOTS = new URL('../docs/ux-audits/shots/polish/', import.meta.url).pathname;
const LONG = { name: 'Morgan Riley-Castellanos', email: 'morgan.rc.g5@longcompanyname-example.org', title: 'Principal Staff Software Engineer', org: 'Very Long Organization Name Incorporated', relationship: 'peer reviewer on the design system', known_since: '2021', notes: '', evidence: [] };
const LONG_CONTACT = { name: 'Bartholomew Featherstonehaugh-Smythe', email: 'bartholomew.featherstonehaugh-smythe.engineering@globex-corporation.example', role: 'Director of Platform Engineering' };

const box = (loc) => loc.boundingBox();

test.describe.serial('polish g5: Outreach and Letters', () => {
  let appId;
  let recId;

  test.beforeAll(async ({ request }) => {
    test.setTimeout(150_000);
    await ensureAccount(request);
    appId = await ensureApplication(request);
    await connectFakeGmail(request);
    const ov = await (await request.get('/api/outreach')).json();
    for (const c of [LONG_CONTACT, { name: 'Sam Lee', email: 'sam.g5@globex.example', role: '' }]) {
      if (!(ov.contacts ?? []).some((x) => x.email === c.email)) expect((await request.post('/api/contacts', { data: { app_id: appId, ...c } })).ok()).toBeTruthy();
    }
    const letters = await (await request.get('/api/letters')).json();
    let rec = (letters.recommenders ?? []).find((r) => r.email === LONG.email);
    if (!rec) {
      const bullets = await (await request.get('/api/profile/bullets')).json();
      const res = await request.post('/api/recommenders', { data: { ...LONG, evidence: bullets.slice(0, 2).map((b) => b.id) } });
      expect(res.ok()).toBeTruthy();
      rec = await res.json();
      rec = rec.recommender ?? rec;
    }
    recId = rec.id;
    for (const app of [null, appId]) {
      if (!(letters.letters ?? []).some((l) => l.recommender_id === recId && (l.app_id ?? null) === app)) {
        const res = await request.post('/api/letters/generate', { data: { recommender_id: recId, app_id: app } });
        expect(res.ok(), await res.text()).toBeTruthy();
      }
    }
  });

  // Leave the workspace as found: later specs in the shard expect their own contact first (port-c).
  test.afterAll(async ({ request }) => {
    const ov = await (await request.get('/api/outreach')).json();
    for (const c of ov.contacts ?? []) if ([LONG_CONTACT.email, 'sam.g5@globex.example'].includes(c.email)) await request.delete(`/api/contacts/${c.id}`);
    if (recId) await request.delete(`/api/recommenders/${recId}`);
  });

  test('p4-2 + p4-4: contact actions share one right edge at 1440 and 1024; the Application picker is an sl-select', async ({ page }) => {
    for (const [w, h] of [[1440, 900], [1024, 768]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto('/#outreach');
      await slPick(page, 'outreach-app', appId);
      const rows = page.getByTestId('contacts').locator('[data-contact-id]');
      await expect(rows.first()).toBeVisible();
      const edges = [];
      for (let i = 0; i < (await rows.count()); i++) {
        const r = rows.nth(i);
        const acts = await box(r.locator('.row-acts'));
        const item = await box(r);
        edges.push(Math.round(acts.x + acts.width - (item.x + item.width)));
      }
      expect(new Set(edges).size, `${w}: ${edges}`).toBe(1);
      await page.screenshot({ path: `${SHOTS}${w}-g5-contacts.png` });
    }
  });

  test('p4-1: at 390 a recommender row wraps its actions under the text, the text keeps the row width', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/#letters');
    const item = page.getByTestId('recommenders').locator(`[data-rec-id="${recId}"]`);
    await expect(item).toBeVisible();
    const [ib, wb, ab] = [await box(item), await box(item.locator('.who')), await box(item.locator('.row-acts'))];
    expect(wb.width).toBeGreaterThan(ib.width * 0.8);
    expect(ab.y).toBeGreaterThanOrEqual(wb.y + wb.height - 1);
    expect(ab.x + ab.width).toBeLessThanOrEqual(ib.x + ib.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await item.screenshot({ path: `${SHOTS}390-g5-recommender.png` });
  });

  test('p4-6: at 1024 Letters reads Recommenders, Letter, All letters, then Add recommender', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/#letters');
    const view = page.getByTestId('view-letters');
    await expect(view.locator('#h-recs')).toBeVisible();
    const ys = [];
    for (const id of ['#h-recs', '#h-letter', '#h-letters', '#h-recform']) ys.push((await box(view.locator(id))).y);
    expect(ys, `${ys}`).toEqual([...ys].sort((a, b) => a - b));
  });

  test('p4-4 + p4-12: the Recommender picker is an sl-select; a selected letter differs from a hovered one', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#letters');
    await slPick(page, 'letter-rec', recId);
    await expect(page.getByTestId('letter-generate')).toContainText(/Open draft|Draft letter/);
    const items = page.getByTestId('letters-list').locator('[data-letter-id]');
    await expect(items.first()).toBeVisible();
    await items.first().click();
    await expect(page.getByTestId('letter-body')).toBeVisible();
    const look = (loc) => loc.evaluate((el) => { const s = getComputedStyle(el); return `${s.borderColor}|${s.backgroundColor}|${s.boxShadow}`; });
    const selected = await look(items.first());
    expect(await items.count()).toBeGreaterThanOrEqual(2);
    const rest = await look(items.nth(1));
    await items.nth(1).hover();
    const hovered = await look(items.nth(1));
    expect(hovered).not.toBe(rest);
    expect(hovered).not.toBe(selected);
  });

  test('p4-11: at 390 the draft actions fit, Send spans the row, and Delete is not alone at the left', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/#outreach');
    await slPick(page, 'outreach-app', appId);
    await page.getByTestId('contacts').locator('[data-contact-id]', { hasText: 'sam.g5@globex.example' }).getByTestId('draft-btn').click();
    await expect(page.getByTestId('draft-subject')).not.toHaveValue('');
    const ed = await box(page.getByTestId('draft-editor'));
    const send = await box(page.getByTestId('draft-send'));
    expect(send.width).toBeGreaterThan(ed.width * 0.9);
    for (const id of ['draft-save', 'draft-polish', 'draft-send']) {
      const b = await box(page.getByTestId(id));
      expect(b.x + b.width, id).toBeLessThanOrEqual(ed.x + ed.width + 1);
    }
    const del = await box(page.getByTestId('draft-delete'));
    expect(del.x + del.width).toBeGreaterThan(ed.x + ed.width - 2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.getByTestId('draft-editor').screenshot({ path: `${SHOTS}390-g5-draft.png` });
  });
});
