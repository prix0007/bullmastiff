// no-hidden-text 3.3 (round-13 findings resumes-1..8) in Brave, on a pristine server of its own
// seeded with the long-text workspace (e2e/long-text.helpers.js; FICTIONAL Jordan Sample data).
// At 1440, 1024 and 390 px, every Resumes surface from the round-13 audit shows its text whole or
// offers it (the clippedText() probe, D4), and nothing spills past its box or scrolls sideways:
// - resumes-1: the mission's company and role buttons wrap inside the detail pane (D2);
// - resumes-2: a long search chip stays in the Missions panel, its remove icon visible, its label
//   in a title; the page never scrolls sideways;
// - resumes-3: "Rebuild all stale (N · M hidden)" wraps inside the Missions column;
// - resumes-4: the open card's notes field gets a usable width, and the saved note a title;
// - resumes-5: every stage pill is visible (they wrap, nothing hides past a fade);
// - resumes-6: the full-screen viewer's title wraps instead of shrinking to "K.";
// - resumes-7: the "From Gmail" tag stays inside its card (on the tags line, the meta row keeps one line);
// - resumes-8: the company editor takes the whole header line.
// - review (resumes-9): Intel's skill names ("internationalization", "OpenTelemetry") wrap in their
//   80px column instead of running under the bar beside them.
import { test, expect } from '@playwright/test';
import { useOwnServer } from './servers.helpers.js';
import { clippedText } from './audit-probe.js';
import { seedLongText, LONG } from './long-text.helpers.js';

const PORT = Number(process.env.HUD_NHT_PORT || 9140);
useOwnServer(test, { port: PORT, name: 'nht-resumes', env: { RESUME_TEST_SEED: '1' } });
// Not serial: each test fails on its own (a failure restarts the worker, which seeds a new server).

const WIDTHS = [1440, 1024, 390];
const SHOTS = process.env.NHT_SHOTS || 'test-results/no-hidden-text-resumes';
const NOTE = 'Recruiter jordan.sample.recruiting.coordinator@talent.example.com called on Monday, follow up Friday';
const COMPANY = 'Konstellation Interplanetary Logistics and Supply Chain Orchestration Holdings';
const QUERY = 'Konstellation Interplanetary Logistics and Supply Chain Orchestration';
let seeded;

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000);
  seeded = await seedLongText(request);
  // The open mission: an 80-character company (the most a mission takes), the 40-character role and a long note.
  const r = await request.patch(`/api/applications/${seeded.template}`, { data: { company: COMPANY, role: LONG.role, notes: NOTE } });
  expect(r.ok(), await r.text()).toBeTruthy();
  // Every resume out of date (Rebuild all stale shows).
  const d = await request.put('/api/resume-defaults', { data: { options: { pages: 1 } } });
  expect(d.ok(), await d.text()).toBeTruthy();
});

async function open(page, width) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto('/#resumes');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('mission-log').locator('[data-app-id]').first()).toBeVisible();
  // The template mission (the newest build) is first in the list; open it.
  await page.locator(`[data-app-id="${seeded.template}"] [data-testid="open-btn"]`).click();
  await expect(page.getByTestId('detail-title')).toHaveText(LONG.app);
  await expect(page.getByTestId('company-btn')).toBeVisible();
  await page.waitForTimeout(300);
}

/**
 * In page: elements matching `sel` (through open shadow roots) whose text runs past their own box,
 * or whose box runs past the nearest ancestor matching `within`. Returns readable lines.
 * `lines: false` skips the line-box check (an ellipsed label with a title clips on purpose).
 */
function spills({ sel, within, lines = true }) {
  const all = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      all.push(el);
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
  const up = (n) => (n.parentNode && n.parentNode.nodeType === 11 ? n.parentNode.host : n.parentNode);
  const out = [];
  for (const el of all.filter((e) => e.matches(sel))) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const name = `${sel} "${(el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40)}"`;
    if (el.scrollWidth > el.clientWidth + 1) out.push(`${name}: text ${el.scrollWidth}px in a ${el.clientWidth}px box`);
    // The text's own line boxes must sit inside the element.
    const range = document.createRange();
    range.selectNodeContents(el);
    for (const b of lines ? range.getClientRects() : []) {
      if (b.width && (b.left < r.left - 1 || b.right > r.right + 1)) {
        out.push(`${name}: text ${Math.round(b.left)}..${Math.round(b.right)} outside ${Math.round(r.left)}..${Math.round(r.right)}`);
        break;
      }
    }
    if (within) {
      let box = up(el);
      while (box && box.nodeType === 1 && !box.matches(within)) box = up(box);
      if (box && box.nodeType === 1) {
        const c = box.getBoundingClientRect();
        if (r.left < c.left - 1 || r.right > c.right + 1) out.push(`${name}: ${Math.round(r.left)}..${Math.round(r.right)} past ${within} ${Math.round(c.left)}..${Math.round(c.right)}`);
      }
    }
  }
  return out;
}

