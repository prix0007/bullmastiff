// Round 14, polish fixer P3 (tutorial-engine accessibility edge cases), in Brave:
// c1-3 palette Esc, c1-4 tour end at 390, c1-6 route announcement, c1-7 Esc on a Settings
// sub-route, c1-5 tour sheet over its target at 390, c4-2 ring lag after a scroll, c1-1 Letters ring.
import { test, expect } from '@playwright/test';
import { coach, ensureReady, resetTutorials } from './tutorials.helpers.js';

async function ready(page, hash, size = { width: 1440, height: 900 }) {
  await page.setViewportSize(size);
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

/** The focused element through shadow roots, as "tag[testid]#id". */
const focused = (page) =>
  page.evaluate(() => {
    let a = document.activeElement;
    while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
    return a ? `${a.localName}${a.dataset?.testid ? `[${a.dataset.testid}]` : ''}${a.id ? `#${a.id}` : ''}` : null;
  });

const startByEvent = (page, id) => page.evaluate((i) => window.dispatchEvent(new CustomEvent('hud-tutorial-start', { detail: { id: i } })), id);

/** In page: the spotlight ring's box and its target's box (through shadow roots), or null. */
function ringAndTarget() {
  const deep = (sel, root = document) => {
    const hit = root.querySelector(sel);
    if (hit) return hit;
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) {
        const x = deep(sel, el.shadowRoot);
        if (x) return x;
      }
    }
    return null;
  };
  const host = deep('hud-coachmark');
  const spot = host?.shadowRoot?.querySelector('[data-testid="coach-spot"]');
  const sel = host?.shadowRoot?.querySelector('[data-testid="coach"]')?.getAttribute('data-target-selector');
  const t = sel ? deep(sel) : null;
  if (!spot || !t) return null;
  const visible = getComputedStyle(spot).visibility !== 'hidden' && getComputedStyle(spot).opacity !== '0';
  const s = spot.getBoundingClientRect();
  const r = t.getBoundingClientRect();
  return { visible, spot: [s.left, s.top, s.right, s.bottom], target: [r.left - 6, r.top - 6, r.right + 6, r.bottom + 6] };
}

const off = (m) => Math.max(...m.spot.map((v, i) => Math.abs(v - m.target[i])));

