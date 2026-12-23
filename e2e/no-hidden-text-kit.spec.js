// no-hidden-text, round 2 (app-wide kit handoffs): the shared kit keeps long text readable on every
// stage, on a pristine server seeded with the long-text workspace (e2e/long-text.helpers.js;
// FICTIONAL Jordan Sample data):
// - kit-1: a hud-error banner wraps a long unbroken cause (a URL) inside its box, on every stage;
// - kit-2: an sl-tooltip wraps an unbroken URL and stays inside a phone screen, and an open
//   sl-select wraps a long unbroken option instead of running past the list (sl-parts.ts);
// - kit-3: a hud-drawer named with a 60-character unbroken name wraps its heading and keeps Close
//   in view at 390;
// - kit-4: the shell's top bar (Tour, Help) never makes a stage scroll sideways at 600, 700, 800 or
//   840, and cuts none of its text (the stats go off screen, still read, when they cannot fit);
// Every check also runs clippedText() on the piece and the page.
import { test, expect } from '@playwright/test';
import { useOwnServer } from './servers.helpers.js';
import { clippedText } from './audit-probe.js';
import { seedLongText, LONG } from './long-text.helpers.js';

const PORT = Number(process.env.HUD_NHT_KIT_PORT || 9523);
useOwnServer(test, { port: PORT, name: 'nht-kit', env: { RESUME_TEST_SEED: '1' } });
test.describe.configure({ mode: 'serial' });

/** A 60-character unbroken name (no spaces, no hyphens), as a mission name can be. */
const NAME60 = 'NorthwindQuantumLogisticsSeniorStaffFrontendPlatformsEnginee';
let stages = [];

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000);
  expect(NAME60).toHaveLength(60);
  const seeded = await seedLongText(request);
  expect(seeded.missionIds).toHaveLength(64);
  // The setup wizard would open over the page (the helper predates it).
  expect((await request.put('/api/account', { data: { setup_done: true } })).ok()).toBeTruthy();
});

/** Every stage in the nav, as the app lists them (read once). */
async function stageIds(page) {
  if (!stages.length) {
    await open(page, 1440, '#resumes');
    stages = await page.locator('[data-nav]').evaluateAll((els) => els.map((e) => e.dataset.nav));
    expect(stages.length).toBeGreaterThanOrEqual(6);
  }
  return stages;
}

