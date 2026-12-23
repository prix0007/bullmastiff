// UI audit round 13, group 1 (placement core): every catalogue step, walked with Show me at 1440
// and 1024 in Brave. On every step the floating card never covers its target and keeps at least
// 8 px from the spotlight ring (a1-6, b1-2, b1-3). The finished card sits in the content column,
// never on the sidebar (b3-2). Coverage of the step's results and nearby controls is reported
// (annotations), not asserted: a step names what must stay clear in its own `clear` list.
import { test, expect } from '@playwright/test';
import { coach, ensureReady, resetTutorials } from './tutorials.helpers.js';

const IDS = [
  'jobs-search', 'palette', 'jobs-feedback', 'jobs-preferences', 'jobs-rerank', 'jobs-filters', 'jobs-portals', 'jobs-save-search', 'jobs-to-resume', 'bell', 'pipeline-board',
  'first-resume', 'resumes-link', 'resumes-brief', 'resumes-result', 'resumes-ats', 'resumes-edit', 'resumes-pdf', 'resumes-assistant', 'resumes-generators', 'resumes-batch',
  'outreach', 'inbox', 'letters',
  'settings-account', 'settings-profile', 'settings-connections', 'settings-sources', 'settings-preferences', 'settings-saved', 'settings-learning', 'settings-privacy',
  // add-resume-build-options
  'settings-resume',
  // add-onboarding-sources (D18)
  'first-run-setup', 'settings-profile-sources',
];
const ONLY = process.env.G1_ONLY ? process.env.G1_ONLY.split(',') : null;
const WIDTHS = process.env.G1_WIDTHS ? process.env.G1_WIDTHS.split(',').map(Number) : [1440, 1024];

async function primaryAction(page) {
  for (const id of ['coach-inline-show', 'coach-inline-next']) {
    const all = page.getByTestId(id);
    for (let i = 0; i < (await all.count()); i++) if (await all.nth(i).isVisible()) return all.nth(i);
  }
  const next = page.getByTestId('coach-next');
  if (await next.isVisible().catch(() => false)) return next;
  return page.getByTestId('coach-show');
}

/** In page: the floating card, the ring, the sidebar, and what the card covers nearby. */
function measure() {
  const all = (sel, root = document, out = []) => {
    for (const el of root.querySelectorAll(sel)) out.push(el);
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot && el.localName !== 'hud-coachmark') all(sel, el.shadowRoot, out);
    return out;
  };
  const box = (el) => {
    if (!el || !el.getClientRects().length) return null;
    const r = el.getBoundingClientRect();
    return r.width && r.height ? { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom) } : null;
  };
  const hosts = [];
  const findHosts = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.localName === 'hud-coachmark') hosts.push(el);
      if (el.shadowRoot) findHosts(el.shadowRoot);
    }
  };
  findHosts(document);
  const host = hosts.find((h) => h.shadowRoot?.querySelector('[data-testid="coach"]')) ?? hosts[0];
  const cardEl = host?.shadowRoot?.querySelector('[data-testid="coach"]');
  const spotEl = host?.shadowRoot?.querySelector('[data-testid="coach-spot"]');
  const card = box(cardEl);
  const spot = box(spotEl);
  // A transition still running (the card sliding to its place, the ring easing): not settled yet.
  const moving = [cardEl, spotEl].some((el) => el?.getAnimations?.().some((a) => a.playState === 'running'));
  const meets = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const covered = [];
  if (card) {
    for (const el of all('[data-tutorial-result], input, textarea, select, button')) {
      const b = box(el);
      if (b && meets(card, b) && (!spot || !meets(b, spot))) covered.push(`${el.localName}${el.dataset?.testid ? `[${el.dataset.testid}]` : ''}`);
    }
  }
  return { card, spot, moving, sidebar: box(document.querySelector('hud-app nav.sidebar')), main: box(document.getElementById('main')), covered: [...new Set(covered)].slice(0, 8), vw: innerWidth, vh: innerHeight };
}

