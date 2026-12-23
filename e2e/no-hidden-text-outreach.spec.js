// no-hidden-text 3.8 (Outreach, Letters and shared components) in Brave, on a pristine server of its
// own seeded with the long-text workspace (e2e/long-text.helpers.js; FICTIONAL Jordan Sample data)
// plus a recommender whose name is one long unbroken word. Round-13 findings, at 1440, 1024 and 390:
// - outreach-1: the armed "Mark approved…" confirm wraps a long unbroken name inside its button; the
//   letter editor keeps the panel's width and nothing scrolls sideways;
// - outreach-2: a hud-error banner wraps a long unbroken token in its message;
// - outreach-3: an open sl-select list (Outreach Application, Letters Recommender and For) shows every
//   option label and its suffix inside the list;
// - outreach-4: at 390 the Letters form rows and selects stack to full width, and a select names its
//   choice in a title;
// - outreach-5: the "Edit <name>" panel heading wraps a long unbroken name.
import { test, expect } from '@playwright/test';
import { useOwnServer } from './servers.helpers.js';
import { clippedText } from './audit-probe.js';
import { seedLongText, LONG } from './long-text.helpers.js';
import { slPick } from './sl.helpers.js';

const PORT = Number(process.env.HUD_NHT_PORT || 9240);
useOwnServer(test, { port: PORT, name: 'nht-outreach', env: { RESUME_TEST_SEED: '1' } });
// Not serial: a failing test restarts the worker, which starts and seeds a fresh server (useOwnServer).

const SHOTS = process.env.NHT_SHOTS || '';
const WIDTHS = [1440, 1024, 390];
/** One unbroken word (no space, no hyphen): nothing to wrap at but `overflow-wrap: anywhere`. */
const UNBROKEN = 'Konstantinoupolitanakopouloumavrogiannopoulou';
const REC = {
  name: `Dr. ${UNBROKEN}`,
  email: 'dr.konstantinoupolitanakopoulou.references@research.northwind-quantum.example.com',
  title: 'Principal Staff Engineer, Platform',
  org: LONG.company,
  relationship: 'my manager on the design system team',
  known_since: '2021',
  notes: '',
};
/** A server error with a long unbroken token (a path), as a refresh would show it. */
const LONG_ERROR = `could not read /private/var/folders/averyverylongunbrokenworkspacepathsegment/${'x'.repeat(60)}/letters.json`;

let seeded;
let recId;

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000);
  seeded = await seedLongText(request);
  const bullets = await (await request.get('/api/profile/bullets')).json();
  const res = await request.post('/api/recommenders', { data: { ...REC, evidence: bullets.slice(0, 2).map((b) => b.id) } });
  expect(res.ok(), await res.text()).toBeTruthy();
  const rec = await res.json();
  recId = (rec.recommender ?? rec).id;
  for (const app of [null, seeded.template]) {
    const g = await request.post('/api/letters/generate', { data: { recommender_id: recId, app_id: app } });
    expect(g.ok(), await g.text()).toBeTruthy();
  }
});

async function open(page, width, hash) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

/** In page: visible boxes that scroll sideways (the page, the shell's <main>, any stage scroller). */
function sidewaysScroll() {
  const out = [];
  const doc = document.scrollingElement;
  if (doc.scrollWidth > doc.clientWidth + 1) out.push(`document ${doc.scrollWidth}>${doc.clientWidth}`);
  const walk = (root) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) walk(el.shadowRoot);
      if (/^(textarea|input|select|pre|code)$/.test(el.localName)) continue;
      const cs = getComputedStyle(el);
      if (!/(auto|scroll)/.test(cs.overflowX)) continue;
      if (!el.getClientRects().length || cs.visibility === 'hidden') continue;
      if (el.scrollWidth > el.clientWidth + 1) out.push(`${el.localName}${el.id ? `#${el.id}` : ''}${el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).join('.')}` : ''} ${el.scrollWidth}>${el.clientWidth}`);
    }
  };
  walk(document);
  return out;
}

async function expectNothingHidden(page, root, what) {
  const found = await page.evaluate(clippedText, { root, visualOnly: true });
  expect.soft(found, `${what}: clipped text`).toEqual([]);
  expect(await page.evaluate(sidewaysScroll), `${what}: sideways scroll`).toEqual([]);
}

