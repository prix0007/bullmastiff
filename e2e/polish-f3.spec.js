// Final polish F3: Settings part 2 and the Settings-wide leftovers, measured in Brave at 1440, 1024
// and 390 (q5-1, q5-2, q6-1, q6-3, q6-4, q6-5, q6-6, q6-7, q6-8).
import { test, expect } from '@playwright/test';
import { ensureReady, resetTutorials } from './tutorials.helpers.js';

const SIZES = { desk: { width: 1440, height: 900 }, mid: { width: 1024, height: 800 }, phone: { width: 390, height: 844 } };
const LONG_Q = 'senior frontend platform engineer design systems accessibility typescript react';

async function open(page, tab, size) {
  await page.setViewportSize(size);
  await page.goto(`/#settings-${tab}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId(`stab-${tab}`)).toHaveAttribute('aria-selected', 'true');
}

const box = (loc) =>
  loc.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom, right: r.right };
  });
const noPageScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

/** What makes a text field look like one: compared between a native input and an sl-select's combobox. */
const looks = (loc, part) =>
  loc.evaluate((el, part) => {
    const t = part ? el.shadowRoot.querySelector(`[part~="${part}"]`) : el;
    const cs = getComputedStyle(t);
    return { h: Math.round(t.getBoundingClientRect().height), bw: cs.borderTopWidth, bc: cs.borderTopColor, bg: cs.backgroundColor, pl: cs.paddingLeft, fs: cs.fontSize, radius: cs.borderTopLeftRadius };
  }, part);

test.describe('polish F3: Settings part 2', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });
  test.afterAll(async ({ request }) => {
    const saved = await (await request.get('/api/saved-searches')).json();
    for (const it of saved.items.filter((i) => i.query.q === LONG_Q)) await request.delete(`/api/saved-searches/${it.id}`);
    await resetTutorials(request);
  });

  test('q6-1: at 390 a long Preferences chip ellipsizes inside the panel and keeps its remove X', async ({ page }) => {
    await open(page, 'preferences', SIZES.phone);
    const input = page.getByTestId('prefs-location-input');
    const long = 'Remote EU (a long location name for wrapping)';
    await input.fill(long);
    await input.press('Enter');
    const chip = page.getByTestId('prefs-locations').locator('li.pchip').last();
    await expect(chip).toBeVisible();
    const panel = await box(page.locator('section[aria-labelledby="h-prefs-filters"]'));
    const c = await box(chip);
    expect(c.right).toBeLessThanOrEqual(panel.right - 8);
    const x = await box(chip.getByRole('button', { name: new RegExp(`Remove location ${long.replace(/[()]/g, '\\$&')}`) }));
    expect(x.right).toBeLessThanOrEqual(panel.right - 8);
    expect(x.w).toBeGreaterThanOrEqual(24);
    const label = chip.getByTestId('pref-chip');
    expect(await label.getAttribute('title')).toBe(long);
    expect(await label.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    expect(await noPageScroll(page)).toBe(true);
    await page.getByTestId('prefs-discard').click();
  });

  for (const size of Object.values(SIZES)) {
    test(`q6-7 at ${size.width}: the native fields look like sl-select (height, border, fill, padding, type)`, async ({ page }) => {
      await open(page, 'preferences', size);
      const ref = await looks(page.getByTestId('prefs-seniority-min'), 'combobox');
      for (const id of ['prefs-location-input', 'prefs-title-input', 'prefs-company-input', 'prefs-salary-amount']) {
        expect({ id, ...(await looks(page.getByTestId(id))) }).toEqual({ id, ...ref });
      }
      await open(page, 'sources', size);
      const cat = await looks(page.getByTestId('portals-category'), 'combobox');
      expect(await looks(page.getByTestId('portals-search'))).toEqual(cat);
      const search = await box(page.getByTestId('portals-search'));
      const catBox = await box(page.getByTestId('portals-category').locator('[part~="combobox"]'));
      expect(Math.round(search.h)).toBe(Math.round(catBox.h));
    });
  }

  for (const size of Object.values(SIZES)) {
    test(`q6-3 at ${size.width}: after an export the Privacy cards' buttons still share a baseline`, async ({ page }) => {
      await open(page, 'privacy', size);
      const exportBtn = page.getByTestId('export-btn');
      await exportBtn.locator('button').click();
      await expect(page.getByTestId('export-done')).toBeVisible();
      const a = await box(exportBtn);
      const b = await box(page.getByTestId('delete-open'));
      if (size.width >= 960) expect(Math.abs(a.bottom - b.bottom)).toBeLessThan(1);
      // The result is said under its button, inside the card.
      const done = await box(page.getByTestId('export-done'));
      expect(done.y).toBeGreaterThan(a.bottom);
    });
  }

  test.describe('saved searches', () => {
    test.beforeEach(async ({ request }) => {
      const saved = await (await request.get('/api/saved-searches')).json();
      if (!saved.items.some((i) => i.query.q === LONG_Q)) expect((await request.post('/api/saved-searches', { data: { q: LONG_Q, min_score: 50 } })).ok()).toBeTruthy();
    });

    for (const size of Object.values(SIZES)) {
      test(`q6-4 at ${size.width}: Run now, Edit and Delete on one row; a long query wraps beside the switch`, async ({ page }) => {
        await open(page, 'saved', size);
        const row = page.getByTestId('saved-row').filter({ hasText: LONG_Q });
        await expect(row).toBeVisible();
        const run = await box(row.getByTestId('saved-run'));
        const edit = await box(row.getByTestId('saved-edit'));
        const del = await box(row.getByTestId('saved-delete'));
        expect(Math.abs(run.y - edit.y)).toBeLessThan(1);
        expect(Math.abs(run.y + run.h / 2 - (del.y + del.h / 2))).toBeLessThan(2);
        const title = await box(row.locator('.saved-title'));
        const sw = await box(row.getByTestId('saved-enabled'));
        // The switch stays on the title's first line, to its right; the title wraps instead.
        expect(sw.x).toBeGreaterThan(title.right - 1);
        expect(sw.y).toBeLessThan(title.y + 12);
        expect(await noPageScroll(page)).toBe(true);
      });
    }

    for (const size of Object.values(SIZES)) {
      test(`q6-5 at ${size.width}: Notify at score reads like Check every; the error spans the form`, async ({ page }) => {
        await open(page, 'saved', size);
        const row = page.getByTestId('saved-row').filter({ hasText: LONG_Q });
        await row.getByTestId('saved-edit').click();
        const sel = row.getByTestId('saved-edit-interval');
        const min = row.getByTestId('saved-edit-min');
        await expect(min).toBeVisible();
        const selLabel = await sel.evaluate((el) => {
          const l = el.shadowRoot.querySelector('[part~="form-control-label"]');
          const cs = getComputedStyle(l);
          return { y: Math.round(l.getBoundingClientRect().y), fs: cs.fontSize, fw: cs.fontWeight, lh: cs.lineHeight, h: Math.round(l.getBoundingClientRect().height) };
        });
        const minLabel = await row.locator('label[for^="saved-min-"]').evaluate((l) => {
          const cs = getComputedStyle(l);
          return { y: Math.round(l.getBoundingClientRect().y), fs: cs.fontSize, fw: cs.fontWeight, lh: cs.lineHeight, h: Math.round(l.getBoundingClientRect().height) };
        });
        const combo = await box(sel.locator('[part~="combobox"]'));
        const input = await box(min);
        if (Math.abs(combo.y - input.y) < 40) {
          // Side by side: one label line and one control line.
          // Shoelace puts its label 1px under the host's top (an inline-block in its form control).
          expect({ ...minLabel, y: 0 }, JSON.stringify({ minLabel, selLabel })).toEqual({ ...selLabel, y: 0 });
          expect(Math.abs(minLabel.y - selLabel.y)).toBeLessThanOrEqual(1);
          expect(Math.abs(combo.y - input.y)).toBeLessThanOrEqual(1.01);
        } else {
          expect({ ...minLabel, y: 0 }).toEqual({ ...selLabel, y: 0 });
        }
        expect(Math.round(input.h)).toBe(Math.round(combo.h));
        await min.fill('150');
        await row.getByTestId('saved-edit-save').click();
        const err = row.getByTestId('saved-edit-min-error');
        await expect(err).toBeVisible();
        const form = await box(row.locator('form.saved-edit'));
        const e = await box(err);
        expect(e.w).toBeGreaterThan(form.w - 2 * 16 - 2);
        await row.getByTestId('saved-edit-cancel').click();
      });
    }
  });

  for (const size of Object.values(SIZES)) {
    test(`q5-1, q5-2 at ${size.width}: an armed bullet Delete stays in its toolbar row; Priority has one stepper`, async ({ page }) => {
      await open(page, 'profile', size);
      const item = page.locator('.pitem.bullet').first();
      await expect(item).toBeVisible();
      const prio = item.getByTestId('pitem-priority');
      expect(await prio.evaluate((el) => getComputedStyle(el).appearance)).toBe('textfield');
      const del = item.locator('hud-confirm-delete');
      await item.scrollIntoViewIfNeeded();
      // Positions relative to the bullet, so a scroll between reads does not count.
      const rel = async (loc) => {
        const [b, i] = [await box(loc), await box(item)];
        return { ...b, y: b.y - i.y, mid: b.y - i.y + b.h / 2 };
      };
      const edit = await rel(item.getByTestId('pitem-edit'));
      const restDel = await rel(del.locator('button[part="button"]'));
      expect(Math.abs(restDel.mid - edit.mid)).toBeLessThan(2);
      await del.locator('button[part="button"]').click();
      await expect(del.getByRole('button', { name: /^Cancel/ })).toBeVisible();
      const armed = await rel(del.locator('button[part="button"]'));
      const armedHost = await box(del);
      // On the toolbar's first row, where Edit was, and nothing spills out of the bullet.
      expect(Math.abs(armed.mid - edit.mid)).toBeLessThan(2);
      const it = await box(item);
      expect(armedHost.right).toBeLessThanOrEqual(it.right + 0.5);
      expect(await noPageScroll(page)).toBe(true);
      await del.getByRole('button', { name: /^Cancel/ }).click();
      // At 390, Priority and the move arrows stay together on one line.
      const p = await box(prio);
      const up = await box(item.getByRole('button', { name: /up$/ }));
      expect(Math.abs(p.y + p.h / 2 - (up.y + up.h / 2))).toBeLessThan(4);
    });
  }

  for (const size of Object.values(SIZES)) {
    test(`q6-6 at ${size.width}: one panel width per tab; watchlist, Saved and Learning match`, async ({ page }) => {
      await open(page, 'sources', size);
      const portals = await box(page.getByTestId('portals-panel'));
      const watch = await box(page.locator('section[aria-labelledby="h-watch"]'));
      expect(Math.round(watch.w)).toBe(Math.round(portals.w));
      await open(page, 'saved', size);
      const saved = await box(page.getByTestId('saved-panel'));
      await open(page, 'learning', size);
      const learn = await box(page.getByTestId('learning-panel'));
      expect(Math.round(learn.w)).toBe(Math.round(saved.w));
      expect(Math.round(saved.w)).toBe(Math.round(watch.w));
    });
  }

  test('q6-8: the Learning state is a hud-chip at the token size', async ({ page }) => {
    await open(page, 'learning', SIZES.desk);
    const st = page.getByTestId('learning-state');
    await expect(st).toBeVisible();
    expect(await st.evaluate((el) => el.localName)).toBe('hud-chip');
    const look = await st.evaluate((el) => {
      const cs = getComputedStyle(el.shadowRoot.querySelector('[part="chip"]'));
      const root = getComputedStyle(document.documentElement);
      return { fs: cs.fontSize, xs: root.getPropertyValue('--fs-xs').trim(), h: el.getBoundingClientRect().height };
    });
    expect(look.fs).toBe(look.xs);
    expect(look.h).toBeGreaterThanOrEqual(24);
  });
});

