// The auto-apply E2E harness (add-auto-apply, Track C: design D29). Not a spec file.
//
// - The fake ATS pages live in tests/fixtures/ats/ and are served under /ats/ by e2e/fixture-server.py,
//   which records every form POST in memory (GET /ats/_submissions, POST /ats/_reset).
// - Auto-apply drives its OWN Brave over CDP (design D2-D4), which Playwright cannot reach. A spec acts
//   "in that window" through the fixture pages' test-only hand (POST /ats/_hand): complete the CAPTCHA,
//   sign in, change a value, submit by hand, or follow a link to another host.
// - Every fill uses the FICTIONAL profile tests/fixtures/apply/profile.toml (Jordan Sample), served by a
//   dedicated HUD server with its own workspace (playwright.config.js, HUD_APPLY_E2E=1). Never
//   tests/fixtures/profile.toml: fixtureLeaks() below fails when its details reach a fixture.
//
// The switch: the HUD flow specs need Track A's /api/apply/* routes and Track B's card. Both have
// landed (add-auto-apply Track D), so they run by default; `HUD_APPLY_E2E=0` skips them (and the apply
// HUD server), for a machine without Brave.
import { expect } from '@playwright/test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';

export const APPLY_E2E = process.env.HUD_APPLY_E2E !== '0';
export const APPLY_PENDING = 'skipped with HUD_APPLY_E2E=0 (auto-apply drives its own Brave)';

export const FIXTURE_PORT = process.env.HUD_FIXTURE_PORT || '7981';
export const FIXTURE_ORIGIN = `http://127.0.0.1:${FIXTURE_PORT}`;
/** The same fixture server under another host name: "outside the ATS host" for the domain guard. */
export const OFFSITE_ORIGIN = `http://localhost:${FIXTURE_PORT}`;
/** The apply HUD server (playwright.config.js): HUD_APPLY_PORT, else HUD_PORT + 5 (+1 is the fixture
 * server, +2 to +4 are taken by the onboarding, wizard and G8 specs). */
export const APPLY_PORT = process.env.HUD_APPLY_PORT || String(Number(process.env.HUD_PORT || '7979') + 5);
export const APPLY_BASE = `http://127.0.0.1:${APPLY_PORT}`;

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const ATS_DIR = join(ROOT, 'tests/fixtures/ats');
export const APPLY_PROFILE = join(ROOT, 'tests/fixtures/apply/profile.toml');
const REAL_FIXTURE_PROFILE = join(ROOT, 'tests/fixtures/profile.toml');

/** The fixture paths of D29 (under /ats/), and the file that holds each listing's JSON-LD. */
export const FIX = {
  greenhouse: 'greenhouse/demo-robotics/jobs/4001',
  captcha: 'greenhouse/demo-robotics/jobs/4002',
  login: 'greenhouse/demo-robotics/jobs/4003',
  invalid: 'greenhouse/demo-robotics/jobs/4005',
  moved: 'greenhouse/demo-robotics/jobs/4006',
  lever: 'lever/demo-robotics/0001',
  leverUnknown: 'lever/demo-robotics/0002',
  ashby: 'ashby/demo-robotics/7d1e-0001',
  workable: 'workable/demo-robotics/j/ABC123/',
};
export const atsUrl = (path) => `${FIXTURE_ORIGIN}/ats/${path}`;
const fileOf = (path) => join(ATS_DIR, path.endsWith('/') ? `${path}index.html` : `${path}.html`);

/** The fictional person every fill must show (tests/fixtures/apply/profile.toml). */
export const JORDAN = {
  name: 'Jordan Sample',
  first: 'Jordan',
  last: 'Sample',
  email: 'jordan.sample@example.com',
  phone: '+1 555 010 0199',
  location: 'Springfield, Illinois',
  linkedin: 'https://www.linkedin.com/in/demo-jordan-sample/',
  github: 'https://github.com/demo-jordan-sample',
  portfolio: 'https://jordan.example.com',
  company: 'Example Analytics',
};

