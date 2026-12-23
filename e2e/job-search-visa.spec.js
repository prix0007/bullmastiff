// fix-job-search-visa: "Fix job search now make it better". A user in India who needs visa
// sponsorship searches "Senior Frontend Developer": jobs in India and remote jobs open to them are
// shown whatever they say about sponsorship, a job abroad that doesn't mention it is shown with a
// note, and one that says it won't sponsor is hidden. Arbeitnow's page is larger than 4 MB and is
// read. When every listing is hidden, the panel names each filter with a one-click way on.
//
// Own servers (HUD_VISA_PORT, else 8712; fixtures on +1): a fixture server with one generated
// Arbeitnow feed of fictional listings, padded past 4 MB, and a `resume serve` on the fictional
// Jordan Sample profile.
import { test, expect, request as pwRequest } from '@playwright/test';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authed, sessionState, stopServer } from './servers.helpers.js';
import { ensureReady } from './tutorials.helpers.js';

const ROOT = new URL('..', import.meta.url).pathname;
const PORT = Number(process.env.HUD_VISA_PORT || 8712);
const FIXTURE_PORT = PORT + 1;
const TMP = mkdtempSync(join(tmpdir(), 'bm-visa-e2e-'));
const children = [];
let base = null;

const DAY = 86_400;
/** [title, company, location, remote, description, days ago] */
const MIX = [
  ['Senior Frontend Engineer', 'Lotus Demo', 'Bengaluru, India', false, 'Lotus Demo builds React and TypeScript interfaces.', 1],
  ['Sr. Front-End Dev', 'Globe Demo', 'Remote (Worldwide)', true, 'Globe Demo builds React interfaces. We are unable to sponsor visas.', 1],
  ['Senior Frontend Developer', 'Liberty Demo', 'Remote (US only)', true, 'Liberty Demo builds React interfaces.', 1],
  ['Senior Frontend Developer', 'Spree Demo', 'Berlin, Germany', false, 'Spree Demo builds React interfaces. No visa sponsorship.', 1],
  ['Senior Backend Developer', 'Harbor Demo', 'Berlin, Germany', false, 'Harbor Demo builds Rust services. We do not sponsor visas.', 1],
  ['Senior Backend Developer', 'Fjord Demo', 'Remote (US only)', true, 'Fjord Demo builds Rust services. No visa sponsorship.', 60],
];

const PREFS = {
  remote_ok: true,
  remote_only: false,
  locations: [],
  work_regions: ['IN'],
  hide_ineligible: false,
  visa_sponsorship: true,
  posted_within: '30d',
  rerank: { enabled: false, top_n: 20, daily_cap: 20 },
};

function fixtures(dir) {
  const now = Math.floor(Date.now() / 1000);
  const data = MIX.map(([title, company_name, location, remote, d, ago], i) => ({
    slug: `visa-${i}`,
    title,
    company_name,
    location,
    remote,
    url: `https://example.test/visa/${i}`,
    description: `<p>${d} Fictional listing for the visa test.</p>`,
    tags: ['Engineering'],
    job_types: ['full time'],
    created_at: now - ago * DAY,
  }));
  // Arbeitnow's real page is about 4.4 MB (300 listings): past the old 4 MB cap.
  writeFileSync(join(dir, 'arbeitnow.json'), JSON.stringify({ data, links: { next: null }, pad: 'x'.repeat(4_600_000) }));
}

async function waitUp(url) {
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(url, authed())).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${url} did not start`);
}

async function server() {
  if (base) return base;
  const dir = mkdtempSync(join(TMP, 'feed-'));
  fixtures(dir);
  children.push(spawn('python3', [join(ROOT, 'e2e/fixture-server.py'), String(FIXTURE_PORT), dir], { stdio: 'ignore' }));
  await waitUp(`http://127.0.0.1:${FIXTURE_PORT}/arbeitnow.json`);
  const ws = mkdtempSync(join(TMP, 'ws-'));
  for (const f of ['profile.toml', 'lexicon.txt']) copyFileSync(join(ROOT, 'tests/fixtures', f), join(ws, f));
  children.push(
    spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(PORT), '--workspace', ws], {
      env: {
        ...process.env,
        RESUME_SCHEDULER: 'off',
        RESUME_ALLOW_PRIVATE_FETCH: '1',
        RESUME_NO_BROWSER_FETCH: '1',
        RESUME_FAKE_MAIL: '1',
        RESUME_FAKE_ASSISTANT: '1',
        RESUME_RERANK_DEFAULT: 'off',
        RESUME_CLAUDE_BIN: join(ROOT, 'e2e/fake-claude.sh'),
        RESUME_JOBSEARCH_BASE: `http://127.0.0.1:${FIXTURE_PORT}`,
      },
      stdio: 'ignore',
    }),
  );
  base = `http://127.0.0.1:${PORT}`;
  await waitUp(`${base}/api/health`);
  const api = await pwRequest.newContext({ baseURL: base, storageState: sessionState() });
  await ensureReady(api);
  const r = await api.put('/api/preferences', { data: PREFS });
  expect(r.ok(), await r.text()).toBeTruthy();
  await api.dispose();
  return base;
}

