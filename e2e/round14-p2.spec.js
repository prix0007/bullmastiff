// Round 14, P2 (c2-2): in the Jobs tutorials, walked with Show me at 1440 and 1024, the coach card
// keeps clear of the sibling controls the learner still needs on the steps the audit named: the
// search bar, Learn this, Sort, Build selected, the "Also search on" links, the sandbox banner's
// Exit tutorial button and the Undo toast. (c2-3, the hung search, is in round13-g7.spec.js.)
import { test, expect } from '@playwright/test';
import { coach, ensureReady, resetTutorials } from './tutorials.helpers.js';

const EXIT = 'tutorial-banner-exit';
const BAR = ['jobs-query', 'jobs-location', 'jobs-search', 'jobs-save-search', 'learn-this'];
const KEEP = {
  'jobs-feedback': {
    'Dismiss a listing': [EXIT, ...BAR],
    'Open Show dismissed': [EXIT, ...BAR, 'jobs-build-selected'],
    'Press Restore to bring it back': [EXIT, 'feedback-toast'],
  },
  'jobs-to-resume': {
    'Select another job': [EXIT, ...BAR, 'jobs-also', 'jobs-sort', 'jobs-build-selected'],
  },
};

/** In page: the floating card, and the boxes of the named test ids that are on screen. */
function measure(ids) {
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
  const host = all('hud-coachmark').find((h) => h.shadowRoot?.querySelector('[data-testid="coach"]'));
  const card = box(host?.shadowRoot?.querySelector('[data-testid="coach"]'));
  const boxes = {};
  for (const id of ids) {
    const b = all(`[data-testid="${id}"]`).map(box).filter((x) => x && x.bottom > 0 && x.top < innerHeight && x.right > 0 && x.left < innerWidth);
    if (b.length) boxes[id] = b;
  }
  return { card, boxes };
}

const meets = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

async function settled(page, ids) {
  let r = await page.evaluate(measure, ids);
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(150);
    const next = await page.evaluate(measure, ids);
    const same = JSON.stringify(next.card) === JSON.stringify(r.card);
    r = next;
    if (same && r.card) break;
  }
  return r;
}

test.describe('round 14 P2: Jobs tutorial cards keep sibling controls clear', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });
  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
  });

  for (const width of [1440, 1024]) {
    for (const [id, keep] of Object.entries(KEEP)) {
      test(`${id} at ${width}`, async ({ page }) => {
        test.setTimeout(3 * 60_000);
        await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
        await page.goto('/');
        await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
        await page.goto(`/#tutorial/${id}`);
        await expect(coach(page).first()).toBeVisible();
        const bad = [];
        const checked = new Set();
        for (let guard = 0; guard < 30; guard++) {
          const progress = (await page.getByTestId('coach-progress').first().textContent().catch(() => ''))?.trim() ?? '';
          if (progress === 'Finished') break;
          const title = (await page.getByTestId('coach-title').first().textContent().catch(() => ''))?.trim() ?? '';
          if (keep[title] && !checked.has(title)) {
            checked.add(title);
            const r = await settled(page, keep[title]);
            expect(r.card, `${title}: the card is shown`).not.toBeNull();
            for (const [tid, list] of Object.entries(r.boxes))
              for (const b of list) if (meets(r.card, b)) bad.push(`${title}: card ${JSON.stringify(r.card)} covers ${tid} ${JSON.stringify(b)}`);
          }
          const show = page.getByTestId('coach-show');
          const moved = await show.click({ timeout: 5_000 }).then(() => false, () => true);
          if (moved) continue;
          await expect(page.getByTestId('coach-progress').first()).not.toHaveText(progress, { timeout: 30_000 }).catch(() => {});
        }
        expect([...checked].sort(), 'every named step was reached').toEqual(Object.keys(keep).sort());
        expect(bad, `${id} at ${width}`).toEqual([]);
        await page.keyboard.press('Escape');
      });
    }
  }
});