/** What "the user" types for fields that need them: fictional, and true to the fictional profile. */
export const USER_ANSWERS = {
  notice_period: '4 weeks',
  salary_expectation: 'USD 70,000 per year',
  phone: JORDAN.phone,
  custom_question: 'I build weekly dashboards in SQL and Python for regional teams.',
  cover_letter_text: 'I build weekly dashboards in SQL and Python for regional teams.',
  /** A number control (Workable QA_9004): years, as the fictional profile states them. */
  number: '6',
};

/** Application defaults for the runs: eligibility set, notice period left for the user, EEO unset. */
export const DEFAULTS = {
  v: 1,
  work_authorized: true,
  needs_sponsorship: false,
  notice_period: null,
  salary_expectation: null,
  eeo: { gender: null, race: null, hispanic_latino: null, veteran: null, disability: null },
};

/**
 * Selectors for UI that the contract (D18) does not pin yet. The user decided (2026-12-07) that a
 * confirmation the user sent in Brave asks "Mark as Applied?" instead of marking it: Track B names
 * these; update them here only.
 */
export const PENDING_UI = {
  markAppliedQuestion: /Mark as Applied\?/,
  markApplied: 'apply-mark-applied',
  markNotNow: 'apply-mark-not-now',
};

export const TERMINAL = ['submitted', 'failed', 'cancelled'];

// ------------------------------------------------------------------------- the fixture server

export async function atsLog(request) {
  const res = await request.get(`${FIXTURE_ORIGIN}/ats/_submissions`);
  expect(res.ok(), 'GET /ats/_submissions').toBeTruthy();
  return res.json();
}
export const atsSubmissions = async (request) => (await atsLog(request)).submissions;

export async function resetAts(request) {
  expect((await request.post(`${FIXTURE_ORIGIN}/ats/_reset`)).status()).toBe(204);
}

/**
 * Do something "by hand" in the auto-apply Brave window (see tests/fixtures/ats pages' hand script),
 * and wait until a page has taken the action (it polls every 400 ms), unless `wait: false`.
 */
export async function hand(request, action, { wait = true } = {}) {
  const res = await request.post(`${FIXTURE_ORIGIN}/ats/_hand`, { data: action });
  expect(res.status(), `hand ${JSON.stringify(action)}`).toBe(204);
  if (wait) await expect.poll(async () => (await atsLog(request)).hand_pending, { timeout: 10_000, message: `a fixture page took ${action.action}` }).toBe(0);
}

/** The listing's JSON-LD (title and plain-text description), read from the fixture file. */
export function listingOf(path) {
  const html = readFileSync(fileOf(path), 'utf8');
  const m = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  if (!m) throw new Error(`no JSON-LD in ${path}`);
  const doc = JSON.parse(m[1]);
  const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&');
  const text = unescape(doc.description).replace(/<[^>]+>/g, '\n').replace(/\n{2,}/g, '\n').trim();
  return { title: doc.title, company: doc.hiringOrganization.name, description: text };
}

// ----------------------------------------------------------------------------- the HUD setup

/** The apply HUD runs on the fictional profile; refuse to fill anything from any other profile. */
export async function expectFictionalProfile(request) {
  const doc = await (await request.get('/api/profile/sources')).json();
  expect(doc.basics.email, 'the apply HUD must run on tests/fixtures/apply/profile.toml').toBe(JORDAN.email);
  expect(doc.basics.name).toBe(JORDAN.name);
  return doc;
}

/** Account (fictional), tour done, the application defaults, and the fictional profile check. */
export async function ensureApplyReady(request, defaults = DEFAULTS) {
  const a = await (await request.get('/api/account')).json();
  if (!a.account) expect((await request.put('/api/account', { data: { name: JORDAN.name, email: JORDAN.email, setup_done: true } })).ok()).toBeTruthy();
  expect((await request.post('/api/account/tour', { data: { done: true } })).ok()).toBeTruthy();
  expect((await request.put('/api/tutorials/progress', { data: { v: 1, progress: {}, nudges: [] } })).ok()).toBeTruthy();
  await expectFictionalProfile(request);
  const res = await request.put('/api/apply/defaults', { data: defaults });
  expect(res.ok(), `PUT /api/apply/defaults ${res.status()}`).toBeTruthy();
}