async function open(page, width, hash = '#resumes') {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

/** The page's sideways overflow in px (0: none). */
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Clipped text in `root` (deep) and any sideways page scroll (clippedText reports both). */
const hidden = (page, root) => page.evaluate(clippedText, { root, visualOnly: true });

/** In page: put `html` at the top of the current stage's column; returns nothing. */
async function inject(page, markup) {
  await page.evaluate((m) => {
    document.querySelector('[data-kit-probe]')?.remove();
    const box = document.createElement('div');
    box.dataset.kitProbe = '';
    box.innerHTML = m;
    document.querySelector('hud-app main .wrap').prepend(box);
  }, markup);
}

test('kit-1: a hud-error banner wraps a long unbroken cause on every stage', async ({ page }) => {
  test.setTimeout(240_000);
  for (const width of [1440, 600, 390]) {
    for (const stage of await stageIds(page)) {
      await open(page, width, `#${stage}`);
      await inject(page, `<hud-error variant="banner" heading="Couldn't refresh" message="${LONG.url}" note="Showing what was loaded before."></hud-error>`);
      const banner = page.locator('[data-kit-probe] hud-error');
      await expect(banner).toBeVisible();
      const g = await banner.evaluate((el) => {
        const box = el.shadowRoot.querySelector('.banner').getBoundingClientRect();
        const msg = el.shadowRoot.querySelector('.msg');
        const line = el.shadowRoot.querySelector('.line').getBoundingClientRect();
        return { box: Math.round(box.right), line: Math.round(line.right), msg: Math.round(msg.getBoundingClientRect().right), over: msg.scrollWidth - msg.clientWidth };
      });
      expect(g.msg, `${stage} at ${width}: the cause ends inside the banner`).toBeLessThanOrEqual(g.box + 1);
      expect(g.line, `${stage} at ${width}: the line ends inside the banner`).toBeLessThanOrEqual(g.box + 1);
      expect(g.over, `${stage} at ${width}`).toBeLessThanOrEqual(1);
      expect(await hidden(page, '[data-kit-probe]'), `${stage} at ${width}`).toEqual([]);
    }
  }
});

test('kit-2: a tooltip wraps an unbroken URL inside a phone screen', async ({ page }) => {
  for (const width of [1440, 390]) {
    await open(page, width, '#jobs');
    await inject(page, `<sl-tooltip content="${LONG.url}" open placement="bottom"><button type="button" class="btn sm">Source</button></sl-tooltip>`);
    const tip = page.locator('[data-kit-probe] sl-tooltip');
    await expect(tip).toHaveAttribute('open', '');
    await page.waitForTimeout(400);
    const g = await tip.evaluate((t) => {
      const body = t.shadowRoot.querySelector('[part~="body"]');
      const r = body.getBoundingClientRect();
      return { left: r.left, right: r.right, width: r.width, over: body.scrollWidth - body.clientWidth };
    });
    expect(g.over, `at ${width}: the URL wraps`).toBeLessThanOrEqual(1);
    expect(g.width, `at ${width}`).toBeLessThanOrEqual(280.5);
    expect(g.right, `at ${width}: inside the screen`).toBeLessThanOrEqual(width);
    expect(g.left, `at ${width}: inside the screen`).toBeGreaterThanOrEqual(0);
  }
});

test('kit-2: an open select wraps a long unbroken option inside its list', async ({ page }) => {
  for (const width of [1440, 390]) {
    await open(page, width, '#jobs');
    await inject(
      page,
      `<sl-select label="Mission" value="a" style="width: 200px"><sl-option value="a">${NAME60}</sl-option><sl-option value="b">${LONG.company}</sl-option></sl-select>`,
    );
    const select = page.locator('[data-kit-probe] sl-select');
    await select.click();
    await expect(select).toHaveAttribute('open', '');
    await page.waitForTimeout(300);
    const past = await select.evaluate((s) =>
      [...s.querySelectorAll('sl-option')]
        .map((o) => ({ o: o.getBoundingClientRect(), l: o.shadowRoot.querySelector('[part~="label"]') }))
        .filter(({ o, l }) => l.scrollWidth > l.clientWidth + 1 || l.getBoundingClientRect().right > o.right + 1)
        .map(({ l }) => l.getRootNode().host.getTextLabel()),
    );
    expect(past, `at ${width}`).toEqual([]);
    expect(await sideways(page), `at ${width}`).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
  }
});

test('kit-3: a drawer wraps a 60-character unbroken name and keeps Close in view', async ({ page }) => {
  for (const width of [1440, 390]) {
    await open(page, width, '#resumes');
    await inject(page, `<hud-drawer label="${NAME60}" open><p>Body</p></hud-drawer>`);
    const drawer = page.locator('[data-kit-probe] hud-drawer');
    await expect(drawer.getByTestId('drawer-close')).toBeVisible();
    // After the slide-in.
    await drawer.evaluate((d) => Promise.all(d.shadowRoot.querySelector('dialog').getAnimations().map((a) => a.finished)));
    const g = await drawer.evaluate((d) => {
      const head = d.shadowRoot.querySelector('header').getBoundingClientRect();
      const h2 = d.shadowRoot.querySelector('h2');
      const close = d.shadowRoot.querySelector('[data-testid="drawer-close"]').getBoundingClientRect();
      return { head: head.right, h2: h2.getBoundingClientRect().right, over: h2.scrollWidth - h2.clientWidth, close: close.right, closeW: close.width };
    });
    expect(g.over, `at ${width}: the heading wraps`).toBeLessThanOrEqual(1);
    expect(g.h2, `at ${width}: the heading ends before Close`).toBeLessThanOrEqual(g.head);
    expect(g.close, `at ${width}: Close is inside the header`).toBeLessThanOrEqual(g.head + 1);
    expect(g.closeW, `at ${width}: Close keeps its size`).toBeGreaterThanOrEqual(24);
    expect(g.close, `at ${width}: Close is on screen`).toBeLessThanOrEqual(width);
    expect(await hidden(page, '[data-kit-probe] hud-drawer'), `at ${width}`).toEqual([]);
    await page.keyboard.press('Escape');
  }
});

test('kit-4: the top bar never makes a stage scroll sideways or cuts its text at 600, 700, 800 and 840', async ({ page }) => {
  test.setTimeout(240_000);
  for (const width of [600, 700, 800, 840]) {
    for (const stage of await stageIds(page)) {
      await open(page, width, `#${stage}`);
      await page.waitForTimeout(500);
      const bar = await page.evaluate(() => {
        const end = document.querySelector('hud-app .bar-end').getBoundingClientRect();
        const top = document.querySelector('hud-app .topbar').getBoundingClientRect();
        return { end: Math.round(end.right), top: Math.round(top.right) };
      });
      expect(bar.end, `${stage} at ${width}: the bar's controls end inside the bar`).toBeLessThanOrEqual(bar.top);
      expect(await sideways(page), `${stage} at ${width}: sideways scroll`).toBeLessThanOrEqual(1);
      // Nothing in the bar is cut either: the stats squeezed to a sliver read "16 MIS" (review).
      expect(await hidden(page, 'hud-app header.topbar'), `${stage} at ${width}: the top bar`).toEqual([]);
    }
    // Tour stays one click away (the Help menu's "Welcome tour"), whether or not its button shows.
    await page.getByTestId('help-menu').click();
    await expect(page.getByTestId('help-tour')).toBeVisible();
    await page.keyboard.press('Escape');
  }
});
