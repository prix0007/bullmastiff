// no-hidden-text foundation (tasks 1.1-1.3) in Brave, on a pristine server of its own seeded with
// the long-text workspace (e2e/long-text.helpers.js; FICTIONAL Jordan Sample data):
// - the clippedText() probe (e2e/audit-probe.js, D4) flags clipped text with no way to read it,
//   and not text that offers it (a title, an aria-label, a hud-clamp), and flags sideways scroll;
// - hud-clamp (D1) in the real HUD page, under its strict CSP, with the seeded 158-character title:
//   one line gets a title and a focus tooltip only when clipped, and drops them when the box grows;
//   a two-line clamp gets Show more / Show less with aria-expanded only when clipped;
// - the probe's baseline on Resumes, Jobs, Pipeline and Inbox at 1440, 1024 and 390 (recorded as
//   annotations for the round-13 audit, not asserted: the areas fix and assert their own).
import { test, expect } from '@playwright/test';
import { useOwnServer } from './servers.helpers.js';
import { clippedText } from './audit-probe.js';
import { seedLongText, LONG, LONG_JD } from './long-text.helpers.js';
import { watchPolicy } from './ui.js';

const PORT = Number(process.env.HUD_NHT_PORT || 9131);
useOwnServer(test, { port: PORT, name: 'no-hidden-text', env: { RESUME_TEST_SEED: '1' } });
test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000);
  const seeded = await seedLongText(request);
  expect(seeded.missionIds).toHaveLength(64);
  expect(seeded.listings).toHaveLength(3);
});

test('the seeded workspace: setup done, and every mission takes the edits the API allows', async ({ request }) => {
  // The first-run setup is done, so its dialog never opens over (and inerts) the page.
  const acct = await (await request.get('/api/account')).json();
  expect(acct.account?.setup_done).toBe(true);
  // Missions get the 80-character company (PATCH /api/applications refuses more); jobs keep 82.
  expect(LONG.missionCompany).toHaveLength(80);
  expect(LONG.company).toHaveLength(82);
  const apps = await (await request.get('/api/applications')).json();
  // The copies' company comes from their listing (report.source); setting it as the mission's own
  // company is an edit the HUD offers, and the API takes it.
  const copy = apps.find((a) => a.report?.source?.company === LONG.missionCompany);
  expect(copy, 'a mission with the 80-character company').toBeTruthy();
  const res = await request.patch(`/api/applications/${copy.id}`, { data: { company: copy.report.source.company } });
  expect(res.ok(), await res.text()).toBeTruthy();
});

