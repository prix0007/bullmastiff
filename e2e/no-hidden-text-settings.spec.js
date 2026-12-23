// no-hidden-text, Settings (task 3.x, round-13 findings settings-1 and settings-2), in Brave, on a
// pristine server of its own seeded with the long-text workspace (e2e/long-text.helpers.js;
// FICTIONAL Jordan Sample data):
// - every Settings tab at 1440, 1024 and 390: clippedText() finds no clipped text with no way to
//   read it, and nothing in the stage (nor the main pane) scrolls sideways (the tab strip excepted);
// - settings-1: a failed Gmail check whose error carries a long address and URL wraps inside the
//   Mission updates block (no sideways pane scroll, nothing past the panel edge);
// - settings-2: Audit log summaries with long unbroken URLs and addresses wrap, so the table fits
//   its box and the Result column (Failed) stays in view.
import { test, expect } from '@playwright/test';
import { useOwnServer } from './servers.helpers.js';
import { clippedText } from './audit-probe.js';
import { seedLongText, LONG } from './long-text.helpers.js';

const PORT = Number(process.env.HUD_NHT_PORT || 9220);
useOwnServer(test, { port: PORT, name: 'nht-settings', env: { RESUME_TEST_SEED: '1' } });

const SHOTS = process.env.NHT_SHOTS || 'test-results/no-hidden-text-settings/';
const WIDTHS = [1440, 1024, 390];
const TABS = ['account', 'profile', 'resume', 'connections', 'sources', 'preferences', 'saved', 'learning', 'privacy'];
const GMAIL_ERROR = `IMAP LOGIN failed for ${LONG.email} (authentication rejected); see ${LONG.url}`;

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000);
  await seedLongText(request);
});

/** A failed last check with a long error, and audit entries with long unbroken URLs and addresses. */
async function longStates(page) {
  await page.route(/\/api\/tracking$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    const body = await res.json();
    if (body.settings) Object.assign(body.settings, { last_error: GMAIL_ERROR, running: false, gmail_connected: true });
    await route.fulfill({ response: res, json: body });
  });
  await page.route(/\/api\/audit-log/, async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    const now = Date.now();
    const long = [
      { id: 900001, at_ms: now, kind: 'import', summary: `Fetched ${LONG.url}`, target: null, outcome: 'ok' },
      { id: 900002, at_ms: now - 1000, kind: 'send', summary: `Sent "${LONG.subject}" to ${LONG.email}`, target: null, outcome: 'failed' },
      { id: 900003, at_ms: now - 2000, kind: 'approval', summary: `Applied via ${LONG.url}&gh_src=northwind-quantum-logistics-careers-page`, target: null, outcome: 'pending' },
    ];
    body.entries = [...long, ...(body.entries || [])];
    await route.fulfill({ response: res, json: body });
  });
}

async function open(page, width, tab) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto(`/#settings-${tab}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator(`#stab-btn-${tab}`)).toHaveAttribute('aria-selected', 'true');
  await page.waitForTimeout(400);
}

/** In page: scroll boxes in the Settings stage (and the main pane) that scroll sideways. */
function sidewaysScroll() {
  const out = [];
  const all = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      all.push(el);
      if (el.shadowRoot && !el.localName.startsWith('sl-')) walk(el.shadowRoot);
    }
  };
  const app = document.querySelector('hud-app');
  walk(app.shadowRoot || app);
  for (const el of all) {
    if (el.getAttribute('role') === 'tablist') continue;
    const cs = getComputedStyle(el);
    if (!/(auto|scroll)/.test(cs.overflowX) && el.localName !== 'main') continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    if (el.scrollWidth > el.clientWidth + 1) out.push({ el: `${el.localName}.${[...el.classList].join('.')}`, scrollW: el.scrollWidth, clientW: el.clientWidth });
  }
  return out;
}

/** In page: the right edge of the deepest element matching `sel` and of its closest `.panel`. */
function edges(sel) {
  const all = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      all.push(el);
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
  const el = all.find((e) => e.matches(sel));
  if (!el) return null;
  let p = el;
  while (p && !(p.classList && p.classList.contains('panel'))) p = p.parentNode?.host && p.parentNode.nodeType === 11 ? p.parentNode.host : p.parentNode;
  return { right: el.getBoundingClientRect().right, scrollW: el.scrollWidth, clientW: el.clientWidth, panelRight: p ? p.getBoundingClientRect().right : null };
}

for (const width of WIDTHS) {
  test(`every Settings tab at ${width}: no clipped text with no way to read it, nothing scrolls sideways`, async ({ page }) => {
    test.setTimeout(180_000);
    await longStates(page);
    const report = {};
    for (const tab of TABS) {
      await open(page, width, tab);
      const clipped = await page.evaluate(clippedText, 'hud-stage-settings');
      const sideways = await page.evaluate(sidewaysScroll);
      if (clipped.length || sideways.length) report[tab] = { clipped, sideways };
      await page.screenshot({ path: `${SHOTS}after-${width}-${tab}.png`, fullPage: false });
    }
    expect(report, JSON.stringify(report, null, 1)).toEqual({});
  });
}

