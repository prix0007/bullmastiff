// The tutorial E2E harness (add-feature-tutorials T1). Not a spec file. The area teams (T2a/T2b/T2c)
// use it to walk their tutorials: do each step's real action, assert the coach mark advanced,
// check the coach mark's a11y probe and placement on every step, and assert that the tutorial
// finished, was remembered, made no risky request and left no demo item behind.
import { expect } from '@playwright/test';
import { probe } from './audit-probe.js';

/** An account with the Welcome tour done, and no tutorial progress (a fresh catalogue). */
export async function ensureReady(request, { resetProgress = true } = {}) {
  const a = await (await request.get('/api/account')).json();
  if (!a.account) expect((await request.put('/api/account', { data: { name: 'Test User', email: 'test.user@example.com', setup_done: true } })).ok()).toBeTruthy();
  // desktop-first-run: an account set up (the first-run setup never shows over the spec).
  else if (a.account.setup_done === false) expect((await request.put('/api/account', { data: { setup_done: true } })).ok()).toBeTruthy();
  expect((await request.post('/api/account/tour', { data: { done: true } })).ok()).toBeTruthy();
  if (resetProgress) await resetTutorials(request);
}

export async function resetTutorials(request) {
  expect((await request.put('/api/tutorials/progress', { data: { v: 1, progress: {}, nudges: [] } })).ok()).toBeTruthy();
}

/**
 * A spec's starting state (polish merge, E2E isolation): no tutorial in progress (its "Continue the
 * tutorial" toast would cover the shell) and no saved searches left by an earlier spec in the run.
 * Call it in beforeAll, after the account exists.
 */
export async function resetSharedState(request) {
  await resetTutorials(request);
  const list = await request.get('/api/saved-searches');
  if (!list.ok()) return;
  for (const s of (await list.json()).items ?? []) expect((await request.delete(`/api/saved-searches/${s.id}`)).ok()).toBeTruthy();
}

export async function progressOf(request, id) {
  const doc = await (await request.get('/api/tutorials/progress')).json();
  return doc.progress[id] ?? null;
}

export const coach = (page) => page.getByTestId('coach');

/** The coach mark shows step `n` of `total` with this instruction. */
export async function expectStep(page, n, total, instruction) {
  await expect(page.getByTestId('coach-progress')).toHaveText(`Step ${n} of ${total}`);
  if (instruction) await expect(page.getByTestId('coach-title')).toHaveText(instruction);
}

/**
 * Requests a tutorial must never make: writes outside the progress route, and the risky routes.
 * `report()` lists them as "METHOD path".
 */
export function riskyLog(page, extra = []) {
  const seen = [];
  const risky = [/^\/api\/jobs\/search$/, /^\/api\/jobs\/rerank$/, /^\/api\/feedback/, /^\/api\/jobs\/shortlist/, /^\/api\/runs$/, /^\/api\/batch/, /\/send$/, /\/approve$/, /^\/api\/delete-all$/, /^\/api\/export$/, /^\/api\/chat/, /\/polish$/, /^\/api\/generate\//, /^\/api\/learning\/retrain$/, /^\/api\/profile\/ops$/, ...extra];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (!u.pathname.startsWith('/api/')) return;
    const method = r.method();
    const write = method !== 'GET' && method !== 'HEAD';
    if (write && u.pathname === '/api/tutorials/progress') return;
    if (risky.some((re) => re.test(u.pathname)) && (write || u.pathname === '/api/jobs/search')) seen.push(`${method} ${u.pathname}`);
  });
  return { report: () => [...seen] };
}

/**
 * In page: the coach card's and its target's rectangles (the target through shadow roots), and
 * whether the target is the top element at its centre (nothing covers it, so it can be clicked).
 */