test.afterAll(async () => {
  await Promise.all(children.map((c) => stopServer(c)));
  rmSync(TMP, { recursive: true, force: true });
});

const rows = (page) => page.getByTestId('jobs-results').locator('.job-row');

async function searchJobs(page, q) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${base}/?v=${Date.now()}#jobs`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await page.getByTestId('jobs-query').fill(q);
  await page.getByTestId('jobs-search').click();
}

test.describe.serial('fix-job-search-visa', () => {
  test.beforeAll(async () => {
    await server();
  });

  test('Arbeitnow past 4 MB is read; visa hides only a job abroad that says it will not sponsor', async ({ page }) => {
    const api = await pwRequest.newContext({ baseURL: base, storageState: sessionState() });
    const r = await (await api.post('/api/jobs/search', { data: { q: 'Senior Frontend Developer', location: null, remote_only: false, rerank: 'skip' } })).json();
    await api.dispose();
    expect(r.searched).toContain('arbeitnow');
    expect(r.errors.map((e) => e.source)).not.toContain('arbeitnow');
    expect(r.results.map((l) => l.company).sort()).toEqual(['Globe Demo', 'Liberty Demo', 'Lotus Demo']);
    expect(r.filtered_counts).toEqual({ visa: 1 });

    await searchJobs(page, 'Senior Frontend Developer');
    await expect(rows(page)).toHaveCount(3, { timeout: 30_000 });
    // In India, and remote worldwide: no visa note, whatever they say.
    for (const c of ['Lotus Demo', 'Globe Demo']) await expect(rows(page).filter({ hasText: c })).not.toContainText(/visa sponsorship not mentioned|says no visa sponsorship/);
    // Remote but US only, not mentioned: shown with the note.
    await expect(rows(page).filter({ hasText: 'Liberty Demo' }).getByTestId('job-notes')).toContainText('visa sponsorship not mentioned');
    // Berlin, "No visa sponsorship": hidden with its reason.
    await page.getByTestId('jobs-show-hidden').click();
    await expect(page.getByTestId('jobs-hidden').locator('.job-row', { hasText: 'Spree Demo' }).getByTestId('job-hidden-reason')).toContainText('says no visa sponsorship');
  });

  test('every listing hidden: the panel names each filter, shows them, and turns one off for this search', async ({ page }) => {
    const seen = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (u.pathname.startsWith('/api/jobs/')) seen.push(`${r.method()} ${u.pathname}`);
    });
    await searchJobs(page, 'Senior Backend Developer');
    const panel = page.getByTestId('jobs-all-hidden');
    await expect(panel).toBeVisible({ timeout: 30_000 });
    await expect(panel).toContainText('All 2 listings were hidden by your filters.');
    const visa = panel.getByTestId('jobs-all-hidden-visa');
    await expect(visa).toContainText('Visa sponsorship · 2 hidden');
    await expect(visa).toContainText('1 shown if turned off');
    await expect(panel.getByTestId('jobs-all-hidden-posted')).toContainText('Posted · 1 hidden');
    // Show them anyway: the hidden list opens with each reason.
    await panel.getByTestId('jobs-all-hidden-show').click();
    const hidden = page.getByTestId('jobs-hidden');
    await expect(hidden).toBeVisible();
    await expect(hidden.locator('.job-row', { hasText: 'Harbor Demo' }).getByTestId('job-hidden-reason')).toContainText('says no visa sponsorship');
    // Turn off visa for this search: a refilter, no portal asked, one listing shows.
    await visa.getByRole('button', { name: 'Turn off Visa sponsorship for this search' }).click();
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).first()).toContainText('Harbor Demo');
    expect(seen.filter((s) => s === 'POST /api/jobs/search')).toHaveLength(1);
    expect(seen).toContain('POST /api/jobs/refilter');
    await expect(page.getByTestId('jobs-chip-visa')).toHaveCount(0);
    // The saved preference is unchanged.
    const api = await pwRequest.newContext({ baseURL: base, storageState: sessionState() });
    expect((await (await api.get('/api/preferences')).json()).preferences.visa_sponsorship).toBe(true);
    await api.dispose();
  });

  test('Preferences says what the visa switch does', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/?v=${Date.now()}#jobs`);
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    await page.getByTestId('jobs-prefs-open').click();
    const drawer = page.getByRole('dialog', { name: 'Preferences' });
    await expect(drawer).toBeVisible();
    const sw = page.getByTestId('prefs-visa');
    await expect(sw).toContainText('I need visa sponsorship');
    await expect(sw).toContainText('Only for jobs that need you to move.');
  });
});