// Extra F3 items from the wizard and dialogs re-audit (q7-1, q7-2, q7-3, q7-5, q7-6).
test.describe('polish F3: dialogs and the wizard', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });
  test.afterAll(async ({ request }) => {
    await resetTutorials(request);
  });

  const rootPx = (page, token) => page.evaluate((t) => getComputedStyle(document.documentElement).getPropertyValue(t).trim(), token);
  /** The sl-dialog chrome: header and footer dividers, header padding, the close size, footer button heights. */
  const chrome = (dlg) =>
    dlg.evaluate(async (d) => {
      // Measure after the open animation (it scales the panel).
      await Promise.all(d.shadowRoot.getAnimations({ subtree: true }).map((a) => a.finished));
      const part = (n) => d.shadowRoot.querySelector(`[part~="${n}"]`);
      const close = part('close-button').shadowRoot?.querySelector('[part~="base"]') ?? part('close-button');
      const c = { width: close.offsetWidth, height: close.offsetHeight };
      return {
        headBorder: getComputedStyle(part('header')).borderBottomWidth,
        footBorder: getComputedStyle(part('footer')).borderTopWidth,
        titlePad: getComputedStyle(part('title')).paddingTop,
        close: [Math.round(c.width), Math.round(c.height)],
        footBtns: [...d.querySelectorAll('[slot="footer"]')].map((b) => b.offsetHeight),
      };
    });

  for (const size of [SIZES.desk, SIZES.phone]) {
    test(`q7-2, q7-5 at ${size.width}: Keyboard shortcuts has the modal chrome and a footer Close`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.goto('/#jobs');
      await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('hud-shortcuts-open')));
      const dlg = page.locator('sl-dialog#shortcuts');
      const close = dlg.getByTestId('shortcuts-close');
      await expect(close).toBeVisible();
      const c = await chrome(dlg);
      expect(c.headBorder).toBe('1px');
      expect(c.footBorder).toBe('1px');
      expect(c.titlePad).toBe('16px');
      const lg = parseFloat(await rootPx(page, '--ctl-lg'));
      expect(c.footBtns).toEqual([lg]);
      if (size.width < 600) expect(c.close).toEqual([44, 44]);
      // No empty band under the last row: the body ends a padding below it.
      const gap = await dlg.evaluate(async (d) => {
        await Promise.all(d.shadowRoot.getAnimations({ subtree: true }).map((a) => a.finished));
        const body = d.shadowRoot.querySelector('[part~="body"]').getBoundingClientRect();
        const last = d.querySelector('dl.keys dd:last-of-type').getBoundingClientRect();
        return body.bottom - last.bottom;
      });
      expect(gap).toBeLessThanOrEqual(17);
      await close.click();
      await expect(dlg).not.toHaveAttribute('open', '');
    });
  }

  test('q7-2, q7-3: Delete everything has the modal chrome and --ctl-lg footer buttons', async ({ page }) => {
    await open(page, 'privacy', SIZES.desk);
    await page.getByTestId('delete-open').click();
    const dlg = page.getByTestId('delete-dialog');
    await expect(page.getByTestId('delete-phrase')).toBeVisible();
    const c = await chrome(dlg);
    expect(c.headBorder).toBe('1px');
    expect(c.footBorder).toBe('1px');
    const lg = parseFloat(await rootPx(page, '--ctl-lg'));
    for (const h of c.footBtns) expect(h).toBe(lg);
    await page.getByTestId('delete-cancel').click();
  });

  test('q7-1: the Import from resume dialog title is the modal title inside Settings too', async ({ page }) => {
    await open(page, 'profile', SIZES.desk);
    await page.getByTestId('sources-import').click();
    const title = page.locator('dialog.ps-dialog .dlg-title');
    await expect(title).toBeVisible();
    const st = await title.evaluate((el) => ({ fs: getComputedStyle(el).fontSize, tt: getComputedStyle(el).textTransform, fw: getComputedStyle(el).fontWeight, ls: getComputedStyle(el).letterSpacing }));
    expect(st).toEqual({ fs: await rootPx(page, '--fs-lg'), tt: 'none', fw: '600', ls: 'normal' });
    await page.keyboard.press('Escape');
  });

  for (const h of [900, 1200]) {
    test(`q7-6 at 1440x${h}: the wizard grows with the viewport and its body shows a scroll-shadow cue`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: h });
      await page.goto('/#resumes');
      await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
      // The wizard opens again only in the "Replay first-run setup" tutorial (its sandbox).
      await page.goto('/#tutorial/first-run-setup');
      const wiz = page.locator('dialog.wiz');
      await expect(wiz).toBeVisible();
      const r = await wiz.evaluate((d) => ({ h: d.getBoundingClientRect().height, bg: getComputedStyle(d.querySelector('.dlg-body')).backgroundImage }));
      expect(r.h).toBeGreaterThanOrEqual(h * 0.8 - 2);
      expect(r.h).toBeLessThanOrEqual(h * 0.9);
      expect(r.bg).toContain('gradient');
    });
  }
});