function rects() {
  const deep = (sel, root = document) => {
    const hit = root.querySelector(sel);
    if (hit) return hit;
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) {
        const inner = deep(sel, el.shadowRoot);
        if (inner) return inner;
      }
    }
    return null;
  };
  // The coach mark may live inside an open modal dialog (T3), so it is found through shadow roots too.
  const host = deep('hud-coachmark');
  const card = host?.shadowRoot?.querySelector('[data-testid="coach"]');
  const sel = card?.getAttribute('data-target-selector');
  const target = sel ? deep(sel) : null;
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };
  let clickable = null;
  let cover = null;
  if (target && target.getClientRects().length) {
    const r = target.getBoundingClientRect();
    let at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    while (at?.shadowRoot) {
      const inner = at.shadowRoot.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!inner || inner === at) break;
      at = inner;
    }
    // Shadow-aware containment (T3, T2a/T2b/T2c request): a hit inside the target's own shadow
    // content (an icon, a hud-busy-button's inner button) is a hit on the target.
    const within = (node, root) => {
      for (let n = node; n; n = n.parentNode || n.host) if (n === root) return true;
      return false;
    };
    clickable = !!at && (within(at, target) || within(target, at));
    // What covers it (round 10, X2): the Activity dock is expected (the card offers Close Activity).
    if (!clickable) {
      // Named with its nearest ancestors, so a failure says what it is ("span < div.toast < hud-toast-stack").
      cover = 'nothing';
      if (at) {
        const names = [];
        for (let n = at; n && names.length < 4; n = n.parentNode || n.host) if (n.localName) names.push(n.localName + (typeof n.className === 'string' && n.className ? `.${n.className.trim().split(/\s+/)[0]}` : '') + (n.dataset?.testid ? `[${n.dataset.testid}]` : ''));
        cover = names.join(' < ');
      }
      for (let n = at; n; n = n.parentNode || n.host) {
        if (n.dataset?.testid === 'activity') cover = 'activity';
        else if (n.localName === 'hud-toast-stack') cover = `hud-toast-stack (${cover})`;
      }
    }
  }
  const title = host?.shadowRoot?.querySelector('[data-testid="coach-title"]')?.textContent?.trim() ?? null;
  return { title, card: card ? box(card) : null, target: target && target.getClientRects().length ? box(target) : null, clickable, cover, vw: innerWidth, vh: innerHeight };
}

/**
 * Checks on the current step: the coach mark's controls are named and at least 24 px; the card is
 * fully on screen and never covers its target; the target can still be clicked.
 */
export async function probeCoach(page, { needTarget = true } = {}) {
  // Wait until the card has settled (it is placed after it is measured, and may glide there).
  let r = await page.evaluate(rects);
  const title = r.title;
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(120);
    const next = await page.evaluate(rects);
    const same = JSON.stringify(next.card) === JSON.stringify(r.card) && JSON.stringify(next.target) === JSON.stringify(r.target);
    r = next;
    if (same && r.card) break;
  }
  // Round 13 (G10): the a11y probe measures the settled card, never one still mounting or gliding
  // in (a mid-transition measure read the 28px coach buttons as 22-23px). The 24px floor stays strict.
  const a11y = await page.evaluate(probe, 'hud-coachmark');
  expect(a11y.nameless, 'coach-mark controls without a name').toEqual([]);
  expect(a11y.small, 'coach-mark targets under 24px').toEqual([]);
  expect(r.card, 'the coach mark is shown').not.toBeNull();
  expect(r.card.left).toBeGreaterThanOrEqual(0);
  expect(r.card.top).toBeGreaterThanOrEqual(0);
  expect(r.card.right).toBeLessThanOrEqual(r.vw + 0.5);
  expect(r.card.bottom).toBeLessThanOrEqual(r.vh + 0.5);
  // A step that ends on its own (a build finishing) may move on while it is probed (T3): its target
  // is gone and the next step is probed by the walk anyway.
  if (r.title !== title) return;
  // Round 10 (X2): on every step, also the Show me walks, a target on screen is never under anything
  // but the Activity dock (which the card offers to close). A toast over it fails here.
  // (Off screen, nothing is hit: 'nothing' is left to the needTarget checks.)
  // A cover that is gone within 1.5 s (a reply still rendering) is not one the learner meets.
  for (let i = 0; i < 10 && r.target && r.clickable === false && r.cover !== 'nothing' && r.cover !== 'activity'; i++) {
    await page.waitForTimeout(150);
    const again = await page.evaluate(rects);
    if (again.title !== title) return;
    r = again;
  }
  if (r.target && r.clickable === false && r.cover !== 'nothing') expect(r.cover, `the step's control is covered by ${r.cover}`).toBe('activity');
  // Round 11 (Y5): a target on screen is never under the card, in the Show me walks too. A card
  // still being placed (centred for a moment after a step's setup) gets up to 1.5 s to move.
  const meets = (x) => !!x.target && x.card.left < x.target.right && x.target.left < x.card.right && x.card.top < x.target.bottom && x.target.top < x.card.bottom;
  for (let i = 0; i < 10 && meets(r); i++) {
    await page.waitForTimeout(150);
    const again = await page.evaluate(rects);
    if (again.title !== title) return;
    r = again;
  }
  const overlap = meets(r);
  expect(overlap, `the coach mark covers its target: card ${JSON.stringify(r.card)} target ${JSON.stringify(r.target)}`).toBe(false);
  if (!needTarget) return;
  expect(r.target, 'the step target is on screen').not.toBeNull();
  expect(r.clickable, 'the target is not covered by anything').toBe(true);
}

