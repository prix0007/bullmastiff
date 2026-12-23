// no-hidden-text, the Jobs stage (round-13 findings jobs-1..jobs-6), in Brave on a pristine server of
// its own seeded with the long-text workspace (e2e/long-text.helpers.js; FICTIONAL Jordan Sample data).
// A real search runs against the fixture boards; its answer is then given real-world lengths in the
// page (long reasons, long skill and penalty chips, a title with a word that cannot break, a long URL
// and email in the description, a dismissed listing), so each surface is measured with that text:
// - nothing in the Jobs stage clips text without a way to read it (clippedText, D4), no sideways
//   page scroll, and no chip, title or panel pokes out of its row (D2, D3);
// - the Saved column's titles: at most a short clamp, the full title on hover (tooltip) and in place
//   on keyboard focus, and no clamp at all at phone width (touch);
// - the Preferences footer's state line is read in full, not ellipsed.
import { test, expect } from '@playwright/test';
import { useOwnServer } from './servers.helpers.js';
import { clippedText } from './audit-probe.js';
import { seedLongText, LONG } from './long-text.helpers.js';

const PORT = Number(process.env.HUD_NHT_PORT || 9122);
useOwnServer(test, { port: PORT, name: 'nht-jobs', env: { RESUME_TEST_SEED: '1' } });

const SHOTS = process.env.NHT_SHOTS || 'test-results/no-hidden-text-jobs';
const WIDTHS = [1440, 1024, 390];

/** A word with no break opportunity, as compound words, product names and pasted URLs give. */
const UNBREAKABLE = 'Rechtsschutzversicherungsgesellschaften';
const LONG_REASONS = [
  { filter: 'excluded_keyword', origin: 'saved', message: 'Contains an excluded keyword: kubernetes operators and custom resource definitions for multi-tenant platform engineering teams on call' },
  { filter: 'eligibility', origin: 'saved', message: 'Only open to people authorized to work in the United States of America and Canada' },
];
const LONG_SKILLS = ['Micro-frontends with Module Federation', 'Kubernetes Operators and Custom Resource Definitions', 'Accessibility (WCAG 2.2 AA)', 'Observability (OpenTelemetry)'];
const LONG_PENALTIES = ['Seniority above your preferred maximum (Principal / Distinguished Engineer level, twelve or more years of hands-on experience)', 'Posted more than 30 days ago on a board that rarely removes filled roles'];

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000);
  // Jobs needs the account, the Saved jobs and the long values, not 64 missions.
  const seeded = await seedLongText(request, { missions: 2 });
  expect(seeded.listings).toHaveLength(3);
});

/** Give a real search answer real-world lengths (all fictional). */
function lengthen(r) {
  const results = r.results ?? [];
  if (results.length < 3) throw new Error(`the fixture search gave ${results.length} results; 3 or more needed`);
  const withWhy = results.find((l) => l.explanation && Array.isArray(l.explanation.features));
  if (!withWhy) throw new Error('no result carries an explanation');
  const explanation = {
    ...withWhy.explanation,
    matched: [...LONG_SKILLS, ...LONG.skills.slice(0, 6)],
    gaps: ['Kubernetes Operators and Custom Resource Definitions', 'Payments (PCI DSS)'],
    missing: ['Internationalization and localization', 'Server-side rendering with streaming'],
    penalties: LONG_PENALTIES,
  };
  const desc = `${LONG.title} at ${LONG.company}.\nWrite to ${LONG.email} or apply at ${LONG.url}\nThe rest of the description is ordinary text.`;
  const long = (l, i) => ({ ...l, explanation, matched: [...LONG_SKILLS, ...LONG.skills.slice(0, 4)], description: desc, company: i === 0 ? LONG.company : l.company });
  results[0] = { ...long(results[0], 0), title: `${UNBREAKABLE} Frontend Engineer` };
  results[1] = { ...long(results[1], 1), title: LONG.title };
  r.results = results;
  const hidden = { ...results[2], id: `${results[2].id}-hidden`, title: LONG.title, company: LONG.company };
  r.filtered = [{ listing: hidden, reasons: LONG_REASONS }];
  r.filtered_counts = { excluded_keyword: 1, eligibility: 1 };
  r.dismissed = [{ ...long(results[2], 2), id: `${results[2].id}-dismissed`, title: LONG.title }];
  return r;
}

