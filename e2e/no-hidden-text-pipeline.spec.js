// no-hidden-text, Pipeline (task 3.x; round-13 findings pipeline-1..4) in Brave, on a pristine server
// of its own seeded with the long-text workspace (e2e/long-text.helpers.js; FICTIONAL Jordan Sample):
// - pipeline-3/4: a card's company and job name never clip without a way to read them that works by
//   keyboard and touch too (hud-clamp: a focus tooltip on one line, Show more on two), not only a
//   native title on the header;
// - pipeline-1: the move and refresh error banners wrap a long path or URL inside their box (no text
//   past the border, nothing scrolls sideways);
// - pipeline-2: the "Why the Gmail check failed" tip wraps a long address and URL inside its box and
//   the viewport;
// at 1440, 1024 and 390, with the clippedText() probe (e2e/audit-probe.js) and no sideways scroll.
import { test, expect } from '@playwright/test';
import { useOwnServer } from './servers.helpers.js';
import { clippedText } from './audit-probe.js';
import { seedLongText, LONG } from './long-text.helpers.js';

const PORT = Number(process.env.HUD_NHT_PIPELINE_PORT || 9202);
useOwnServer(test, { port: PORT, name: 'nht-pipeline', env: { RESUME_TEST_SEED: '1' } });

const WIDTHS = [1440, 1024, 390];
const SHOTS = process.env.NHT_SHOTS || 'test-results/no-hidden-text-pipeline/';
/** A job name at the server's longest (120), not starting with the company (fictional). */
const LONG_JOB = 'Principal Frontend Engineer, Design Systems, Accessibility and Web Performance for the Payments and Checkout Platform EU';
/** A cause with a long unbroken path (fictional user). */
const LONG_CAUSE = 'database is locked: /Users/jordan.sample/Library/Application_Support/Bullmastiff/workspaces/default/tracker.sqlite3-wal (another process holds it)';
const LONG_GMAIL = `Gmail refused ${LONG.email}: see ${LONG.url}&visit_id=638700000000000000-1234567890`;

let template = '';

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000);
  const seeded = await seedLongText(request);
  template = seeded.template;
  expect(LONG_JOB.length).toBe(120);
  const before = await (await request.get(`/api/applications/${template}`)).json();
  const res = await request.patch(`/api/applications/${template}`, { data: { job: LONG_JOB, expect_job: before.job } });
  expect(res.ok(), await res.text()).toBeTruthy();
  // The template card on the board (Generated), so the move tests can use it.
  const moved = await request.patch(`/api/applications/${template}`, { data: { status: 'generated' } });
  expect(moved.ok()).toBeTruthy();
});

async function openPipeline(page, width) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto('/#pipeline');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('col-generated')).toBeVisible();
  await page.waitForTimeout(500);
}

/** In page: a native title on a card header is mouse-only; count it out so only real ways remain. */
function dropHeadTitles() {
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.matches('li.card .head')) el.removeAttribute('title');
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
}