/**
 * A mission for a fixture listing, built once per workspace. By link (the fetcher reads the JSON-LD),
 * or `pasted` (the JD text plus the listing URL as its source) for a listing behind a sign-in (4003).
 */
export async function buildMission(request, path, { pasted = false } = {}) {
  const url = atsUrl(path);
  const apps = await (await request.get('/api/applications')).json();
  const found = apps.find((a) => a.report?.source?.url === url);
  if (found) return found.id;
  const listing = listingOf(path);
  const data = pasted
    ? { jd: `${listing.title} at ${listing.company}\n${listing.description}`, job: `${listing.company} ${listing.title}`, source_url: url, source_title: listing.title, source_company: listing.company }
    : { url };
  const res = await request.post('/api/runs', { data });
  expect(res.ok(), `POST /api/runs ${res.status()}`).toBeTruthy();
  const { run_id } = await res.json();
  await expect
    .poll(async () => (await (await request.get(`/api/runs/${run_id}`)).json()).status, { timeout: 150_000, intervals: [500] })
    .toMatch(/^(done|failed)$/);
  const run = await (await request.get(`/api/runs/${run_id}`)).json();
  expect(run.status, `the build of ${path}`).toBe('done');
  return run.app_id;
}

export async function mission(request, appId) {
  const res = await request.get(`/api/applications/${appId}`);
  expect(res.ok()).toBeTruthy();
  return res.json();
}

// ------------------------------------------------------------------------- the apply API (D26)

const json = async (res, what) => {
  expect(res.ok(), `${what}: ${res.status()} ${await res.text()}`).toBeTruthy();
  return res.json();
};

export const applyApi = {
  missions: async (request) => json(await request.get('/api/apply/missions'), 'GET missions'),
  current: async (request) => (await json(await request.get('/api/apply/current'), 'GET current')).session,
  session: async (request, sid) => json(await request.get(`/api/apply/sessions/${sid}`), 'GET session'),
  start: (request, appId) => request.post(`/api/apply/${appId}/start`, { data: {} }),
  overrides: (request, sid, review_rev, overrides) => request.post(`/api/apply/sessions/${sid}/fill-overrides`, { data: { review_rev, overrides } }),
  rescan: (request, sid) => request.post(`/api/apply/sessions/${sid}/rescan`, { data: {} }),
  submit: (request, sid, review_rev) => request.post(`/api/apply/sessions/${sid}/submit`, { data: { review_rev, confirm: true } }),
  cancel: (request, sid) => request.post(`/api/apply/sessions/${sid}/cancel`, { data: {} }),
  attempts: async (request, appId) => (await json(await request.get(`/api/apply/attempts?app_id=${appId}`), 'GET attempts')).attempts,
};

/**
 * The latest session's snapshot. D26 leaves open whether GET /api/apply/current still returns a
 * finished session, so the id seen there is kept and read back through GET /sessions/{sid} (#5,
 * readable for 10 minutes after the end).
 */
let lastSid = null;
export async function snapshotOf(request) {
  const cur = await applyApi.current(request);
  if (cur) {
    lastSid = cur.session_id;
    return cur;
  }
  if (!lastSid) return null;
  const res = await request.get(`/api/apply/sessions/${lastSid}`);
  return res.ok() ? res.json() : null;
}
/** Remember a session id from a start (202) or any snapshot. */
export const trackSession = (snap) => {
  if (snap?.session_id) lastSid = snap.session_id;
  return snap;
};

/** Poll the latest session until it is in one of `states`; returns the snapshot. */
export async function waitForState(request, states, { timeout = 90_000 } = {}) {
  const want = [].concat(states);
  let snap = null;
  await expect
    .poll(async () => {
      snap = await snapshotOf(request);
      return snap?.state ?? null;
    }, { timeout, intervals: [250, 500, 1000], message: `auto-apply state in ${want.join('|')}` })
    .toMatch(new RegExp(`^(${want.join('|')})$`));
  return snap;
}

