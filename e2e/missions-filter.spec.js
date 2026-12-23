// missions-filter in Brave, on a pristine server of its own (RESUME_TEST_SEED=1) so the shared server's
// lists stay small: one real build of the FICTIONAL tests/fixtures profile, copied into 129 more
// fictional missions through POST /api/test/missions (then 300 for the render budget).
// - the stage filter, its chip, the hash, a reload, Clear filters, the empty state;
// - 1440: the list scrolls on its own, the filter bar stays put and the page does not scroll;
// - Go to item (an assistant card) grows the list to a far-down mission and scrolls it into view;
// - ↓/↑ move through the cards; the scroll position survives a stage switch; a filter scrolls to top;
// - 390: the filter bar is sticky, the filters fold into "Filters (N)", Esc closes the popover;
// - the assistant's "Show my interviews" chip filters the list;
// - render budget with 300 missions;
// - the "Filter your missions" tutorial, which leaves the learner's own filter as it was.
import { test, expect } from '@playwright/test';
import { useOwnServer } from './servers.helpers.js';
import { GLOBEX_JD } from './port-c.helpers.js';
import { ensureReady, walkTutorial, expectCleanedUp } from './tutorials.helpers.js';

const PORT = Number(process.env.HUD_MISSIONS_PORT || 7987);
useOwnServer(test, { port: PORT, name: 'missions', env: { RESUME_TEST_SEED: '1' } });
test.describe.configure({ mode: 'serial' });

const SHOTS = 'test-results/missions-filter/';
const STAGES = ['generated', 'applied', 'interview', 'offer', 'rejected', 'archived'];
const COMPANIES = ['Acme Widgets', 'Globex', 'Initech', 'Zenith Labs', 'Hooli', 'Umbrella Works', 'Stark Ledger', 'Wayne Freight', 'Pied Piper', 'Soylent Foods', 'Tyrell Robotics', 'Cyberdyne Data', 'Wonka Sweets', 'Gringotts Pay', 'Oceanic Air', 'Vandelay Imports', 'Dunder Paper', 'Prestige Media', 'Monarch Labs', 'Nakatomi Trading', 'Bluth Homes', 'Krusty Kitchens', 'Duff Brewing', 'Gekko Capital', 'Sirius Cyber', 'Aperture Optics', 'Black Mesa Energy', 'Massive Dynamic', 'Hanso Research', 'Oscorp Bio', 'Quillfeather Press'];
const ROLES = ['Frontend Engineer', 'Platform Engineer', 'Design Systems Lead', 'Staff Engineer', 'Data Engineer', 'Product Engineer', 'Web Developer', 'UI Engineer', 'Growth Engineer', 'Mobile Engineer', 'Site Reliability Engineer', 'Developer Advocate', 'Engineering Manager'];
const seedOf = (i) => ({ id: `seed-${String(i).padStart(3, '0')}`, job: `${ROLES[i % ROLES.length]} · ${COMPANIES[i % COMPANIES.length]}`, company: COMPANIES[i % COMPANIES.length], title: ROLES[i % ROLES.length], status: STAGES[i % 6], match_pct: 40 + ((i * 7) % 55), age_days: i });
const FAR = seedOf(110); // an interview, about the 93rd mission of the default list

let template;

async function seed(request, from, to) {
  const missions = [];
  for (let i = from; i <= to; i++) missions.push(seedOf(i));
  const r = await request.post('/api/test/missions', { data: { from: template, missions } });
  expect(r.ok(), await r.text()).toBeTruthy();
}

async function open(page, width, hash = '#resumes') {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('mission-log').locator('[data-app-id]').first()).toBeVisible();
}

const list = (page) => page.getByTestId('mission-log');
const cards = (page) => list(page).locator('[data-app-id]');
const toggle = (page, stage) => page.locator(`[data-testid="missions-stage"][data-stage="${stage}"]`);

