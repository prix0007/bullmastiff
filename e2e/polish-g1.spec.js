// polish-ui-components G1 (shell): Help menu, topbar, Activity dock, palette, bell and toasts on the
// standard controls, measured in Brave at 1440, 1024 and 390.
import { test, expect } from '@playwright/test';
import { ensureReady } from './tutorials.helpers.js';

const SIZES = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];

async function ready(page, size = SIZES[0], hash = '#resumes') {
  await page.setViewportSize(size);
  await page.goto(`/${hash}`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
}

const NOW = Date.now();
const fakeRun = (i, status) => ({
  id: `pg1-${i}`,
  job: ['Pied Piper Staff Frontend Engineer with a remarkably long role title', 'Hooli Web Platform Engineer', 'Vandelay Industries UI Engineer', 'Initech Frontend', 'Globex Design Systems Lead'][i % 5],
  status,
  log: ['Fetching the job', `Compiling LaTeX for run ${i}`],
  app_id: null,
  error: null,
  started_ms: NOW - 4000,
  running_ms: status === 'queued' ? null : NOW - 3000,
  finished_ms: status === 'done' ? NOW - 1000 : null,
  position: status === 'queued' ? i : null,
});

/** Route /api/runs to `state.runs` (null: the real server). */
async function fakeRuns(page) {
  const state = { runs: null };
  await page.route('**/api/runs', (r) => (state.runs === null ? r.continue() : r.fulfill({ json: state.runs })));
  return state;
}

test.describe('polish G1: shell', () => {
  test.beforeEach(async ({ request }) => {
    await ensureReady(request);
  });

  test('p0-1: Help is an sl-dropdown menu; keyboard and pointer; hover differs from focus; Esc returns to Help', async ({ page }) => {
    await ready(page);
    const help = page.getByTestId('help-menu');
    await expect(page.locator('sl-dropdown[data-testid="help-dropdown"]')).toHaveCount(1);
    const look = (id) =>
      page.getByTestId(id).evaluate((el) => {
        const s = getComputedStyle(el.shadowRoot.querySelector('[part~="base"]'));
        return `${s.backgroundColor}|${s.boxShadow}`;
      });
    // Pointer: a hovered row is a faint tint, no ring.
    await help.click();
    const menu = page.getByRole('menu', { name: 'Help' });
    await expect(menu).toBeVisible();
    await page.getByTestId('help-tour').hover();
    await expect.poll(() => look('help-tour')).not.toContain('inset');
    const hovered = await look('help-tour');
    expect(hovered).not.toMatch(/^rgba\(0, 0, 0, 0\)/);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await page.mouse.move(700, 600);
    // Keyboard: Enter opens on the first item; the focused row has the accent tint and the inset ring.
    await help.focus();
    await page.keyboard.press('Enter');
    await expect(menu).toBeVisible();
    await expect(help).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('help-tutorials')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('help-tour')).toBeFocused();
    const focused = await look('help-tour');
    expect(focused).toContain('inset');
    expect(focused).not.toBe(hovered);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(help).toBeFocused();
    await expect(help).toHaveAttribute('aria-expanded', 'false');
    // Pointer: Keyboard shortcuts opens the dialog.
    await help.click();
    await page.getByTestId('help-shortcuts').click();
    await expect(page.locator('#shortcuts')).toHaveAttribute('open', '');
  });

  for (const size of SIZES) {
    test(`topbar at ${size.width}: one control height, tooltips not titles, no keyboard duplicate, status does not shift the bar`, async ({ page }) => {
      const runs = await fakeRuns(page);
      runs.runs = [];
      await ready(page, size);
      const bar = page.locator('hud-app .bar-end');
      await expect(bar.locator('button[aria-label="Keyboard shortcuts"]')).toHaveCount(0);
      // The bell's drawer (hud-drawer, another owner) is not a top-bar control.
      expect(await bar.locator('button[title]').evaluateAll((bs) => bs.filter((b) => b.getRootNode() === document).length)).toBe(0);
      const heights = await bar.locator('button').evaluateAll((bs) => bs.filter((b) => b.getRootNode() === document && b.getClientRects().length).map((b) => Math.round(b.getBoundingClientRect().height)));
      expect(new Set(heights).size, heights.join(',')).toBe(1);
      if (size.width < 600) {
        expect(heights[0]).toBe(40);
        const nav = await page.getByTestId('nav-toggle').boundingBox();
        expect(Math.round(nav.height)).toBe(40);
        // Help is icon-only, named, with a tooltip.
        const help = page.getByTestId('help-menu');
        await expect(help).toHaveAccessibleName('Help');
        expect(Math.round((await help.boundingBox()).width)).toBe(40);
      }
      const toggle = page.getByTestId('activity-toggle');
      await expect(toggle).toContainText('idle');
      const idle = await toggle.boundingBox();
      runs.runs = [fakeRun(0, 'running'), fakeRun(1, 'running'), fakeRun(2, 'queued')];
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('hud-run-started', { detail: { runId: 'pg1-0' } })));
      if (size.width >= 600) await expect(toggle).toContainText('3 building');
      const busy = await toggle.boundingBox();
      expect(Math.abs(busy.width - idle.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(busy.x - idle.x)).toBeLessThanOrEqual(1);
    });
  }

  for (const size of SIZES) {
    test(`p0-3/4/5 Activity dock at ${size.width}: queue scrolls, hint stays, badges and spinners, the log follows the running build`, async ({ page }) => {
      const runs = await fakeRuns(page);
      runs.runs = [];
      await ready(page, size);
      await page.getByTestId('activity-toggle').click();
      const dock = page.getByTestId('activity');
      // No builds: no log pane, the empty state and its CTA.
      await expect(dock.getByTestId('activity-empty-cta')).toBeVisible();
      await expect(dock.getByTestId('telemetry-log')).toBeHidden();
      runs.runs = [fakeRun(0, 'running'), fakeRun(1, 'running'), fakeRun(2, 'queued'), fakeRun(3, 'queued'), fakeRun(4, 'queued'), fakeRun(5, 'queued')];
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('hud-run-started', { detail: { runId: 'pg1-0' } })));
      await expect(dock.locator('.qitem')).toHaveCount(6);
      // p0-5: status as sl-badge, a spinner on running and queued.
      await expect(dock.locator('.qitem sl-badge')).toHaveCount(6);
      await expect(dock.locator('.qitem[data-status="running"] .spin')).toHaveCount(2);
      await expect(dock.locator('.qitem[data-status="queued"] .spin')).toHaveCount(4);
      const m = await dock.evaluate((d) => {
        const r = (s) => d.querySelector(s)?.getBoundingClientRect();
        const q = d.querySelector('[data-testid="queue"]');
        return { dock: r('.dock-body'), hint: r('.hint'), queueScrolls: q.scrollHeight > q.clientHeight, overflow: getComputedStyle(q).overflowY };
      });
      expect(m.hint.bottom).toBeLessThanOrEqual(m.dock.bottom + 1);
      expect(m.queueScrolls).toBe(true);
      expect(m.overflow).toBe('auto');
      // The log follows the running build that was started.
      if (size.width < 600) await dock.getByRole('tab', { name: 'Log' }).click();
      await expect(dock.getByTestId('telemetry-log')).toBeVisible();
      await expect(dock.getByTestId('telemetry-log')).toContainText('Compiling LaTeX for run 0');
      if (size.width < 600) {
        // Below 600: Queue and Log are tabs, one at a time.
        await expect(dock.getByTestId('queue')).toBeHidden();
        await dock.getByRole('tab', { name: /Queue/ }).click();
        await expect(dock.getByTestId('queue')).toBeVisible();
        await expect(dock.getByTestId('telemetry-log')).toBeHidden();
      }
    });
  }

  test('p0-11 palette at 390: the hint wraps, options have a kind icon, a title and an sl-tag', async ({ page }) => {
    await ready(page, SIZES[2]);
    await page.getByTestId('palette-open').click();
    await page.getByTestId('palette-input').fill('tutorial');
    const opts = page.locator('hud-palette [role="option"]');
    await expect(opts.first()).toBeVisible();
    const m = await opts.evaluateAll((os) =>
      os.map((o) => {
        const h = o.querySelector('.hint');
        const icon = o.querySelector('sl-icon.kind');
        return { cut: !!h && h.scrollWidth > h.clientWidth + 1, icon: icon ? Math.round(icon.getBoundingClientRect().width) : 0, tag: !!o.querySelector('sl-tag'), title: !!o.title };
      }),
    );
    for (const o of m) {
      expect(o.cut).toBe(false);
      expect(o.icon).toBe(16);
      expect(o.tag).toBe(true);
      expect(o.title).toBe(true);
    }
    await page.keyboard.press('Escape');
  });

  test('p0-12 bell rows share one right edge and one date format', async ({ page }) => {
    const n = Date.now();
    await page.route('**/api/notifications', (r) =>
      r.fulfill({
        json: {
          unread: 1,
          items: [
            { id: 1, read: false, count: 4, query: 'frontend engineer', created_ms: n - 3600e3, run_id: 1, top: { title: 'Senior Frontend Engineer', company: 'Initech', score: 87 } },
            { id: 3, read: true, count: 12, query: 'react', created_ms: n - 3 * 86400e3, run_id: 3 },
          ],
        },
      }),
    );
    await ready(page);
    await page.getByTestId('notif-bell').click();
    const items = page.getByTestId('notif-item');
    await expect(items).toHaveCount(2);
    const rights = await items.evaluateAll((xs) => xs.map((x) => Math.round(x.getBoundingClientRect().right)));
    expect(rights[0]).toBe(rights[1]);
    await expect(page.locator('#notif-sub-3')).toHaveText('3d ago · read');
  });

  test('p0-14 toasts carry a variant icon; p0-13 shortcuts use the shared kbd, dt not accent', async ({ page }) => {
    await ready(page);
    await page.evaluate(() => {
      for (const v of ['info', 'ok', 'error']) window.dispatchEvent(new CustomEvent('hud-toast', { detail: { message: `A ${v} toast`, variant: v, timeoutMs: 8000 } }));
    });
    const region = page.getByRole('region', { name: 'Messages' });
    await expect(region.locator('.toast sl-icon.variant')).toHaveCount(3);
    expect(await region.locator('.toast sl-icon.variant').evaluateAll((xs) => xs.map((x) => x.getAttribute('name')))).toEqual(['info-circle', 'check-circle', 'exclamation-octagon']);
    await page.keyboard.press('?');
    const dt = page.locator('#shortcuts dl.keys dt').first();
    await expect(dt).toBeVisible();
    const [dtColor, textColor] = await dt.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(document.body).color]);
    expect(dtColor).toBe(textColor);
  });

  test('p0-7/8/9/16/17: icon tokens, aligned account name, sidebar hover vs current, token focus, stat values', async ({ page }) => {
    await ready(page);
    const m = await page.evaluate(() => {
      const w = (s) => Math.round(document.querySelector(s).getBoundingClientRect().width);
      const settings = document.querySelector('[data-nav="settings"]');
      const label = [...settings.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
      const rg = document.createRange();
      rg.selectNodeContents(label);
      const who = document.querySelector('#nav-who');
      const dd = getComputedStyle(document.querySelector('hud-stats dd'));
      return {
        navIcon: w('[data-nav="jobs"] sl-icon'),
        barIcon: w('[data-testid="tour-start"] sl-icon'),
        labelX: Math.round(rg.getBoundingClientRect().x),
        whoX: Math.round(who.getBoundingClientRect().x + parseFloat(getComputedStyle(who).paddingLeft)),
        dd: `${dd.fontSize} ${dd.fontVariantNumeric}`,
        lg: getComputedStyle(document.documentElement).getPropertyValue('--fs-lg').trim(),
      };
    });
    expect(m.navIcon).toBe(16);
    expect(m.barIcon).toBe(16);
    expect(Math.abs(m.whoX - m.labelX)).toBeLessThanOrEqual(1);
    expect(m.dd).toBe(`${m.lg} tabular-nums`);
    // Hover on another stage is not the current stage's look.
    await page.getByTestId('nav-jobs').hover();
    const [hover, current] = await page.evaluate(() => ['jobs', 'resumes'].map((id) => getComputedStyle(document.querySelector(`[data-testid="nav-${id}"]`)).backgroundColor));
    expect(hover).not.toBe(current);
    const bar = await page.getByTestId('nav-resumes').evaluate((el) => {
      const s = getComputedStyle(el, '::before');
      return { w: s.width, r: s.borderRadius, bg: s.backgroundColor };
    });
    expect(bar.r).toBe('0px');
    expect(bar.w).toBe('2px');
    // Token focus on a chrome control (keyboard).
    await page.getByTestId('tour-start').focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const ring = await page.evaluate(() => {
      const s = getComputedStyle(document.activeElement);
      return `${s.outlineStyle} ${s.outlineWidth} ${s.outlineOffset}`;
    });
    expect(ring).toBe('solid 2px 2px');
  });

  for (const size of SIZES) {
    test(`p8-1/p8-5 tour at ${size.width}: "Step n of m" with a bar, footer buttons never overlap and stay in the card`, async ({ page }) => {
      await ready(page, size);
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('hud-tour-start')));
      const card = page.getByTestId('tour-card');
      await expect(card).toBeVisible();
      await expect(page.getByTestId('tour-progress')).toHaveText(/^Step 1 of \d+$/);
      await expect(page.getByTestId('tour-bar')).toHaveAttribute('role', 'progressbar');
      const total = Number((await page.getByTestId('tour-progress').textContent()).split(' of ')[1]);
      for (let n = 1; n <= total; n++) {
        await expect(page.getByTestId('tour-progress')).toHaveText(`Step ${n} of ${total}`);
        const m = await card.evaluate((c) => {
          const r = (e) => e.getBoundingClientRect();
          const bs = [...c.querySelectorAll('.actions button')].filter((b) => b.getClientRects().length).map((b) => ({ id: b.dataset.testid, ...r(b).toJSON(), sw: b.scrollWidth, cw: b.clientWidth }));
          return { card: r(c).toJSON(), bs, pad: getComputedStyle(c).paddingLeft };
        });
        expect(m.pad).toBe('16px');
        for (const b of m.bs) {
          expect(b.left, b.id).toBeGreaterThanOrEqual(m.card.left);
          expect(b.right, b.id).toBeLessThanOrEqual(m.card.right + 0.5);
          expect(b.sw, `${b.id} content fits`).toBeLessThanOrEqual(b.cw + 1);
        }
        for (let i = 0; i < m.bs.length; i++)
          for (let j = i + 1; j < m.bs.length; j++) {
            const a = m.bs[i];
            const b = m.bs[j];
            const meet = a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
            expect(meet, `${a.id} overlaps ${b.id} on step ${n}`).toBe(false);
          }
        // Skip is first (left), the primary last.
        expect(m.bs[0].id).toBe('tour-skip');
        expect(m.bs[m.bs.length - 1].id).toMatch(/tour-next|tour-finish/);
        if (n < total) await page.getByTestId('tour-next').click();
      }
      await page.keyboard.press('Escape');
    });
  }

  test('p8-14: at 390 the sandbox banner is one line with an icon-only Exit at the row end', async ({ page }) => {
    await ready(page, SIZES[2], '#jobs');
    await page.goto('/#tutorial/jobs-search');
    const banner = page.getByTestId('tutorial-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('Tutorial · demo data');
    const exit = page.getByTestId('tutorial-banner-exit');
    await expect(exit).toHaveAccessibleName('Exit tutorial');
    const [b, x] = [await banner.boundingBox(), await exit.boundingBox()];
    expect(b.height).toBeLessThanOrEqual(48);
    expect(b.x + b.width - (x.x + x.width)).toBeLessThanOrEqual(12);
    await exit.click();
    await expect(banner).toHaveCount(0);
  });
});