for (const width of WIDTHS) {
  test(`settings-1 at ${width}: a failed Gmail check with a long address and URL wraps in the panel`, async ({ page }) => {
    await longStates(page);
    await open(page, width, 'connections');
    const status = page.getByTestId('tracking-status');
    await expect(status).toContainText('Last check failed');
    await expect(status).toContainText(LONG.email);
    await status.scrollIntoViewIfNeeded();
    for (const sel of ['#tracking-status', '.tracking']) {
      const e = await page.evaluate(edges, sel);
      expect(e, sel).not.toBeNull();
      expect(e.scrollW, `${sel} overflows its own box`).toBeLessThanOrEqual(e.clientW + 1);
      expect(e.right, `${sel} runs past the panel edge`).toBeLessThanOrEqual(e.panelRight + 1);
    }
    expect(await page.evaluate(sidewaysScroll)).toEqual([]);
    expect(await page.evaluate(clippedText, 'hud-stage-settings')).toEqual([]);
    await status.screenshot({ path: `${SHOTS}after-${width}-gmail-tracking-error.png` }).catch(() => {});
    await page.screenshot({ path: `${SHOTS}after-${width}-gmail-tracking.png` });
  });

  test(`settings-2 at ${width}: audit summaries with long URLs wrap and Result stays in view`, async ({ page }) => {
    await longStates(page);
    await open(page, width, 'privacy');
    const rows = page.getByTestId('audit-row');
    await expect(rows.first()).toContainText('Fetched');
    const failed = rows.filter({ hasText: LONG.email }).locator('td.result');
    await expect(failed).toHaveText('Failed');
    await failed.scrollIntoViewIfNeeded();
    const wrap = await page.evaluate(edges, '.audit-wrap');
    if (wrap) expect(wrap.scrollW, 'the audit table is wider than its box').toBeLessThanOrEqual(wrap.clientW + 1);
    const res = await page.evaluate(edges, 'tr[data-testid="audit-row"] td.result');
    expect(res.right, 'Result runs past the panel edge').toBeLessThanOrEqual(res.panelRight + 1);
    expect(await page.evaluate(sidewaysScroll)).toEqual([]);
    expect(await page.evaluate(clippedText, 'hud-stage-settings')).toEqual([]);
    await page.screenshot({ path: `${SHOTS}after-${width}-audit.png` });
  });
}

// Review round (ECC): long values the seed does not reach, in Profile (a stored resume's file name),
// Job sources (an aggregator's error with a URL and an address) and Saved searches (a failed run and
// a back-off with a URL). Each pushed the main pane sideways (Profile at 1024 too).
const LONG_FILE = 'Jordan-Sample-Senior-Staff-Frontend-Platform-Engineer-Northwind-Quantum-Logistics-Resume-2026-final-v12.pdf';

async function moreLongStates(page) {
  const patch = (re, fn) =>
    page.route(re, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const res = await route.fetch();
      const body = await res.json();
      fn(body);
      await route.fulfill({ response: res, json: body });
    });
  await patch(/\/api\/profile\/sources$/, (b) => {
    b.imports = [{ id: 'nht-imp-1', file_name: LONG_FILE, kind: 'pdf', size: 182345, uploaded_ms: Date.now() - 86_400_000 }];
  });
  await patch(/\/api\/aggregators$/, (b) => {
    b.providers[0] = { ...b.providers[0], configured: true, status: 'error', message: `401 Unauthorized from ${LONG.url} for ${LONG.email}` };
  });
  await patch(/\/api\/saved-searches$/, (b) => {
    const now = Date.now();
    b.items = [
      {
        id: 'nht-saved-1',
        query: { q: LONG.title, location: 'Remote within the European Union, the United Kingdom or Switzerland', remote_only: true },
        interval_hours: 24,
        min_score: 60,
        enabled: true,
        next_run_ms: now + 3_600_000,
        last_run: { status: 'failed', new_count: 0, result_count: 0, note: `Fetch failed for ${LONG.url}`, started_ms: now - 60_000, finished_ms: now - 50_000 },
        backoff: [{ source: LONG.company, failures: 4, error: `HTTP 429 from ${LONG.url}`, retry_at_ms: now + 600_000 }],
      },
      ...(b.items || []),
    ];
  });
}

for (const width of WIDTHS) {
  test(`review at ${width}: a long stored resume name, aggregator error and saved search failure wrap or clip readably`, async ({ page }) => {
    await moreLongStates(page);
    const report = {};
    for (const tab of ['profile', 'sources', 'saved']) {
      await open(page, width, tab);
      const sideways = await page.evaluate(sidewaysScroll);
      const clipped = await page.evaluate(clippedText, { root: 'hud-stage-settings', visualOnly: true });
      if (sideways.length || clipped.length) report[tab] = { sideways, clipped };
    }
    expect(report, JSON.stringify(report, null, 1)).toEqual({});
  });
}

test('review: a cut stored resume name shows in full on keyboard focus', async ({ page }) => {
  await moreLongStates(page);
  await open(page, 390, 'profile');
  const name = page.locator('hud-clamp.ps-file-name').filter({ hasText: LONG_FILE });
  await expect(name).toHaveAttribute('clipped', '');
  await expect(name).toHaveAttribute('title', LONG_FILE);
  const stop = name.locator('[part="text"]');
  await stop.focus();
  await expect(stop).toBeFocused();
  await expect(name.locator('sl-tooltip')).toHaveAttribute('content', LONG_FILE);
  await expect(name.locator('sl-tooltip')).toHaveJSProperty('open', true);
});