/**
 * Until no session holds the slot (GET /api/apply/missions active_session_id is null), plus the 3 s
 * D20 keeps Brave open after a confirmation, so the next start never meets apply_busy or the
 * previous Brave's profile lock.
 */
export async function waitIdle(request) {
  await expect
    .poll(async () => (await applyApi.missions(request)).active_session_id, { timeout: 30_000, message: 'the apply slot is free' })
    .toBeNull();
  const snap = lastSid ? await snapshotOf(request).catch(() => null) : null;
  const left = (snap?.result?.submitted_ms ?? 0) + 3_500 - Date.now();
  if (snap?.state === 'submitted' && left > 0) await new Promise((r) => setTimeout(r, left));
}

/** afterEach and beforeEach: no session left running, so no apply Brave outlives a test (C4). */
export async function cancelLeftover(request) {
  let snap = await snapshotOf(request).catch(() => null);
  if (snap && !TERMINAL.includes(snap.state)) {
    if (snap.state === 'submitting') snap = await waitForState(request, ['submitted', 'failed', 'needs_input', 'review', 'handoff'], { timeout: 70_000 }).catch(() => snap);
    if (snap.state !== 'submitted') await applyApi.cancel(request, snap.session_id).catch(() => {});
  } else if (snap?.state === 'failed') {
    await applyApi.cancel(request, snap.session_id).catch(() => {}); // closes the window D3 keeps open
  }
  await waitIdle(request).catch(() => {});
}

/**
 * Act as the user on every blocking field through the API (accept drafts, type the needed values,
 * tick consent, pick the "No" option). For tests that are not about the review itself.
 */
export async function resolveBlocking(request, snap, answers = USER_ANSWERS) {
  const overrides = [];
  for (const b of snap.blocking) {
    const f = snap.fields.find((x) => x.id === b.field_id);
    if (f.source === 'draft_answer' && f.status === 'needs_review') overrides.push({ field_id: f.id, action: 'accept_draft' });
    else if (f.options?.length) {
      const pick = f.options.find((o) => /^\s*no\b/i.test(o.label)) ?? f.options.find((o) => o.value !== '');
      overrides.push({ field_id: f.id, action: 'set', value: pick.value });
    } else if (f.control === 'checkbox') overrides.push({ field_id: f.id, action: 'set', value: 'true' });
    else if (f.control === 'number') overrides.push({ field_id: f.id, action: 'set', value: answers.number });
    else overrides.push({ field_id: f.id, action: 'set', value: answers[f.key] ?? answers.custom_question });
  }
  if (!overrides.length) return snap;
  const res = await applyApi.overrides(request, snap.session_id, snap.review_rev, overrides);
  const next = await json(res, 'fill-overrides');
  expect(next.blocking, 'every blocking field resolved').toEqual([]);
  expect(next.state).toBe('review');
  return next;
}

/** Wait until the server's cooldown has passed (D5: Submit 10 s, Rescan 3 s). */
export async function waitCooldown(request) {
  const snap = await snapshotOf(request);
  const left = (snap?.cooldown_until_ms ?? 0) - Date.now();
  if (left > 0) await new Promise((r) => setTimeout(r, left + 250));
}

// ------------------------------------------------------------------------------------- the UI

export const card = (page) => page.getByTestId('apply-card');
export const fieldRow = (page, key) => card(page).locator(`[data-testid="apply-field"][data-field-key="${key}"]`);
export const missionCard = (page, appId) => page.getByTestId('mission-log').locator(`[data-app-id="${appId}"]`);

export async function openResumes(page, appId) {
  await page.goto('/#resumes');
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await expect(missionCard(page, appId)).toBeVisible();
}

