// polish-ui-components G3 (Resumes) in Brave: the standard controls (sl-select status and chat picker,
// sl-radio-button Pages and PDF/Edit text, the hidden batch file input behind a paperclip button,
// aria-current on the open mission, sl-tooltip on icon-only buttons) work by mouse and keyboard, and
// keep their sizes and alignment at 1440, 1024 and 390.
import { test, expect } from '@playwright/test';
import { ensureReady } from './tutorials.helpers.js';
import { ensureApplication } from './port-c.helpers.js';
import { slPick } from './sl.helpers.js';

const card = (page, id) => page.getByTestId('mission-log').locator(`[data-app-id="${id}"]`);

test.describe.serial('polish G3: Resumes controls', () => {
  let appId;
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
    appId = await ensureApplication(request);
  });

  test('status is a small sl-select with capitalised labels; a pick saves and survives a reload', async ({ page, request }) => {
    // Own state (integrate-v3): this mission starts as Generated, and the Interview count is read
    // from the server, since earlier specs may leave other missions in Interview.
    expect((await request.patch(`/api/applications/${appId}`, { data: { status: 'generated' } })).ok()).toBeTruthy();
    const interviews = (await (await request.get('/api/stats')).json()).by_status.interview ?? 0;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await expect(page.getByTestId('stat-interview')).toHaveText(String(interviews));
    const sel = card(page, appId).getByTestId('status-select');
    await expect(sel).toHaveJSProperty('localName', 'sl-select');
    await expect(sel).toHaveAttribute('size', 'small');
    const labels = await sel.locator('sl-option').allTextContents();
    expect(labels.map((l) => l.trim())).toEqual(['Generated', 'Applied', 'Interview', 'Offer', 'Rejected', 'Archived']);
    // The mission does not open when the status is changed (the click stays on the select).
    await slPick(card(page, appId), 'status-select', 'interview');
    await expect(page.getByTestId('stat-interview')).toHaveText(String(interviews + 1));
    await page.reload();
    await expect(card(page, appId).getByTestId('status-select')).toHaveJSProperty('value', 'interview');
    // Keyboard: focus, arrow down opens, Esc closes and focus stays on the select.
    const again = card(page, appId).getByTestId('status-select');
    // Keyboard path: the title (Open) is followed by the status select.
    await card(page, appId).getByTestId('open-btn').focus();
    await page.keyboard.press('Tab');
    expect(await again.evaluate((el) => el.matches(':focus-within'))).toBe(true);
    await page.keyboard.press('ArrowDown');
    await expect(again).toHaveAttribute('open', '');
    await page.keyboard.press('Escape');
    await expect(again).not.toHaveAttribute('open', '');
    expect(await again.evaluate((el) => el.matches(':focus-within'))).toBe(true);
    // Keyboard pick: open, move to Generated (first), Enter.
    await page.keyboard.press('ArrowDown');
    await expect(again).toHaveAttribute('open', '');
    await expect(again.locator('sl-option[value="generated"]')).toBeVisible();
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    await expect(again).toHaveJSProperty('value', 'generated');
    await expect(page.getByTestId('stat-interview')).toHaveText(String(interviews));
  });

  test('the open mission is aria-current; its title has a tooltip; icon-only buttons have tooltips', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    const open = card(page, appId).getByTestId('open-btn');
    await open.click();
    await expect(open).toHaveAttribute('aria-current', 'true');
    await expect(open).not.toHaveAttribute('aria-pressed', /.*/);
    await expect(card(page, appId).getByTestId('mission-title-tip')).toHaveAttribute('content', /Globex/);
    for (const id of ['fullscreen-btn', 'open-new-tab']) {
      const btn = page.getByTestId(id);
      await expect(btn).toHaveAttribute('aria-label', /.+/);
      await expect(btn).not.toHaveAttribute('title', /.*/);
      expect(await btn.evaluate((el) => el.parentElement?.localName)).toBe('sl-tooltip');
    }
  });

  test('PDF / Edit text is a radio group: click and arrow keys switch the view', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    await card(page, appId).getByTestId('open-btn').click();
    const pdf = page.getByTestId('doc-tab-pdf');
    const edit = page.getByTestId('doc-tab-edit');
    await expect(pdf).toHaveJSProperty('localName', 'sl-radio-button');
    await expect(pdf).toHaveAttribute('checked', '');
    await edit.click();
    await expect(edit).toHaveAttribute('checked', '');
    await expect(page.getByTestId('doc-lines')).toBeVisible();
    await expect(page.getByTestId('pdf-preview')).toBeHidden();
    // Arrow keys move within the group (radio semantics).
    await page.keyboard.press('ArrowLeft');
    await expect(pdf).toHaveAttribute('checked', '');
    await expect(page.getByTestId('pdf-preview')).toBeVisible();
    // Both buttons share one height with the other small controls of the row.
    const h = (await pdf.boundingBox()).height;
    expect(Math.abs(h - (await page.getByTestId('preview-download').boundingBox()).height)).toBeLessThanOrEqual(1);
  });

  test('Pages is a radio group (auto / 1 / 2) in the Paste JD panel', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    await page.getByTestId('jd-toggle').click();
    const pages = page.getByTestId('pages-select');
    await expect(pages).toHaveJSProperty('localName', 'sl-radio-group');
    await expect(pages).toHaveJSProperty('value', 'auto');
    await pages.locator('sl-radio-button[value="1"]').click();
    await expect(pages).toHaveJSProperty('value', '1');
  });

  test('batch: a paperclip button opens the hidden file input; the file name shows as a chip', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    await page.getByTestId('batch-toggle').click();
    const input = page.getByTestId('batch-file');
    await expect(input).toBeHidden();
    const choose = page.getByTestId('batch-choose');
    await expect(choose).toBeVisible();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), choose.click()]);
    await chooser.setFiles({ name: 'links.txt', mimeType: 'text/plain', buffer: Buffer.from('https://example.com/a\nhttps://example.com/b\n') });
    await expect(page.getByTestId('batch-file-name')).toHaveText(/links\.txt/);
    await expect(page.getByTestId('batch-count')).toContainText('2');
    const box = page.getByTestId('batch-list').locator('input.check').first();
    await expect(box).toBeChecked();
    await box.uncheck();
    await expect(page.getByTestId('batch-process-selected')).toContainText('(1)');
  });

  // add-assistant 7.1: the assistant is about the open resume (its context chip; opened from the title
  // bar, remove-ask-claude-entry-points), and its thread picker is the small sl-select.
  test('the assistant is about the open resume; its thread picker is a small sl-select', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    await card(page, appId).getByTestId('open-btn').click();
    await page.getByTestId('assistant-toggle').click();
    const job = (await (await page.request.get(`/api/applications/${appId}`)).json()).job;
    await expect(page.getByTestId('assistant-context')).toContainText(job);
    const sel = page.getByTestId('assistant-thread');
    await expect(sel).toHaveJSProperty('localName', 'sl-select');
    await expect(sel).toHaveAttribute('size', 'small');
    await page.keyboard.press('Escape');
  });

  test('p2-1: at 390 the Paste JD panel is one column (the JD textarea spans the panel)', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/#resumes');
    await page.getByTestId('jd-toggle').click();
    const ta = await page.getByTestId('jd-input').boundingBox();
    const job = await page.getByTestId('job-input').boundingBox();
    expect(ta.width).toBeGreaterThan(280);
    expect(job.y).toBeGreaterThan(ta.y + ta.height - 1);
  });

  test('p2-2: a link without http(s) is refused at the field, not by the browser', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    const url = page.getByTestId('url-input');
    await url.fill('acme.com/jobs/1');
    await url.press('Enter');
    await expect(page.getByTestId('launch-error')).toContainText(/http/);
    await expect(url).toHaveAttribute('aria-invalid', 'true');
    await expect(url).toHaveAttribute('aria-describedby', 'launch-error');
    await expect(url).toBeFocused();
    await url.fill('');
  });

  test('p2-9: at 390, Full screen and the new tab live in a More menu; Full screen opens the viewer', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/#resumes');
    await card(page, appId).getByTestId('open-btn').click();
    const more = page.getByTestId('preview-more');
    await expect(more).toBeVisible();
    await more.click();
    const fs = page.getByTestId('fullscreen-btn');
    await expect(fs).toHaveJSProperty('localName', 'sl-menu-item');
    await expect(page.getByTestId('open-new-tab')).toBeVisible();
    await fs.click();
    await expect(page.getByTestId('viewer')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('viewer')).toBeHidden();
  });

  test('p2-5/p2-6: with no mission open the preview is centred with a CTA; no "pasted JD" source', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    await expect(page.getByTestId('source-info')).not.toContainText('pasted JD');
    const cta = page.getByTestId('preview-empty-cta');
    await expect(cta).toBeVisible();
    await cta.click();
    await expect(page.getByTestId('url-input')).toBeFocused();
  });

  for (const w of [1440, 1280, 1024, 390]) {
    test(`measurements at ${w}: the card rows share one control height and fit the card`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: 900 });
      await page.goto('/#resumes');
      const c = card(page, appId);
      const sel = await c.getByTestId('status-select').boundingBox();
      const dl = await c.getByTestId('download-btn').boundingBox();
      const notes = await c.locator('input.notes').boundingBox();
      // Never squeezed to an empty box: a narrow card wraps its row instead.
      expect(notes.width).toBeGreaterThanOrEqual(50);
      // 28px controls: the status on the meta row, download beside the notes.
      expect(Math.abs(sel.height - dl.height)).toBeLessThanOrEqual(1);
      expect(Math.abs(notes.height - dl.height)).toBeLessThanOrEqual(1);
      expect(Math.abs(notes.y + notes.height / 2 - (dl.y + dl.height / 2))).toBeLessThanOrEqual(1);
      // Nothing runs past the card, and the status shows "Generated" whole.
      const cb = await c.boundingBox();
      for (const b of [sel, dl, notes]) expect(b.x + b.width).toBeLessThanOrEqual(cb.x + cb.width + 0.5);
      const over = await c.locator('.meta').evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(over).toBeLessThanOrEqual(1);
    });
  }
});
