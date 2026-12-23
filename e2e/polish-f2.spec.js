// polish-ui-components F2 (Resumes, round 17 leftovers) in Brave:
// - q2-1: the chat badge sits in the meta row beside the match %; notes, download and trash share one
//   fixed grid row at 1440, 1024 and 390.
// - q2-3: a preview of 480px or less (the chat dock open at 1440) folds Download, Full screen and New
//   tab into More, the header actions keep one row, and the PDF loads without its (clipped) toolbar.
// - q2-2: the generator footer keeps Approve on Edit's row; narrow, the secondary actions are in a menu.
// - q2-4: the draft's status line opens below the drawer head with the body's padding intact.
// - q2-5: a batch line of words without commas is one skipped entry; the count counts lines.
// - q2-6: clicking a mission title hides its tooltip.
// - q9-7: truncated text (batch file name, preview title, headline, evidence) uses sl-tooltip, not title.
import { test, expect } from '@playwright/test';
import { ensureReady } from './tutorials.helpers.js';
import { ensureAccount, ensureApplication, onlyMission } from './port-c.helpers.js';

const card = (page, id) => page.getByTestId('mission-log').locator(`[data-app-id="${id}"]`);
const top = async (loc) => Math.round((await loc.boundingBox()).y);

async function openMission(page, appId) {
  await page.goto('/#resumes');
  await card(page, appId).getByTestId('open-btn').click();
  await expect(page.getByTestId('detail-title')).toHaveText(/Globex/);
}

async function openDraft(page, appId) {
  await openMission(page, appId);
  await page.getByTestId('generate-btn').click();
  await page.getByTestId('gen-cover_letter').click();
  const gen = page.getByTestId('generator');
  await expect(gen.getByTestId('gen-start').or(gen.getByTestId('gen-doc'))).toBeVisible();
  if (!(await gen.getByTestId('gen-doc').isVisible())) await gen.getByTestId('gen-start').click();
  await expect(gen.getByTestId('gen-doc')).toBeVisible();
  return gen;
}

