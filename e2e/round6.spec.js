// p4 Gate: the UI audit probe as an E2E loop (tasks.md T5 "RED first: the audit's probes become E2E
// tests that run per stage at both widths"; round 6 §4 asks for the loop in e2e/ so it runs on every
// change). Every stage and every Settings tab, at 1440 and 1024: no control without a name, no target
// under 24px, at most one primary per panel, and every rendered font size is a type-scale token.
// (The topbar x and "nothing fixed over the content" are port-a.spec.js R2 and R3 at both widths.)
// Plus round-6 finding U1, fixed at the gate: an action error does not outlive the stage visit.
import { test, expect } from '@playwright/test';
import { probe } from './audit-probe.js';
import { ensureAccount, ensureApplication } from './port-c.helpers.js';

const TOKEN_SIZES = ['11px', '12px', '13px', '15px', '18px', '22px', '28px'];

const VIEWS = [
  ['#resumes', 'view-resumes'],
  ['#jobs', 'view-jobs'],
  ['#pipeline', 'view-pipeline'],
  ['#outreach', 'view-outreach'],
  ['#inbox', 'view-inbox'],
  ['#letters', 'view-letters'],
  ...['account', 'profile', 'connections', 'sources', 'preferences', 'saved', 'learning', 'privacy'].map((t) => [`#settings-${t}`, 'view-settings']),
];

/** In page: every font size used by a visible element with its own text, through shadow roots. */
function fontSizes(rootSel) {
  const sizes = new Map();
  const walk = (root, inside) => {
    for (const el of root.querySelectorAll('*')) {
      const here = inside || el.matches(rootSel);
      if (here && el.getClientRects().length) {
        const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        if (own) {
          const cs = getComputedStyle(el);
          if (cs.visibility !== 'hidden' && cs.display !== 'none') {
            const s = cs.fontSize;
            if (!sizes.has(s)) sizes.set(s, `${el.localName}: ${el.textContent.trim().slice(0, 40)}`);
          }
        }
      }
      if (el.shadowRoot) walk(el.shadowRoot, here);
    }
  };
  walk(document, false);
  return Object.fromEntries(sizes);
}

test.describe('p4 Gate: the UI audit probe on every stage and Settings tab', () => {
  test.beforeAll(async ({ request }) => {
    await ensureAccount(request);
    await ensureApplication(request);
  });

  for (const [w, h] of [[1440, 900], [1024, 768]]) {
    test(`audit probe at ${w}: named controls, 24px targets, one primary per panel, token font sizes`, async ({ page }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width: w, height: h });
      for (const [hash, id] of VIEWS) {
        await page.goto(`/${hash}`);
        await expect(page.getByTestId(id)).toBeVisible();
        await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
        await page.waitForTimeout(300);
        const r = await page.evaluate(probe, `[data-testid="${id}"]`);
        expect(r.controls, `${hash} at ${w}`).toBeGreaterThan(0);
        expect(r.nameless, `${hash} at ${w}: nameless`).toEqual([]);
        expect(r.small, `${hash} at ${w}: under 24px`).toEqual([]);
        expect(r.primaries, `${hash} at ${w}: primaries`).toEqual([]);
        const sizes = await page.evaluate(fontSizes, `[data-testid="${id}"]`);
        expect(Object.keys(sizes).length, `${hash} at ${w}: text measured`).toBeGreaterThan(1);
        const off = Object.entries(sizes).filter(([s]) => !TOKEN_SIZES.includes(s));
        expect(off, `${hash} at ${w}: font sizes off the scale`).toEqual([]);
      }
    });
  }
});

test.describe('p4 Gate: round-6 U1, action errors describe a moment', () => {
  test.beforeAll(async ({ request }) => {
    await ensureAccount(request);
  });

  test('U1: a failed Jobs search banner is gone after visiting another stage and coming back', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#jobs');
    await page.route('**/api/jobs/search**', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'portals unreachable (injected)' }) }));
    await page.getByTestId('jobs-query').fill('rust');
    await page.getByTestId('jobs-search').click();
    await expect(page.getByTestId('jobs-error')).toBeVisible();
    await page.unroute('**/api/jobs/search**');
    await page.getByTestId('nav-resumes').click();
    await expect(page.getByTestId('view-resumes')).toBeVisible();
    await page.getByTestId('nav-jobs').click();
    await expect(page.getByTestId('view-jobs')).toBeVisible();
    await expect(page.getByTestId('jobs-error')).toHaveCount(0);
  });

  test('U1: a failed Pipeline move error is gone after visiting another stage and coming back', async ({ page, request }) => {
    await ensureApplication(request);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#pipeline');
    const card = page.getByTestId('view-pipeline').locator('[data-app-id]').first();
    await expect(card).toBeVisible();
    await page.route('**/api/applications/*', (route) =>
      route.request().method() === 'PATCH' ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'the database is busy (injected)' }) }) : route.continue(),
    );
    await card.getByRole('button', { name: /^Move .* to…$/ }).click();
    await page.getByRole('menuitem').last().click();
    await expect(page.getByTestId('move-error')).toBeVisible();
    await page.unroute('**/api/applications/*');
    await page.getByTestId('nav-resumes').click();
    await expect(page.getByTestId('view-resumes')).toBeVisible();
    await page.getByTestId('nav-pipeline').click();
    await expect(page.getByTestId('view-pipeline')).toBeVisible();
    await expect(page.getByTestId('move-error')).toHaveCount(0);
  });
});