/** The card is (or soon is: cards just rendered settle) inside the list's visible box. */
async function expectInView(page, id) {
  await expect
    .poll(async () => {
      const [box, lb] = [await list(page).locator(`[data-app-id="${id}"]`).boundingBox(), await list(page).boundingBox()];
      if (!box || !lb) return `${id} is not rendered`;
      return box.y >= lb.y - 1 && box.y + Math.min(box.height, 40) <= lb.y + lb.height + 1 ? 'in view' : `${id} at ${box.y}, list ${lb.y}-${lb.y + lb.height}`;
    })
    .toBe('in view');
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000);
  await ensureReady(request);
  const res = await request.post('/api/runs', { data: { jd: GLOBEX_JD, job: 'Globex Platform Engineer' } });
  expect(res.ok()).toBeTruthy();
  const { run_id } = await res.json();
  await expect.poll(async () => (await (await request.get(`/api/runs/${run_id}`)).json()).status, { timeout: 200_000, intervals: [500] }).toBe('done');
  template = (await (await request.get(`/api/runs/${run_id}`)).json()).app_id;
  await seed(request, 1, 129);
  expect((await (await request.get('/api/applications')).json()).length).toBe(130);
});

test('1440: filter by stage, a chip, the hash, a reload, Clear filters and the empty state', async ({ page }) => {
  await open(page, 1440);
  const counts = await (await page.request.get('/api/stats')).json();
  await expect(page.getByTestId('missions-archived')).toContainText(`Show archived (${counts.by_status.archived})`);
  await expect(toggle(page, 'interview')).toContainText(String(counts.by_status.interview));
  await toggle(page, 'interview').click();
  await expect(toggle(page, 'interview')).toHaveAttribute('aria-pressed', 'true');
  await expect(cards(page)).toHaveCount(counts.by_status.interview);
  await expect(page.getByTestId('missions-chip')).toHaveText(['Stage: Interview']);
  await expect(page).toHaveURL(/#resumes\?stage=interview$/);
  await page.screenshot({ path: `${SHOTS}1440-interview.png` });
  await page.reload();
  await expect(cards(page)).toHaveCount(counts.by_status.interview);
  await page.getByTestId('missions-search').fill('no company is called this');
  await expect(page.getByTestId('missions-empty')).toContainText('No missions match these filters');
  await page.getByTestId('missions-empty').getByRole('button', { name: 'Clear filters' }).click();
  await expect(page.getByTestId('missions-chip')).toHaveCount(0);
  await expect(page).toHaveURL(/#resumes$/);
  await expect(cards(page)).toHaveCount(50);
  await expect(page.getByTestId('missions-more')).toBeVisible();
});

test('1440: the list scrolls on its own; the filter bar stays and the page does not scroll', async ({ page }) => {
  await open(page, 1440);
  const m = await list(page).evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight, ob: getComputedStyle(el).overscrollBehaviorY, oy: getComputedStyle(el).overflowY }));
  expect(m.sh).toBeGreaterThan(m.ch + 200);
  expect(m.ob).toBe('contain');
  expect(m.oy).toBe('auto');
  // The list ends at the viewport's bottom.
  const lb = await list(page).boundingBox();
  expect(lb.y + lb.height).toBeLessThanOrEqual(900);
  expect(lb.y + lb.height).toBeGreaterThan(900 - 48);
  const barBefore = await page.getByTestId('missions-filter').boundingBox();
  await list(page).hover();
  await page.mouse.wheel(0, 3000);
  await expect.poll(() => list(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(1000);
  await expect(page.getByTestId('missions-filter')).toBeInViewport();
  expect((await page.getByTestId('missions-filter').boundingBox()).y).toBeCloseTo(barBefore.y, 0);
  // Wheeling the list never scrolls the page, and 130 cards do not make the page longer: it scrolls
  // only as far as the large PDF preview needs (its own min height), as with one mission.
  const main = await page.locator('main').evaluate((el) => ({ top: el.scrollTop, sh: el.scrollHeight }));
  expect(main.top).toBe(0);
  await page.getByTestId('missions-search').fill(FAR.job);
  await expect(cards(page)).toHaveCount(1);
  const one = await page.locator('main').evaluate((el) => el.scrollHeight);
  expect(main.sh).toBeLessThanOrEqual(one + 400);
  await page.getByTestId('missions-search').fill('');
  await expect(cards(page)).toHaveCount(50);
  await list(page).evaluate((el) => (el.scrollTop = 1500));
  await expect(page.locator('[data-testid="mission-log-wrap"]')).toHaveAttribute('data-more-above', 'true');
  await page.screenshot({ path: `${SHOTS}1440-scrolled.png` });
  // The scroll position is kept across a stage switch; a filter change goes back to the top.
  const at = await list(page).evaluate((el) => el.scrollTop);
  await page.goto('/#jobs');
  await expect(page.locator('hud-stage-jobs')).toBeVisible();
  await page.goto('/#resumes');
  await expect.poll(() => list(page).evaluate((el) => el.scrollTop)).toBe(at);
  await toggle(page, 'applied').click();
  await expect.poll(() => list(page).evaluate((el) => el.scrollTop)).toBe(0);
});

test('1440: Go to item grows the list to a far-down mission and scrolls it into view; ↓ and ↑ move through it', async ({ page }) => {
  await open(page, 1440);
  // Open the far mission through the search, ask for a card about it, then clear the filters.
  await page.getByTestId('missions-search').fill(FAR.job);
  await expect(cards(page)).toHaveCount(1);
  await cards(page).first().getByTestId('open-btn').click();
  await expect(page.getByTestId('detail-title')).toContainText(FAR.job);
  await page.getByTestId('assistant-toggle').click();
  await expect(page.locator('hud-assistant')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('assistant-input').fill('Delete this resume');
  await page.getByTestId('assistant-send').click();
  const card = page.getByTestId('assistant-card').last();
  await expect(card.getByTestId('assistant-goto')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('missions-clear').click();
  await expect(cards(page)).toHaveCount(50);
  await cards(page).first().getByTestId('open-btn').click();
  await expect(list(page).locator(`[data-app-id="${FAR.id}"]`)).toHaveCount(0);
  await card.getByTestId('assistant-goto').click();
  await expect(list(page).locator(`[data-app-id="${FAR.id}"]`)).toHaveClass(/active/);
  await expectInView(page, FAR.id);
  await page.screenshot({ path: `${SHOTS}1440-goto-far.png` });
  // Keyboard: ↓ from the far card moves focus to the next card, ↑ comes back.
  await page.getByTestId('assistant-close').click().catch(() => {});
  const farOpen = list(page).locator(`[data-app-id="${FAR.id}"] [data-testid="open-btn"]`);
  await farOpen.focus();
  await page.keyboard.press('ArrowDown');
  const next = await page.evaluate(() => {
    const s = document.querySelector('hud-app')?.querySelector('hud-stage-resumes');
    return s?.shadowRoot?.activeElement?.closest('[data-app-id]')?.getAttribute('data-app-id');
  });
  expect(next).not.toBe(FAR.id);
  await expectInView(page, next);
  await page.keyboard.press('ArrowUp');
  await expect(farOpen).toBeFocused();
  for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowDown');
  const focused = await page.evaluate(() => document.querySelector('hud-stage-resumes')?.shadowRoot?.activeElement?.closest('[data-app-id]')?.getAttribute('data-app-id'));
  await expectInView(page, focused);
});

test('390: the bar is sticky, the filters fold into Filters (N), Esc closes the popover', async ({ page }) => {
  await open(page, 390);
  const btn = page.getByTestId('missions-filters-toggle');
  await expect(btn).toBeVisible();
  await expect(toggle(page, 'interview')).toBeHidden();
  await btn.click();
  await expect(btn).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle(page, 'interview')).toBeVisible();
  await toggle(page, 'interview').click();
  await expect(btn).toContainText('Filters (1)');
  await page.screenshot({ path: `${SHOTS}390-popover.png` });
  await page.keyboard.press('Escape');
  await expect(btn).toHaveAttribute('aria-expanded', 'false');
  await expect(btn).toBeFocused();
  await btn.click();
  await toggle(page, 'all').click();
  await page.keyboard.press('Escape');
  // The list scrolls inside the page; scrolled down, the bar sticks at the top of the page.
  const m = await list(page).evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight, ob: getComputedStyle(el).overscrollBehaviorY }));
  expect(m.sh).toBeGreaterThan(m.ch);
  expect(m.ob).toBe('contain');
  await page.locator('main').evaluate((el) => el.scrollBy(0, 800));
  const [bar, main] = [await page.getByTestId('missions-filter').boundingBox(), await page.locator('main').boundingBox()];
  expect(Math.abs(bar.y - main.y)).toBeLessThanOrEqual(2);
  await list(page).evaluate((el) => (el.scrollTop = 1500));
  await expect(page.getByTestId('missions-filter')).toBeInViewport();
  await page.screenshot({ path: `${SHOTS}390-scrolled.png` });
});