/** In page: elements around `el` (up its shadow hosts) that now scroll sideways, plus the document. */
function sideways(el) {
  const out = [];
  let n = el;
  while (n) {
    if (n.nodeType === 1 && n.scrollWidth > n.clientWidth + 1) {
      const s = getComputedStyle(n);
      if (/(auto|scroll)/.test(s.overflowX)) out.push(`${n.tagName.toLowerCase()}${n.id ? `#${n.id}` : ''} ${n.scrollWidth}>${n.clientWidth}`);
    }
    n = n.parentNode instanceof ShadowRoot ? n.parentNode.host : n.parentElement || (n.getRootNode() instanceof ShadowRoot ? n.getRootNode().host : null);
  }
  const d = document.documentElement;
  if (d.scrollWidth > d.clientWidth + 1) out.push(`document ${d.scrollWidth}>${d.clientWidth}`);
  return out;
}

/** In page: how far the text of a banner (hud-error) runs past the banner's right edge. */
function bannerOverrun(host) {
  const box = host.shadowRoot.querySelector('.banner').getBoundingClientRect();
  const msg = host.shadowRoot.querySelector('.msg');
  const r = document.createRange();
  r.selectNodeContents(msg);
  const rects = [...r.getClientRects()];
  return Math.max(0, ...rects.map((x) => x.right - box.right), msg.scrollWidth - msg.clientWidth);
}

const pageScroll = (found) => found.filter((f) => f.path === 'document');

for (const width of WIDTHS) {
  test(`board @${width}: every card's company and job name can be read (keyboard and touch too)`, async ({ page }) => {
    await openPipeline(page, width);
    const tpl = page.locator(`li.card[data-app-id="${template}"]`);
    await expect(tpl).toBeVisible();
    await page.screenshot({ path: `${SHOTS}after-${width}-board.png` });
    await page.evaluate(dropHeadTitles);
    const found = await page.evaluate(clippedText, 'hud-stage-pipeline');
    expect(found.map((f) => `${f.path.split(' > ').slice(-2).join(' > ')} «${f.text.slice(0, 60)}»`)).toEqual([]);
    expect(pageScroll(await page.evaluate(clippedText))).toEqual([]);
    // The long job (120) on the template card: if it is cut, Show more reveals all of it.
    const role = tpl.locator('hud-clamp.role');
    await expect(role).toHaveCount(1);
    if ((await role.getAttribute('clipped')) !== null) {
      const more = role.getByRole('button', { name: 'Show more' });
      await expect(more).toBeVisible();
      const b = await more.boundingBox();
      expect(b.height).toBeGreaterThanOrEqual(24);
      await more.click();
      await expect(role).toHaveAttribute('expanded', '');
      await expect(role.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
      await tpl.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${SHOTS}after-${width}-card-expanded.png` });
    }
    // The card's accessible name names the company when the job name does not.
    const named = page.locator('li.card', { hasText: LONG.missionCompany }).first();
    if (await named.count()) {
      const label = await named.getAttribute('aria-label');
      expect(label).toContain(LONG.missionCompany);
    }
  });

  test(`move error @${width}: a long path wraps inside the banner, nothing scrolls sideways`, async ({ page }) => {
    await openPipeline(page, width);
    await page.route('**/api/applications/*', (route) =>
      route.request().method() === 'PATCH' ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: LONG_CAUSE }) }) : route.continue(),
    );
    const card = page.getByTestId('col-generated').locator(`[data-app-id="${template}"]`);
    await card.getByTestId('move-to').locator('button[slot="trigger"]').click();
    await page.getByRole('menuitem', { name: 'Applied' }).click();
    const err = page.getByTestId('move-error');
    await expect(err).toBeVisible();
    await expect(err).toContainText('tracker.sqlite3-wal');
    await page.unroute('**/api/applications/*');
    await err.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}after-${width}-move-error.png` });
    expect(await err.evaluate(bannerOverrun)).toBeLessThanOrEqual(1);
    expect(await err.evaluate(sideways)).toEqual([]);
    expect(await page.evaluate(clippedText, '[data-testid="move-error"]')).toEqual([]);
  });

  test(`refresh error @${width}: a long URL wraps inside the banner, nothing scrolls sideways`, async ({ page }) => {
    await openPipeline(page, width);
    await page.route('**/api/applications', (route) =>
      route.request().method() === 'GET' ? route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: `upstream ${LONG.url} failed` }) }) : route.continue(),
    );
    await page.evaluate(() => window.dispatchEvent(new Event('hud-refresh')));
    const err = page.getByTestId('refresh-error');
    await expect(err).toBeVisible();
    await page.unroute('**/api/applications');
    await err.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}after-${width}-refresh-error.png` });
    expect(await err.evaluate(bannerOverrun)).toBeLessThanOrEqual(1);
    expect(await err.evaluate(sideways)).toEqual([]);
  });

  test(`Gmail sync error tip @${width}: a long address and URL wrap inside the tip and the screen`, async ({ page }) => {
    await page.route('**/api/tracking', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const res = await route.fetch();
      const body = await res.json();
      body.settings = { ...body.settings, enabled: true, gmail_connected: true, last_error: LONG_GMAIL };
      await route.fulfill({ response: res, json: body });
    });
    await openPipeline(page, width);
    const tip = page.getByTestId('gmail-sync-error');
    await expect(tip).toBeVisible();
    await tip.locator('button').focus();
    await tip.locator('button').click();
    const body = tip.locator('sl-tooltip').locator('[part~="body"]');
    await expect(body).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}after-${width}-sync-error-tip.png` });
    const m = await body.evaluate((b) => {
      const r = b.getBoundingClientRect();
      return { sw: b.scrollWidth, cw: b.clientWidth, left: r.left, right: r.right, vw: document.documentElement.clientWidth };
    });
    expect(m.sw, 'text past the tip box').toBeLessThanOrEqual(m.cw + 1);
    expect(m.left).toBeGreaterThanOrEqual(0);
    expect(m.right).toBeLessThanOrEqual(m.vw + 1);
  });
}
