// Polish G9 (tutorials UI) in Brave: the Learn this menu is sl-dropdown + sl-menu (D1) with
// keyboard access and focus return; the coach focus ring is the token outline (D5); the nudge keeps
// Start and Dismiss on one row at 390. Unit rules: frontend/src/tutorials/polish-g9.test.ts.
import { test, expect } from '@playwright/test';
import { coach, ensureReady, resetTutorials } from './tutorials.helpers.js';

async function ready(page, hash, width = 1440) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

/** In page: the focused element through shadow roots, as "tag[data-testid]". */
const focused = () => {
  let a = document.activeElement;
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  return a ? `${a.localName}[${a.getAttribute('data-testid') ?? ''}]` : 'none';
};

test.describe.serial('Polish G9: tutorials UI', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });
  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
  });

  for (const width of [1440, 1024, 390]) {
    test(`Learn this menu is sl-dropdown + sl-menu, inside the viewport, suffix has time and status (${width})`, async ({ page }) => {
      await ready(page, '#resumes', width);
      const view = page.getByTestId('view-resumes');
      const more = view.getByTestId('learn-this-more');
      await more.click();
      const menu = view.getByRole('menu', { name: 'Resumes tutorials' });
      await expect(menu).toBeVisible();
      await expect(view.locator('hud-learn-this sl-dropdown sl-menu')).toBeVisible(); // (the Apply menus are sl-dropdowns too)
      await expect(more).toHaveAttribute('aria-expanded', 'true');
      // The show animation (scale) has ended before anything is measured.
      await page.waitForFunction(() => document.getAnimations().every((x) => x.playState !== 'running'));
      const first = menu.getByRole('menuitem').first();
      await expect(first).toHaveAccessibleName(/^Tailor your first resume, about \d+ minutes?, New, starts here$/);
      await expect(first.locator('[slot="suffix"]')).toHaveText(/~\d+ min\s*New/);
      await expect(first.locator('[slot="suffix"] sl-badge')).toHaveText('New');
      const vw = page.viewportSize().width;
      // Inside the window with the 16 px gutter, and every item inside the menu (polled: the panel scales in).
      await expect
        .poll(async () => {
          const box = await menu.boundingBox();
          const out = [];
          if (box.x < 16 - 0.5 || box.x + box.width > vw - 16 + 0.5) out.push(`menu ${box.x}..${box.x + box.width}`);
          for (const it of await menu.getByRole('menuitem').all()) {
            const b = await it.boundingBox();
            if (b.x + b.width > box.x + box.width + 1) out.push(`item ${b.x + b.width}`);
          }
          return out;
        })
        .toEqual([]);
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
      expect(await page.evaluate(focused)).toBe('button[learn-this-more]');
    });
  }

  test('Learn this menu by keyboard: Enter opens on the first item, arrows move, Esc returns focus, Enter starts', async ({ page }) => {
    await ready(page, '#resumes');
    const view = page.getByTestId('view-resumes');
    const more = view.getByTestId('learn-this-more');
    await more.focus();
    await page.keyboard.press('Enter');
    const menu = view.getByRole('menu', { name: 'Resumes tutorials' });
    const items = menu.getByRole('menuitem');
    await expect(items.first()).toBeFocused();
    await expect(items.nth(1)).toHaveAttribute('tabindex', '-1');
    await page.keyboard.press('ArrowDown');
    await expect(items.nth(1)).toBeFocused();
    await page.keyboard.press('End');
    await expect(items.last()).toBeFocused();
    await page.keyboard.press('Home');
    await expect(items.first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(more).toBeFocused();
    // An outside click closes it.
    await more.click();
    await expect(menu).toBeVisible();
    await page.mouse.click(5, 450);
    await expect(menu).toBeHidden();
    // Enter on an item starts that tutorial.
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(items.first()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(coach(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(coach(page)).toHaveCount(0);
  });

  test('the coach heading focus ring is the token outline', async ({ page }) => {
    await ready(page, '#jobs');
    await page.goto('/#tutorial/jobs-search');
    await expect(coach(page)).toBeVisible();
    const title = page.getByTestId('coach-title');
    await expect(title).toBeFocused();
    const [o, tok] = await title.evaluate((h) => {
      const s = getComputedStyle(h);
      const probe = document.createElement('div');
      probe.style.outline = 'var(--focus-outline)';
      document.body.append(probe);
      const t = getComputedStyle(probe).outlineColor;
      probe.remove();
      return [s.outlineColor, t];
    });
    expect(o).toBe(tok);
    await page.keyboard.press('Escape');
  });

  test('p8-8: the nudge at 390 is a grid, Dismiss pinned top-right beside the message, Start under it', async ({ page }) => {
    await ready(page, '#inbox', 390);
    const nudge = page.getByTestId('tutorial-nudge');
    await expect(nudge).toBeVisible();
    const s = await page.getByTestId('nudge-start').boundingBox();
    const d = await page.getByTestId('nudge-dismiss').boundingBox();
    const m = await nudge.locator('.msg').boundingBox();
    const n = await nudge.boundingBox();
    // Dismiss shares the message's first row, at the right edge (inside the box), never a row of its own.
    expect(d.y).toBeLessThan(m.y + m.height);
    expect(d.x).toBeGreaterThan(m.x + m.width - 1);
    expect(n.x + n.width - (d.x + d.width)).toBeLessThanOrEqual(16);
    expect(s.y).toBeGreaterThanOrEqual(m.y + m.height - 1);
    await page.getByTestId('nudge-dismiss').click();
    await expect(nudge).toHaveCount(0);
  });

  for (const width of [1440, 390]) {
    test(`p8-3, p8-15: the hub fits at ${width}: no row overflows, the filter is sl-input, Clear filter empties it`, async ({ page }) => {
      await ready(page, '#jobs', width);
      await page.request.put('/api/tutorials/progress', { data: { v: 1, progress: { 'jobs-search': { status: 'in_progress', step: 1 } }, nudges: [] } });
      await page.reload();
      await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('hud-tutorials-open')));
      const hubEl = page.getByTestId('tutorials-hub');
      await expect(hubEl).toBeVisible();
      const over = await page.evaluate(() => {
        const out = [];
        const walk = (root) => {
          for (const el of root.querySelectorAll('*')) {
            if (el.matches?.('[data-testid="tut-row"]')) {
              const r = el.getBoundingClientRect();
              for (const b of el.querySelectorAll('button')) {
                const q = b.getBoundingClientRect();
                if (q.right > r.right + 0.5 || q.left < r.left - 0.5) out.push(`${el.dataset.id}:${b.textContent.trim()}`);
              }
            }
            if (el.shadowRoot) walk(el.shadowRoot);
          }
        };
        walk(document);
        return out;
      });
      expect(over).toEqual([]);
      const filter = page.getByTestId('tut-filter');
      await expect(filter).toHaveJSProperty('localName', 'sl-input');
      await filter.locator('input').fill('zzzz');
      await expect(page.getByTestId('tut-empty')).toBeVisible();
      await page.getByTestId('tut-clear-filter').click();
      await expect(page.getByTestId('tut-empty')).toHaveCount(0);
      await expect(filter.locator('input')).toBeFocused();
    });
  }
});