async function open(page, width, hash = '#resumes') {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

/**
 * Open the real HUD on a stage that uses hud-clamp. The entry chunk no longer registers it (it loads
 * with the stages that use it, to keep app.js under its gzip budget), so wait until Pipeline's chunk
 * has defined it before mounting clamps by hand.
 */
async function openWithClamp(page, width) {
  await open(page, width, '#pipeline');
  await page.evaluate(() => customElements.whenDefined('hud-clamp'));
}

/** A fixed box on top of the real HUD page to mount test content in (sizes set through the CSSOM). */
async function mountBox(page, id, width) {
  await page.evaluate(
    ({ id, width }) => {
      document.getElementById(id)?.remove();
      const box = document.createElement('div');
      box.id = id;
      Object.assign(box.style, { position: 'fixed', top: '80px', left: '40px', zIndex: '10000', width: `${width}px`, background: 'var(--panel)', color: 'var(--text)', padding: '8px' });
      document.body.append(box);
    },
    { id, width },
  );
}

test('the probe flags clipped text with no way to read it, and only that', async ({ page }) => {
  await openWithClamp(page, 1440);
  await mountBox(page, 'nht-probe', 220);
  await page.evaluate((title) => {
    const box = document.getElementById('nht-probe');
    const line = (attrs = {}) => {
      const el = document.createElement('div');
      Object.assign(el.style, { overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' });
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      el.textContent = title;
      box.append(el);
      return el;
    };
    line({ 'data-testid': 'bare' });
    line({ 'data-testid': 'titled', title });
    line({ 'data-testid': 'labelled', 'aria-label': title });
    const fits = line({ 'data-testid': 'fits' });
    fits.textContent = 'Globex';
    // A box that clips its (nowrap) text without an ellipsis: text sliding out of sight.
    const slide = document.createElement('div');
    Object.assign(slide.style, { overflow: 'hidden', height: '20px' });
    slide.dataset.testid = 'slide';
    const inner = document.createElement('span');
    inner.style.whiteSpace = 'nowrap';
    inner.textContent = title;
    slide.append(inner);
    box.append(slide);
    const clamp = document.createElement('hud-clamp');
    clamp.dataset.testid = 'clamped';
    clamp.setAttribute('text', title);
    box.append(clamp);
    // A clipped line that offers its text through an sl-tooltip (content=...) around it: the
    // tooltip's own content-slot fallback text is not part of the line's text.
    // One whose tooltip says something else is still flagged, with the line's text read once.
    const tipped = (testid, content) => {
      const el = document.createElement('div');
      el.dataset.testid = testid;
      Object.assign(el.style, { overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' });
      const tip = document.createElement('sl-tooltip');
      tip.setAttribute('content', content);
      const span = document.createElement('span');
      span.tabIndex = 0;
      span.textContent = title;
      tip.append(span);
      el.append(tip);
      box.append(el);
    };
    tipped('tipped', title);
    tipped('mistipped', 'Open the listing');
  }, LONG.title);
  await expect(page.locator('#nht-probe hud-clamp')).toHaveAttribute('clipped', '');
  // The tooltip has rendered its shadow root (its content slot's fallback holds the title).
  await page.waitForFunction(() => [...document.querySelectorAll('#nht-probe sl-tooltip')].every((t) => t.shadowRoot?.querySelector('slot[name="content"]')));
  const found = await page.evaluate(clippedText, '#nht-probe');
  expect(found.map((f) => f.path.split(' > ').pop())).toEqual(['div[data-testid="bare"]', 'div[data-testid="slide"]', 'div[data-testid="mistipped"]']);
  for (const f of found) {
    expect(f.text).toBe(LONG.title);
    expect(f.scrollW).toBeGreaterThan(f.clientW);
  }
  // visualOnly: an aria-label gives a screen reader the text, not a sighted mouse user.
  const strict = await page.evaluate(clippedText, { root: '#nht-probe', visualOnly: true });
  expect(strict.map((f) => f.path.split(' > ').pop())).toEqual(['div[data-testid="bare"]', 'div[data-testid="labelled"]', 'div[data-testid="slide"]', 'div[data-testid="mistipped"]']);

  // Sideways page scroll is reported on its own line.
  await page.evaluate(() => {
    const wide = document.createElement('div');
    wide.id = 'nht-wide';
    Object.assign(wide.style, { width: '3000px', height: '4px' });
    document.body.append(wide);
  });
  const withWide = await page.evaluate(clippedText);
  expect(withWide.at(-1)).toMatchObject({ path: 'document', text: 'the page scrolls sideways' });
});

test('hud-clamp on the real page: one line, title and focus tooltip only when clipped', async ({ page, baseURL }) => {
  const policy = await watchPolicy(page, baseURL);
  await openWithClamp(page, 1440);
  // The seeded mission's title, as the server stores it.
  const apps = await (await page.request.get('/api/applications')).json();
  const title = apps.map((a) => a.report?.source?.title).find((t) => t === LONG.title);
  expect(title).toBe(LONG.title);

  await mountBox(page, 'nht-clamp', 300);
  await page.evaluate((title) => {
    const c = document.createElement('hud-clamp');
    c.setAttribute('text', title);
    document.getElementById('nht-clamp').append(c);
  }, title);
  const clamp = page.locator('#nht-clamp hud-clamp');
  const text = clamp.locator('[part~="text"]');
  await expect(clamp).toHaveAttribute('clipped', '');
  await expect(clamp).toHaveAttribute('title', LONG.title);
  await expect(text).toHaveAttribute('tabindex', '0');
  // The whole title is in the DOM (a screen reader reads it all), on one ellipsed line.
  expect(await text.evaluate((el) => el.textContent.trim())).toBe(LONG.title);
  expect(await text.evaluate((el) => getComputedStyle(el).textOverflow)).toBe('ellipsis');
  const box = await text.boundingBox();
  expect(box.height).toBeLessThan(30);

  // Keyboard: Tab reaches the text and the tooltip shows the full title.
  await page.evaluate(() => document.activeElement?.blur());
  await text.focus();
  await expect(text).toBeFocused();
  const tip = clamp.locator('sl-tooltip');
  await expect(tip).toHaveAttribute('content', LONG.title);
  await expect(tip).toHaveAttribute('open', '');
  const outline = await text.evaluate((el) => getComputedStyle(el).outlineStyle);
  expect(outline).not.toBe('none');
  await page.screenshot({ path: 'test-results/no-hidden-text/1440-clamp-focus.png' });

  // The box grows until the title fits: the ResizeObserver drops the title, tooltip and tab stop.
  await page.evaluate(() => {
    const box = document.getElementById('nht-clamp');
    box.style.width = '1380px';
    box.style.fontSize = '10px';
  });
  await expect(clamp).not.toHaveAttribute('clipped', '');
  await expect(clamp).not.toHaveAttribute('title');
  await expect(clamp.locator('sl-tooltip')).toHaveCount(0);
  await expect(text).not.toHaveAttribute('tabindex');

  // Short text never gets the extras.
  await page.evaluate(() => {
    const c = document.createElement('hud-clamp');
    c.id = 'nht-short';
    c.setAttribute('text', 'Globex');
    document.getElementById('nht-clamp').append(c);
  });
  await page.waitForTimeout(300);
  await expect(page.locator('#nht-short')).not.toHaveAttribute('clipped', '');
  await expect(page.locator('#nht-short')).not.toHaveAttribute('title');

  expect((await policy.report()).csp).toEqual([]);
});

test('hud-clamp on the real page: a two-line clamp gets Show more / Show less', async ({ page, baseURL }) => {
  const policy = await watchPolicy(page, baseURL);
  await openWithClamp(page, 390);
  await mountBox(page, 'nht-lines', 300);
  await page.evaluate((jd) => {
    const c = document.createElement('hud-clamp');
    c.setAttribute('lines', '2');
    c.textContent = jd;
    document.getElementById('nht-lines').append(c);
  }, LONG_JD);
  const clamp = page.locator('#nht-lines hud-clamp');
  const text = clamp.locator('[part~="text"]');
  const more = clamp.getByRole('button', { name: 'Show more' });
  await expect(more).toBeVisible();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  const controls = await more.getAttribute('aria-controls');
  expect(await text.getAttribute('id')).toBe(controls);
  const btnBox = await more.boundingBox();
  expect(btnBox.height).toBeGreaterThanOrEqual(24);
  const closed = (await text.boundingBox()).height;
  expect(await text.evaluate((el) => el.scrollHeight > el.clientHeight + 1)).toBe(true);
  // Nothing of the text is lost from the DOM.
  expect(await clamp.evaluate((el) => el.textContent)).toBe(LONG_JD);
  // No one-line extras on a clamp.
  await expect(clamp).not.toHaveAttribute('title');

  await more.focus();
  await page.keyboard.press('Enter');
  const less = clamp.getByRole('button', { name: 'Show less' });
  await expect(less).toHaveAttribute('aria-expanded', 'true');
  await expect(clamp).toHaveAttribute('expanded', '');
  const open_ = (await text.boundingBox()).height;
  expect(open_).toBeGreaterThan(closed * 2);
  expect(await text.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  await page.screenshot({ path: 'test-results/no-hidden-text/390-clamp-open.png' });

  await less.click();
  await expect(clamp.getByRole('button', { name: 'Show more' })).toHaveAttribute('aria-expanded', 'false');
  expect((await text.boundingBox()).height).toBeCloseTo(closed, 0);

  // A short summary that fits gets no toggle.
  await page.evaluate(() => {
    const c = document.createElement('hud-clamp');
    c.id = 'nht-fits';
    c.setAttribute('lines', '2');
    c.textContent = 'Short summary.';
    document.getElementById('nht-lines').append(c);
  });
  await page.waitForTimeout(300);
  await expect(page.locator('#nht-fits button')).toHaveCount(0);

  expect((await policy.report()).csp).toEqual([]);
});

test('baseline: the probe on four stages with the long-text workspace (for the round-13 audit)', async ({ page }, info) => {
  test.setTimeout(180_000);
  const loaded = {
    '#resumes': () => page.getByTestId('mission-log').locator('[data-app-id]').first(),
    '#jobs': () => page.getByTestId('jobs-shortlist'),
    '#pipeline': () => page.getByTestId('col-generated'),
    '#inbox': () => page.getByRole('heading', { level: 1, name: 'Inbox' }),
  };
  const line = (list) => `${list.length}: ${list.slice(0, 6).map((f) => `${f.path} «${f.text.slice(0, 50)}»`).join(' | ')}`;
  for (const [hash, ready] of Object.entries(loaded)) {
    for (const width of [1440, 1024, 390]) {
      await open(page, width, hash);
      await expect(ready()).toBeVisible();
      // Let the lists settle (fonts, lazy rows) before measuring.
      await page.waitForTimeout(800);
      const where = `${hash.slice(1)}@${width}`;
      const found = await page.evaluate(clippedText);
      const strict = await page.evaluate(clippedText, { visualOnly: true });
      expect(strict.length).toBeGreaterThanOrEqual(found.length);
      info.annotations.push({ type: `clipped ${where}`, description: line(found) }, { type: `clipped-visual ${where}`, description: line(strict) });
      await info.attach(`clipped-${where}.json`, { body: JSON.stringify({ found, strict }, null, 2), contentType: 'application/json' });
      // Each entry carries what an audit needs.
      for (const f of [...found, ...strict]) expect(Object.keys(f).sort()).toEqual(['clientH', 'clientW', 'path', 'scrollH', 'scrollW', 'text']);
    }
  }
});
