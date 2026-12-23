// add-documents-library (Track C 3.5): Resumes → Documents in the real app. The list, filters,
// search, sort and group, empty and no-match, opening an item (DRAFT watermark), each "Open in" link,
// "Review and approve" focusing Approve without approving, a direct deep link, 390 px (drawer, no
// horizontal scroll, focus back to the row), keyboard only, and every request staying on the HUD.
import { test, expect } from '@playwright/test';
import { slPick } from './sl.helpers.js';
import { MARK, SENT_SUBJECT, focused, openDocuments, row, seedLibrary, textOf, isFresh, cleanupLibrary } from './documents.helpers.js';

let seed;
const chips = (page) => page.locator('li.row hud-chip').allTextContents();

test.describe('Resumes → Documents', () => {
  let fresh = false;
  test.beforeAll(async ({ request }) => {
    test.setTimeout(240_000);
    fresh = await isFresh(request);
    seed = await seedLibrary(request);
  });
  test.afterAll(async ({ request }) => {
    await cleanupLibrary(request, fresh);
  });

  test('the Missions | Documents switch replaces the columns and the hash, with no history entry', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    const view = page.getByTestId('resumes-view');
    await expect(view).toHaveJSProperty('value', 'missions');
    await expect(page.getByTestId('mission-log')).toBeVisible();
    const before = await page.evaluate(() => history.length);
    await view.locator('sl-radio-button[value="documents"]').click();
    await expect(page).toHaveURL(/#\/resumes\/documents$/);
    await expect(page.getByTestId('doc-search')).toBeVisible();
    await expect(page.getByTestId('mission-log')).toBeHidden();
    await expect(page.getByTestId('url-input')).toBeHidden();
    expect(await page.evaluate(() => history.length)).toBe(before);
    await view.locator('sl-radio-button[value="missions"]').click();
    await expect(page).toHaveURL(/#resumes$/);
    await expect(page.getByTestId('mission-log')).toBeVisible();
  });

  test('every kind is listed with its chip, meta, badge, time and Copy; each filter and search reload', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openDocuments(page);
    await page.getByTestId('doc-search').fill(MARK);
    await expect(page.getByTestId('doc-result')).toHaveText('2 documents');
    // Search reaches the body text: "quillmark" is only in the two emails' bodies and subjects.
    await page.getByTestId('doc-search').fill('');
    await page.getByTestId('doc-search').press('Escape');
    for (const kind of ['Cover letter', 'Application answers', 'Interview prep', 'Recommendation letter', 'Email', 'Follow-up email']) {
      await page.getByTestId('doc-search').fill('');
      await slPick(page, 'doc-type', { label: kind === 'Follow-up email' ? 'Email' : kind });
      await expect.poll(async () => chips(page)).toContain(kind);
    }
    await slPick(page, 'doc-type', 'cover_letter');
    await expect.poll(async () => new Set(await chips(page))).toEqual(new Set(['Cover letter']));
    await slPick(page, 'doc-status', 'approved');
    const first = page.locator('li.row').first();
    await expect(first.locator('sl-badge')).toHaveText('Approved');
    await expect(first.locator('sl-badge')).toHaveAttribute('variant', 'success');
    await expect(first.locator('time')).toHaveAttribute('datetime', /Z$/);
    await expect(first.getByTestId('doc-row-copy')).toBeVisible();
    await expect(first).toContainText('Globex Platform Engineer');
    // Body text search: a phrase from the sent email's body only.
    await slPick(page, 'doc-type', 'all');
    await slPick(page, 'doc-status', 'all');
    await page.getByTestId('doc-search').fill(`about the ${MARK} project`);
    await expect(page.getByTestId('doc-result')).toHaveText('1 document');
    await expect(page.locator('li.row')).toHaveCount(1);
    await expect(row(page, SENT_SUBJECT)).toBeVisible();
  });

  test('sort by title and group by job (one h3 per job, "No job" last)', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openDocuments(page);
    await slPick(page, 'doc-sort', 'title');
    await expect
      .poll(async () => {
        const lower = (await page.locator('[data-testid="doc-row-open"]').allTextContents()).map((t) => t.trim().toLowerCase());
        return lower.length > 3 && lower.every((t, i) => i === 0 || lower[i - 1] <= t);
      })
      .toBe(true);
    const group = page.getByTestId('doc-group');
    await group.click();
    await expect(group).toHaveAttribute('aria-pressed', 'true');
    const heads = page.locator('h3.group-head');
    await expect(heads.first()).toBeVisible();
    const texts = await heads.allTextContents();
    expect(texts.some((t) => t.includes('Globex Platform Engineer'))).toBe(true);
    // Items without a job (if any) are grouped last, under "No job".
    const none = texts.findIndex((t) => t.startsWith('No job'));
    expect(none === -1 || none === texts.length - 1).toBe(true);
    // One heading per job: no job appears twice.
    const labels = texts.map((t) => t.replace(/\d+, \d+ documents?$/, ''));
    expect(new Set(labels).size).toBe(labels.length);
  });

  test('empty: "No documents yet" with Go to Missions; no match: Clear filters focuses Search', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.route('**/api/library?*', (route) => route.fulfill({ json: { items: [], total: 0, limit: 50, offset: 0, next_offset: null } }));
    await page.route('**/api/library', (route) => route.fulfill({ json: { items: [], total: 0, limit: 50, offset: 0, next_offset: null } }));
    await page.goto('/#/resumes/documents');
    const empty = page.locator('hud-state[kind="empty"][heading="No documents yet"]');
    await expect(empty).toHaveAttribute('heading', 'No documents yet');
    await empty.getByRole('button', { name: 'Go to Missions' }).click();
    await expect(page.getByTestId('resumes-view')).toHaveJSProperty('value', 'missions');
    await expect.poll(async () => (await focused(page)).testid).toMatch(/generate-btn|url-input/);
    await page.unrouteAll();
    await openDocuments(page);
    await page.getByTestId('doc-search').fill('zz-no-such-document-zz');
    const none = page.locator('hud-state[compact][message="No documents match these filters"]');
    await expect(none).toHaveAttribute('message', 'No documents match these filters');
    await none.getByRole('button', { name: 'Clear filters' }).click();
    await expect(page.getByTestId('doc-search')).toBeFocused();
    await expect(page.getByTestId('doc-search')).toHaveValue('');
    await expect(page.locator('li.row').first()).toBeVisible();
  });

  test('opening a draft: banner, DRAFT watermark (not in the text), focus on its title and the hash', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openDocuments(page);
    await slPick(page, 'doc-type', 'answers');
    await slPick(page, 'doc-status', 'draft');
    await page.locator('[data-testid="doc-row-open"]').first().click();
    const pane = page.getByTestId('doc-pane');
    await expect(pane.getByTestId('doc-banner')).toHaveText('Draft: not approved yet. Approve it in its source before you use it.');
    const text = pane.getByTestId('doc-text');
    await expect(text).toHaveClass(/draft/);
    const mark = await text.evaluate((el) => getComputedStyle(el, '::before').content);
    expect(mark).toContain('DRAFT');
    await expect(text).not.toContainText('DRAFT');
    await expect.poll(async () => (await focused(page)).tag).toBe('H2');
    await expect(page).toHaveURL(/#\/resumes\/documents\/answers\/doc-/);
    const id = page.url().split('/').pop();
    const doc = await textOf(request, 'answers', id);
    expect(await text.innerText()).toBe(doc.text);
  });

  test('"Open in" lands on the exact item in Generator, Letters and Outreach', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Generator
    await page.goto(`/#/resumes/documents/cover_letter/${seed.cover}`);
    const pane = page.getByTestId('doc-pane');
    await pane.getByTestId('doc-open-source').click();
    const gen = page.getByTestId('generator');
    await expect(gen).toBeVisible();
    const cover = await textOf(request, 'cover_letter', seed.cover);
    await expect(gen.getByTestId('gen-body')).toHaveText(cover.text);
    await expect(page).toHaveURL(/#resumes$/);
    await gen.getByTestId('drawer-close').click();
    // Letters
    await page.goto(`/#/resumes/documents/recommendation_letter/${seed.letter}`);
    await pane.getByTestId('doc-open-source').click();
    await expect(page).toHaveURL(/#letters$/);
    const letter = await textOf(request, 'recommendation_letter', seed.letter);
    await expect(page.getByTestId('letter-body')).toHaveValue(new RegExp(letter.text.split('\n')[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    await expect(page.getByTestId('letter-copy')).toBeVisible();
    // Outreach (a sent email, read-only, with its Copy buttons)
    await page.goto(`/#/resumes/documents/outreach_email/${seed.sent}`);
    await pane.getByTestId('doc-open-source').click();
    await expect(page).toHaveURL(/#outreach$/);
    await expect(page.getByTestId('draft-subject')).toHaveValue(SENT_SUBJECT);
    await expect(page.getByTestId('draft-body')).toBeDisabled();
    await expect(page.getByTestId('email-copy')).toBeVisible();
    await expect(page.getByTestId('email-copy-subject')).toBeVisible();
  });

  test('"Review and approve" focuses Approve in the generator and approves nothing', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const before = await textOf(request, 'answers', seed.answers);
    await page.goto(`/#/resumes/documents/answers/${seed.answers}`);
    const pane = page.getByTestId('doc-pane');
    await expect(pane.getByTestId('doc-approve')).toHaveText(/Review and approve/);
    await pane.getByTestId('doc-approve').click();
    const gen = page.getByTestId('generator');
    await expect(gen).toBeVisible();
    await expect.poll(async () => (await focused(page)).testid).toBe('gen-approve');
    await expect(gen.getByTestId('gen-approve-row')).toHaveCount(0);
    const after = await textOf(request, 'answers', seed.answers);
    expect(after.status).toBe('draft');
    expect(after.version).toBe(before.version);
  });

  test('a document made outside a mission has no Open in, and says so', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/#/resumes/documents/interview_prep/${seed.prep}`);
    const pane = page.getByTestId('doc-pane');
    await expect(pane.getByTestId('doc-outside')).toHaveText('Made outside a mission: it can only be read and copied here.');
    await expect(pane.getByTestId('doc-open-source')).toHaveCount(0);
  });

  test('390 px: the toolbar wraps, rows stack, no horizontal scroll; the item opens in a drawer and focus returns to its row', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openDocuments(page);
    await expect(page.locator('li.row').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    for (const copy of await page.getByTestId('doc-row-copy').all()) {
      const b = await copy.boundingBox();
      if (b) expect(b.x + b.width).toBeLessThanOrEqual(390);
    }
    const open = page.locator('[data-testid="doc-row-open"]').first();
    const title = (await open.textContent()).trim();
    await open.click();
    const drawer = page.getByTestId('doc-drawer');
    await expect(drawer.getByRole('dialog')).toBeVisible();
    await expect(drawer.getByTestId('doc-copy')).toBeVisible();
    await expect(drawer.getByTestId('doc-copy')).toHaveAttribute('in-modal', '');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.keyboard.press('Escape');
    await expect(drawer.getByRole('dialog')).toBeHidden();
    await expect.poll(async () => (await focused(page)).text).toBe(title);
    await expect(page).toHaveURL(/#\/resumes\/documents$/);
  });

  test('1024 with an item open: the narrow list stacks each row, titles keep their width (review r2)', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(`/#/resumes/documents/cover_letter/${seed.cover}`);
    await expect(page.getByTestId('doc-pane').getByTestId('doc-text')).toBeVisible();
    const first = page.locator('li.row').first();
    await expect(first).toBeVisible();
    const cols = await first.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
    expect(cols).toBe(1);
    const title = await first.getByTestId('doc-row-open').boundingBox();
    expect(title.width).toBeGreaterThan(150);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024);
  });

  test('keyboard only: the switch, a row, the pane title, then Copy', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    // Tab from the heading to the switch, then the arrow key picks Documents (an sl-radio-group).
    await page.locator('#resumes-h1').focus();
    for (let i = 0; i < 5 && !(await page.evaluate(() => { let a = document.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return !!a?.closest?.('sl-radio-button') || a?.getRootNode()?.host?.localName === 'sl-radio-button'; })); i++) await page.keyboard.press('Tab');
    await page.keyboard.press('ArrowRight');
    await expect(page).toHaveURL(/#\/resumes\/documents$/);
    await expect(page.locator('li.row').first()).toBeVisible();
    // Tab to the first row's title.
    for (let i = 0; i < 30 && (await focused(page)).testid !== 'doc-row-open'; i++) await page.keyboard.press('Tab');
    expect((await focused(page)).testid).toBe('doc-row-open');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await focused(page)).tag).toBe('H2');
    // The next Tab reaches the pane's Copy (the actions come right after the title).
    await expect(page.getByTestId('doc-pane').getByTestId('doc-copy')).toBeVisible();
    await page.keyboard.press('Tab');
    expect((await focused(page)).hostTestid).toBe('doc-copy');
  });

  test('every request goes to the HUD origin', async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const outside = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (!['data:', 'blob:'].includes(u.protocol) && u.origin !== new URL(baseURL).origin) outside.push(r.url());
    });
    await openDocuments(page);
    await page.getByTestId('doc-search').fill('Globex');
    await page.locator('[data-testid="doc-row-open"]').first().click();
    await expect(page.getByTestId('doc-pane').getByTestId('doc-text')).toBeVisible();
    await page.getByTestId('doc-pane').getByTestId('doc-save-txt').click();
    expect(outside).toEqual([]);
  });
});
