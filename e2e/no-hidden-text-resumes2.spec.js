// no-hidden-text round 2 (Resumes and copy handoffs), in Brave, on a pristine server of its own
// seeded with the long-text workspace (e2e/long-text.helpers.js; FICTIONAL Jordan Sample data).
// At 1440, 1024 and 390 px:
// - detail-1: the open mission's company and role buttons wrap from the start edge (not nowrap and
//   centred like a .btn), grow in height, and keep every line inside the detail header;
// - detail-6: the open card's notes field keeps at least 8rem, even when its row is narrow;
// - copy: the Jobs Preferences drawer's clean state reads "Nothing filtered yet" on one line.
import { test, expect } from '@playwright/test';
import { useOwnServer } from './servers.helpers.js';
import { clippedText } from './audit-probe.js';
import { seedLongText, LONG } from './long-text.helpers.js';

const PORT = Number(process.env.HUD_NHT_PORT || 9540);
useOwnServer(test, { port: PORT, name: 'nht-resumes2', env: { RESUME_TEST_SEED: '1' } });

const WIDTHS = [1440, 1024, 390];
const SHOTS = process.env.NHT_SHOTS || 'test-results/no-hidden-text-resumes2';
/** The longest company (80) and role (80) a mission takes; fictional. */
const COMPANY = 'Konstellation Interplanetary Logistics and Supply Chain Orchestration Holdings';
const ROLE = 'Senior Staff Frontend Platform Engineer, Design Systems and Web Performance, EU';
const NOTE = 'Recruiter jordan.sample.recruiting.coordinator@talent.example.com called on Monday, follow up Friday';
let seeded;

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000);
  seeded = await seedLongText(request, { missions: 4 });
  const acct = await request.put('/api/account', { data: { name: 'Jordan Sample', email: 'jordan.sample@example.com', setup_done: true } });
  expect(acct.ok(), await acct.text()).toBeTruthy();
  const r = await request.patch(`/api/applications/${seeded.template}`, { data: { company: COMPANY, role: ROLE, notes: NOTE } });
  expect(r.ok(), await r.text()).toBeTruthy();
});

async function openMission(page, width) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto('/#resumes');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await page.locator(`[data-app-id="${seeded.template}"] [data-testid="open-btn"]`).click();
  await expect(page.getByTestId('detail-title')).toHaveText(LONG.app);
  await expect(page.getByTestId('company-btn')).toBeVisible();
  await page.waitForTimeout(300);
}

/** In page: a button's wrap styles, its line count and whether every line box sits in the header. */
function layout(btn) {
  const cs = getComputedStyle(btn);
  const r = btn.getBoundingClientRect();
  let head = btn;
  while (head && !(head.classList && head.classList.contains('detail-head'))) head = head.parentNode && head.parentNode.nodeType === 11 ? head.parentNode.host : head.parentNode;
  const h = head.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(btn);
  const boxes = [...range.getClientRects()].filter((b) => b.width);
  const tops = new Set(boxes.map((b) => Math.round(b.top)));
  const outside = boxes.filter((b) => b.left < r.left - 1 || b.right > r.right + 1 || b.left < h.left - 1 || b.right > h.right + 1).length;
  return {
    whiteSpace: cs.whiteSpace,
    justify: cs.justifyContent,
    align: cs.textAlign,
    lines: tops.size,
    outside,
    inHead: r.left >= h.left - 1 && r.right <= h.right + 1,
    // The first line starts at the button's start edge (plus padding and the icon), not centred.
    startGap: Math.round(Math.min(...boxes.map((b) => b.left)) - r.left),
    overflow: btn.scrollWidth > btn.clientWidth + 1,
  };
}

for (const width of WIDTHS) {
  test(`${width}px detail-1: the long company and role wrap from the start edge`, async ({ page }) => {
    await openMission(page, width);
    for (const id of ['company-btn', 'role-btn']) {
      const btn = page.getByTestId(id);
      await expect(btn).toContainText(id === 'company-btn' ? COMPANY : ROLE);
      const l = await btn.evaluate(layout);
      expect(l.whiteSpace, id).toBe('normal');
      // flex-start (Brave reports it as "flow-start"), never centred.
      expect(l.justify, id).toMatch(/start/);
      expect(['start', 'left'], id).toContain(l.align);
      expect(l.outside, id).toBe(0);
      expect(l.inHead, id).toBe(true);
      expect(l.overflow, id).toBe(false);
      expect(l.startGap, id).toBeLessThanOrEqual(40);
      // 80 characters never fit one line in the detail pane at 390.
      if (width < 600) expect(l.lines, id).toBeGreaterThanOrEqual(2);
    }
    expect(await page.evaluate(clippedText, { root: '.detail-head', visualOnly: true })).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/after-${width}-head.png` });
  });

  test(`${width}px detail-6: the notes field keeps at least 8rem, even in a narrow row`, async ({ page }) => {
    await openMission(page, width);
    const card = page.locator(`[data-app-id="${seeded.template}"]`);
    const notes = card.locator('input.notes');
    await expect(notes).toHaveValue(NOTE);
    const rem = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
    expect((await notes.boundingBox()).width).toBeGreaterThanOrEqual(8 * rem - 1);
    // Squeeze the row (as a crowded card would): the notes still keep 8rem and the row wraps
    // instead of pushing anything past the card.
    const m = await notes.evaluate((el) => {
      const row = el.parentElement;
      row.style.width = '200px';
      const w = el.getBoundingClientRect().width;
      const over = row.scrollWidth > row.clientWidth + 1;
      row.style.width = '';
      return { w, over, minWidth: getComputedStyle(el).minWidth };
    });
    expect(m.w).toBeGreaterThanOrEqual(8 * rem - 1);
    expect(parseFloat(m.minWidth)).toBeGreaterThanOrEqual(8 * rem - 1);
    expect(m.over).toBe(false);
    await expect(notes).toHaveAttribute('title', NOTE);
    await page.screenshot({ path: `${SHOTS}/after-${width}-notes.png` });
  });

  test(`${width}px copy: the Jobs Preferences clean state is one short line`, async ({ page }) => {
    await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
    await page.goto('/#jobs');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await page.getByTestId('jobs-prefs-open').click();
    const state = page.getByTestId('prefs-state');
    await expect(state).toHaveText('Nothing filtered yet');
    await page.waitForTimeout(300);
    const m = await state.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const tops = new Set([...range.getClientRects()].filter((b) => b.width).map((b) => Math.round(b.top)));
      return { lines: tops.size, sw: el.scrollWidth, cw: el.clientWidth };
    });
    expect(m.lines).toBe(1);
    expect(m.sw).toBeLessThanOrEqual(m.cw + 1);
    await page.screenshot({ path: `${SHOTS}/after-${width}-prefs-state.png` });
  });
}