test.describe('round 14, P3: tutorial-engine accessibility edge cases', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
    await resetTutorials(request);
  });

  test('c1-3: Esc with the palette open during the palette tutorial returns focus to the step, not the body', async ({ page }) => {
    await ready(page, '#resumes');
    await startByEvent(page, 'palette');
    await expect(page.getByTestId('coach-title')).toHaveText('Open the palette');
    await page.getByTestId('coach-show').click();
    await expect(page.getByTestId('palette-input')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('palette-input')).toBeHidden();
    await expect.poll(() => focused(page), { timeout: 3000 }).toMatch(/coach-title|coach-inline-title/);
  });

  test('c1-4: the Welcome tour ending at 390 (Tour button hidden) leaves focus on the stage heading', async ({ page }) => {
    await ready(page, '#resumes', { width: 390, height: 844 });
    await expect(page.getByTestId('tour-start')).toBeHidden();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('hud-tour-start')));
    await expect(page.getByTestId('tour-card')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tour-card')).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(await focused(page)).toMatch(/^h1|#main$/);
  });

  test('c1-6: a tutorial that changes stage is not talked over by "Jobs stage"', async ({ page }) => {
    await ready(page, '#resumes');
    await page.evaluate(() => {
      window.__said = [];
      const region = document.getElementById('sr-status');
      new MutationObserver(() => region.textContent && window.__said.push(region.textContent)).observe(region, { childList: true, characterData: true, subtree: true });
    });
    await startByEvent(page, 'jobs-save-search');
    await expect(page.getByTestId('coach-title')).toHaveText('Type a job title');
    await page.getByTestId('coach-show').click();
    await expect(page.getByTestId('coach-title')).toHaveText('Save this search');
    await page.waitForTimeout(3500);
    const said = await page.evaluate(() => window.__said);
    expect(said).not.toContain('Jobs stage');
    expect(said.at(-1)).toMatch(/Step 2 of 5/);
  });

  test('c1-7: Esc on a Settings sub-route that focuses a field (Gmail) lands on the stage heading', async ({ page }) => {
    await ready(page, '#resumes');
    await startByEvent(page, 'palette');
    await expect(coach(page)).toBeVisible();
    await page.evaluate(() => {
      location.hash = '#settings-connections-gmail';
    });
    await expect(page.locator('hud-stage-settings')).toBeVisible();
    await page.waitForTimeout(500);
    await page.getByTestId('coach-title').focus();
    await page.keyboard.press('Escape');
    await expect(coach(page)).toHaveCount(0);
    await page.waitForTimeout(700);
    expect(await focused(page)).toMatch(/^h1/);
  });

  test('c1-5: at 390 the Welcome tour card never lies on its spotlit target', async ({ page }) => {
    await ready(page, '#resumes', { width: 390, height: 844 });
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('hud-tour-start')));
    const card = page.getByTestId('tour-card');
    await expect(card).toBeVisible();
    const total = Number((await page.getByTestId('tour-progress').textContent()).split(' of ')[1]);
    for (let n = 1; n <= total; n++) {
      await expect(page.getByTestId('tour-progress')).toHaveText(`Step ${n} of ${total}`);
      await page.waitForTimeout(600);
      const spot = page.getByTestId('tour-spot');
      if (await spot.count()) {
        const a = await card.boundingBox();
        const b = await spot.boundingBox();
        const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
        expect.soft(overlap, `step ${n}: card ${JSON.stringify(a)} spot ${JSON.stringify(b)}`).toBe(false);
      }
      if (n < total) await page.keyboard.press('ArrowRight');
    }
    await page.keyboard.press('Escape');
  });

  test('c4-2: the ring stays on its target while the page scrolls (no lag)', async ({ page }) => {
    await ready(page, '#resumes', { width: 1024, height: 768 });
    await startByEvent(page, 'letters');
    await expect(page.getByTestId('coach-title')).toHaveText('Add the demo recommender');
    await page.waitForTimeout(800);
    const worst = await page.evaluate(async (fn) => {
      const measure = new Function(`return (${fn})()`);
      const deep = (sel, root = document) => {
        const hit = root.querySelector(sel);
        if (hit) return hit;
        for (const el of root.querySelectorAll('*')) {
          if (el.shadowRoot) {
            const x = deep(sel, el.shadowRoot);
            if (x) return x;
          }
        }
        return null;
      };
      const t = deep('[data-testid="rec-save"]');
      let sc = null;
      for (let el = t; el; el = el.parentElement ?? el.getRootNode().host) {
        if (el === document.body) break;
        const y = getComputedStyle(el).overflowY;
        if ((y === 'auto' || y === 'scroll') && el.scrollHeight > el.clientHeight) sc = el;
      }
      sc.scrollBy({ top: -150 });
      let worst = 0;
      const t0 = performance.now();
      // From the second frame after the scroll: a ring shown must be on its target.
      await new Promise((r) => requestAnimationFrame(r));
      await new Promise((r) => requestAnimationFrame(r));
      while (performance.now() - t0 < 900) {
        const m = measure();
        if (m?.visible) worst = Math.max(worst, ...m.spot.map((v, i) => Math.abs(v - m.target[i])));
        await new Promise((r) => requestAnimationFrame(r));
      }
      return worst;
    }, ringAndTarget.toString());
    expect(worst).toBeLessThan(3);
  });

  test('c1-1: the Letters "Draft letter" ring sits on the button at 1440', async ({ page }) => {
    await ready(page, '#resumes');
    await startByEvent(page, 'letters');
    await expect(page.getByTestId('coach-title')).toHaveText('Add the demo recommender');
    await page.getByTestId('coach-show').click();
    await expect(page.getByTestId('coach-title')).toHaveText('Click Draft letter');
    // Every frame for 1.5 s: once the button has been still for 2 frames, a shown ring is on it.
    const worst = await page.evaluate(async (fn) => {
      const measure = new Function(`return (${fn})()`);
      let worst = 0;
      const seen = [];
      const t0 = performance.now();
      while (performance.now() - t0 < 1500) {
        const m = measure();
        if (m) {
          seen.push(m.target.join());
          const still = seen.length >= 3 && seen.at(-1) === seen.at(-2) && seen.at(-2) === seen.at(-3);
          if (still && m.visible) worst = Math.max(worst, ...m.spot.map((v, i) => Math.abs(v - m.target[i])));
        }
        await new Promise((r) => requestAnimationFrame(r));
      }
      return worst;
    }, ringAndTarget.toString());
    expect(worst).toBeLessThan(2);
    const m = await page.evaluate(ringAndTarget);
    expect(off(m)).toBeLessThan(2);
  });
});
