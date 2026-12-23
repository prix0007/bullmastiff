// p4 T2a: the shell and Settings on / beyond the old-UI contract in hud.spec.js: the round-3
// audit assertions (R2, R3, R4, R9), the Settings and bell halves of the cross-stage journeys,
// and the UX-review probes.
import { test, expect } from '@playwright/test';
import { stageLink, watchPolicy } from './ui.js';
import { disconnectGmail } from './port-c.helpers.js';

const DEFAULT_PREFS = { remote_ok: true, remote_only: false, locations: [], seniority_min: null, seniority_max: null, exclude_title_words: [], exclude_companies: [], salary_floor: null };
const WATCH = 'lever:orbitworks\nlever:offline-co';
// p4 T4b: Pipeline (the kanban) after Resumes.
const STAGES = ['Jobs', 'Resumes', 'Pipeline', 'Outreach', 'Inbox', 'Letters', 'Settings'];
const TABS = ['account', 'profile', 'connections', 'sources', 'preferences', 'saved', 'learning', 'privacy'];
const ZERO_STATS = { total: 0, by_status: {}, avg_match: 0, downloads: 0, top_gaps: [] };

const run = (id, status, over = {}) => ({ id, job: `Job ${id}`, status, log: ['Fetching the listing', 'Building the PDF'], app_id: null, error: null, started_ms: Date.now() - 5000, running_ms: Date.now() - 4000, finished_ms: status === 'done' || status === 'failed' ? Date.now() : null, position: status === 'queued' ? 1 : null, ...over });