/** Open the Apply menu on the mission card (or the preview header) and return the menu. */
export async function openApplyMenu(page, appId, where = 'card') {
  const scope = where === 'card' ? missionCard(page, appId) : page.locator('.detail-actions');
  await scope.getByTestId('apply-btn').click();
  const menu = page.getByRole('menu', { name: 'Apply' });
  await expect(menu).toBeVisible();
  return menu;
}

/** Start auto-apply from the mission card's menu; the card opens. */
export async function startFromMenu(page, appId) {
  const menu = await openApplyMenu(page, appId);
  await menu.getByTestId('apply-auto').click();
  await expect(card(page)).toBeVisible();
}

// ------------------------------------------------------------------- fixture honesty (C1 check)

/**
 * Problems in the fixtures: a name, email, phone or employer from tests/fixtures/profile.toml in any
 * fixture page or in the fictional apply profile, or an http(s) URL to a host that is not the fixture
 * origin, an example domain or the schema.org JSON-LD context. Returns "file: problem" lines.
 */
export function fixtureLeaks() {
  const real = readFileSync(REAL_FIXTURE_PROFILE, 'utf8');
  const basics = real.slice(real.indexOf('[basics]'), real.indexOf('\n[', real.indexOf('[basics]') + 1));
  const pick = (re, text) => [...text.matchAll(re)].map((m) => m[1].trim()).filter(Boolean);
  const secrets = new Set([
    // name, first_name and email are left out: the fixture profile and these fixtures share one
    // FICTIONAL persona (Jordan Sample, jordan.sample@example.com). Real personal data is kept out of
    // every tracked file by scripts/check-personal-data.py.
    ...pick(/^phone\s*=\s*"([^"]+)"/gm, basics),
    ...pick(/^company\s*=\s*"([^"]+)"/gm, real),
    // Whole links (host and path), so a shared host such as a code-hosting site is not a leak.
    ...pick(/url\s*=\s*"https?:\/\/(?:www\.)?([^"]+?)\/?"/g, basics),
  ]);
  const phoneDigits = pick(/^phone\s*=\s*"([^"]+)"/gm, basics).map((p) => p.replace(/\D/g, '')).filter((d) => d.length >= 7);
  const allowed = (host) => /(^|\.)example\.(com|org|net)$/.test(host) || host === 'example.com' || host === '127.0.0.1' || host === 'localhost' || host === 'schema.org';
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else files.push(p);
    }
  };
  walk(ATS_DIR);
  files.push(APPLY_PROFILE);
  const problems = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    const rel = relative(ROOT, file);
    const lower = text.toLowerCase();
    for (const s of secrets) if (lower.includes(s.toLowerCase())) problems.push(`${rel}: contains a detail from tests/fixtures/profile.toml`);
    // The same number in any format: each phone-like run, as digits, equals the fixture's (a longer
    // number that merely starts with the same digits is another number).
    const runs = [...text.matchAll(/\+?\d[\d\s().-]{5,}\d/g)].map((m) => m[0].replace(/\D/g, ''));
    for (const d of phoneDigits) if (runs.includes(d)) problems.push(`${rel}: contains the phone from tests/fixtures/profile.toml`);
    if (!file.endsWith('.html')) continue;
    for (const m of text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) if (!allowed(m[1].toLowerCase())) problems.push(`${rel}: links to ${m[1]}`);
    for (const m of text.matchAll(/\b(?:src|href|action|poster|data)\s*=\s*"(\/\/[^"]*)"/gi)) problems.push(`${rel}: protocol-relative ${m[1]}`);
    if (/@import|url\(\s*['"]?(?!data:)/i.test(text)) problems.push(`${rel}: loads CSS resources`);
    if (/<(?:img|iframe|link|video|audio|source|embed|object)\b/i.test(text)) problems.push(`${rel}: has an element that loads a resource`);
    if (/<script\b[^>]*\bsrc=/i.test(text)) problems.push(`${rel}: loads an external script`);
  }
  return problems;
}

/** Every fixture page (paths relative to tests/fixtures/ats). */
export function fixtureFiles() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.html')) out.push(relative(ATS_DIR, p));
    }
  };
  walk(ATS_DIR);
  return out.sort();
}