test('the assistant chip "Show my interviews" filters the list', async ({ page }) => {
  await open(page, 1440);
  await page.getByTestId('assistant-toggle').click();
  await expect(page.locator('hud-assistant')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('assistant-new').click();
  await page.getByTestId('assistant-suggest').filter({ hasText: 'Show my interviews' }).click();
  const card = page.getByTestId('assistant-card').last();
  await expect(card).toContainText('Show missions: Interview', { timeout: 30_000 });
  await card.getByTestId('assistant-accept').click();
  await expect(page.getByTestId('missions-chip')).toHaveText(['Stage: Interview']);
  const counts = await (await page.request.get('/api/stats')).json();
  await expect(cards(page)).toHaveCount(counts.by_status.interview);
});

test('300 missions: the first 50 render and a filter change stay within budget', async ({ page, request }) => {
  await seed(request, 130, 299);
  expect((await (await request.get('/api/applications')).json()).length).toBe(300);
  await open(page, 1440);
  await expect(page.getByTestId('missions-status')).toContainText('300');
  // A full re-render from nothing: the empty state, then every card of the first window. The first
  // cards paint in the first frame; the rest of the 50 fill in over the next frames.
  await page.getByTestId('missions-search').fill('no company is called this');
  await expect(page.getByTestId('missions-empty')).toBeVisible();
  const measure = (sel, target, stage = null) =>
    page.evaluate(
      async ([sel, target, stage]) => {
        const root = document.querySelector('hud-stage-resumes').shadowRoot;
        const cards = () => [...root.querySelectorAll('[data-testid="mission-log"] [data-app-id]')];
        // Only cards of that stage count (the list before the click had other ones).
        const count = () => cards().filter((c) => !stage || c.querySelector('[data-testid="status-select"]')?.value === stage).length;
        const t0 = performance.now();
        let [last, first, longest] = [t0, 0, 0];
        root.querySelector(sel).click();
        for (let i = 0; i < 400 && (count() !== target || cards().length !== target); i++) {
          await new Promise((r) => requestAnimationFrame(r));
          const now = performance.now();
          longest = Math.max(longest, now - last);
          last = now;
          if (!first && count() > 0) first = now - t0;
        }
        return { first, all: performance.now() - t0, longest, n: count() };
      },
      [sel, target, stage],
    );
  const fresh = await measure('[data-testid="missions-empty"] button', 50);
  console.log(`missions-filter: 300 missions, from nothing: first cards in ${fresh.first.toFixed(1)} ms, ${fresh.n} in ${fresh.all.toFixed(1)} ms, longest frame ${fresh.longest.toFixed(1)} ms`);
  expect(fresh.n).toBe(50);
  expect(fresh.first).toBeLessThan(100);
  expect(fresh.longest).toBeLessThan(60);
  const offers = Math.min(50, Number(await page.locator('[data-testid="missions-stage"][data-stage="offer"] .n').textContent()));
  const filtered = await measure('[data-testid="missions-stage"][data-stage="offer"]', offers, 'offer');
  expect(filtered.n).toBe(offers);
  console.log(`missions-filter: a stage filter over 300: first cards in ${filtered.first.toFixed(1)} ms, ${filtered.n} in ${filtered.all.toFixed(1)} ms, longest frame ${filtered.longest.toFixed(1)} ms`);
  expect(filtered.first).toBeLessThan(100);
  expect(filtered.longest).toBeLessThan(60);
});

test('the "Filter your missions" tutorial leaves my own filter as it was', async ({ page, request }) => {
  await open(page, 1440, '#resumes?stage=offer');
  await expect(page.getByTestId('missions-chip')).toHaveText(['Stage: Offer']);
  await page.goto('/#tutorial/resumes-filter');
  await expect(page.getByTestId('coach')).toBeVisible();
  await walkTutorial(page, request, 'resumes-filter', [
    { instruction: 'Search for Sample', act: (p) => p.getByTestId('missions-search').fill('Sample') },
    { instruction: 'Press Applied', act: (p) => toggle(p, 'applied').click() },
    { instruction: 'Press Clear filters', act: (p) => p.getByTestId('missions-empty').getByRole('button', { name: 'Clear filters' }).click() },
  ]);
  await expectCleanedUp(page);
  await expect(page.getByTestId('missions-chip')).toHaveText(['Stage: Offer']);
  await page.reload();
  await expect(page.getByTestId('missions-chip')).toHaveText(['Stage: Offer']);
});
