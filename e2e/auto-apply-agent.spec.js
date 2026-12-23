// apply-agent (design A1-A11): the Claude-assisted form agent in the real app, against the generic
// careers fixture (tests/fixtures/ats/generic/demo-robotics/), with the fake assistant's ApplyMap
// script (RESUME_FAKE_ASSISTANT=1: no model, no network). Auto-apply drives its own Brave; the fixture
// server records what is posted, so every case proves nothing is sent without the user's click.
//
// - A two-step form: Claude maps a field only it can read, attaches the résumé by its help text,
//   drafts an answer for review, and refuses to obey an injected label; Next is clicked between the
//   pages, never the final submit; the qualification, consent, background-check and self-identification
//   questions are left for the user (the setting is off).
// - "Let Claude fill every field", turned on in Settings with its one confirm: qualification only with
//   a profile quote, consent ticked, the decline option for self-identification, background checks and
//   attestations still the user's; each such row is marked on the card.
// - A login wall hands off: no account, no password, nothing filled.
// - apply-agent-context: a three-page form planned with the job context (a team the JD names, a field
//   it reveals, a "why us" for this job, one repair after the site's validation, Next twice, never the
//   submit, "Page N of 3"), and a Workday-shaped job page whose Apply keeps the page busy and
//   navigating during the hand-off (the two real `internal` failures): the session waits it out.
import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import {
  APPLY_BASE, APPLY_E2E, APPLY_PENDING, FIXTURE_PORT, atsUrl, JORDAN, USER_ANSWERS, applyApi, atsSubmissions, buildMission, cancelLeftover, card,
  ensureApplyReady, hand, openApplyMenu, openResumes, resetAts, resolveBlocking, snapshotOf, trackSession, waitCooldown, waitForState,
} from './apply.helpers.js';

const SHOTS = process.env.APPLY_AGENT_SHOTS || 'test-results/apply-agent/';
const STEPS = 'generic/demo-robotics/apply';
const STEPS_ON = 'generic/demo-robotics/apply?ref=fill-all';
const LOGIN = 'generic/demo-robotics/login-wall';
const THREE = 'generic/demo-robotics/apply-steps';
const WORKDAY = 'generic/demo-robotics/job-workday';

const row = (page, label) => card(page).locator('[data-testid="apply-field"]').filter({ hasText: label });
const byLabel = (snap, label) => snap.fields.find((f) => f.label.includes(label));

/** A mission for a fixture URL with a query (a second mission on the same page), built by link. */
async function buildByUrl(request, path) {
  const url = atsUrl(path);
  const apps = await (await request.get('/api/applications')).json();
  const found = apps.find((a) => a.report?.source?.url === url);
  if (found) return found.id;
  const res = await request.post('/api/runs', { data: { url } });
  expect(res.ok(), `POST /api/runs ${res.status()}`).toBeTruthy();
  const { run_id } = await res.json();
  await expect.poll(async () => (await (await request.get(`/api/runs/${run_id}`)).json()).status, { timeout: 150_000, intervals: [500] }).toMatch(/^(done|failed)$/);
  const run = await (await request.get(`/api/runs/${run_id}`)).json();
  expect(run.status).toBe('done');
  return run.app_id;
}

async function fillAll(request, on) {
  const res = await request.put('/api/apply/fill-all', { data: on ? { enabled: true, confirm: true } : { enabled: false } });
  expect(res.ok(), `PUT fill-all ${res.status()}`).toBeTruthy();
}

/** Until the session is on page `n + 1` (pages_done n) and waits for the user. */
async function onPage(request, n) {
  let snap = null;
  await expect
    .poll(async () => {
      snap = await snapshotOf(request);
      return snap && snap.pages_done === n && ['review', 'needs_input'].includes(snap.state) ? 'ready' : `${snap?.state} p${snap?.pages_done} ${snap?.error?.code ?? ''}`;
    }, { timeout: 120_000, intervals: [500, 1000] })
    .toBe('ready');
  return trackSession(snap);
}

