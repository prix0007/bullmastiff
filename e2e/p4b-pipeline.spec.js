import { test, expect } from '@playwright/test';
import { watchPolicy } from './ui.js';
import { a11yProbe, connectFakeGmail, ensureAccount, ensureApplication, visiblePrimaries } from './port-c.helpers.js';
import { slPick } from './sl.helpers.js';

// p4 T4b: the Pipeline stage (kanban) and the ⌘K / Ctrl+K command palette (tasks.md journeys
// 6-11, plus the stage's a11y scan). Data is set up through the API on its own two missions, so
// the spec runs standalone or after hud.spec.js. Every status the spec changes is put back.

const SHOTS = new URL('../docs/ux-audits/shots/p4-t4b/', import.meta.url).pathname;
const NOVA = 'Nova Labs Analytics Engineer';
const NOVA_JD = `Software Engineer at Nova Labs. Build our React and TypeScript web app, Node.js services, GraphQL APIs,
Playwright end-to-end tests and a Storybook design system. Docker and AWS.`;
const WAYNE = 'Wayne Frontend Developer';
const WAYNE_JD = `Frontend Developer at Wayne Enterprises. React, TypeScript, Next.js server-side rendering, Core Web Vitals,
accessibility (WCAG), Jest and Playwright tests. CI on GitHub Actions.`;
const PALETTE_KEY = process.platform === 'darwin' ? 'Meta+k' : 'Control+k';

let novalabs = '';
let wayne = '';

const column = (page, id) => page.getByTestId(`col-${id}`);
const card = (page, col, id) => column(page, col).locator(`[data-app-id="${id}"]`);
const setStatus = async (request, id, status) => expect((await request.patch(`/api/applications/${id}`, { data: { status } })).ok()).toBeTruthy();
const feedbackFor = async (request, id) => (await (await request.get('/api/feedback')).json()).events.filter((e) => e.app_id === id).map((e) => e.kind);

