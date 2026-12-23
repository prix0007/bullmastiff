// UI audit round 11 (docs/ux-audits/2026-12-06-round-11.md): the tutorial findings Y1-Y9, measured
// in Brave at the audit's widths. The rules and the wiring are frontend/test/round11.test.ts.
import { test, expect } from '@playwright/test';
import { coach, ensureReady, expectCleanedUp, expectFinishedClear, expectFinishedSaid, expectStep, probeCoach, resetTutorials } from './tutorials.helpers.js';

const SHOTS = 'test-results/round11/';
const shot = (page, name) => page.screenshot({ path: `${SHOTS}${name}.png` });

async function ready(page, hash, width = 1440) {
  await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

/** The step's primary action: the modal's own step note when one shows, else the card's. */
async function primaryAction(page) {
  for (const id of ['coach-inline-show', 'coach-inline-next']) {
    const all = page.getByTestId(id);
    for (let i = 0; i < (await all.count()); i++) if (await all.nth(i).isVisible()) return all.nth(i);
  }
  const next = page.getByTestId('coach-next');
  return (await next.isVisible()) ? next : page.getByTestId('coach-show');
}

/** Run the open tutorial by its primary actions until `stop` (a progress text) or the finished card. */
async function showMeTo(page, stop = 'Finished') {
  for (let guard = 0; guard < 20; guard++) {
    const progress = (await page.getByTestId('coach-progress').textContent())?.trim() ?? '';
    if (progress === stop || progress === 'Finished') return;
    await probeCoach(page, { needTarget: false });
    // A step that ends on its own (a build finishing) may move on before its Show me is pressed.
    const moved = await (await primaryAction(page)).click({ timeout: 5_000 }).then(() => false, () => true);
    if (moved) continue;
    await expect(page.getByTestId('coach-progress')).not.toHaveText(progress, { timeout: 30_000 });
  }
  await expect(page.getByTestId('coach-progress')).toHaveText(stop);
}

/** In page: the focused element through shadow roots, as "tag[data-testid]". */
const focused = () => {
  let a = document.activeElement;
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  return a ? `${a.localName}[${a.getAttribute('data-testid') ?? ''}]` : 'none';
};

test.describe.serial('UI audit round 11 fixes', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });

  // Leave no tutorial in progress for the specs after this one.
  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
  });

  test('Y1: Done leaves the Activity dock as it was, so the next tutorial starts clear (1024)', async ({ page }) => {
    test.setTimeout(5 * 60_000);
    await ready(page, '#resumes', 1024);
    await expect(page.locator('hud-activity')).toHaveAttribute('data-open', 'false');
    await page.goto('/#tutorial/resumes-result');
    await expect(coach(page)).toBeVisible();
    await showMeTo(page);
    await page.getByTestId('coach-done').click();
    await expect(coach(page)).toHaveCount(0);
    await expectCleanedUp(page);
    await shot(page, '1024-y1-after-done');
    // The next Resumes tutorial, without a reload: its controls are not under Activity.
    await page.goto('/#tutorial/resumes-edit');
    await expect(coach(page)).toBeVisible();
    for (let i = 0; i < 4; i++) {
      await expect(page.getByTestId('coach-covered')).toHaveCount(0);
      const progress = (await page.getByTestId('coach-progress').textContent())?.trim() ?? '';
      if (progress === 'Finished') break;
      await (await primaryAction(page)).click();
      await expect(page.getByTestId('coach-progress')).not.toHaveText(progress, { timeout: 30_000 });
    }
    await page.keyboard.press('Escape');
  });

  for (const [id, width] of [
    ['resumes-result', 1440],
    ['resumes-result', 1024],
    ['inbox', 1440],
    ['inbox', 1024],
    ['jobs-search', 1440],
  ]) {
    test(`Y2/Y3: the finished card meets no result, and its message is the last thing said (${id}, ${width})`, async ({ page }) => {
      test.setTimeout(5 * 60_000);
      await ready(page, '#jobs', width);
      await page.goto(`/#tutorial/${id}`);
      await expect(coach(page)).toBeVisible();
      await showMeTo(page);
      await expectFinishedClear(page);
      await shot(page, `${width}-y2-${id}-finished`);
      await expectFinishedSaid(page);
      await page.getByTestId('coach-done').click();
    });
  }

  test('Y3: Build from a job link at 1024: the demo build is not announced after "Tutorial finished"', async ({ page }) => {
    test.setTimeout(5 * 60_000);
    await ready(page, '#resumes', 1024);
    await page.goto('/#tutorial/resumes-link');
    await expect(coach(page)).toBeVisible();
    await showMeTo(page);
    await expectFinishedSaid(page);
    await page.getByTestId('coach-done').click();
  });

  for (const width of [1440, 1024]) {
    test(`Y4: Saved searches step 7 keeps focus on the card's heading (${width})`, async ({ page }) => {
      test.setTimeout(5 * 60_000);
      await ready(page, '#settings-saved', width);
      await page.goto('/#tutorial/settings-saved');
      await expect(coach(page)).toBeVisible();
      // Polish G7: delete is one "Click Delete twice" step (7 of 7).
      await showMeTo(page, 'Step 7 of 7');
      await expectStep(page, 7, 7, 'Click Delete twice');
      const trace = [];
      for (let i = 0; i < 8; i++) {
        trace.push(await page.evaluate(focused));
        await page.waitForTimeout(250);
      }
      console.log(`[Y4] focus ${trace.join(' > ')}`);
      expect(trace.filter((f) => f !== 'h2[coach-title]'), `focus ${trace.join(' > ')}`).toEqual([]);
      await shot(page, `${width}-y4-saved-step7`);
      await page.keyboard.press('Escape');
    });
  }

  test('Y5: Connections step 1 at 1024: the card does not touch its target', async ({ page }) => {
    await ready(page, '#settings-connections', 1024);
    await page.goto('/#tutorial/settings-connections');
    await expectStep(page, 1, 5, 'Read how Claude is connected');
    await probeCoach(page);
    await shot(page, '1024-y5-connections-step1');
    await page.keyboard.press('Escape');
  });

  test('Y6: in the generator panel the step shows beside its controls, and the control is ringed', async ({ page }) => {
    test.setTimeout(5 * 60_000);
    await ready(page, '#resumes');
    await page.goto('/#tutorial/resumes-generators');
    await expect(coach(page)).toBeVisible();
    await showMeTo(page, 'Step 2 of 8');
    const note = page.locator('hud-generator').getByTestId('coach-inline');
    await expect(note).toBeVisible();
    await expect(note.getByTestId('coach-inline-title')).toHaveText('Click Generate draft');
    await expect(page.locator('[data-tutorial="gen-start"]')).toHaveAttribute('data-tutorial-spot', '');
    const outline = await page.locator('[data-tutorial="gen-start"]').evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline).toBe('solid');
    await shot(page, '1440-y6-generator-step2');
    await page.keyboard.press('Escape');
  });

  test('Y8: a toast during a tutorial carries the Tutorial chip (Settings → Profile)', async ({ page }) => {
    test.setTimeout(5 * 60_000);
    await ready(page, '#settings-profile');
    await page.goto('/#tutorial/settings-profile');
    await expect(coach(page)).toBeVisible();
    // ask-claude-improve: the bullet toolbar had Ask Claude (gone since remove-ask-claude-entry-points); step 4's Pin can sit under the
    // toast, and the coach clears toasts over a step's target (round 10, X2). Read the toast as
    // step 3's Save shows it.
    await showMeTo(page, 'Step 3 of 7');
    await page.getByTestId('coach-show').click();
    const toast = page.locator('hud-toast-stack .toast').filter({ hasText: 'Saved' }).first();
    await expect(toast).toBeVisible();
    await expect(toast.getByTestId('toast-tutorial-chip')).toHaveText('Tutorial');
    await shot(page, '1440-y8-toast-chip');
    await page.keyboard.press('Escape');
    await expectCleanedUp(page);
  });

  test('Y9: the hub filter stays in view when the list is scrolled', async ({ page }) => {
    await ready(page, '#jobs');
    await page.getByTestId('help-menu').click();
    await page.getByRole('menuitem', { name: 'Tutorials' }).click();
    const hub = page.getByTestId('tutorials-hub');
    await expect(hub).toBeVisible();
    await page.locator('[data-testid="tut-row"]').last().scrollIntoViewIfNeeded();
    const filter = page.getByTestId('tut-filter');
    await expect(filter).toBeInViewport({ ratio: 1 });
    const head = await page.evaluate(() => {
      const find = (sel, root = document) => {
        const hit = root.querySelector(sel);
        if (hit) return hit;
        for (const el of root.querySelectorAll('*')) if (el.shadowRoot) {
          const inner = find(sel, el.shadowRoot);
          if (inner) return inner;
        }
        return null;
      };
      const f = find('[data-testid="tut-filter"]').getBoundingClientRect();
      const at = (() => {
        let a = document.elementFromPoint(f.left + 10, f.top + f.height / 2);
        while (a?.shadowRoot) {
          const inner = a.shadowRoot.elementFromPoint(f.left + 10, f.top + f.height / 2);
          if (!inner || inner === a) break;
          a = inner;
        }
        return a;
      })();
      // Just above the filter: the sticky row's own background, never a list row scrolled under it.
      // Sampled from the filter up to the drawer's header.
      let inRow = false;
      for (let y = f.top - 2; y > f.top - 60; y -= 3) {
        let above = document.elementFromPoint(f.left + 10, y);
        while (above?.shadowRoot) {
          const inner = above.shadowRoot.elementFromPoint(f.left + 10, y);
          if (!inner || inner === above) break;
          above = inner;
        }
        let header = false;
        for (let n = above; n; n = n.parentNode || n.host) {
          if (n.localName === 'header') header = true;
          if (n.dataset?.testid === 'tut-row' || n.localName === 'h3' || n.localName === 'section') inRow = true;
        }
        if (header) break;
      }
      // Polish G9: the filter is an sl-input; the hit is inside it (its own input).
      let on = null;
      for (let n = at; n && !on; n = n.parentNode || n.host) on = n.dataset?.testid ?? null;
      return { on: on ?? at?.localName, inRow };
    });
    expect(head.on).toBe('tut-filter');
    expect(head.inRow, 'a list row shows above the sticky filter').toBe(false);
    await shot(page, '1440-y9-hub-scrolled');
    await page.keyboard.press('Escape');
  });

  test('Y9: Saved searches says "Runs only with Run now" while automatic runs are off', async ({ page }) => {
    await ready(page, '#settings-saved');
    await page.goto('/#tutorial/settings-saved');
    const row = page.getByTestId('saved-row').first();
    await expect(row.getByTestId('saved-next')).toHaveText('Runs only with Run now.');
    await page.keyboard.press('Escape');
  });

  test('Y9: the area nudge hides while the Welcome tour is open', async ({ page }) => {
    await ready(page, '#resumes');
    await expect(page.getByTestId('tutorial-nudge').first()).toBeVisible();
    await page.getByTestId('help-menu').click();
    await page.getByTestId('help-tour').click();
    await expect(page.getByTestId('tour')).toBeVisible();
    await expect(page.getByTestId('tutorial-nudge')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tutorial-nudge').first()).toBeVisible();
  });
});