test.describe.serial('Shell and Settings', () => {
  test.beforeAll(async ({ request }) => {
    // Standalone runs start on a fresh workspace: save an account and finish the tour first.
    const a = await (await request.get('/api/account')).json();
    if (!a.account) expect((await request.put('/api/account', { data: { name: 'Test User', email: 'test.user@example.com', setup_done: true } })).ok()).toBeTruthy();
    expect((await request.post('/api/account/tour', { data: { done: true } })).ok()).toBeTruthy();
  });

  test('boot: title, logo in the topbar, an inline favicon; zero stats are muted and Avg ATS is "—" (R9)', async ({ page }) => {
    await page.route('**/api/stats', (r) => r.fulfill({ json: ZERO_STATS }));
    await page.goto('/');
    await expect(page).toHaveTitle(/Bullmastiff/);
    await expect(page.locator('.topbar').getByTestId('logo')).toBeVisible();
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', /^data:image\/svg\+xml/);
    const stats = page.getByRole('region', { name: 'Mission statistics' });
    await expect(stats).toBeVisible();
    await expect(page.getByTestId('stat-total')).toHaveText('0');
    await expect(page.getByTestId('stat-avg')).toHaveText('—');
    const muted = await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--muted)';
      document.body.append(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      return c;
    });
    for (const id of ['total', 'applied', 'interview', 'offer', 'avg', 'downloads']) {
      const v = page.getByTestId(`stat-${id}`);
      await expect(v).toHaveAttribute('data-zero', 'true');
      await expect(v).toHaveCSS('color', muted);
    }
    await page.unroute('**/api/stats');
    await page.route('**/api/stats', (r) => r.fulfill({ json: { ...ZERO_STATS, total: 1, by_status: { interview: 1 }, avg_match: 80 } }));
    await page.reload();
    await expect(page.getByTestId('stat-interview')).toHaveText('1');
    await expect(page.getByTestId('stat-interview')).not.toHaveAttribute('data-zero', 'true');
    await expect(page.getByTestId('stat-interview')).not.toHaveCSS('color', muted);
    await expect(page.getByTestId('stat-avg')).toHaveText('80.0%');
    await page.unroute('**/api/stats');
  });

  for (const [w, h] of [[1440, 900], [1024, 768]]) {
    test(`R2: the topbar and the content column keep their x on every stage and every Settings tab at ${w}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto('/');
      const boxes = [];
      const measure = async (name) => {
        const top = await page.locator('.topbar').boundingBox();
        const main = await page.getByRole('main').boundingBox();
        boxes.push({ name, tx: top.x, tw: top.width, mx: main.x, mw: main.width });
      };
      for (const name of STAGES) {
        await stageLink(page, name).click();
        await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
        await measure(name);
      }
      for (const tab of TABS) {
        await page.getByTestId(`stab-${tab}`).click();
        await expect(page.getByTestId(`stab-${tab}`)).toHaveAttribute('aria-selected', 'true');
        await measure(`settings-${tab}`);
      }
      for (const b of boxes) expect({ ...b, name: undefined }, b.name).toEqual({ ...boxes[0], name: undefined });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }

  test('R3: nothing fixed covers the content when idle; the topbar status button opens Activity', async ({ page }) => {
    await page.goto('/#settings-profile');
    await expect(page.getByTestId('view-profile')).toBeVisible();
    const covering = await page.evaluate(() => {
      const main = document.querySelector('main').getBoundingClientRect();
      const out = [];
      const walk = (root) => {
        for (const el of root.querySelectorAll('*')) {
          const cs = getComputedStyle(el);
          if (cs.position === 'fixed' && cs.visibility !== 'hidden' && cs.display !== 'none') {
            const r = el.getBoundingClientRect();
            const hit = r.width > 0 && r.height > 0 && r.left < main.right && r.right > main.left && r.top < main.bottom && r.bottom > main.top;
            if (hit) out.push(`${el.tagName.toLowerCase()}.${el.className}`);
          }
          if (el.shadowRoot) walk(el.shadowRoot);
        }
      };
      walk(document);
      return out;
    });
    expect(covering).toEqual([]);
    const toggle = page.getByTestId('activity-toggle');
    await expect(toggle).toHaveAccessibleName(/^Activity/);
    await expect(toggle).toContainText('idle');
    await toggle.click();
    await expect(page.getByTestId('activity')).toHaveAttribute('data-open', 'true');
    await expect(page.getByRole('region', { name: 'Build activity' })).toBeVisible();
    await toggle.click();
    await expect(page.getByTestId('activity')).toHaveAttribute('data-open', 'false');
  });

  test('a failed runs poll shows "offline", then the status recovers on its own without opening Activity (review)', async ({ page }) => {
    let fail = true;
    await page.route('**/api/runs', (route) => (fail && route.request().method() === 'GET' ? route.abort('connectionrefused') : route.continue()));
    await page.goto('/#settings-account');
    const toggle = page.getByTestId('activity-toggle');
    await expect(toggle).toContainText('offline');
    fail = false;
    await expect(toggle).toContainText('idle', { timeout: 10_000 });
    await expect(page.getByTestId('activity')).toHaveAttribute('data-open', 'false');
  });

  test('R4: a failed build is counted as failed (not finished) and the selected run state is a labelled value', async ({ page }) => {
    let calls = 0;
    await page.route('**/api/runs', (r) => {
      if (r.request().method() !== 'GET') return r.fallback();
      calls += 1;
      return r.fulfill({ json: calls === 1 ? [run('r-fail', 'running'), run('r-ok', 'running')] : [run('r-fail', 'failed', { error: 'the link has no job description' }), run('r-ok', 'done')] });
    });
    await page.goto('/#settings-account');
    const toggle = page.getByTestId('activity-toggle');
    await toggle.click();
    const dock = page.getByTestId('activity');
    await expect(dock).toHaveAttribute('data-open', 'true');
    await expect(page.getByTestId('queue-state')).toHaveText('0 active · 1 done · 1 failed');
    await expect(page.getByTestId('queue-state')).not.toContainText('finished');
    await expect(page.getByTestId('queue').locator('.qitem[data-status="failed"]')).toContainText('the link has no job description');
    await expect(toggle).toContainText('idle');
    await page.getByTestId('queue').locator('.qitem[data-status="failed"]').click();
    await expect(page.getByTestId('run-state')).toHaveText('failed');
    await expect(page.getByTestId('run-state-label')).toHaveText('Selected');
    await expect(page.getByTestId('telemetry-log')).toContainText('Building the PDF');
    await page.unroute('**/api/runs');
  });

  test('Activity opens on a build from any stage (hud-activity-open), follows it, and Esc closes it with focus back on the status', async ({ page }) => {
    let calls = 0;
    await page.route('**/api/runs', (r) => {
      calls += 1;
      return r.fulfill({ json: [run('r-live', calls < 4 ? 'running' : 'done', { job: 'Acme Frontend' })] });
    });
    await page.goto('/#jobs');
    const dock = page.getByTestId('activity');
    await expect(dock).toHaveAttribute('data-open', 'false');
    // The contract a stage uses (e.g. the Resumes in-flight card): open Activity on that run.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('hud-activity-open', { detail: { runId: 'r-live' } })));
    await expect(dock).toHaveAttribute('data-open', 'true');
    await expect(page.getByTestId('queue').locator('.qitem')).toHaveCount(1);
    await expect(page.getByTestId('queue').locator('.qitem.following')).toContainText('Acme Frontend');
    await expect(page.getByTestId('queue').locator('.qitem[data-status="done"]')).toHaveCount(1);
    await page.getByTestId('queue').locator('.qitem').focus();
    await page.keyboard.press('Escape');
    await expect(dock).toHaveAttribute('data-open', 'false');
    await expect(page.getByTestId('activity-toggle')).toBeFocused();
    await page.unroute('**/api/runs');
  });

  test('learning has its own tab: events towards 30 and Your weights; the switch by keyboard, a failed save retries', async ({ page, request }) => {
    expect((await request.put('/api/preferences', { data: DEFAULT_PREFS })).ok()).toBeTruthy();
    const st = await (await request.get('/api/learning/status')).json();
    await page.goto('/#settings-learning');
    await expect(page.getByTestId('stab-learning')).toHaveAttribute('aria-selected', 'true');
    const panel = page.getByTestId('learning-panel');
    await expect(panel.getByRole('heading', { name: 'Learning from your feedback' })).toBeVisible();
    await expect(page.getByTestId('learning-count')).toHaveText(st.labelled < 30 ? `${st.labelled} of 30 events` : `${st.labelled} events (30 needed)`);
    // An sl-switch (polish G6): the role=switch input is inside it.
    const sw = page.getByTestId('learning-use').getByRole('switch');
    await expect(sw).toBeChecked();
    await sw.focus();
    await page.keyboard.press('Space');
    await expect(sw).not.toBeChecked();
    await expect(page.getByTestId('learning-live')).toContainText('Your weights will rank your next searches');
    await page.reload();
    await expect(page.getByTestId('learning-use').getByRole('switch')).not.toBeChecked();
    await page.route('**/api/learning/settings', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'the database is busy' }) }));
    await page.getByTestId('learning-use').locator('[part~="label"]').click();
    const err = page.getByTestId('learning-error');
    await expect(err).toHaveAttribute('role', 'alert');
    await expect(err).toContainText('the database is busy');
    await expect(page.getByTestId('learning-use').getByRole('switch')).not.toBeChecked();
    await expect(page.getByTestId('learning-error-retry')).toBeFocused();
    await page.unroute('**/api/learning/settings');
    await page.getByTestId('learning-error-retry').click();
    await expect(page.getByTestId('learning-use').getByRole('switch')).toBeChecked();
    await expect(err).toBeHidden();
  });

  test('job portals: a feed portal shows its last fetch after a search', async ({ page, request }) => {
    expect((await request.put('/api/portals/python-jobs', { data: { enabled: true } })).ok()).toBeTruthy();
    expect((await request.post('/api/jobs/search', { data: { q: 'django' } })).ok()).toBeTruthy();
    await page.goto('/#settings-sources');
    await page.getByTestId('portals-search').fill('python');
    await expect(page.locator('[data-testid="portal-row"][data-portal-id="python-jobs"]').getByTestId('portal-status')).toContainText('2 listings');
    expect((await request.put('/api/portals/python-jobs', { data: { enabled: false } })).ok()).toBeTruthy();
  });

  test('job sources: unsaved watchlist text survives a visit to another tab (review: no silent draft loss)', async ({ page, request }) => {
    expect((await request.put('/api/jobs/watchlist', { data: { text: WATCH } })).ok()).toBeTruthy();
    await page.goto('/#settings-sources');
    const ta = page.getByTestId('jobs-watchlist');
    await expect(ta).toHaveValue(WATCH);
    const draft = `${WATCH}\nlever:draftco`;
    await ta.fill(draft);
    await page.getByTestId('stab-preferences').click();
    await expect(page.getByTestId('stab-panel-preferences')).toBeVisible();
    await page.getByTestId('stab-sources').click();
    await expect(page.locator('#jobs-watchlist-note')).toContainText('watched');
    await expect(ta).toHaveValue(draft);
    // The server copy is unchanged until Save.
    expect((await (await request.get('/api/jobs/watchlist')).json()).text).toBe(WATCH);
  });

  test('connections: Gmail connects with an app password that is never shown again; disconnect asks first', async ({ page, request }) => {
    // Start disconnected: since T3 the hud.spec.js outreach journeys (#22) run first and connect it.
    await disconnectGmail(request);
    await page.goto('/#settings-connections');
    await expect(page.getByTestId('gmail-email')).toHaveValue(/@/);
    await page.getByTestId('gmail-email').fill('jordan.sample@example.com');
    await page.getByTestId('gmail-name').fill('Jordan Sample');
    await page.getByTestId('gmail-password').fill('abcd efgh ijkl mnop');
    await page.getByTestId('gmail-connect').click();
    await expect(page.getByTestId('gmail-status')).toContainText('Connected as jordan.sample@example.com');
    await expect(page.getByTestId('gmail-password')).toBeHidden();
    const off = page.getByTestId('gmail-disconnect');
    await off.click();
    await expect(off).toHaveAccessibleName('Confirm: disconnect Gmail');
    await off.press('Escape');
    await expect(off).toHaveAccessibleName('Disconnect Gmail');
    await off.click();
    await off.click();
    await expect(page.getByTestId('gmail-connect')).toBeVisible();
    await expect(page.getByTestId('gmail-status')).toHaveCount(0);
  });

  test('profile: pin a bullet, the delete asks "Delete?" with a matching name (R5), and Undo restores it', async ({ page }) => {
    await page.goto('/#settings-profile');
    const item = page.locator('.pitem[data-id="exp/1/b/1"]');
    const text = (await item.locator('.ptext').innerText()).trim();
    const pin = item.getByTestId('pitem-pin');
    const was = await pin.getAttribute('aria-pressed');
    await pin.click();
    await expect(item.getByTestId('pitem-pin')).toHaveAttribute('aria-pressed', was === 'true' ? 'false' : 'true');
    await page.getByTestId('profile-undo').click();
    await expect(item.getByTestId('pitem-pin')).toHaveAttribute('aria-pressed', was);
    const del = item.getByRole('button', { name: /^Delete bullet/ });
    await del.click();
    await expect(item.locator('hud-confirm-delete .q')).toHaveText('Delete?');
    await item.getByRole('button', { name: /^Confirm: delete bullet/ }).click();
    await expect(page.locator('.pitem .ptext', { hasText: text })).toHaveCount(0);
    await page.getByTestId('profile-undo').click();
    await expect(page.locator('.pitem[data-id="exp/1/b/1"] .ptext')).toHaveText(text);
  });

  test('UX review: no CSP violation across the tour spotlight, Activity, bell and every Settings tab; every icon draws; targets are at least 24px', async ({ page, baseURL }) => {
    const policy = await watchPolicy(page, baseURL);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#jobs');
    await page.getByTestId('tour-start').click();
    await page.keyboard.press('ArrowRight');
    const spot = page.getByTestId('tour-spot');
    await expect(spot).toBeVisible();
    const s = await spot.boundingBox();
    const nav = await page.getByTestId('nav-jobs').boundingBox();
    expect(Math.abs(s.x - nav.x)).toBeLessThan(20);
    expect(Math.abs(s.width - nav.width)).toBeLessThan(20);
    await page.keyboard.press('Escape');
    await page.getByTestId('activity-toggle').click();
    await page.getByTestId('notif-bell').click();
    await page.keyboard.press('Escape');
    const blankIcons = async () => page.evaluate(() => {
      const out = [];
      const walk = (root) => {
        for (const el of root.querySelectorAll('*')) {
          if (el.tagName === 'SL-ICON' && el.getClientRects().length && !el.shadowRoot?.querySelector('svg')) out.push(el.getAttribute('name'));
          if (el.shadowRoot) walk(el.shadowRoot);
        }
      };
      walk(document);
      return [...new Set(out)];
    });
    const smallTargets = async () => page.evaluate(() => {
      const out = [];
      const walk = (root) => {
        for (const el of root.querySelectorAll('button, a[href], input[role="switch"]')) {
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height || el.closest('[hidden]')) continue;
          // A visually hidden switch input is operated through its label: measure the label.
          const box = el.matches('input[role="switch"]') ? el.closest('label').getBoundingClientRect() : r;
          if (box.height < 24 || box.width < 24) out.push(`${el.tagName} ${(el.getAttribute('aria-label') || el.textContent).trim().slice(0, 40)} ${Math.round(box.width)}x${Math.round(box.height)}`);
        }
        for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
      };
      walk(document);
      return out;
    });
    await page.keyboard.press('Escape');
    for (const tab of TABS) {
      await page.goto(`/#settings-${tab}`);
      await expect(page.getByTestId(`stab-${tab}`)).toHaveAttribute('aria-selected', 'true');
      await page.waitForLoadState('networkidle');
      await expect.poll(blankIcons, { message: `blank icons on ${tab}` }).toEqual([]);
      expect(await smallTargets(), tab).toEqual([]);
    }
    // The learning bar is drawn (its width is set without an inline style attribute).
    await page.goto('/#settings-learning');
    const fill = page.getByTestId('learning-progress').locator('span');
    await expect(fill).toHaveCSS('width', /px$/);
    // The profile priority field stays narrow, so the bullet text keeps its width.
    await page.goto('/#settings-profile');
    const prio = page.getByRole('spinbutton', { name: /^Priority of bullet 1 of/ }).first();
    expect((await prio.boundingBox()).width).toBeLessThanOrEqual(96);
    const r = await policy.report();
    expect(r.csp).toEqual([]);
    expect(r.external).toEqual([]);
  });
});