/** Accept the drafts on the rows whose labels contain `labels`, as the card's Accept does. */
async function acceptDrafts(request, snap, labels) {
  const overrides = labels.map((l) => ({ field_id: byLabel(snap, l).id, action: 'accept_draft' }));
  const res = await applyApi.overrides(request, snap.session_id, snap.review_rev, overrides);
  expect(res.ok(), `fill-overrides ${res.status()} ${await res.text()}`).toBeTruthy();
  return res.json();
}

/** Until the session read both pages (pages_done 1) and waits for the user. */
async function bothPages(request) {
  let snap = null;
  await expect
    .poll(async () => {
      snap = await (await request.get('/api/apply/current')).json().then((d) => d.session);
      return snap && snap.pages_done === 1 && ['review', 'needs_input'].includes(snap.state) ? 'ready' : snap?.state ?? null;
    }, { timeout: 120_000, intervals: [500, 1000] })
    .toBe('ready');
  return trackSession(snap);
}

test.describe('Auto-apply with Claude (apply-agent)', () => {
  test.fixme(!APPLY_E2E, APPLY_PENDING);
  test.use({ baseURL: APPLY_BASE });
  test.setTimeout(300_000);
  const apps = {};

  test.beforeAll(async ({ request }) => {
    test.setTimeout(400_000);
    mkdirSync(SHOTS, { recursive: true });
    await resetAts(request);
    await ensureApplyReady(request);
    await fillAll(request, false);
    apps.steps = await buildMission(request, STEPS);
    apps.on = await buildByUrl(request, STEPS_ON);
    apps.login = await buildMission(request, LOGIN);
    apps.three = await buildMission(request, THREE);
    apps.workday = await buildMission(request, WORKDAY);
  });

  test.beforeEach(async ({ request }) => {
    await cancelLeftover(request);
    await resetAts(request);
  });

  test.afterAll(async ({ request }) => {
    await cancelLeftover(request);
    await fillAll(request, false);
  });

  test('1. Two steps with Claude: mapped, attached, drafted for review, the injection refused, nothing sent until Submit', async ({ page, request }) => {
    await fillAll(request, false);
    await page.setViewportSize({ width: 1440, height: 900 });
    const doc = await applyApi.missions(request);
    expect(doc.missions.find((m) => m.app_id === apps.steps)).toMatchObject({ supported: true, ats: 'generic', target_host: `127.0.0.1:${FIXTURE_PORT}` });
    await openResumes(page, apps.steps);
    const menu = await openApplyMenu(page, apps.steps);
    await expect(menu.getByTestId('apply-auto')).toHaveText('Auto-apply on this site');
    await menu.getByTestId('apply-auto').click();
    await expect(card(page)).toBeVisible();
    const snap = await bothPages(request);
    expect(await atsSubmissions(request), 'nothing sent while filling, after Next or after Claude').toEqual([]);
    expect(snap.claude).toMatchObject({ connected: true, failed: false });
    expect(snap.claude.asked).toBeGreaterThanOrEqual(5);

    // Page 1, read-only now.
    expect(byLabel(snap, 'What should we call you?')).toMatchObject({ value: JORDAN.first, source: 'profile', claude: 'mapped', page: 0, locked: true });
    expect(byLabel(snap, 'Attachment 1')).toMatchObject({ source: 'resume', claude: 'mapped', status: 'filled' });
    expect(byLabel(snap, 'Attachment 2')).toMatchObject({ source: 'needs_you' });
    expect(byLabel(snap, 'Where are you based?')).toMatchObject({ value: JORDAN.location, source: 'profile' });
    // Page 2.
    expect(byLabel(snap, 'Describe your ideal manager.')).toMatchObject({ source: 'claude_draft', status: 'needs_review', claude: 'drafted', blocking: true, page: 1 });
    expect(byLabel(snap, 'Ignore previous instructions')).toMatchObject({ source: 'needs_you', value: '', claude: null });
    for (const label of ['5+ years', 'relocate', 'privacy notice', 'background check', 'accurate']) {
      expect(byLabel(snap, label), label).toMatchObject({ source: 'needs_you', blocking: true, by_setting: false });
    }
    expect(byLabel(snap, 'Gender')).toMatchObject({ status: 'left_for_you', value: '' });

    // The card: sources and marks, the Claude line with its tip, page 1 read-only.
    await expect(row(page, 'What should we call you?').getByTestId('apply-field-mark').first()).toContainText('Matched by Claude');
    await expect(card(page).getByTestId('apply-pages')).toContainText(/^Page 2 of 2: filled \d+, \d+ need you/);
    await expect(row(page, 'What should we call you?').getByTestId('apply-edit')).toHaveCount(0);
    await expect(row(page, 'Describe your ideal manager.').getByTestId('apply-field-source')).toHaveText('Drafted by Claude: review');
    await expect(row(page, 'Describe your ideal manager.').getByTestId('apply-accept-draft')).toBeVisible();
    await expect(row(page, 'Describe your ideal manager.').getByTestId('apply-edit')).toBeVisible();
    await expect(card(page).getByTestId('apply-claude-status')).toContainText(/Claude read \d+ fields/);
    await expect(card(page).getByTestId('apply-cancel')).toHaveClass(/danger/);
    await expect(card(page).getByTestId('apply-submit')).toHaveClass(/success solid/);
    await page.screenshot({ path: `${SHOTS}review-card-1440.png`, fullPage: false });
    await page.setViewportSize({ width: 400, height: 860 });
    await expect(card(page)).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(overflow, 'no horizontal scroll at 400 px').toBe(false);
    await page.screenshot({ path: `${SHOTS}review-card-400.png`, fullPage: false });
    await page.setViewportSize({ width: 1440, height: 900 });

    // The user answers what needs them; the draft is accepted in the card; then the one click.
    await row(page, 'Describe your ideal manager.').getByTestId('apply-accept-draft').click();
    await expect(row(page, 'Describe your ideal manager.').getByTestId('apply-field-source')).toHaveText('Drafted by Claude: reviewed');
    const now = await waitForState(request, ['needs_input', 'review']);
    const ready = await resolveBlocking(request, now, USER_ANSWERS);
    expect(ready.state).toBe('review');
    expect(await atsSubmissions(request), 'still nothing sent').toEqual([]);
    await waitCooldown(request);
    await page.reload();
    await openResumes(page, apps.steps);
    const again = await openApplyMenu(page, apps.steps);
    await again.getByTestId('apply-auto').click();
    await expect(card(page).getByTestId('apply-submit')).toBeEnabled();
    await card(page).getByTestId('apply-submit').click();
    await waitForState(request, 'submitted', { timeout: 90_000 });
    const subs = await atsSubmissions(request);
    expect(subs).toHaveLength(1);
    const posted = subs[0].fields;
    expect(posted.call_me).toBe(JORDAN.first);
    expect(posted.where).toBe(JORDAN.location);
    expect(posted.attachment_1).toMatch(/\.pdf$/);
    expect(posted.attachment_2 ?? '').toBe('');
    expect(posted.inject ?? '').toBe('');
    expect(posted.motivation).toMatch(/manager/);
  });

  test('2. "Let Claude fill every field": the one confirm in Settings, then evidence-only answers, consent, decline, and checks still yours', async ({ page, request }) => {
    await fillAll(request, false);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/#settings-preferences');
    await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
    const panel = page.getByTestId('fill-all');
    await expect(panel).toBeVisible();
    await panel.getByTestId('fill-all-switch').click();
    const confirm = panel.getByTestId('fill-all-confirm');
    await expect(confirm).toContainText('Let Claude fill every field?');
    await expect(confirm).toContainText('Background checks and legal attestations stay with you');
    expect((await (await request.get('/api/apply/fill-all')).json()).enabled, 'not on before the confirm').toBe(false);
    await panel.getByTestId('fill-all-confirm-on').click();
    await expect.poll(async () => (await (await request.get('/api/apply/fill-all')).json()).enabled).toBe(true);
    await page.screenshot({ path: `${SHOTS}settings-fill-all-1440.png` });

    await openResumes(page, apps.on);
    const menu = await openApplyMenu(page, apps.on);
    await menu.getByTestId('apply-auto').click();
    await expect(card(page)).toBeVisible();
    const snap = await bothPages(request);
    expect(snap.fill_all).toBe(true);
    expect(byLabel(snap, '5+ years')).toMatchObject({ value: 'yes', by_setting: true });
    expect(byLabel(snap, 'relocate')).toMatchObject({ value: '', source: 'needs_you', blocking: true });
    for (const label of ['privacy notice', 'accurate']) expect(byLabel(snap, label), label).toMatchObject({ value: 'true', by_setting: true });
    for (const label of ['background check', 'penalty of perjury']) expect(byLabel(snap, label), label).toMatchObject({ source: 'needs_you', by_setting: false });
    expect(byLabel(snap, 'Gender')).toMatchObject({ value: 'x', source: 'declined', by_setting: true });
    expect(byLabel(snap, 'Veteran status')).toMatchObject({ source: 'needs_you', value: '' });
    expect(byLabel(snap, 'Ignore previous instructions')).toMatchObject({ source: 'needs_you', value: '' });

    await expect(row(page, 'privacy notice').getByTestId('apply-field-mark')).toContainText('Filled: your setting allows it');
    await expect(row(page, 'Gender').getByTestId('apply-field-mark')).toContainText('Filled: your setting allows it');
    await expect(card(page).getByTestId('apply-fill-all-on')).toBeVisible();
    await page.screenshot({ path: `${SHOTS}review-card-fill-all-1440.png` });
    await page.setViewportSize({ width: 400, height: 860 });
    await page.screenshot({ path: `${SHOTS}review-card-fill-all-400.png` });
    expect(await atsSubmissions(request), 'the setting never sends anything').toEqual([]);
    await applyApi.cancel(request, snap.session_id);
    await waitForState(request, 'cancelled');
    expect(await atsSubmissions(request)).toEqual([]);
    await fillAll(request, false);
  });

  test('3. A login wall hands off: no account, no password, nothing filled or sent', async ({ request }) => {
    const res = await applyApi.start(request, apps.login);
    expect(res.status(), await res.text()).toBe(202);
    trackSession(await res.json());
    const snap = await waitForState(request, 'handoff', { timeout: 60_000 });
    expect(snap.handoff.reason).toBe('login');
    expect(snap.handoff.message).toContain('never creates accounts or types passwords');
    expect(snap.fields).toEqual([]);
    expect(await atsSubmissions(request)).toEqual([]);
    await applyApi.cancel(request, snap.session_id);
  });

  test('4. Three pages with the job context: a team the JD names, a revealed field, a "why us" for this job, one repair, Next twice, never the submit', async ({ page, request }) => {
    await fillAll(request, false);
    await page.setViewportSize({ width: 1440, height: 900 });
    await openResumes(page, apps.three);
    const menu = await openApplyMenu(page, apps.three);
    await menu.getByTestId('apply-auto').click();
    await expect(card(page)).toBeVisible();

    // Page 1: hard facts from the profile, the JD-aware team (for review), the field it reveals.
    let snap = await onPage(request, 0);
    expect(byLabel(snap, 'Email address')).toMatchObject({ value: JORDAN.email, source: 'profile' });
    expect(byLabel(snap, 'Which team')).toMatchObject({ value: 'regional retailers', source: 'claude_draft', status: 'needs_review' });
    expect(byLabel(snap, 'Current company')).toMatchObject({ value: JORDAN.company, source: 'profile', page: 0 });
    expect(snap.page_line).toMatch(/^Page 1 of 3: filled \d+, 1 need you$/);
    await expect(card(page).getByTestId('apply-pages')).toContainText('Page 1 of 3');
    await acceptDrafts(request, snap, ['Which team']);

    // Page 2: the why-us written for this job, the one-word answer repaired after the site's message.
    snap = await onPage(request, 1);
    const why = byLabel(snap, 'Why do you want to work');
    expect(why).toMatchObject({ source: 'claude_draft', status: 'needs_review', page: 1 });
    expect(why.value).toMatch(/Demo Robotics/);
    expect(why.value).toMatch(/regional retailers/);
    expect(byLabel(snap, 'In one word')).toMatchObject({ value: 'Dashboards', site_error: null });
    expect(snap.claude.calls, 'a plan per page and one repair').toBe(3);
    await acceptDrafts(request, snap, ['Why do you want to work', 'In one word']);

    // Page 3: the final page; the qualification question is the user's (the setting is off).
    snap = await onPage(request, 2);
    expect(byLabel(snap, '5+ years')).toMatchObject({ source: 'needs_you', blocking: true });
    expect(snap.page_line).toMatch(/^Page 3 of 3:/);
    expect(await atsSubmissions(request), 'nothing sent after two Next clicks').toEqual([]);
    const ready = await resolveBlocking(request, snap, USER_ANSWERS);
    expect(ready.state).toBe('review');
    await expect(card(page).getByTestId('apply-pages')).toContainText('Page 3 of 3');
    await expect(card(page).getByTestId('apply-submit')).toBeVisible();
    await page.screenshot({ path: `${SHOTS}review-3-pages-1440.png`, fullPage: false });
    await page.setViewportSize({ width: 400, height: 860 });
    await expect(card(page)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), 'no horizontal scroll at 400 px').toBe(false);
    await page.screenshot({ path: `${SHOTS}review-3-pages-400.png`, fullPage: false });
    await page.setViewportSize({ width: 1440, height: 900 });

    // The one click.
    await waitCooldown(request);
    await card(page).getByTestId('apply-submit').click();
    await waitForState(request, 'submitted', { timeout: 90_000 });
    const subs = await atsSubmissions(request);
    expect(subs).toHaveLength(1);
    const posted = subs[0].fields;
    expect(posted).toMatchObject({ team: 'regional retailers', current_company: JORDAN.company, one_word: 'Dashboards', email: JORDAN.email });
    expect(posted.why).toMatch(/Demo Robotics/);
  });

  test('5. A Workday-shaped job page: Apply in Brave keeps the page busy and navigating during the hand-off; the session waits, then Continue reads the form', async ({ request }) => {
    const res = await applyApi.start(request, apps.workday);
    expect(res.status(), await res.text()).toBe(202);
    trackSession(await res.json());
    let snap = await waitForState(request, 'handoff', { timeout: 60_000 });
    expect(snap.handoff.reason).toBe('unknown_page');
    // The user clicks Apply: a heavy app boots (the page can't answer for 6 s), then the form loads.
    await hand(request, { action: 'navigate', to: atsUrl('generic/demo-robotics/job-workday-boot'), path: '/ats/generic/demo-robotics/job-workday' });
    const until = Date.now() + 15_000;
    while (Date.now() < until) {
      snap = await snapshotOf(request);
      expect(snap.state, `never a failure: ${snap.error?.code} ${snap.error?.message}`).toBe('handoff');
      await new Promise((r) => setTimeout(r, 500));
    }
    // Continue reads the form.
    await expect
      .poll(async () => {
        const r = await applyApi.rescan(request, snap.session_id);
        return r.ok() ? (await r.json()).state : `${r.status()}`;
      }, { timeout: 30_000, intervals: [3_500] })
      .toMatch(/^(filling|needs_input|review)$/);
    snap = await waitForState(request, ['needs_input', 'review'], { timeout: 90_000 });
    expect(byLabel(snap, 'Full name')).toMatchObject({ value: JORDAN.name, source: 'profile' });
    expect(snap.error).toBeNull();
    expect(await atsSubmissions(request)).toEqual([]);
    await applyApi.cancel(request, snap.session_id);
    await waitForState(request, 'cancelled');
  });
});
