// ats-align in Brave, on a pristine server of its own (RESUME_TEST_SEED=1): one real build of the
// FICTIONAL tests/fixtures profile (Jordan Sample), copied into two fictional missions with very long
// job names through POST /api/test/missions.
// - the ATS score heading shows the whole job name, on its own line, at 1440, 1280, 1024 and 400,
//   with nothing clipped and no sideways page scroll at 400;
// - the Resumes side panels use the compact padding; the Jobs panels keep the default;
// - the assistant's "Improve this match" chip (only in the panel) sends its prompt and the answer
//   names the real gaps and offers a rebuild.
// Screenshots go to SHOTS_DIR when it is set (the before/after check), else test-results/ats-align/.
import { test, expect } from '@playwright/test';
import { useOwnServer } from './servers.helpers.js';
import { GLOBEX_JD } from './port-c.helpers.js';
import { ensureReady } from './tutorials.helpers.js';

const PORT = Number(process.env.HUD_ATS_PORT || 7988);
useOwnServer(test, { port: PORT, name: 'ats', env: { RESUME_TEST_SEED: '1' } });
test.describe.configure({ mode: 'serial' });

const SHOTS = (process.env.SHOTS_DIR || 'test-results/ats-align').replace(/\/?$/, '/');
// Fictional companies only.
const LONG = {
  id: 'ats-long-words',
  job: 'Principal Staff Frontend Platform Engineer, Developer Experience · Quillfeather Interplanetary Logistics and Cartography Consortium Holdings International',
  company: 'Quillfeather Interplanetary Logistics and Cartography Consortium Holdings International',
  title: 'Principal Staff Frontend Platform Engineer, Developer Experience',
  status: 'generated',
  match_pct: 72,
  age_days: 0,
};
const UNBROKEN = {
  id: 'ats-long-token',
  job: 'Engineer · Supercalifragilisticexpialidocious-Analytics-And-Cartography-Holdings-Incorporated-Worldwide',
  company: 'Supercalifragilisticexpialidocious-Analytics-And-Cartography-Holdings-Incorporated-Worldwide',
  title: 'Engineer',
  status: 'generated',
  match_pct: 64,
  age_days: 1,
};
const WIDTHS = [1440, 1280, 1024, 400];

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000);
  await ensureReady(request);
  const res = await request.post('/api/runs', { data: { jd: GLOBEX_JD, job: 'Globex Platform Engineer' } });
  expect(res.ok()).toBeTruthy();
  const { run_id } = await res.json();
  await expect.poll(async () => (await (await request.get(`/api/runs/${run_id}`)).json()).status, { timeout: 200_000, intervals: [500] }).toBe('done');
  const template = (await (await request.get(`/api/runs/${run_id}`)).json()).app_id;
  const r = await request.post('/api/test/missions', { data: { from: template, missions: [LONG, UNBROKEN] } });
  expect(r.ok(), await r.text()).toBeTruthy();
});

async function openMission(page, width, m) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto('/#resumes');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('missions-search').fill(m.company.slice(0, 30));
  const card = page.getByTestId('mission-log').locator(`[data-app-id="${m.id}"]`);
  await card.getByTestId('open-btn').click();
  await expect(page.getByTestId('detail-title')).toContainText(m.title);
  const score = page.locator('[data-tour="score"]').first();
  await score.scrollIntoViewIfNeeded();
  return score;
}