test.describe.serial('p4 T4b: Pipeline and the command palette', () => {
  test.beforeAll(async ({ request }) => {
    test.setTimeout(240_000);
    await ensureAccount(request);
    novalabs = await ensureApplication(request, NOVA, NOVA_JD);
    wayne = await ensureApplication(request, WAYNE, WAYNE_JD);
  });

  test.beforeEach(async ({ request }) => {
    await setStatus(request, novalabs, 'applied');
    await setStatus(request, wayne, 'generated');
  });

  test('journey 6: by keyboard only, move a card Applied → Interview; announced, survives a reload, records an interview feedback event', async ({ page, request, baseURL }) => {
    const policy = await watchPolicy(page, baseURL);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#pipeline');
    await expect(page.getByRole('heading', { level: 1, name: 'Pipeline' })).toBeVisible();
    // The sidebar has Pipeline right after Resumes.
    const order = await page.locator('.sidebar .nav-item').evaluateAll((els) => els.map((e) => e.dataset.nav));
    expect(order.slice(0, 3)).toEqual(['jobs', 'resumes', 'pipeline']);
    for (const [id, name] of [['generated', 'Generated'], ['applied', 'Applied'], ['interview', 'Interview'], ['offer', 'Offer'], ['rejected', 'Rejected']]) {
      await expect(column(page, id).getByRole('heading', { name: new RegExp(`^${name}`) })).toBeVisible();
    }
    const c = card(page, 'applied', novalabs);
    await expect(c).toBeVisible();
    // Title, ATS score and age on the card.
    await expect(c).toContainText(NOVA);
    await expect(c).toContainText(/ATS \d+%/);
    await expect(c).toContainText(/just now|ago|\d/);

    await c.focus();
    await page.keyboard.press('Space');
    await expect(page.locator('#sr-status')).toContainText(`Picked up ${NOVA}`);
    await expect(c).toHaveAttribute('aria-grabbed', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(column(page, 'interview')).toHaveClass(/target/);
    await page.keyboard.press('Enter');
    await expect(card(page, 'interview', novalabs)).toBeVisible();
    await expect(page.locator('#sr-status')).toHaveText(`Moved ${NOVA} to Interview`);
    await expect(card(page, 'interview', novalabs)).toBeFocused();
    await expect.poll(() => feedbackFor(request, novalabs)).toContain('interview');
    expect((await (await request.get(`/api/applications/${novalabs}`)).json()).status).toBe('interview');

    await page.reload();
    await expect(card(page, 'interview', novalabs)).toBeVisible();
    await page.screenshot({ path: `${SHOTS}1440-pipeline.png`, fullPage: true });
    const r = await policy.report();
    expect(r.csp).toEqual([]);
    expect(r.external).toEqual([]);
  });

  test('journey 7: drag a card to Offer with the pointer (a visible drop target), then Undo returns it', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#pipeline');
    const c = card(page, 'applied', novalabs);
    await expect(c).toBeVisible();
    await c.dragTo(column(page, 'offer'));
    await expect(card(page, 'offer', novalabs)).toBeVisible();
    await expect(page.locator('#sr-status')).toHaveText(`Moved ${NOVA} to Offer`);
    await expect.poll(async () => (await (await request.get(`/api/applications/${novalabs}`)).json()).status).toBe('offer');
    await expect.poll(() => feedbackFor(request, novalabs)).toContain('offer');
    const toast = page.getByRole('region', { name: 'Messages' }).getByRole('status').filter({ hasText: `Moved ${NOVA} to Offer` });
    await toast.getByRole('button', { name: 'Undo' }).click();
    await expect(card(page, 'applied', novalabs)).toBeVisible();
    await expect(card(page, 'offer', novalabs)).toHaveCount(0);
    await expect.poll(async () => (await (await request.get(`/api/applications/${novalabs}`)).json()).status).toBe('applied');
    await expect(page.locator('#sr-status')).toHaveText(`Moved ${NOVA} back to Applied`);
    // Undo also withdraws the offer feedback that move recorded, so the ranking never learns from a mis-drag.
    await expect.poll(() => feedbackFor(request, novalabs)).not.toContain('offer');
  });

  test('journey 8: a failed move (Move to… menu) rolls back with an inline error, and Retry moves it', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#pipeline');
    await expect(card(page, 'generated', wayne)).toBeVisible();
    await page.route('**/api/applications/*', (route) =>
      route.request().method() === 'PATCH' ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'the database is busy' }) }) : route.continue(),
    );
    const moveTo = card(page, 'generated', wayne).getByRole('button', { name: `Move ${WAYNE} to…` });
    await moveTo.click();
    await page.getByRole('menuitem', { name: 'Applied' }).click();
    const err = page.getByTestId('move-error');
    await expect(err).toBeVisible();
    await expect(err).toHaveAttribute('role', 'alert');
    await expect(err).toContainText(`Couldn't move ${WAYNE} to Applied`);
    await expect(card(page, 'generated', wayne)).toBeVisible();
    await expect(card(page, 'applied', wayne)).toHaveCount(0);
    expect((await (await request.get(`/api/applications/${wayne}`)).json()).status).toBe('generated');
    await page.unroute('**/api/applications/*');
    await page.getByTestId('move-retry').click();
    await expect(card(page, 'applied', wayne)).toBeVisible();
    await expect(err).toHaveCount(0);
    await expect.poll(async () => (await (await request.get(`/api/applications/${wayne}`)).json()).status).toBe('applied');
    await expect.poll(() => feedbackFor(request, wayne)).toContain('apply');
  });

  test('journey 9: ⌘K opens the palette from a field, "inbox" + Enter opens the Inbox; Esc returns focus where it was', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#jobs');
    const q = page.getByTestId('jobs-query');
    await q.click();
    await page.keyboard.press(PALETTE_KEY);
    const dialog = page.getByRole('dialog', { name: 'Search or jump' });
    await expect(dialog).toBeVisible();
    const input = dialog.getByRole('combobox', { name: /Search or jump/ });
    await expect(input).toBeFocused();
    await page.keyboard.type('inbox');
    await expect(dialog.getByRole('option').first()).toContainText('Inbox');
    await expect(page.locator('#sr-status')).toHaveText(/^\d+ results?$/);
    await page.screenshot({ path: `${SHOTS}1440-palette.png` });
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();

    // Esc returns focus to where it was (the topbar trigger here, opened with the mouse).
    const trigger = page.getByRole('button', { name: /Search or jump/ });
    await trigger.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    // And Ctrl+K works too (not only ⌘K): "inter" + Enter opens the best match, the Pipeline's Interview column.
    await page.keyboard.press('Control+k');
    await expect(dialog).toBeVisible();
    await page.keyboard.type('inter');
    await expect(dialog.getByRole('option').first()).toContainText('Pipeline: Interview');
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: 'Pipeline' })).toBeVisible();
    await expect(column(page, 'interview').getByRole('heading', { name: /^Interview/ })).toBeFocused();
  });

  test('journey 10: the palette\'s "Send email…" arms the normal named confirm and sends nothing without it', async ({ page, request }) => {
    await connectFakeGmail(request);
    const contacts = (await (await request.get('/api/outreach')).json()).contacts ?? [];
    if (!contacts.some((c) => c.email === 'lucius@wayne.example')) {
      expect((await request.post('/api/contacts', { data: { app_id: wayne, name: 'Lucius Fox', email: 'lucius@wayne.example', role: 'Hiring manager' } })).ok()).toBeTruthy();
    }
    const sends = [];
    page.on('request', (r) => {
      if (/\/api\/(emails\/[^/]+\/send|letters\/[^/]+\/(approve|send))/.test(r.url())) sends.push(r.url());
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#outreach');
    await slPick(page, 'outreach-app', wayne);
    await page.getByTestId('contacts').locator('[data-contact-id]', { hasText: 'lucius@wayne.example' }).getByTestId('draft-btn').click();
    await expect(page.getByTestId('draft-subject')).not.toHaveValue('');

    await page.keyboard.press(PALETTE_KEY);
    const dialog = page.getByRole('dialog', { name: 'Search or jump' });
    await page.keyboard.type('send email');
    await expect(dialog.getByRole('option').first()).toContainText('Send email');
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    const confirm = page.getByTestId('draft-send-confirm');
    await expect(confirm).toBeVisible();
    await expect(confirm).toHaveText(/Confirm: send to lucius@wayne\.example/);
    await expect(confirm).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(sends).toEqual([]);
  });

  test('journey 11: ⌘K "Search jobs for \'rust\'" runs a Jobs search', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#resumes');
    await expect(page.getByRole('heading', { level: 1, name: 'Resumes' })).toBeVisible();
    await page.keyboard.press(PALETTE_KEY);
    const dialog = page.getByRole('dialog', { name: 'Search or jump' });
    await page.keyboard.type('rust');
    const opt = dialog.getByRole('option', { name: "Search jobs for 'rust'" });
    await expect(opt).toBeVisible();
    const searched = page.waitForRequest((r) => r.url().endsWith('/api/jobs/search') && r.method() === 'POST' && JSON.parse(r.postData() || '{}').q === 'rust');
    await page.keyboard.press('End');
    await expect(opt).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await searched;
    await expect(page.getByRole('heading', { level: 1, name: 'Jobs' })).toBeVisible();
    await expect(page.getByTestId('jobs-query')).toHaveValue('rust');
  });

  test('Rejected column: five columns in one row at 1440; drag a card into Rejected; by keyboard → from Offer reaches it', async ({ page, request }) => {
    await setStatus(request, novalabs, 'offer');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#pipeline');
    await expect(card(page, 'offer', novalabs)).toBeVisible();
    const g = await page.locator('hud-stage-pipeline').evaluate((host) => {
      const cols = [...host.shadowRoot.querySelectorAll('.board > .col')];
      return { ids: cols.map((c) => c.dataset.testid), tops: cols.map((c) => Math.round(c.getBoundingClientRect().top)), bottoms: cols.map((c) => Math.round(c.getBoundingClientRect().bottom)), details: host.shadowRoot.querySelectorAll('details').length };
    });
    expect(g.ids).toEqual(['col-generated', 'col-applied', 'col-interview', 'col-offer', 'col-rejected']);
    expect(new Set(g.tops).size).toBe(1);
    expect(new Set(g.bottoms).size).toBe(1);
    expect(g.details).toBe(0);

    // Pointer: drag Wayne from Generated straight onto Rejected (nothing to open first).
    await card(page, 'generated', wayne).dragTo(column(page, 'rejected'));
    await expect(card(page, 'rejected', wayne)).toBeVisible();
    await expect(page.locator('#sr-status')).toHaveText(`Moved ${WAYNE} to Rejected`);
    await expect.poll(async () => (await (await request.get(`/api/applications/${wayne}`)).json()).status).toBe('rejected');

    // Keyboard: Space on the Offer card, → lights up Rejected, Enter drops it there.
    const c = card(page, 'offer', novalabs);
    await c.focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('ArrowRight');
    await expect(column(page, 'rejected')).toHaveClass(/target/);
    await expect(page.locator('#sr-status')).toHaveText('Over Rejected');
    await page.keyboard.press('Enter');
    await expect(card(page, 'rejected', novalabs)).toBeVisible();
    await expect(card(page, 'rejected', novalabs)).toBeFocused();
    await expect(page.locator('#sr-status')).toHaveText(`Moved ${NOVA} to Rejected`);
    await expect.poll(() => feedbackFor(request, novalabs)).toContain('reject');
    await page.screenshot({ path: `${SHOTS}1440-pipeline-rejected.png`, fullPage: true });
  });

  test('cards: a header, a meta row of chips and a footer; 400px has one column and no sideways scroll', async ({ page }) => {
    for (const [w, h] of [[1440, 900], [400, 860]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto('/#pipeline');
      const c = card(page, 'applied', novalabs);
      await expect(c).toBeVisible();
      await expect(c.locator('.head')).toHaveAttribute('title', NOVA);
      await expect(c.getByTestId('card-ats')).toHaveText(/^ATS \d+%$/);
      await expect(c.getByTestId('card-age')).toHaveText(/just now|ago|\d/);
      await expect(c.getByTestId('card-age')).toHaveAttribute('title', /^Last change: /);
      await expect(c.getByRole('button', { name: `Move ${NOVA} to…` })).toBeVisible();
      await expect(c.getByRole('button', { name: `Open ${NOVA} in Resumes` })).toBeVisible();
      const geo = await c.evaluate((el) => {
        const box = (s) => el.querySelector(s).getBoundingClientRect();
        const [head, meta, acts] = ['.head', '.meta', '.acts'].map(box);
        const chips = [...el.querySelectorAll('.meta > .chip')].map((x) => x.getBoundingClientRect());
        const [move, open] = [box('[data-testid="move-to"] button'), box('[data-testid="card-open"]')];
        const r = el.getBoundingClientRect();
        return {
          order: head.bottom <= meta.top + 0.5 && meta.bottom <= acts.top + 0.5,
          chipRows: new Set(chips.map((x) => Math.round(x.top + x.height / 2))).size,
          oneRow: Math.abs(move.top + move.height / 2 - (open.top + open.height / 2)) < 2,
          openRight: open.right <= r.right && r.right - open.right < 24,
          sizes: [move.height, open.height, open.width],
        };
      });
      expect(geo.order).toBe(true);
      expect(geo.chipRows).toBe(1);
      expect(geo.oneRow).toBe(true);
      expect(geo.openRight).toBe(true);
      for (const s of geo.sizes) expect(s).toBeGreaterThanOrEqual(24);
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(sideways).toBeLessThanOrEqual(0);
      if (w === 400) {
        const xs = await page.locator('hud-stage-pipeline').evaluate((host) => [...host.shadowRoot.querySelectorAll('.board > .col')].map((x) => Math.round(x.getBoundingClientRect().left)));
        expect(new Set(xs).size).toBe(1);
      }
      await page.screenshot({ path: `${SHOTS}${w}-pipeline-cards.png`, fullPage: true });
    }
  });

  test('Pipeline a11y: names, 24px targets, one primary per panel, the Move to… menu, at 1440 and 1024', async ({ page, request }) => {
    for (const [w, h] of [[1440, 900], [1024, 768]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.goto('/#pipeline');
      await expect(card(page, 'applied', novalabs)).toBeVisible();
      const probe = await a11yProbe(page, 'view-pipeline');
      expect(probe.nameless).toEqual([]);
      expect(probe.small).toEqual([]);
      for (const p of await page.getByTestId('view-pipeline').locator('.panel').all()) expect(await visiblePrimaries(p)).toBeLessThanOrEqual(1);
      // Rejected is a column like the others, with its count in the header.
      await expect(column(page, 'rejected').getByRole('heading', { name: /^Rejected/ })).toBeVisible();
      await expect(column(page, 'rejected').locator('h2').getByTestId('col-count')).toHaveText(/^\s*\d+\s*$/);
      await page.screenshot({ path: `${SHOTS}${w}-pipeline-a11y.png`, fullPage: true });
    }
    // The Move to… menu by keyboard: Enter opens it, the arrows pick, Enter moves.
    const moveTo = card(page, 'applied', novalabs).getByRole('button', { name: `Move ${NOVA} to…` });
    await moveTo.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Interview' })).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'Generated' })).toBeFocused();
    // polish G4 (p3-11): the card's own column is listed, disabled (focusable, as the APG menu
    // pattern keeps disabled items); Enter on it does nothing.
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: /Applied/ })).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitem', { name: 'Interview' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(card(page, 'interview', novalabs)).toBeVisible();
    await expect.poll(async () => (await (await request.get(`/api/applications/${novalabs}`)).json()).status).toBe('interview');
  });
});
