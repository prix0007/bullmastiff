// p4 T5: the fixes of UI audit round 5 (docs/ux-audits/2026-12-06-round-5.md), as checks in Brave.
// Layout findings are measured on the real page (happy-dom has no layout); state and wiring
// findings are covered by Vitest (frontend/test/round5.test.ts). Runs on the shared workspace, or
// on its own: it builds the application it needs through the API.
import { test, expect } from '@playwright/test';
import { connectFakeGmail, ensureAccount, ensureApplication } from './port-c.helpers.js';
import { slPick } from './sl.helpers.js';

const SHOTS = '../docs/ux-audits/shots/round-5-fixes/';

async function openMission(page, appId) {
  await page.addInitScript(() => {
    try {
      localStorage.removeItem('chatExpanded');
    } catch {
      /* storage unavailable */
    }
  });
  await page.goto('/#resumes');
  await page.locator(`[data-app-id="${appId}"]`).getByTestId('open-btn').click();
  await expect(page.getByTestId('pdf-preview')).toBeVisible();
}

const failGet = (error) => (route) =>
  route.request().method() === 'GET' ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error }) }) : route.continue();

/** Every role=alert under the view, through shadow roots: is it the one error component? */
async function alertsIn(page, viewTestId) {
  return page.evaluate((id) => {
    const out = [];
    const walk = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (el.getAttribute('role') === 'alert' && el.getClientRects().length) {
          let host = el;
          while (host && host.localName !== 'hud-error') host = host.parentNode instanceof ShadowRoot ? host.parentNode.host : host.parentElement;
          const field = el.classList.contains('field-error') || el.closest('.busy');
          out.push({ tag: el.localName, ok: !!host || !!field, text: (el.innerText || el.shadowRoot?.textContent || '').slice(0, 120) });
        }
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    const find = (root) => {
      const hit = root.querySelector(`[data-testid="${id}"]`);
      if (hit) return hit;
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) {
        const h = find(el.shadowRoot);
        if (h) return h;
      }
      return null;
    };
    const view = find(document);
    if (view) {
      walk(view);
      if (view.shadowRoot) walk(view.shadowRoot);
    }
    return out;
  }, viewTestId);
}

