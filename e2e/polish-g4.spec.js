// polish-ui-components G4: Pipeline and Inbox geometry at 1440 and 390 (p3 audit). The demo data of
// the Pipeline and Inbox tutorials (sandbox) fills the board and the reply list, so the spec runs
// standalone and changes no real data.
import { test, expect } from '@playwright/test';
import { ensureReady, resetTutorials } from './tutorials.helpers.js';

const SHOTS = new URL('../docs/ux-audits/shots/polish-g4/', import.meta.url).pathname;

async function open(page, tutorial, size) {
  await page.setViewportSize(size);
  await page.goto('/#jobs');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await page.goto(`/#tutorial/${tutorial}`);
  await expect(page.getByTestId('tutorial-banner')).toBeVisible();
}

/** Geometry inside a stage's shadow root. */
const inStage = (page, tag, fn, arg) => page.locator(tag).evaluate(fn, arg);

test.describe('polish G4: Pipeline and Inbox', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });
  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
  });

  test('p3-1: below 600 the board is one column and Move to… and Open share a row', async ({ page }) => {
    await open(page, 'pipeline-board', { width: 390, height: 844 });
    await expect(page.locator('[data-tutorial="pipeline-card"]').first()).toBeVisible();
    const g = await inStage(page, 'hud-stage-pipeline', (host) => {
      const root = host.shadowRoot;
      const board = root.querySelector('.board');
      const cols = [...root.querySelectorAll('.board > .col')].map((c) => c.getBoundingClientRect());
      const rows = [...root.querySelectorAll('.card')].map((card) => {
        const [a, b] = [card.querySelector('[data-testid="move-to"] button'), card.querySelector('[data-testid="card-open"]')].map((e) => e.getBoundingClientRect());
        return Math.abs(a.top + a.height / 2 - (b.top + b.height / 2));
      });
      const b = board.getBoundingClientRect();
      return { xs: cols.map((r) => Math.round(r.left)), widths: cols.map((r) => Math.round(r.width)), board: Math.round(b.width), overflow: board.scrollWidth - board.clientWidth, rows };
    });
    expect(new Set(g.xs).size).toBe(1);
    for (const w of g.widths) expect(Math.abs(w - g.board)).toBeLessThanOrEqual(1);
    expect(g.overflow).toBeLessThanOrEqual(0);
    expect(g.rows.length).toBeGreaterThan(0);
    for (const d of g.rows) expect(d).toBeLessThan(2);
    await page.screenshot({ path: `${SHOTS}390-pipeline.png`, fullPage: true });
  });

  test('p3-7, p3-8: at 1440 the five columns, Rejected last, share one row and end on one edge, with one header style', async ({ page }) => {
    await open(page, 'pipeline-board', { width: 1440, height: 900 });
    await expect(page.locator('[data-tutorial="pipeline-card"]').first()).toBeVisible();
    const g = await inStage(page, 'hud-stage-pipeline', (host) => {
      const root = host.shadowRoot;
      const cols = [...root.querySelectorAll('.board > .col')];
      const h2s = cols.map((c) => c.querySelector('h2'));
      return {
        ids: cols.map((c) => c.dataset.testid),
        tops: cols.map((c) => Math.round(c.getBoundingClientRect().top)),
        bottoms: cols.map((c) => Math.round(c.getBoundingClientRect().bottom)),
        heights: h2s.map((h) => Math.round(h.getBoundingClientRect().height)),
        sizes: h2s.map((h) => getComputedStyle(h).fontSize),
        tracks: getComputedStyle(root.querySelector('.board')).gridTemplateColumns.split(' ').length,
      };
    });
    expect(g.ids.at(-1)).toBe('col-rejected');
    expect(g.tracks).toBe(5);
    expect(new Set(g.tops).size).toBe(1);
    expect(new Set(g.bottoms).size).toBe(1);
    expect(new Set(g.heights).size).toBe(1);
    expect(new Set(g.sizes).size).toBe(1);
    await page.screenshot({ path: `${SHOTS}1440-pipeline.png`, fullPage: true });
  });

  test('p3-2, p3-3, p3-4: at 390 Replies come first, a reply row stacks and its address is truncated', async ({ page }) => {
    await open(page, 'inbox', { width: 390, height: 844 });
    const inbox = page.getByTestId('view-inbox');
    await expect(inbox.locator('.reply').first()).toBeVisible();
    const g = await inStage(page, 'hud-stage-inbox', (host) => {
      const root = host.shadowRoot;
      const box = (sel) => root.querySelector(sel).getBoundingClientRect();
      const reply = root.querySelector('.reply');
      const r = reply.getBoundingClientRect();
      const from = reply.querySelector('.from');
      const fs = getComputedStyle(from);
      const overflowing = [...reply.querySelectorAll('*')].filter((e) => {
        const b = e.getBoundingClientRect();
        return b.width && (b.right > r.right + 0.5 || b.left < r.left - 0.5);
      }).length;
      const hint = box('[data-testid="replies-hint"]');
      const list = box('[data-testid="replies"]');
      return {
        replies: box('section[aria-labelledby="h-replies"]').top,
        sentiment: box('section[aria-labelledby="h-sentiment"]').top,
        ellipsis: fs.textOverflow,
        nowrap: fs.whiteSpace,
        overflowing,
        gap: list.top - hint.bottom,
      };
    });
    expect(g.replies).toBeLessThan(g.sentiment);
    expect(g.ellipsis).toBe('ellipsis');
    expect(g.nowrap).toBe('nowrap');
    expect(g.overflowing).toBe(0);
    expect(g.gap).toBeGreaterThanOrEqual(8);
    await page.screenshot({ path: `${SHOTS}390-inbox.png`, fullPage: true });
  });

  test('p3-5, p3-13, p3-17: at 1440 the panel headings match, every reply has the same border box, KPIs stay on one line', async ({ page }) => {
    await open(page, 'inbox', { width: 1440, height: 900 });
    const inbox = page.getByTestId('view-inbox');
    await expect(inbox.locator('.reply').first()).toBeVisible();
    await expect(inbox.locator('.kpi').first()).toBeVisible();
    const g = await inStage(page, 'hud-stage-inbox', (host) => {
      const root = host.shadowRoot;
      const hs = ['#h-replies', '#h-sentiment'].map((s) => root.querySelector(s).getBoundingClientRect().height);
      const borders = [...root.querySelectorAll('.reply')].map((e) => getComputedStyle(e).borderLeftWidth);
      const kpi = [...root.querySelectorAll('.kpi dd')].map((dd) => dd.getBoundingClientRect().height / parseFloat(getComputedStyle(dd).lineHeight));
      return { hs, borders, kpi };
    });
    expect(Math.abs(g.hs[0] - g.hs[1])).toBeLessThanOrEqual(1);
    expect(new Set(g.borders)).toEqual(new Set(['3px']));
    for (const lines of g.kpi) expect(lines).toBeLessThan(1.5);
    await page.screenshot({ path: `${SHOTS}1440-inbox.png`, fullPage: true });
  });
});