/** In page: the Resumes stage, or a box around it, that scrolls sideways (the page or <main>). */
function sideways() {
  const out = [];
  const doc = document.documentElement;
  if (doc.scrollWidth > doc.clientWidth + 1) out.push(`document ${doc.scrollWidth}/${doc.clientWidth}`);
  const all = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      all.push(el);
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
  const stage = all.find((e) => e.localName === 'hud-stage-resumes');
  const up = (n) => (n.parentNode && n.parentNode.nodeType === 11 ? n.parentNode.host : n.parentNode);
  const inStage = (el) => {
    for (let n = el; n; n = up(n)) if (n === stage) return true;
    return false;
  };
  const around = new Set();
  for (let n = stage; n && n.nodeType === 1; n = up(n)) around.add(n);
  for (const el of all) {
    if (!(around.has(el) || inStage(el))) continue;
    const cs = getComputedStyle(el);
    if (!['auto', 'scroll'].includes(cs.overflowX)) continue;
    if (el.matches('iframe, textarea, pre, table, .table-wrap') || !el.getBoundingClientRect().width) continue;
    if (el.scrollWidth > el.clientWidth + 1) out.push(`${el.localName}.${String(el.className).split(' ')[0]}[${el.dataset?.testid || ''}] ${el.scrollWidth}/${el.clientWidth}`);
  }
  return out;
}

/** The probe on the stage (visualOnly). */
const stageProbe = (page) => page.evaluate(clippedText, { root: 'hud-stage-resumes', visualOnly: true });