/**
 * Walk a tutorial: for each step, check it (number, instruction, probe), run its real action, and
 * move on. `steps` is [{ instruction, act(page), needTarget? }]. Ends on the finished card, closes
 * it with Done, and checks that the store remembers the tutorial as done.
 */
export async function walkTutorial(page, request, id, steps) {
  const total = steps.length;
  for (let i = 0; i < total; i++) {
    const s = steps[i];
    await expectStep(page, i + 1, total, s.instruction);
    await probeCoach(page, { needTarget: s.needTarget !== false });
    await s.act(page);
  }
  await expect(page.getByTestId('coach-progress')).toHaveText('Finished');
  await expect(page.getByTestId('coach-title')).toContainText('Tutorial finished');
  await page.getByTestId('coach-done').click();
  await expect(coach(page)).toHaveCount(0);
  await expect.poll(async () => (await progressOf(request, id))?.status).toBe('done');
}

/**
 * After a sandboxed tutorial: no banner and no demo item left anywhere on the page, and the Activity
 * dock as it was before the tutorial (round 11, Y1: closed unless the test opened it first).
 */
export async function expectCleanedUp(page, { dockOpen = false } = {}) {
  await expect(page.getByTestId('tutorial-banner')).toHaveCount(0);
  await expect(page.getByText('Tutorial', { exact: true })).toHaveCount(0);
  await expect(page.locator('[data-job-id^="tutorial-"]')).toHaveCount(0);
  await expect(page.locator('hud-activity')).toHaveAttribute('data-open', String(dockOpen));
}

/**
 * In page: the finished card's box and every on-screen result box (`[data-tutorial-result]`,
 * through shadow roots) that meets it (round 11, Y2).
 */
function finishedOverlaps() {
  const all = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.hasAttribute('data-tutorial-result')) all.push(el);
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
  const find = (sel, root = document) => {
    const hit = root.querySelector(sel);
    if (hit) return hit;
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) {
      const inner = find(sel, el.shadowRoot);
      if (inner) return inner;
    }
    return null;
  };
  const card = find('hud-coachmark')?.shadowRoot?.querySelector('[data-testid="coach"]');
  if (!card) return { card: null, hits: [] };
  const c = card.getBoundingClientRect();
  const hits = all
    .filter((el) => el.getClientRects().length)
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ r }) => r.width && r.height && c.left < r.right && r.left < c.right && c.top < r.bottom && r.top < c.bottom)
    .map(({ el, r }) => `${el.localName}${el.dataset.testid ? `[${el.dataset.testid}]` : ''} ${Math.round(r.left)},${Math.round(r.top)}-${Math.round(r.right)},${Math.round(r.bottom)}`);
  return { card: { left: c.left, top: c.top, right: c.right, bottom: c.bottom }, hits };
}

/** The finished card meets no result box (round 11, Y2); waits for it to settle first. */
export async function expectFinishedClear(page) {
  await page.waitForTimeout(400);
  const r = await page.evaluate(finishedOverlaps);
  expect(r.card, 'the finished card is shown').not.toBeNull();
  expect(r.hits, `the finished card ${JSON.stringify(r.card)} covers a result`).toEqual([]);
}

/** The last live-region text after a finished tutorial is still its finished message (round 11, Y3). */
export async function expectFinishedSaid(page, ms = 2000) {
  await page.waitForTimeout(ms);
  await expect(page.locator('#sr-status')).toHaveText(/^Tutorial finished\. /, { timeout: 2000 });
}