test.describe('polish F2: Resumes', () => {
  let appId;
  test.beforeAll(async ({ request }) => {
    await ensureReady(request);
    await ensureAccount(request);
    appId = await ensureApplication(request);
  });

  for (const [w, h] of [
    [1440, 900],
    [1024, 768],
    [390, 844],
  ]) {
    // add-assistant 7.1: the per-resume chat badge went with the old dock; the one row stays.
    test(`q2-1 at ${w}: notes, download and trash share one row`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await onlyMission(page, appId);
      await page.goto('/#resumes');
      const c = card(page, appId);
      await expect(c).toBeVisible();
      await expect(c.getByTestId('mission-chat')).toHaveCount(0);
      const notes = c.locator('input.notes');
      const dl = c.getByTestId('download-btn');
      const del = c.locator('hud-confirm-delete');
      const t = await top(notes);
      const center = async (loc) => {
        const b = await loc.boundingBox();
        return b.y + b.height / 2;
      };
      const nc = await center(notes);
      expect(Math.abs((await center(dl)) - nc)).toBeLessThanOrEqual(2);
      expect(Math.abs((await center(del)) - nc)).toBeLessThanOrEqual(2);
      expect(t).toBeGreaterThan(await top(c.getByTestId('status-select')));
      // Nothing in the card overflows it.
      const overflow = await c.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }

  // add-assistant 7.1: the chat is the assistant's side panel (420px, the old dock was 460px), so the
  // preview beside it is about 500px: its actions stay one row, as buttons or folded into More.
  test('q2-3: with the chat open at 1440, the preview actions stay one row and fit the panel', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await onlyMission(page, appId);
    await openMission(page, appId);
    await expect(page.getByTestId('preview-download')).toHaveJSProperty('localName', 'a');
    await expect(page.getByTestId('pdf-preview')).not.toHaveAttribute('src', /toolbar=0/);
    await page.getByTestId('assistant-toggle').click();
    await expect(page.locator('hud-stage-resumes')).toHaveAttribute('asking', '');
    await expect(page.getByTestId('assistant-panel')).toBeVisible();
    const actions = page.locator('hud-stage-resumes .detail-actions');
    const tops = await actions.evaluate((el) => [...el.children].map((c) => Math.round((c.localName === 'sl-tooltip' || c.localName === 'sl-dropdown' ? c.firstElementChild ?? c : c).getBoundingClientRect().top)));
    expect(new Set(tops).size).toBe(1);
    const fits = await actions.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    expect(fits).toBe(true);
    // Download is reachable either way.
    if (await page.getByTestId('preview-more').isVisible()) {
      await page.getByTestId('preview-more').click();
      await expect(page.getByTestId('preview-download')).toHaveJSProperty('localName', 'sl-menu-item');
    }
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('preview-download').click()]);
    expect(download.suggestedFilename()).toMatch(/\.pdf$/);
  });

  test('q2-3 at 1024 without the chat: the preview (512px) keeps Download, Full screen and New tab as buttons', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await onlyMission(page, appId);
    await openMission(page, appId);
    await expect(page.getByTestId('preview-download')).toHaveJSProperty('localName', 'a');
    await expect(page.getByTestId('fullscreen-btn')).toHaveJSProperty('localName', 'button');
    await expect(page.getByTestId('preview-more')).toHaveCount(0);
  });

  test('q2-2 and q2-4 at 1440: Approve is on Edit\'s row; the status line keeps the body padding above it', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const gen = await openDraft(page, appId);
    const approve = gen.getByTestId('gen-approve');
    if (!(await approve.isVisible())) {
      // An earlier run approved it: a new draft.
      await gen.getByTestId('gen-new').click();
      await gen.getByTestId('gen-start').click();
      await expect(approve).toBeVisible();
    }
    expect(await top(approve)).toBe(await top(gen.getByTestId('gen-edit')));
    await expect(gen.getByTestId('gen-regenerate')).toHaveJSProperty('localName', 'button');
    // q2-4: reopen on the draft (the status is focused); it sits at least the body padding below the head.
    await page.keyboard.press('Escape');
    await page.getByTestId('generate-btn').click();
    await page.getByTestId('gen-cover_letter').click();
    const status = gen.getByTestId('gen-doc-status');
    await expect(status).toBeFocused();
    const gap = await status.evaluate((el) => {
      const drawer = el.getRootNode().host.shadowRoot.querySelector('hud-drawer');
      const head = drawer.shadowRoot.querySelector('header').getBoundingClientRect();
      return el.getBoundingClientRect().top - head.bottom;
    });
    expect(gap).toBeGreaterThanOrEqual(12);
  });

  test('q2-2 at 390: the footer is one row: More (secondary actions), Edit, Approve', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await onlyMission(page, appId);
    const gen = await openDraft(page, appId);
    const approve = gen.getByTestId('gen-approve');
    const more = gen.getByTestId('gen-foot-more');
    await expect(more).toBeVisible();
    expect(await top(approve)).toBe(await top(gen.getByTestId('gen-edit')));
    expect(await top(more)).toBe(await top(approve));
    await more.click();
    await expect(gen.getByTestId('gen-new')).toHaveJSProperty('localName', 'sl-menu-item');
    await expect(gen.getByTestId('gen-regenerate')).toHaveJSProperty('localName', 'sl-menu-item');
    await expect(gen.getByTestId('gen-regenerate')).toBeVisible();
    await gen.getByTestId('gen-regenerate').click();
    // Regenerate from the menu does what the button does: a new draft (or asks first).
    await expect(gen.getByTestId('gen-progress').or(gen.getByTestId('gen-replace-confirm')).or(gen.getByTestId('gen-doc'))).toBeVisible();
  });

  test('q7-8: Generate draft is the primary in the drawer footer, last; it still starts a draft', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const gen = await openDraft(page, appId);
    await gen.getByTestId('gen-new').click();
    const start = gen.getByTestId('gen-start');
    await expect(start).toBeVisible();
    expect(await start.evaluate((el) => el.closest('[slot="footer"]') !== null)).toBe(true);
    expect(await start.evaluate((el) => el.parentElement.lastElementChild === el)).toBe(true);
    // Below the scrolling body: the footer sits under it.
    const foot = await start.evaluate((el) => el.getBoundingClientRect().top);
    const hint = await gen.locator('form.gen .hint').first().evaluate((el) => el.getBoundingClientRect().bottom);
    expect(foot).toBeGreaterThan(hint);
    await start.click();
    await expect(gen.getByTestId('gen-progress').or(gen.getByTestId('gen-doc'))).toBeVisible();
    await expect(gen.getByTestId('gen-doc')).toBeVisible();
  });

  test('q2-5: a line of words is one skipped entry, and the count counts it once', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    await page.getByTestId('batch-toggle').click();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByTestId('batch-choose').click()]);
    await chooser.setFiles({ name: 'links.txt', mimeType: 'text/plain', buffer: Buffer.from('https://example.com/a\nnot a link\n') });
    await expect(page.getByTestId('batch-count')).toHaveText('1 link · 1 invalid');
    await expect(page.locator('hud-stage-resumes .batch-invalid')).toHaveCount(1);
    await expect(page.locator('hud-stage-resumes .batch-invalid')).toContainText('Skipped: not a link');
    // q9-7: the file name chip's tooltip is an sl-tooltip.
    const chip = page.getByTestId('batch-file-name');
    await expect(chip).not.toHaveAttribute('title', /.*/);
    expect(await chip.evaluate((el) => el.parentElement?.localName)).toBe('sl-tooltip');
  });

  test('F1 heads-up (q9-2): heading counts are sl-badge, the score job a hud-chip, none uppercased', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await onlyMission(page, appId);
    await openMission(page, appId);
    await page.getByTestId('batch-toggle').click();
    const stage = page.locator('hud-stage-resumes');
    const found = await stage.evaluate((el) => {
      const r = el.shadowRoot;
      const transform = (n) => getComputedStyle(n.shadowRoot?.querySelector('[part="base"], [part="chip"]') ?? n).textTransform;
      const pick = (sel) => {
        const n = r.querySelector(sel);
        return n ? [n.localName, transform(n), n.textContent.trim()] : null;
      };
      return {
        missions: pick('#h-log sl-badge'),
        score: pick('#h-score hud-chip'),
        conf: pick('[data-testid="confidence-score"]'),
        batch: pick('[data-testid="batch-count"]'),
        tags: r.querySelectorAll('span.tag').length,
      };
    });
    expect(found.missions).toEqual(['sl-badge', 'none', '1 tracked']);
    expect(found.score?.slice(0, 2)).toEqual(['hud-chip', 'none']);
    expect(found.score?.[2]).toMatch(/Globex/);
    expect(found.conf?.slice(0, 2)).toEqual(['sl-badge', 'none']);
    expect(found.batch).toEqual(['sl-badge', 'none', 'no file']);
    expect(found.tags).toBe(0);
  });

  test('q2-6: clicking a mission title hides its tooltip; q9-7: preview title and headline use sl-tooltip', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await onlyMission(page, appId);
    await page.goto('/#resumes');
    const tip = card(page, appId).getByTestId('mission-title-tip');
    const title = card(page, appId).getByTestId('open-btn');
    await title.hover();
    await expect(tip).toHaveAttribute('open', '');
    await title.click();
    await expect(tip).not.toHaveAttribute('open', '');
    await expect(page.getByTestId('detail-title')).toHaveText(/Globex/);
    const dt = page.getByTestId('detail-title');
    await expect(dt).not.toHaveAttribute('title', /.*/);
    expect(await dt.evaluate((el) => el.parentElement?.localName)).toBe('sl-tooltip');
    const titled = await page.locator('hud-stage-resumes').evaluate((el) => [...el.shadowRoot.querySelectorAll('dl.readouts dd[title], .conf[title]')].length);
    expect(titled).toBe(0);
  });
});