async function openJobs(page, width) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.route('**/api/jobs/search', async (route) => {
    const res = await route.fetch();
    route.fulfill({ response: res, json: lengthen(await res.json()) });
  });
  await page.goto('/#jobs');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByTestId('jobs-shortlist')).toBeVisible();
}

async function search(page) {
  await page.getByTestId('jobs-query').fill('engineer');
  await page.getByTestId('jobs-search').click();
  await expect(page.getByTestId('jobs-results').locator('.job-row').first()).toBeVisible();
}

/** In page: sideways scroll of the page or the main scroller, and anything poking out of its job row. */
function spills() {
  const deep = (sel, root = document) => {
    const out = [];
    const walk = (r) => {
      for (const el of r.querySelectorAll('*')) {
        if (el.matches(sel)) out.push(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(root);
    return out;
  };
  const found = [];
  for (const el of [document.scrollingElement, ...deep('#main')]) {
    if (el && el.scrollWidth > el.clientWidth + 1) found.push(`${el.id || el.localName} scrolls sideways (${el.scrollWidth} > ${el.clientWidth})`);
  }
  const stage = deep('hud-stage-jobs')[0];
  for (const row of stage ? deep('.job-row', stage.shadowRoot) : []) {
    const box = row.getBoundingClientRect();
    if (!box.width) continue;
    for (const el of row.querySelectorAll('hud-chip, .jt-text, .why, .why-features li, .skills, .reasons, details.desc')) {
      const r = el.getBoundingClientRect();
      if (!r.width) continue;
      if (r.right > box.right + 1 || r.left < box.left - 1) found.push(`${el.localName}.${el.className} «${el.textContent.trim().slice(0, 40)}» spills out of its row (${Math.round(r.left)}..${Math.round(r.right)} vs ${Math.round(box.left)}..${Math.round(box.right)})`);
    }
  }
  return found;
}

/** In page: the title and the match score of the first result row must not overlap. */
function titleScoreOverlap() {
  const row = document.querySelector('hud-app') && (function find(r) {
    for (const el of r.querySelectorAll('*')) {
      if (el.matches('[data-testid="jobs-results"] .job-row')) return el;
      if (el.shadowRoot) {
        const f = find(el.shadowRoot);
        if (f) return f;
      }
    }
    return null;
  })(document);
  const t = row.querySelector('.jt-text').getBoundingClientRect();
  const f = row.querySelector('.fit').getBoundingClientRect();
  return t.right > f.left + 1 && t.top < f.bottom && f.top < t.bottom ? `title ${Math.round(t.left)}..${Math.round(t.right)} overlaps score ${Math.round(f.left)}..${Math.round(f.right)}` : '';
}

for (const width of WIDTHS) {
  test(`Jobs at ${width}: results, hidden reasons, why panels, description and dismissed read in full`, async ({ page }) => {
    await openJobs(page, width);
    await search(page);
    const results = page.getByTestId('jobs-results');

    // jobs-1: the hidden listings and their long reasons.
    await page.getByTestId('jobs-show-hidden').click();
    await expect(page.getByTestId('jobs-hidden')).toBeVisible();
    await expect(page.getByTestId('job-hidden-reason').first()).toContainText(LONG_REASONS[1].message);
    // jobs-6: every description open (a long URL and email inside).
    for (const d of await results.locator('details.desc').all()) await d.locator('summary').click();
    // jobs-2: every Why this ranks panel open, in the results and in the Dismissed box.
    await page.getByTestId('jobs-show-dismissed').click();
    await expect(page.getByTestId('jobs-dismissed')).toBeVisible();
    for (const t of await page.getByTestId('job-why-toggle').all()) if ((await t.getAttribute('aria-expanded')) === 'false') await t.click();
    await expect(page.getByTestId('job-why').first()).toBeVisible();
    await page.waitForTimeout(400);
    await page.getByTestId('jobs-hidden').screenshot({ path: `${SHOTS}/after-${width}-hidden.png` });
    await results.locator('.job-row').first().screenshot({ path: `${SHOTS}/after-${width}-row.png` });
    await page.getByTestId('jobs-dismissed').screenshot({ path: `${SHOTS}/after-${width}-dismissed.png` });
    await page.screenshot({ path: `${SHOTS}/after-${width}-results.png` });

    expect(await page.evaluate(clippedText, 'hud-stage-jobs')).toEqual([]);
    expect(await page.evaluate(spills)).toEqual([]);
    // jobs-4: the title wraps inside its column, never under the score.
    expect(await page.evaluate(titleScoreOverlap)).toBe('');
    // jobs-6: the description box never scrolls sideways.
    for (const d of await results.locator('details.desc > div').all()) {
      expect(await d.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    // jobs-1: the reason chips wrap; each reads its whole message.
    for (const chip of await page.getByTestId('jobs-hidden').locator('hud-chip').all()) {
      const inner = chip.locator('span').first();
      expect(await inner.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
  });

  test(`Jobs at ${width}: Saved titles are readable by hover, focus and touch`, async ({ page }) => {
    await openJobs(page, width);
    const saved = page.getByTestId('jobs-shortlist');
    const link = saved.getByTestId('job-title-link').first();
    await expect(link).toBeVisible();
    const text = link.locator('.jt-text');
    await expect(text).toHaveText(LONG.title);
    const box = await text.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight, lh: parseFloat(getComputedStyle(el).lineHeight) || 20 }));
    // Never one ellipsed line of ~30 characters: the title wraps.
    expect(box.sw).toBeLessThanOrEqual(box.cw + 1);
    if (width < 600) {
      // Touch: no clamp at all, the whole title shows.
      expect(box.sh).toBeLessThanOrEqual(box.ch + 1);
    } else if (box.sh > box.ch + 1) {
      // A clamp of a few lines, the full title in a hover tooltip, and in place on keyboard focus.
      expect(box.ch).toBeGreaterThanOrEqual(box.lh * 2 - 1);
      const tip = saved.locator('sl-tooltip').filter({ has: page.getByTestId('job-title-link') }).first();
      await expect(tip).toHaveAttribute('content', LONG.title);
      await page.keyboard.press('Tab');
      await link.focus();
      await expect(link).toBeFocused();
      await expect.poll(() => text.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
      await page.screenshot({ path: `${SHOTS}/after-${width}-saved-focus.png` });
      await link.blur();
    }
    await page.screenshot({ path: `${SHOTS}/after-${width}-saved.png` });
    expect(await page.evaluate(clippedText, { root: 'hud-stage-jobs', visualOnly: true })).toEqual([]);
    expect(await page.evaluate(spills)).toEqual([]);
  });

  test(`Jobs at ${width}: the Preferences footer state reads in full`, async ({ page }) => {
    await openJobs(page, width);
    await page.getByTestId('jobs-prefs-open').click();
    const state = page.getByTestId('prefs-state');
    await expect(state).toBeVisible();
    await expect(state).toHaveText(/\S/);
    await page.waitForTimeout(300);
    const m = await state.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight, to: getComputedStyle(el).textOverflow }));
    expect(m.sw).toBeLessThanOrEqual(m.cw + 1);
    expect(m.sh).toBeLessThanOrEqual(m.ch + 1);
    expect(m.to).not.toBe('ellipsis');
    // Save and Discard stay on screen beside or under it.
    for (const id of ['prefs-save', 'prefs-discard']) {
      const b = await page.getByTestId(id).boundingBox();
      expect(b.x + b.width).toBeLessThanOrEqual(width + 1);
    }
    await page.screenshot({ path: `${SHOTS}/after-${width}-prefs-footer.png` });
    expect(await page.evaluate(clippedText, { root: '[data-testid="jobs-prefs-foot"]', visualOnly: true })).toEqual([]);
  });
}

