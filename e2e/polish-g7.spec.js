// Polish G7 (polish-ui-components): the other Settings tabs, measured in Brave at 1440, 1024 and 390.
//  p6-1   the Privacy audit table is stacked cards below 600 (no sideways scroll)
//  p6-3   the Delete dialog: --dialog-w, the note's icon on its first line, the hint clear of the field
//  p6-16  the two Privacy cards' buttons share one line
//  p6-17  audit cells share one middle line
//  p5-1/2 the gap before the profile bar; one gap (not two) between panels in a column
//  p5-10  three arrow steps on the daily cap send one PATCH
//  p5-12  the Gmail number fields stack at 390
//  p5-16  the status dot sits on the first line
//  p6-9   the Saved edit row has one control height
//  p6-13  the Job sources filter bar fits at 390 and 1024
import { test, expect } from '@playwright/test';
import { ensureReady, resetTutorials } from './tutorials.helpers.js';

const W = { 1440: { width: 1440, height: 900 }, 1024: { width: 1024, height: 800 }, 390: { width: 390, height: 844 } };

async function open(page, hash, w) {
  await page.setViewportSize(W[w]);
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

const box = (loc) => loc.evaluate((el) => el.getBoundingClientRect().toJSON());

test.describe('polish g7: the other Settings tabs', () => {
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
    // Gmail connected (fake mail), a saved search, and audit entries to show.
    expect((await request.put('/api/mail/account', { data: { email: 'g7@gmail.com', from_name: 'G Seven', app_password: 'abcd efgh ijkl mnop' } })).ok()).toBeTruthy();
    expect((await request.post('/api/export')).ok()).toBeTruthy();
    const saved = await (await request.get('/api/saved-searches')).json();
    if (!saved.items.some((i) => i.query.q === 'polish g7 search')) expect((await request.post('/api/saved-searches', { data: { q: 'polish g7 search', min_score: 50 } })).ok()).toBeTruthy();
  });
  test.afterAll(async ({ request }) => {
    await request.delete('/api/mail/account');
    await resetTutorials(request);
  });

  test('p6-1, p6-17: audit rows are cards at 390 and share a middle line at 1440', async ({ page }) => {
    await open(page, '#settings-privacy', 390);
    const panel = page.getByTestId('stab-panel-privacy');
    await expect(panel.getByTestId('audit-row').first()).toBeVisible();
    const wrap = panel.locator('.audit-wrap');
    const [sw, cw] = await wrap.evaluate((el) => [el.scrollWidth, el.clientWidth]);
    expect(sw).toBeLessThanOrEqual(cw);
    expect(await panel.getByTestId('audit-row').first().evaluate((el) => getComputedStyle(el).display)).toBe('grid');

    await open(page, '#settings-privacy', 1440);
    const row = page.getByTestId('stab-panel-privacy').getByTestId('audit-row').first();
    // Measured once the row and its chip have rendered: right after the reload the chip (a custom
    // element) can still be unlaid-out, which read as a 677px gap in a full shard run.
    await expect(row.locator('td.kind hud-chip')).toBeVisible();
    await expect
      .poll(async () => {
        const when = await box(row.locator('td.when time'));
        const chip = await box(row.locator('td.kind hud-chip'));
        return Math.abs(when.y + when.height / 2 - (chip.y + chip.height / 2));
      })
      .toBeLessThanOrEqual(2);
  });

  test('p6-16: Export my data and Delete everything… share one line at 1440', async ({ page }) => {
    await open(page, '#settings-privacy', 1440);
    const exp = await box(page.getByTestId('export-btn'));
    const del = await box(page.getByTestId('delete-open'));
    expect(Math.abs(exp.y + exp.height - (del.y + del.height))).toBeLessThanOrEqual(1);
  });

  test('p6-3: the Delete dialog is --dialog-w wide, its note icon on the first line, the hint clear of the field', async ({ page }) => {
    await open(page, '#settings-privacy', 1440);
    await page.getByTestId('delete-open').click();
    const dlg = page.getByTestId('delete-dialog');
    // After the open animation (it scales the panel).
    await expect.poll(() => dlg.evaluate((el) => Math.round(el.shadowRoot.querySelector('[part~="panel"]').getBoundingClientRect().width))).toBe(520);
    const note = dlg.locator('#delete-form .alert');
    const icon = await box(note.locator('sl-icon'));
    const text = await box(note.locator('span').first());
    expect(icon.y - text.y).toBeLessThanOrEqual(6);
    const input = await box(page.getByTestId('delete-phrase'));
    const hint = await box(dlg.locator('#delete-phrase-hint'));
    expect(hint.y - (input.y + input.height)).toBeGreaterThanOrEqual(4);
    await page.getByTestId('delete-cancel').click();
  });

  test('p5-1, p5-2: a gap before the profile bar, one gap between panels in a column', async ({ page }) => {
    await open(page, '#settings-profile', 1440);
    const bar = page.locator('.profile-bar');
    await expect(bar).toBeVisible();
    const src = await box(page.locator('hud-profile-sources'));
    const b = await box(bar);
    expect(b.y - (src.y + src.height)).toBeGreaterThanOrEqual(12);
    const head = await box(page.locator('section[aria-labelledby="h-p-head"]'));
    const sum = await box(page.locator('section[aria-labelledby="h-p-sum"]'));
    expect(Math.round(sum.y - (head.y + head.height))).toBe(16);
  });

  test('p5-10, p5-16: three arrow steps send one PATCH; the dot sits on the first line', async ({ page }) => {
    await open(page, '#settings-connections', 1440);
    const cap = page.locator('#cap');
    await expect(cap).toBeVisible();
    const patches = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH' && r.url().endsWith('/api/mail/settings')) patches.push(r.postDataJSON());
    });
    const was = Number(await cap.inputValue());
    await cap.focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp');
    await page.waitForTimeout(1500);
    expect(patches).toEqual([{ daily_cap: was + 3 }]);
    await cap.fill(String(was));
    await cap.blur();
    await expect.poll(() => patches.length).toBe(2);

    const dot = await box(page.locator('.state-row .dot'));
    const status = await page.getByTestId('gmail-status').evaluate((el) => {
      const r = document.createRange();
      r.selectNodeContents(el);
      return r.getClientRects()[0].toJSON();
    });
    expect(Math.abs(dot.y + dot.height / 2 - (status.y + status.height / 2))).toBeLessThanOrEqual(2);
  });

  test('p5-12: the cap and delay fields stack at 390', async ({ page }) => {
    await open(page, '#settings-connections', 390);
    const a = await box(page.locator('#cap'));
    const b = await box(page.locator('#fdays'));
    expect(Math.abs(a.x - b.x)).toBeLessThanOrEqual(1);
    expect(b.y).toBeGreaterThan(a.y + a.height);
  });

  test('p6-9: the Saved edit row has one control height; a bad score is caught inline', async ({ page }) => {
    await open(page, '#settings-saved', 1440);
    const row = page.getByTestId('saved-row').filter({ hasText: 'polish g7 search' });
    await row.getByTestId('saved-edit').click();
    const sel = await row.getByTestId('saved-edit-interval').evaluate((el) => el.shadowRoot.querySelector('[part~="combobox"]').getBoundingClientRect().height);
    const min = (await box(row.getByTestId('saved-edit-min'))).height;
    const save = (await box(row.getByTestId('saved-edit-save'))).height;
    expect(Math.round(sel)).toBe(32);
    expect(Math.round(min)).toBe(32);
    expect(Math.round(save)).toBe(32);
    await row.getByTestId('saved-edit-min').fill('150');
    await row.getByTestId('saved-edit-save').click();
    await expect(row.getByTestId('saved-edit-min-error')).toContainText('0 to 100');
    await row.getByTestId('saved-edit-cancel').click();
  });

  test('p6-13: the Job sources filter bar fits at 390 and 1024', async ({ page }) => {
    for (const w of [390, 1024]) {
      await open(page, '#settings-sources', w);
      // job-index A: the Companies manager has its own .portals-bar; this test is about the portals one.
      const bar = page.locator('.portals-bar', { has: page.locator('#portals-search') });
      await expect(bar).toBeVisible();
      const b = await box(bar);
      for (const sel of ['#portals-search', '[data-testid="portals-category"]', '[data-testid="portals-show"]']) {
        const r = await box(page.locator(sel));
        expect(r.x + r.width, `${sel} at ${w}`).toBeLessThanOrEqual(b.x + b.width + 1);
      }
    }
  });
});