async function settled(page) {
  let r = await page.evaluate(measure);
  // Two equal samples 150 ms apart, with no transition running: equal samples alone are not enough,
  // since a busy browser can draw no frame between them while the card is mid-move.
  for (let i = 0; i < 60; i++) {
    await page.waitForTimeout(150);
    const next = await page.evaluate(measure);
    const same = JSON.stringify(next.card) === JSON.stringify(r.card) && JSON.stringify(next.spot) === JSON.stringify(r.spot);
    r = next;
    if (same && r.card && !r.moving) break;
  }
  return r;
}

const meets = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const gap = (a, b) => Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);

/** Open tutorial `id` at `width` and walk it with Show me, measuring every step once it is settled. */
async function walk(page, id, width, beforeOpen = async () => {}) {
  await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
  await page.goto('/');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await beforeOpen();
  await page.goto(`/#tutorial/${id}`);
  await expect(coach(page).first()).toBeVisible();
  const bad = [];
  const report = [];
  const seen = new Set();
  for (let guard = 0; guard < 40; guard++) {
    const progress = (await page.getByTestId('coach-progress').first().textContent().catch(() => ''))?.trim() ?? '';
    if (progress === 'Finished') {
      const r = await settled(page);
      expect(r.card, 'the finished card is shown').not.toBeNull();
      if (r.sidebar && r.sidebar.right > 0 && meets(r.card, r.sidebar)) bad.push(`Finished: the card ${JSON.stringify(r.card)} sits on the sidebar ${JSON.stringify(r.sidebar)}`);
      if (r.covered.length) report.push(`Finished covers ${r.covered.join(', ')}`);
      break;
    }
    if (!seen.has(progress)) {
      seen.add(progress);
      const r = await settled(page);
      if (r.card && r.spot) {
        if (meets(r.card, r.spot)) bad.push(`${progress}: the card ${JSON.stringify(r.card)} covers the ring ${JSON.stringify(r.spot)}`);
        else if (gap(r.card, r.spot) < 8) bad.push(`${progress}: gap ${gap(r.card, r.spot)} px, card ${JSON.stringify(r.card)} ring ${JSON.stringify(r.spot)}`);
        if (r.covered.length) report.push(`${progress} covers ${r.covered.join(', ')}`);
      }
    }
    const moved = await (await primaryAction(page)).click({ timeout: 5_000 }).then(() => false, () => true);
    if (moved) continue;
    await expect(page.getByTestId('coach-progress').first()).not.toHaveText(progress, { timeout: 30_000 }).catch(() => {});
  }
  for (const line of report) test.info().annotations.push({ type: 'covers', description: `${id} ${width}: ${line}` });
  expect(bad, `${id} at ${width}`).toEqual([]);
  await page.keyboard.press('Escape');
}

test.describe('UI audit round 13, group 1: every step clear of its target, 8 px from the ring', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });
  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
  });

  for (const width of WIDTHS) {
    for (const id of IDS) {
      if (ONLY && !ONLY.includes(id)) continue;
      test(`${id} at ${width}`, async ({ page }) => {
        test.setTimeout(5 * 60_000);
        await walk(page, id, width);
      });
    }
  }

  // Final check 2026-12-07: under load (8 E2E shards at once) the browser drew no frame for longer
  // than one 150 ms sample, so two equal samples were taken while the card was still sliding to its
  // place, and a mid-move position was reported as a 6 px gap. A step counts as settled only once
  // the card and the ring have no transition running. Here the renderer stalls for 2 s as it opens.
  test('a renderer that stalls while the card slides: settings-preferences at 1024', async ({ page }) => {
    test.setTimeout(5 * 60_000);
    const cdp = await page.context().newCDPSession(page);
    await walk(page, 'settings-preferences', 1024, async () => {
      await cdp.send('Animation.enable');
      await cdp.send('Animation.setPlaybackRate', { playbackRate: 0 });
      setTimeout(() => void cdp.send('Animation.setPlaybackRate', { playbackRate: 1 }).catch(() => {}), 2_000);
    });
  });
});
