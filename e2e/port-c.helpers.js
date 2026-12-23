// Helpers for the Outreach, Inbox and Letters E2E specs (p4 T2c). Not a spec file.
import { expect } from '@playwright/test';

/** The first-run gate: an account must exist before any change. Uses the same test account as hud.spec.js. */
export async function ensureAccount(request) {
  const a = await (await request.get('/api/account')).json();
  if (!a.account) {
    const res = await request.put('/api/account', { data: { name: 'Test User', email: 'test.user@example.com', setup_done: true } });
    expect(res.ok()).toBeTruthy();
  } else if (a.account.setup_done === false) {
    // desktop-first-run: set up, so the first-run setup never shows over the spec.
    expect((await request.put('/api/account', { data: { setup_done: true } })).ok()).toBeTruthy();
  }
  await request.post('/api/account/tour', { data: { done: true } });
}

export const GLOBEX_JD = `Platform Engineer at Globex. Build our React and TypeScript web platform, own Core Web Vitals,
server-side rendering with Next.js, a Storybook design system, and Playwright end-to-end tests. Node.js and Docker on AWS.`;

/** Build (once) the application the Outreach, Inbox and Letters specs use, through the API. Returns its id. */
export async function ensureApplication(request, job = 'Globex Platform Engineer', jd = GLOBEX_JD) {
  const slug = job.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const apps = await (await request.get('/api/applications')).json();
  const found = apps.find((a) => a.id === slug);
  if (found) return found.id;
  const res = await request.post('/api/runs', { data: { jd, job } });
  expect(res.ok()).toBeTruthy();
  const { run_id } = await res.json();
  await expect
    .poll(async () => (await (await request.get(`/api/runs/${run_id}`)).json()).status, { timeout: 110_000, intervals: [500] })
    .toBe('done');
  const run = await (await request.get(`/api/runs/${run_id}`)).json();
  return run.app_id;
}

/**
 * Show only this mission in Resumes (polish merge, E2E isolation): a layout test at 390 that needs the
 * preview near the top of the column must not depend on how many missions earlier specs left behind.
 * Only the page's requests are narrowed; the workspace is unchanged. The list and the stats agree:
 * /api/stats is that one mission's stats (as `Tracker::stats` counts them), so Intel's funnel and
 * top gaps, which sit above the preview at 390, are the same height whatever earlier specs left in
 * the tracker (integrate-v3: bars from 3 missions up and up to 15 gap rows pushed the resume's actions out).
 */
export async function onlyMission(page, appId) {
  await page.route('**/api/applications', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    const apps = await res.json();
    await route.fulfill({ response: res, json: apps.filter((a) => a.id === appId) });
  });
  await page.route('**/api/stats', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    const all = await (await page.request.get('/api/applications')).json();
    const apps = all.filter((a) => a.id === appId);
    const by_status = {};
    const gaps = new Map();
    for (const a of apps) {
      by_status[a.status] = (by_status[a.status] ?? 0) + 1;
      for (const g of a.report?.gaps ?? []) gaps.set(g.term, (gaps.get(g.term) ?? 0) + 1);
    }
    const top_gaps = [...gaps].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).slice(0, 15);
    const avg_match = apps.length ? apps.reduce((n, a) => n + (a.report?.match_pct ?? 0), 0) / apps.length : 0;
    const downloads = apps.reduce((n, a) => n + (a.downloads ?? 0), 0);
    await route.fulfill({ response: res, json: { total: apps.length, by_status, avg_match, downloads, top_gaps } });
  });
}

/** Connect the fake Gmail (RESUME_FAKE_MAIL=1) through the API, for journeys that are not about connecting. */
export async function connectFakeGmail(request) {
  const res = await request.put('/api/mail/account', { data: { email: 'jordan.sample@example.com', from_name: 'Jordan Sample', app_password: 'abcd efgh ijkl mnop' } });
  expect(res.ok()).toBeTruthy();
}

export async function disconnectGmail(request) {
  await request.delete('/api/mail/account');
}

/** Accessibility probe over one stage: nameless buttons/links and targets under 24px (audit method). */
export async function a11yProbe(page, hostTestId) {
  return page.evaluate((id) => {
    const host = (function find(root) {
      const hit = root.querySelector(`[data-testid="${id}"]`);
      if (hit) return hit;
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) { const f = find(el.shadowRoot); if (f) return f; }
      return null;
    })(document);
    const all = [];
    (function walk(root) {
      for (const el of root.querySelectorAll('button, a[href], input, select, textarea')) all.push(el);
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
    })(host.shadowRoot || host);
    // A host with a shadow root may also slot content (hud-drawer's body and footer, polish G3/merge):
    // walk its light DOM too.
    if (host.shadowRoot) {
      for (const el of host.querySelectorAll('button, a[href], input, select, textarea')) all.push(el);
      for (const el of host.querySelectorAll('*')) if (el.shadowRoot) (function walk(root) {
        for (const c of root.querySelectorAll('button, a[href], input, select, textarea')) all.push(c);
        for (const c of root.querySelectorAll('*')) if (c.shadowRoot) walk(c.shadowRoot);
      })(el.shadowRoot);
    }
    // Anything aria-hidden (sl-select's form value input, polish G5; Shoelace internals, G3) is not a control.
    const visible = all.filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !el.closest('[aria-hidden="true"]'); });
    const slHost = (el) => { const h = el.getRootNode().host; return h && h.localName.startsWith('sl-') ? h : null; };
    const nameOf = (el) => (el.getAttribute('aria-label') || el.textContent || el.title || (el.labels && el.labels[0] && el.labels[0].textContent) || (slHost(el) ? slHost(el).getAttribute('aria-label') || slHost(el).textContent : '') || '').trim();
    const nameless = visible.filter((el) => ['BUTTON', 'A'].includes(el.tagName) && !nameOf(el)).map((el) => el.outerHTML.slice(0, 80));
    const small = visible
      .filter((el) => el.type !== 'checkbox' && el.type !== 'radio')
      // The click target: an sl-select's combobox (G5), else the Shoelace host (G3).
      .filter((el) => { const r = (el.closest('[part~="combobox"]') || slHost(el) || el).getBoundingClientRect(); return r.height < 24 || r.width < 24; })
      .map((el) => `${el.tagName} ${el.getAttribute('data-testid') || nameOf(el)} ${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}`);
    return { nameless, small };
  }, hostTestId);
}

/** Visible elements with the primary style inside a panel located by its heading. */
export async function visiblePrimaries(panel) {
  return panel.locator('.btn.primary:visible').count();
}
