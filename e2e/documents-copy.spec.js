// add-documents-library (Track C 3.6): Copy everywhere, with the clipboard read back. Row Copy, pane
// Copy, `c` (and not while typing), the generator, Letters and Outreach; the clipboard holds exactly
// the item's `text` (no DRAFT, no tags), the approved and draft toasts, focus staying on the button,
// the execCommand fallback without navigator.clipboard, and the tutorial run by Show me only.
import { test, expect } from '@playwright/test';
import { slPick } from './sl.helpers.js';
import { ensureReady, coach, riskyLog } from './tutorials.helpers.js';
import { DRAFT_SUBJECT, SENT_SUBJECT, clipboard, focused, openDocuments, row, seedLibrary, textOf, isFresh, cleanupLibrary } from './documents.helpers.js';

let seed;
const toast = (page, text) => page.getByLabel('Messages').locator('.toast', { hasText: text });
const clean = (s) => {
  expect(s).not.toContain('DRAFT');
  expect(s).not.toMatch(/<\/?[a-z][^>]*>/i);
  expect(s).not.toContain('\r');
};

test.describe('Quick Copy', () => {
  let fresh = false;
  test.beforeAll(async ({ request }) => {
    test.setTimeout(240_000);
    fresh = await isFresh(request);
    seed = await seedLibrary(request);
  });
  test.afterAll(async ({ request }) => {
    await cleanupLibrary(request, fresh);
  });
  test.beforeEach(async ({ context, baseURL }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL });
  });

  test('a row Copy writes the item text, toasts "Copied: …" and keeps focus on the button', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openDocuments(page);
    await slPick(page, 'doc-type', 'cover_letter');
    await slPick(page, 'doc-status', 'approved');
    const doc = await textOf(request, 'cover_letter', seed.cover);
    const r = row(page, doc.title);
    const copy = r.getByTestId('doc-row-copy').locator('button');
    await copy.click();
    await expect(toast(page, `Copied: ${doc.title}`)).toBeVisible();
    expect(await clipboard(page)).toBe(doc.text);
    clean(doc.text);
    expect(await copy.evaluate((b) => b.getRootNode().activeElement === b)).toBe(true);
    await expect(copy).toHaveText(/Copied/);
  });

  test('a draft: the pane Copy says "not approved yet", and the clipboard has no DRAFT', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const doc = await textOf(request, 'answers', seed.answers);
    await page.goto(`/#/resumes/documents/answers/${seed.answers}`);
    const pane = page.getByTestId('doc-pane');
    await expect(pane.getByTestId('doc-text')).toHaveClass(/draft/);
    await pane.getByTestId('doc-copy').locator('button').click();
    await expect(toast(page, `Copied draft (not approved yet): ${doc.title}`)).toBeVisible();
    const got = await clipboard(page);
    expect(got).toBe(doc.text);
    clean(got);
  });

  test('c copies the open item without moving focus, but not while typing in Search', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const doc = await textOf(request, 'cover_letter', seed.cover);
    await page.goto(`/#/resumes/documents/cover_letter/${seed.cover}`);
    const text = page.getByTestId('doc-pane').getByTestId('doc-text');
    await expect(text).toBeVisible();
    await page.evaluate(() => navigator.clipboard.writeText('before'));
    await text.focus();
    await page.keyboard.press('c');
    await expect(toast(page, `Copied: ${doc.title}`)).toBeVisible();
    expect(await clipboard(page)).toBe(doc.text);
    expect((await focused(page)).testid).toBe('doc-text');
    await page.evaluate(() => navigator.clipboard.writeText('before'));
    await page.getByTestId('doc-search').focus();
    await page.keyboard.press('c');
    await expect(page.getByTestId('doc-search')).toHaveValue('c');
    await page.waitForTimeout(300);
    expect(await clipboard(page)).toBe('before');
  });

  test('the generator drawer: gen-copy writes the body; the document stays as it was', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const before = await textOf(request, 'answers', seed.answers);
    await page.goto(`/#/resumes/generate/${seed.answers}`);
    const gen = page.getByTestId('generator');
    await expect(gen.getByTestId('gen-copy')).toBeVisible();
    await expect(gen.getByTestId('gen-copy')).toHaveAttribute('in-modal', '');
    await gen.getByTestId('gen-copy').locator('button').click();
    await expect(toast(page, `Copied draft (not approved yet): ${before.title}`)).toBeVisible();
    expect(await clipboard(page)).toBe(before.text);
    const after = await textOf(request, 'answers', seed.answers);
    expect([after.status, after.version]).toEqual([before.status, before.version]);
    await gen.getByTestId('gen-edit').click();
    await expect(gen.getByTestId('gen-copy')).toHaveCount(0);
    await gen.getByTestId('gen-edit-cancel').click();
    await expect(gen.getByTestId('gen-copy')).toBeVisible();
  });

  test('Letters: letter-copy writes the current body, with "(unsaved changes included)" when edited', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const doc = await textOf(request, 'recommendation_letter', seed.letter);
    await page.goto(`/#/letters/letter/${seed.letter}`);
    const copy = page.getByTestId('letter-copy').locator('button');
    await copy.click();
    await expect(toast(page, `Copied draft (not approved yet): Recommendation from ${seed.recName}`)).toBeVisible();
    expect(await clipboard(page)).toBe(doc.text);
    await page.getByTestId('letter-body').fill(`${doc.text}\n\nP.S. An unsaved line.`);
    await copy.click();
    await expect(toast(page, '(unsaved changes included)')).toBeVisible();
    expect(await clipboard(page)).toBe(`${doc.text}\n\nP.S. An unsaved line.`);
    const after = await textOf(request, 'recommendation_letter', seed.letter);
    expect(after.text).toBe(doc.text);
  });

  test('Outreach: email-copy and email-copy-subject for a sent email and a draft; nothing is sent', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const sent = await textOf(request, 'outreach_email', seed.sent);
    const sends = [];
    page.on('request', (r) => r.url().endsWith('/send') && sends.push(r.url()));
    await page.goto(`/#/outreach/email/${seed.sent}`);
    await page.getByTestId('email-copy').locator('button').click();
    await expect(toast(page, `Copied: ${SENT_SUBJECT}`)).toBeVisible();
    expect(await clipboard(page)).toBe(sent.text);
    await page.goto(`/#/outreach/email/${seed.draft}`);
    await expect(page.getByTestId('draft-subject')).toHaveValue(DRAFT_SUBJECT);
    const subj = page.getByTestId('email-copy-subject').locator('button');
    await subj.click();
    await expect(toast(page, `Copied draft (not sent yet): ${DRAFT_SUBJECT}`)).toBeVisible();
    expect(await clipboard(page)).toBe(DRAFT_SUBJECT);
    expect(await subj.evaluate((b) => b.getRootNode().activeElement === b)).toBe(true);
    expect(sends).toEqual([]);
  });

  test('without navigator.clipboard the textarea fallback copies, leaves nothing behind, and keeps focus', async ({ page, context, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'clipboard', { get: () => undefined, configurable: true });
    });
    const doc = await textOf(request, 'cover_letter', seed.cover);
    await page.goto(`/#/resumes/documents/cover_letter/${seed.cover}`);
    const copy = page.getByTestId('doc-pane').getByTestId('doc-copy').locator('button');
    await copy.click();
    await expect(toast(page, `Copied: ${doc.title}`)).toBeVisible();
    expect(await page.evaluate(() => document.querySelectorAll('body > textarea').length)).toBe(0);
    expect(await copy.evaluate((b) => b.getRootNode().activeElement === b)).toBe(true);
    // Read it back from a page that has the Clipboard API.
    const reader = await context.newPage();
    await reader.goto('/#resumes');
    expect(await reader.evaluate(() => navigator.clipboard.readText())).toBe(doc.text);
    await reader.close();
  });

  test('"Find and copy your documents" runs by Show me only, on demo items, and leaves the real list', async ({ page, request }) => {
    test.setTimeout(180_000);
    await ensureReady(request);
    await page.setViewportSize({ width: 1440, height: 900 });
    const log = riskyLog(page, [/^\/api\/library/]);
    await page.goto('/#resumes');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await page.goto('/#tutorial/resumes-documents');
    await expect(coach(page)).toBeVisible();
    for (let guard = 0; guard < 12; guard++) {
      const progress = ((await page.getByTestId('coach-progress').textContent()) ?? '').trim();
      if (progress === 'Finished') break;
      if (progress === 'Step 6 of 7') {
        // The draft step shows the draft answers (review r2): the pane names them, with its DRAFT tag.
        await expect(page.getByTestId('doc-pane').locator('hud-chip').first()).toHaveText('Application answers');
        await expect(page.getByTestId('doc-banner')).toBeVisible();
      }
      if (progress === 'Step 5 of 7') {
        // Every row shown in the tutorial is a demo item.
        const titles = await page.locator('[data-testid="doc-row-open"]').allTextContents();
        expect(titles.length).toBeGreaterThan(0);
        for (const t of titles) expect(t).toMatch(/Demo|Example Corp/);
      }
      const show = page.getByTestId('coach-show');
      if (await show.isVisible()) await show.click();
      else await page.getByTestId('coach-next').click();
      await expect(page.getByTestId('coach-progress')).not.toHaveText(progress, { timeout: 30_000 });
      if (progress === 'Step 5 of 7') expect(await clipboard(page)).toContain('This is a demo cover letter from the tutorial.');
    }
    await expect(page.getByTestId('coach-progress')).toHaveText('Finished');
    await page.getByTestId('coach-done').click();
    await expect(page.getByTestId('tutorial-banner')).toHaveCount(0);
    expect(log.report()).toEqual([]);
    // The real documents come back.
    await openDocuments(page);
    await page.getByTestId('doc-search').fill('Globex');
    await expect(page.locator('li.row').first()).toBeVisible();
    await expect(page.locator('[data-testid="doc-row-open"]', { hasText: 'Demo Frontend Engineer' })).toHaveCount(0);
  });
});