for (const width of WIDTHS) {
  test(`${width}px: the open mission's list, card and header hide no text`, async ({ page }) => {
    await open(page, width);
    // resumes-1: company and role wrap inside the detail pane.
    for (const sel of ['.company-btn', '.role-btn']) {
      expect(await page.evaluate(spills, { sel, within: 'section.preview-panel' })).toEqual([]);
    }
    await expect(page.getByTestId('company-btn')).toContainText(COMPANY);
    // resumes-4: the open card's notes field has room to read a note, and the saved note a title.
    const card = page.locator(`[data-app-id="${seeded.template}"]`);
    const notes = card.locator('input.notes');
    await expect(notes).toHaveValue(NOTE);
    expect((await notes.boundingBox()).width).toBeGreaterThanOrEqual(150);
    await expect(notes).toHaveAttribute('title', NOTE);
    // resumes-3: "Rebuild all stale (64)" stays in the column.
    await expect(page.getByTestId('rebuild-all-stale')).toBeVisible();
    expect(await page.evaluate(spills, { sel: '[data-testid="rebuild-all-stale"]', within: 'section.panel' })).toEqual([]);
    // resumes-5: every stage pill is visible inside the filter bar (desktop: in the column).
    if (width >= 600) {
      const pills = page.locator('.mf-stages > *');
      expect(await pills.count()).toBeGreaterThanOrEqual(6);
      expect(await page.evaluate(spills, { sel: '.mf-stages > *', within: '.mf-stages' })).toEqual([]);
    }
    expect(await stageProbe(page)).toEqual([]);
    expect(await page.evaluate(sideways)).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/after-${width}-detail.png` });
  });

  test(`${width}px: a long search chip and "N hidden" stay in the Missions panel`, async ({ page }) => {
    await open(page, width);
    if (width < 600) await page.getByTestId('missions-filters-toggle').click();
    await page.getByTestId('missions-search').fill(QUERY);
    const chip = page.getByTestId('missions-chip').first();
    await expect(chip).toBeVisible();
    // The chip's label (ellipsed or not) can be read on hover.
    expect(await chip.getAttribute('title')).toContain(QUERY);
    expect(await page.evaluate(spills, { sel: '[data-testid="missions-chip"]', within: '.mfilter', lines: false })).toEqual([]);
    // Its remove icon is on screen, inside the panel.
    const icon = await chip.locator('sl-icon').boundingBox();
    const bar = await page.getByTestId('missions-filter').boundingBox();
    expect(icon.x + icon.width).toBeLessThanOrEqual(bar.x + bar.width + 1);
    expect(await page.evaluate(sideways)).toEqual([]);
    expect(await stageProbe(page)).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/after-${width}-search-chip.png` });

    // resumes-3: with every mission hidden, the label reads "(64 · 64 hidden)" and still fits.
    if (width < 600) await page.keyboard.press('Escape');
    const all = page.getByTestId('rebuild-all-stale');
    await expect(all).toContainText(/hidden/i);
    expect(await page.evaluate(spills, { sel: '[data-testid="rebuild-all-stale"]', within: 'section.panel' })).toEqual([]);
    expect(await page.evaluate(sideways)).toEqual([]);
  });

  test(`${width}px: the company editor, the viewer title and the From Gmail tag hide no text`, async ({ page }) => {
    // resumes-7: the template mission's last move came from Gmail (as the server would record it).
    await page.route('**/api/applications', async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const res = await route.fetch();
      const apps = await res.json();
      for (const a of apps) {
        if (a.id !== seeded.template) continue;
        const at = Date.now() - 60_000;
        a.events = [...(a.events ?? []), { kind: 'status', at_ms: at, detail: 'applied' }, { kind: 'gmail', at_ms: at, detail: `${LONG.subject} from ${LONG.email}` }];
      }
      await route.fulfill({ response: res, json: apps });
    });
    await open(page, width);
    const card = page.locator(`[data-app-id="${seeded.template}"]`);
    await expect(card.getByTestId('gmail-tag')).toBeVisible();
    // The tag sits with the card's tags (it ran past the card beside the status); the meta row and
    // the tags both stay inside the card.
    expect(await page.evaluate(spills, { sel: '.mcard .meta > *, .mcard .tags > *', within: '.mcard' })).toEqual([]);

    // resumes-8: the company editor gets the whole header line.
    await page.getByTestId('company-btn').click();
    const input = page.getByTestId('company-input');
    await expect(input).toBeFocused();
    const head = await page.locator('.detail-head').boundingBox();
    expect((await page.getByTestId('company-form').boundingBox()).width).toBeGreaterThanOrEqual(head.width * 0.9);
    await page.screenshot({ path: `${SHOTS}/after-${width}-company-edit.png` });
    await page.keyboard.press('Escape');

    // resumes-6: the viewer's title is readable (it wraps), never a sliver.
    await page.locator('body').click({ position: { x: 1, y: 1 } }).catch(() => {});
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('f');
    const viewer = page.getByTestId('viewer');
    await expect(viewer).toBeVisible();
    const title = viewer.locator('#viewer-title');
    await expect(title).toContainText(LONG.app);
    expect((await title.boundingBox()).width).toBeGreaterThanOrEqual(Math.min(240, width - 80));
    expect(await page.evaluate(spills, { sel: '#viewer-title', within: '.vbar' })).toEqual([]);
    expect(await page.evaluate(clippedText, { root: '[data-testid="viewer"]', visualOnly: true })).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/after-${width}-viewer.png` });
  });

  test(`${width}px: Intel's skill names never run under their bars`, async ({ page }) => {
    await open(page, width);
    const gaps = page.getByTestId('intel-gaps');
    await gaps.scrollIntoViewIfNeeded();
    await expect(gaps.locator('.frow').first()).toBeVisible();
    // Each term's text (its line boxes) ends before the bar or count beside it starts.
    const overlaps = await gaps.evaluate((g) =>
      [...g.querySelectorAll('.frow')].flatMap((row) => {
        const [term, next] = row.children;
        const range = document.createRange();
        range.selectNodeContents(term);
        const right = Math.max(...[...range.getClientRects()].map((b) => b.right));
        const left = next.getBoundingClientRect().left;
        return right > left + 1 ? [`${term.textContent.trim()}: text ends at ${Math.round(right)}, bar starts at ${Math.round(left)}`] : [];
      }),
    );
    expect(overlaps).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/after-${width}-intel.png` });
  });
}