test.describe('p4 T5: UI audit round 5 fixes', () => {
  let appId;
  test.beforeAll(async ({ request }) => {
    test.setTimeout(150_000);
    await ensureAccount(request);
    appId = await ensureApplication(request);
  });

  // add-assistant 7.1: the chat is the global assistant: a side panel from 1024 (below, a drawer over
  // the page). From 1024 to 1279 the panel is narrower and the stage keeps 480px (integration, D1).
  for (const [w, h, minW] of [[1280, 800, 440], [1024, 768, 360]]) {
    test(`T1: at ${w}x${h} with the chat open, the PDF preview stays above the fold, at least ${minW}px wide, beside the chat`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await openMission(page, appId);
      await page.getByTestId('assistant-toggle').click();
      const chat = page.getByTestId('assistant-panel');
      await expect(chat).toBeVisible();
      const preview = page.getByTestId('pdf-preview');
      await expect.poll(async () => (await preview.boundingBox())?.y ?? 9999).toBeLessThan(h);
      await expect.poll(async () => (await preview.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(minW);
      const box = await preview.boundingBox();
      const c = await chat.boundingBox();
      expect(box.x + box.width).toBeLessThanOrEqual(c.x + 1);
      // Launch stays on the job-link row.
      const url = await page.getByTestId('url-input').boundingBox();
      const launch = await page.getByTestId('launch-btn').boundingBox();
      expect(Math.abs(launch.y - url.y)).toBeLessThan(8);
      // The Assistant button that closes it (the title bar's, remove-ask-claude-entry-points) is on screen too.
      const close = await page.getByTestId('assistant-toggle').boundingBox();
      expect(close.y).toBeLessThan(h);
      await page.screenshot({ path: `${SHOTS}${w}-t1-chat-open.png` });
    });
  }

  test('T2: a failed first load on every stage is the one error component, in plain words (no "HUD server")', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const cases = [
      ['#resumes', 'view-resumes', '**/api/applications'],
      ['#pipeline', 'view-pipeline', '**/api/applications'],
      ['#outreach', 'view-outreach', '**/api/outreach'],
      ['#inbox', 'view-inbox', '**/api/outreach'],
      ['#letters', 'view-letters', '**/api/letters'],
      ['#settings-sources', 'view-settings', '**/api/portals'],
      ['#settings-learning', 'view-settings', '**/api/learning/status'],
      ['#settings-saved', 'view-settings', '**/api/saved-searches'],
    ];
    for (const [hash, view, url] of cases) {
      const h = failGet('tracker locked (injected)');
      await page.route(url, h);
      await page.goto(`/${hash}`);
      await page.reload();
      await expect(page.getByTestId(view)).toBeVisible();
      await expect.poll(async () => (await alertsIn(page, view)).length, { message: hash }).toBeGreaterThan(0);
      const alerts = await alertsIn(page, view);
      for (const a of alerts) {
        expect(a.ok, `${hash}: ${a.tag} "${a.text}"`).toBe(true);
        expect(a.text, hash).not.toMatch(/HUD server/);
      }
      await page.unroute(url, h);
    }
  });

  test('T3: at 1024 the Missions error stacks Retry under the text, and Intel shows no zeros while missions are missing', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const h = failGet('tracker locked (injected)');
    await page.route('**/api/applications', h);
    await page.goto('/#resumes');
    const alert = page.getByTestId('missions-error');
    await expect(alert).toBeVisible();
    const retry = alert.getByRole('button', { name: 'Retry' });
    const cause = alert.locator('.cause, .msg').first();
    const [rb, cb] = [await retry.boundingBox(), await cause.boundingBox()];
    expect(rb.y).toBeGreaterThanOrEqual(cb.y + cb.height - 1);
    // The text gets the panel's width: at most 4 lines.
    expect(cb.height).toBeLessThanOrEqual(4 * 20);
    const funnel = page.getByTestId('intel-funnel');
    await expect(funnel).not.toContainText('0');
    await expect(funnel).toContainText('—');
    await page.screenshot({ path: `${SHOTS}1024-t3-resumes-error.png` });
    await page.unroute('**/api/applications', h);
  });

  test('T4: a failed search is said once (no status line), and a running search dims the rows on screen', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#jobs');
    const results = page.getByTestId('jobs-results');
    await page.getByTestId('jobs-query').fill('react');
    await page.getByTestId('jobs-search').click();
    await expect(results.locator('.job-row').first()).toBeVisible();
    let release;
    const held = new Promise((r) => (release = r));
    const hold = async (route) => {
      await held;
      await route.continue();
    };
    await page.route('**/api/jobs/search', hold);
    await page.getByTestId('jobs-query').fill('typescript');
    await page.getByTestId('jobs-search').click();
    await expect(page.getByTestId('jobs-searching')).toBeVisible();
    await expect(results).toHaveAttribute('data-stale', 'true');
    await expect(results).toHaveAttribute('aria-busy', 'true');
    const op = await results.locator('.job-row').first().evaluate((el) => getComputedStyle(el).opacity);
    expect(Number(op)).toBeLessThan(1);
    release();
    await expect(page.getByTestId('jobs-searching')).toHaveCount(0);
    await page.unroute('**/api/jobs/search', hold);
    const fail = (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'portals unreachable (injected)' }) });
    await page.route('**/api/jobs/search', fail);
    await page.getByTestId('jobs-query').fill('rust');
    await page.getByTestId('jobs-search').click();
    await expect(page.getByTestId('jobs-error')).toBeVisible();
    await expect(page.getByTestId('jobs-status')).not.toContainText('failed');
    await expect(page.getByTestId('jobs-status')).not.toContainText('rust');
    await page.unroute('**/api/jobs/search', fail);
  });

  // button-intents: a resting Delete is a red ghost (red text, no border, no fill); armed it is filled red.
  test('T6: a resting Delete is a quiet red ghost; hover keeps it red; armed is filled red', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    const del = page.locator(`[data-app-id="${appId}"]`).locator('hud-confirm-delete button[part="button"]');
    await expect(del).toBeVisible();
    const colors = await page.evaluate(() => {
      const s = getComputedStyle(document.documentElement);
      return { bad: s.getPropertyValue('--bad').trim(), muted: s.getPropertyValue('--muted').trim() };
    });
    const hex = (rgb) => '#' + rgb.match(/\d+/g).slice(0, 3).map((n) => Number(n).toString(16).padStart(2, '0')).join('');
    const rest = await del.evaluate((el) => ({ color: getComputedStyle(el).color, border: getComputedStyle(el).borderTopColor, bg: getComputedStyle(el).backgroundColor }));
    expect(hex(rest.color)).toBe(colors.bad);
    expect(rest.border).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    await expect(del).toHaveAttribute('aria-label', /Delete .*from the tracker/);
    await del.hover();
    await expect.poll(async () => hex(await del.evaluate((el) => getComputedStyle(el).color))).toBe(colors.bad);
    await del.click();
    // Armed (polish p7-1): the question "Delete?", Cancel, then the filled red action.
    await expect(page.locator(`[data-app-id="${appId}"]`).locator('hud-confirm-delete .q')).toHaveText('Delete?');
    await expect.poll(async () => hex(await del.evaluate((el) => getComputedStyle(el).backgroundColor))).toBe(colors.bad);
    await page.keyboard.press('Escape');
  });

  test('T7: the mission meta row never wraps; in-flight titles get two lines', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    const metas = page.locator('.mcard .meta');
    await expect(metas.first()).toBeVisible();
    for (const m of await metas.all()) expect(await m.evaluate((el) => getComputedStyle(el).flexWrap)).toBe('nowrap');
    // With the assistant open (the narrowest Missions column at 1440), the row still fits, and the
    // status select stays a readable target. (The per-resume chat count went with the old dock, 7.1.)
    await page.reload();
    await page.locator(`[data-app-id="${appId}"]`).getByTestId('open-btn').click();
    await page.getByTestId('assistant-toggle').click();
    await expect(page.getByTestId('assistant-panel')).toBeVisible();
    for (const m of await metas.all()) {
      const r = await m.evaluate((el) => ({ over: el.scrollWidth - el.clientWidth, sel: el.querySelector('sl-select').getBoundingClientRect().width }));
      expect(r.over).toBeLessThanOrEqual(1);
      expect(r.sel).toBeGreaterThanOrEqual(64);
    }
    await page.screenshot({ path: `${SHOTS}1440-t7-missions-chat-count.png` });
    const clamp = await page.evaluate(() => {
      const host = document.querySelector('hud-stage-resumes');
      for (const sheet of host.shadowRoot.adoptedStyleSheets) for (const r of sheet.cssRules) if (r.selectorText === '.pending .pj') return r.style.getPropertyValue('-webkit-line-clamp') || r.style.getPropertyValue('line-clamp');
      return '';
    });
    expect(clamp).toBe('2');
  });

  test('T8 + T12: the send confirm keeps Cancel beside it and the address as typed; the contact address does not break mid-address at 1024', async ({ page, request }) => {
    await connectFakeGmail(request);
    const contacts = (await (await request.get('/api/outreach')).json()).contacts ?? [];
    if (!contacts.some((c) => c.email === 'rita@globex.example')) {
      expect((await request.post('/api/contacts', { data: { app_id: appId, name: 'Rita Repulsa', email: 'rita@globex.example', role: 'Recruiter' } })).ok()).toBeTruthy();
    }
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/#outreach');
    await slPick(page, 'outreach-app', appId);
    const item = page.getByTestId('contacts').locator('[data-contact-id]', { hasText: 'rita@globex.example' });
    const email = item.locator('.email');
    await expect(email).toBeVisible();
    // One line: the buttons wrap before the address does.
    const lh = await email.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight) || 20);
    expect((await email.boundingBox()).height).toBeLessThan(lh * 1.6);
    await item.getByTestId('draft-btn').click();
    await expect(page.getByTestId('draft-subject')).not.toHaveValue('');
    await page.getByTestId('draft-send').click();
    const confirm = page.getByTestId('draft-send-confirm');
    await expect(confirm).toBeVisible();
    const obj = confirm.locator('.obj');
    await expect(obj).toHaveText('rita@globex.example');
    expect(await obj.evaluate((el) => getComputedStyle(el).textTransform)).toBe('none');
    const [cb, xb] = [await confirm.boundingBox(), await page.getByTestId('draft-cancel').boundingBox()];
    // The app-wide confirm (polish p7-1): Cancel, then the named action last, on one row.
    expect(cb.y).toBeLessThan(xb.y + xb.height);
    expect(cb.x).toBeGreaterThan(xb.x + xb.width - 1);
    // The row fits the panel: nothing is pushed past the viewport, and the page does not scroll sideways.
    expect(cb.x + cb.width).toBeLessThanOrEqual(1024);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024);
    await page.screenshot({ path: `${SHOTS}1024-t8-send-confirm.png` });
    await page.keyboard.press('Escape');
  });

  test('T9: drawer titles use the panel heading style; the drawer error is the banner with room under it', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const h = failGet('notifications store locked (injected)');
    await page.route('**/api/notifications', h);
    await page.goto('/#jobs');
    await page.getByTestId('notif-bell').click();
    const err = page.getByTestId('notif-error');
    await expect(err).toBeVisible();
    expect(await err.evaluate((el) => el.localName)).toBe('hud-error');
    expect(await err.evaluate((el) => el.getAttribute('variant'))).toBe('banner');
    expect(parseFloat(await err.evaluate((el) => getComputedStyle(el).marginBottom))).toBeGreaterThanOrEqual(16);
    const title = await page.evaluate(() => {
      const d = document.querySelector('hud-bell hud-drawer');
      const h2 = d.shadowRoot.querySelector('h2');
      const s = getComputedStyle(h2);
      return { tt: s.textTransform, ls: s.letterSpacing };
    });
    expect(title.tt).toBe('uppercase');
    await page.screenshot({ path: `${SHOTS}1440-t9-notifications-error.png` });
    await page.keyboard.press('Escape');
    await page.unroute('**/api/notifications', h);
  });

  test('T10: the tour card for step 3 sits below the whole command panel', async ({ page }) => {
    for (const [w, h] of [
      [1440, 900],
      [1024, 768],
    ]) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto('/#resumes');
      await page.getByTestId('tour-start').click();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      const card = page.getByTestId('tour-card');
      await expect(card).toContainText('Paste a job');
      const panel = await page.locator('[data-tour="command"]').boundingBox();
      await expect.poll(async () => (await card.boundingBox()).y).toBeGreaterThanOrEqual(panel.y + panel.height);
      await page.screenshot({ path: `${SHOTS}${w}-t10-tour-step3.png` });
      await page.keyboard.press('Escape');
    }
  });

  test('T11: with fewer than 3 applications Intel says the counts in words; bars from 3 up', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const stats = (by) => async (route) => {
      const resp = await route.fetch();
      const json = await resp.json();
      json.by_status = { generated: 0, applied: 0, interview: 0, offer: 0, rejected: 0, archived: 0, ...by };
      json.total = Object.values(by).reduce((a, b) => a + b, 0);
      await route.fulfill({ response: resp, json });
    };
    const two = stats({ generated: 1, interview: 1 });
    await page.route('**/api/stats', two);
    await page.goto('/#resumes');
    const funnel = page.getByTestId('intel-funnel');
    await expect(funnel).toContainText('1 generated · 1 interview');
    await expect(funnel.locator('.fbar')).toHaveCount(0);
    await page.unroute('**/api/stats', two);
    const four = stats({ generated: 3, applied: 1 });
    await page.route('**/api/stats', four);
    await page.reload();
    await expect(funnel.locator('.fbar').first()).toBeVisible();
    await page.unroute('**/api/stats', four);
  });

  test('T12: the line editor names the line in words, and Profile hides the line being edited', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openMission(page, appId);
    await page.getByTestId('doc-tab-edit').click();
    const skills = page.getByTestId('doc-lines').locator('.doc-line[data-line-id^="skillgroup/"]').first();
    if (await skills.count()) {
      await skills.click();
      const label = page.locator('.line-editor label');
      await expect(label).toBeVisible();
      await expect(label).not.toContainText(/skillgroup\//i);
      await expect(label).toContainText('comma-separated');
      await page.keyboard.press('Escape');
    }
    await page.goto('/#settings-profile');
    const item = page.locator('.pitem').first();
    await item.getByTestId('pitem-edit').click();
    await expect(item.getByTestId('pitem-text')).toBeVisible();
    await expect(item.locator('.ptext')).toBeHidden();
    await expect(item.getByTestId('pitem-edit')).toBeHidden();
    await item.getByRole('button', { name: 'Cancel' }).click();
    await expect(item.locator('.ptext')).toBeVisible();
    await expect(item.getByTestId('pitem-edit')).toBeFocused();
  });
});