async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/after-${name}.png`, fullPage: false });
}

/** Every box of `loc` lies inside `outer` (1px slack). */
async function expectInside(loc, outer, what) {
  const [a, b] = [await loc.boundingBox(), await outer.boundingBox()];
  expect(a, what).not.toBeNull();
  expect.soft(a.x, `${what}: left`).toBeGreaterThanOrEqual(b.x - 1);
  expect.soft(a.x + a.width, `${what}: right ${Math.round(a.x + a.width)} > ${Math.round(b.x + b.width)}`).toBeLessThanOrEqual(b.x + b.width + 1);
}

async function openLetter(page, appId) {
  const view = page.getByTestId('view-letters');
  await slPick(page, 'letter-rec', recId);
  await slPick(page, 'letter-app', appId ?? 'general');
  await view.getByTestId('letter-generate').click();
  await expect(view.getByTestId('letter-body')).toBeVisible();
}

for (const width of WIDTHS) {
  test(`outreach-1 + 4: the armed approve confirm and the letter panel at ${width}`, async ({ page }) => {
    await open(page, width, '#letters');
    const view = page.getByTestId('view-letters');
    await expect(view.locator(`[data-rec-id="${recId}"]`)).toBeVisible();
    await openLetter(page, seeded.template);
    // outreach-4: a select names its choice, so a squeezed display can still be read.
    await expect.soft(view.getByTestId('letter-rec')).toHaveAttribute('title', REC.name, { timeout: 5_000 });
    await expect.soft(view.getByTestId('letter-app')).toHaveAttribute('title', /\S/, { timeout: 5_000 });
    await view.getByTestId('letter-approve').click();
    const confirm = view.getByTestId('letter-approve-confirm');
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText(UNBROKEN);
    const panel = view.locator('section.panel', { has: page.locator('#h-letter') });
    await expectInside(confirm, panel, 'approve confirm');
    await expectInside(view.getByTestId('letter-delete'), panel, 'delete');
    await expectInside(view.getByTestId('letter-body'), panel, 'letter body');
    await confirm.scrollIntoViewIfNeeded();
    await shot(page, `${width}-letter-approve`);
    await expectNothingHidden(page, '[data-testid="view-letters"]', `${width} approve confirm`);
    if (width === 390) {
      // outreach-4: the two selects stack, each the row's full width.
      const row = view.locator('.row', { has: page.getByTestId('letter-rec') });
      const rw = (await row.boundingBox()).width;
      for (const id of ['letter-rec', 'letter-app']) expect((await view.getByTestId(id).boundingBox()).width, id).toBeGreaterThan(rw * 0.9);
    }
    await view.getByTestId('letter-cancel').click();
  });

  test(`outreach-4 + 5: the Edit recommender form and its heading at ${width}`, async ({ page }) => {
    await open(page, width, '#letters');
    const view = page.getByTestId('view-letters');
    await view.locator(`[data-rec-id="${recId}"]`).getByRole('button', { name: `Edit ${REC.name}` }).click();
    const heading = view.locator('#h-recform');
    await expect(heading).toContainText(UNBROKEN, { ignoreCase: true });
    const panel = view.locator('section.p-recform');
    await expectInside(heading, panel, 'edit heading');
    await heading.scrollIntoViewIfNeeded();
    await shot(page, `${width}-recform`);
    await expectNothingHidden(page, '[data-testid="view-letters"]', `${width} edit recommender`);
    if (width === 390) {
      const form = panel.locator('form');
      const fw = (await form.boundingBox()).width;
      const fields = form.locator('.row > .field');
      expect(await fields.count()).toBe(6);
      for (let i = 0; i < 6; i++) expect((await fields.nth(i).boundingBox()).width, `field ${i}`).toBeGreaterThan(fw * 0.9);
    }
  });

  test(`outreach-3: open select lists show every option label and suffix at ${width}`, async ({ page }) => {
    for (const [hash, id] of [['#letters', 'letter-rec'], ['#letters', 'letter-app'], ['#outreach', 'outreach-app']]) {
      await open(page, width, hash);
      const select = page.getByTestId(id);
      await expect(select).toBeVisible();
      await select.locator('[part~="combobox"]').click();
      await expect(select).toHaveAttribute('open', '');
      const listbox = select.locator('[part~="listbox"]');
      await expect(listbox).toBeVisible();
      // The list opens with a scale animation: wait until it is at full size, and wide enough to read.
      const listW = () => select.evaluate((sel) => sel.shadowRoot.querySelector('[part~="listbox"]').getBoundingClientRect().width);
      await expect.poll(listW, { timeout: 10_000 }).toBeGreaterThanOrEqual(Math.min(280, width - 40));
      await expect.poll(async () => (await listW()) === (await listW()), { timeout: 10_000 }).toBe(true);
      const bad = await select.evaluate((sel) => {
        const lb = sel.shadowRoot.querySelector('[part~="listbox"]').getBoundingClientRect();
        const out = [];
        if (lb.left < -0.5 || lb.right > innerWidth + 0.5) out.push(`listbox ${Math.round(lb.left)}..${Math.round(lb.right)} past the viewport`);
        for (const o of [...sel.querySelectorAll('sl-option')].slice(0, 12)) {
          for (const p of ['label', 'suffix']) {
            const el = o.shadowRoot.querySelector(`[part~="${p}"]`);
            if (!el || !el.getClientRects().length) continue;
            const slot = el.querySelector('slot');
            if (slot && !slot.assignedNodes().some((n) => n.textContent.trim())) continue;
            const r = el.getBoundingClientRect();
            if (r.right > lb.right + 1 || el.scrollWidth > el.clientWidth + 1) out.push(`${p} of "${o.textContent.trim().slice(0, 40)}": right ${Math.round(r.right)} > ${Math.round(lb.right)}, scroll ${el.scrollWidth}>${el.clientWidth}`);
          }
        }
        return out;
      });
      if (id === 'letter-app') await shot(page, `${width}-letter-for-open`);
      expect(bad, `${width} ${id}`).toEqual([]);
      await page.keyboard.press('Escape');
    }
  });

  test(`outreach-2: a refresh error banner with a long unbroken token wraps at ${width}`, async ({ page }) => {
    await open(page, width, '#letters');
    const view = page.getByTestId('view-letters');
    await expect(view.locator(`[data-rec-id="${recId}"]`)).toBeVisible();
    await page.route('**/api/letters', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: LONG_ERROR }) }));
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('hud-applications-changed')));
    const banner = view.locator('hud-error.refresh-error');
    await expect(banner).toBeVisible();
    await expect(banner.locator('.msg')).toContainText('Showing what was loaded before.');
    await expectInside(banner.locator('.msg'), banner, 'banner message');
    await banner.scrollIntoViewIfNeeded();
    await shot(page, `${width}-letters-refresh-banner`);
    await expectNothingHidden(page, '[data-testid="view-letters"]', `${width} refresh banner`);
    await page.unroute('**/api/letters');
  });
}