/** What the ATS score heading shows of the job name: its text, and whether any of it is cut off. */
const headingFacts = (page) =>
  page.locator('hud-stage-resumes').evaluate((stage) => {
    const r = stage.shadowRoot;
    const panel = r.querySelector('[data-tour="score"]');
    const h2 = r.querySelector('#h-score');
    const chip = h2.querySelector('hud-chip');
    const inner = chip.shadowRoot.querySelector('[part="chip"]');
    const cs = getComputedStyle(inner);
    const box = (el) => el.getBoundingClientRect();
    const [p, h, c, label] = [box(panel), box(h2), box(chip), [...h2.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim())];
    let labelBottom = 0;
    if (label) {
      const range = document.createRange();
      range.selectNodeContents(label);
      labelBottom = range.getBoundingClientRect().bottom;
    }
    return {
      text: chip.textContent.trim(),
      whiteSpace: cs.whiteSpace,
      textOverflow: cs.textOverflow,
      innerFits: inner.scrollWidth <= inner.clientWidth + 1,
      chipFits: chip.scrollWidth <= chip.clientWidth + 1,
      h2Fits: h2.scrollWidth <= h2.clientWidth + 1,
      inPanel: c.left >= p.left - 1 && c.right <= p.right + 1,
      ownLine: c.top >= labelBottom - 1,
      tip: chip.closest('sl-tooltip')?.getAttribute('content') ?? null,
      h2Overflow: getComputedStyle(chip).overflow,
      height: c.height,
    };
  });

for (const width of WIDTHS) {
  test(`${width}: the ATS score heading shows the whole job name`, async ({ page }) => {
    for (const m of [LONG, UNBROKEN]) {
      const score = await openMission(page, width, m);
      await score.screenshot({ path: `${SHOTS}${width}-${m.id}-score.png` });
      if (m === LONG) await page.screenshot({ path: `${SHOTS}${width}-page.png` });
      const f = await headingFacts(page);
      expect(f.text).toBe(m.job);
      expect(f.whiteSpace).not.toBe('nowrap');
      expect(f.textOverflow).not.toBe('ellipsis');
      expect(f.h2Overflow).not.toBe('hidden');
      expect(f, JSON.stringify(f)).toMatchObject({ innerFits: true, chipFits: true, h2Fits: true, inPanel: true, ownLine: true, tip: null });
      if (width === 400) {
        const sideways = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(sideways).toBeLessThanOrEqual(0);
      }
    }
  });
}

test('the Headline readout wraps to two lines; the Resumes side panels are compact, Jobs keeps its padding', async ({ page }) => {
  await openMission(page, 1440, LONG);
  const s = await page.locator('hud-stage-resumes').evaluate((stage) => {
    const r = stage.shadowRoot;
    const dd = r.querySelector('[data-testid="gauge-headline"]');
    const cs = getComputedStyle(dd);
    const pad = (sel) => getComputedStyle(r.querySelector(sel)).paddingTop;
    return { clamp: cs.webkitLineClamp, white: cs.whiteSpace, overflowText: cs.textOverflow, score: pad('[data-tour="score"]'), conf: pad('section[aria-labelledby="h-conf"]'), missions: pad('[data-tour="missions"]') };
  });
  expect(s.clamp).toBe('2');
  expect(s.white).not.toBe('nowrap');
  expect([s.score, s.conf]).toEqual(['12px', '12px']);
  // Only the side panels: the missions panel keeps the default padding.
  expect(s.missions).toBe('16px');
  await page.goto('/#jobs');
  const jobsPad = await page.locator('hud-stage-jobs').evaluate((stage) => getComputedStyle(stage.shadowRoot.querySelector('.panel')).paddingTop);
  expect(jobsPad).toBe('16px');
});

test('"Improve this match" is in the assistant panel only, and its answer names the gaps and offers a rebuild', async ({ page }) => {
  await openMission(page, 1440, LONG);
  // Not on the page: no Ask Claude entry points (remove-ask-claude-entry-points).
  await expect(page.locator('hud-stage-resumes').getByText('Improve this match')).toHaveCount(0);
  await page.getByTestId('assistant-toggle').click();
  await expect(page.locator('hud-assistant')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('assistant-new').click();
  const chip = page.getByTestId('assistant-suggest').filter({ hasText: 'Improve this match' });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(page.getByTestId('assistant-user-msg').last()).toContainText('Improve this match');
  const card = page.getByTestId('assistant-card').last();
  await expect(card).toContainText(`Rebuild ${LONG.job}`, { timeout: 30_000 });
  await expect(page.locator('hud-assistant')).toContainText(/real gap|no gaps/i);
  await page.screenshot({ path: `${SHOTS}1440-improve-this-match.png` });
});
