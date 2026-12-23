// add-auto-apply, Track C (design D29): the fake ATS fixtures and the auto-apply journeys.
//
// Part 1, "ATS fixtures", always runs: the pages in tests/fixtures/ats/ are fictional, open from disk
// in Brave with no network, carry the D8 markers and D10 names, and the fixture server records what
// they submit (including the 302, 303 and 422 behaviours and the test-only hand).
//
// Part 2, "Auto-apply in the HUD", is the D29 case list, written against the contract (D18, D26).
// It needs Track A's /api/apply/* routes and Track B's card, so it is fixme until
// `HUD_APPLY_E2E=1` (which also starts the apply HUD server on the FICTIONAL profile; see
// e2e/apply.helpers.js). Every case counts the fixture server's submissions: nothing is sent
// without the named click.
import { test, expect } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { probe } from './audit-probe.js';
import {
  APPLY_BASE, APPLY_E2E, APPLY_PENDING, ATS_DIR, FIX, FIXTURE_ORIGIN, FIXTURE_PORT, JORDAN, OFFSITE_ORIGIN, PENDING_UI, USER_ANSWERS,
  applyApi, atsLog, atsSubmissions, atsUrl, buildMission, cancelLeftover, card, ensureApplyReady, expectFictionalProfile, fieldRow, fixtureFiles,
  fixtureLeaks, hand, listingOf, mission, openApplyMenu, openResumes, resetAts, resolveBlocking, snapshotOf, startFromMenu, waitCooldown, waitForState, waitIdle,
} from './apply.helpers.js';

const SHOTS = 'test-results/auto-apply/';
const PDF = { name: 'Jordan-Sample-Resume.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n% fictional fixture resume\n') };

/** D8 page markers and the confirmation marker, per ATS, as the fixtures must carry them. */
const MARKERS = {
  greenhouse: { form: 'form#application_form', submit: '#submit_app', done: '#application_confirmation', doneText: 'Thank you for applying.' },
  lever: { form: 'form#application-form', submit: '#btn-submit', done: '.template-thank-you', doneText: 'Application submitted!' },
  ashby: { form: 'form.ashby-application-form', submit: '.ashby-application-form-submit-button', done: '.ashby-application-form-success-container', doneText: 'Thanks for submitting your application!' },
  workable: { form: 'form[data-ui="application-form"]', submit: 'button[data-ui="apply-button"]', done: '[data-ui="application-success"]', doneText: 'Application submitted' },
};

/** The D10 production names each fixture form must use. */
const NAMES = {
  'greenhouse/demo-robotics/jobs/4001': ['first_name', 'last_name', 'email', 'phone', 'job_application[location]', 'resume', 'cover_letter', 'job_application[gender]', 'job_application[race]', 'job_application[veteran_status]', 'job_application[disability_status]', 'job_application[answers_attributes][2][text_value]'],
  'lever/demo-robotics/0001/apply': ['name', 'email', 'phone', 'location', 'org', 'urls[LinkedIn]', 'urls[GitHub]', 'urls[Twitter]', 'urls[Portfolio]', 'urls[Other]', 'resume', 'eeo[gender]', 'eeo[race]', 'eeo[veteran]', 'eeo[disability]', 'consent[store]', 'comments', 'cards[demo-card-1][field0]', 'cards[demo-card-1][field1]'],
  'ashby/demo-robotics/7d1e-0001/application': ['_systemfield_name', '_systemfield_email', '_systemfield_resume', '_systemfield_location', '_systemfield_eeoc_gender', '_systemfield_eeoc_race', '_systemfield_eeoc_veteran_status', '_systemfield_eeoc_disability_status'],
  'workable/demo-robotics/j/ABC123/apply/': ['firstname', 'lastname', 'email', 'phone', 'address', 'resume', 'cover_letter', 'QA_9001', 'QA_9002', 'QA_9003', 'QA_9004'],
};

/** Every listing a mission is built from: JSON-LD JobPosting with at least 120 words. */
const LISTINGS = [FIX.greenhouse, FIX.captcha, FIX.login, FIX.invalid, FIX.moved, FIX.lever, FIX.leverUnknown, FIX.ashby, FIX.workable];

// =========================================================================== Part 1: fixtures

test.describe('ATS fixtures (Track C)', () => {
  test.beforeEach(async ({ request }) => {
    await resetAts(request);
  });

  test('every fixture is fictional and self-contained: no detail from tests/fixtures/profile.toml, no outside resource', async () => {
    expect(fixtureFiles().length).toBeGreaterThanOrEqual(18);
    expect(fixtureLeaks()).toEqual([]);
  });

  test('every listing carries a JSON-LD JobPosting from Demo Robotics with at least 120 words', async () => {
    for (const path of LISTINGS) {
      const l = listingOf(path);
      expect(l.company, path).toBe('Demo Robotics');
      expect(l.description.split(/\s+/).filter(Boolean).length, path).toBeGreaterThanOrEqual(120);
    }
  });

  test('every page opens from disk in Brave with no network request, and shows its markers', async ({ page }) => {
    const outside = [];
    page.on('request', (r) => {
      if (!/^(file|data|about):/.test(r.url())) outside.push(r.url());
    });
    for (const rel of fixtureFiles()) {
      await page.goto(pathToFileURL(join(ATS_DIR, rel)).href);
      await expect(page.locator('body'), rel).toBeVisible();
      expect(await page.title(), rel).not.toBe('');
    }
    const open = async (rel, sel) => {
      await page.goto(pathToFileURL(join(ATS_DIR, rel)).href);
      await expect(page.locator(sel).first(), `${rel} ${sel}`).toBeVisible();
    };
    await open('greenhouse/demo-robotics/jobs/4001.html', MARKERS.greenhouse.form);
    await open('greenhouse/demo-robotics/jobs/4002.html', '.g-recaptcha[data-size="normal"]');
    await open('greenhouse/demo-robotics/login.html', 'input[type=password]');
    await open('greenhouse/demo-robotics/confirmation.html', MARKERS.greenhouse.done);
    await open('lever/demo-robotics/0001.html', '.posting-page');
    await open('lever/demo-robotics/0001/apply.html', MARKERS.lever.form);
    await open('lever/demo-robotics/0002/apply.html', '[contenteditable="true"][role="textbox"][aria-required="true"]');
    await open('lever/demo-robotics/thanks.html', MARKERS.lever.done);
    await open('ashby/demo-robotics/7d1e-0001/application.html', MARKERS.ashby.form);
    await open('ashby/demo-robotics/7d1e-0001/application-success.html', MARKERS.ashby.done);
    await open('workable/demo-robotics/j/ABC123/apply/index.html', MARKERS.workable.form);
    await open('workable/demo-robotics/j/ABC123/apply/success/index.html', MARKERS.workable.done);
    expect(outside, 'requests that left the disk').toEqual([]);
  });

  test('the forms use the D10 production names, one submit button each, and every field type', async ({ page }) => {
    for (const [path, names] of Object.entries(NAMES)) {
      await page.goto(atsUrl(path));
      for (const n of names) await expect(page.locator(`[name="${n}"]`).first(), `${path} ${n}`).toBeAttached();
    }
    // Every control type of D9 appears somewhere across the four ATSs.
    const types = new Set();
    for (const path of Object.keys(NAMES)) {
      await page.goto(atsUrl(path));
      for (const t of await page.evaluate(() => [...document.querySelectorAll('input:not([type=hidden]), select, textarea, [contenteditable], [role=combobox]')].map((e) => (e.getAttribute('role') === 'combobox' ? 'combobox' : e.tagName === 'INPUT' ? e.type : e.tagName.toLowerCase())))) types.add(t);
    }
    await page.goto(atsUrl('lever/demo-robotics/0002/apply'));
    if (await page.locator('[contenteditable="true"]').count()) types.add('unknown');
    for (const t of ['text', 'email', 'tel', 'url', 'number', 'textarea', 'select', 'radio', 'checkbox', 'file', 'combobox', 'unknown']) expect([...types], t).toContain(t);
  });

  test('Greenhouse 4001: a submit is recorded with the file name, then the confirmation page', async ({ page, request }) => {
    await page.goto(atsUrl(FIX.greenhouse));
    const f = page.locator(MARKERS.greenhouse.form);
    await f.locator('#first_name').fill(JORDAN.first);
    await f.locator('#last_name').fill(JORDAN.last);
    await f.locator('#email').fill(JORDAN.email);
    await f.locator('#phone').fill(JORDAN.phone);
    await f.locator('#resume').setInputFiles(PDF);
    await f.locator('#job_application_answers_attributes_2_text_value').fill(USER_ANSWERS.custom_question);
    await f.locator('#job_application_answers_attributes_3_boolean_value').selectOption({ label: 'Yes' });
    await f.locator('#job_application_answers_attributes_4_boolean_value').selectOption({ label: 'No' });
    await f.locator('#job_application_answers_attributes_5_text_value').fill(USER_ANSWERS.notice_period);
    await f.locator('#job_application_gender').selectOption({ label: 'Decline To Self Identify' });
    expect(await atsSubmissions(request)).toEqual([]);
    await page.locator(MARKERS.greenhouse.submit).click();
    await expect(page).toHaveURL(`${FIXTURE_ORIGIN}/ats/${FIX.greenhouse}/confirmation`);
    await expect(page.locator(MARKERS.greenhouse.done)).toContainText(MARKERS.greenhouse.doneText);
    const subs = await atsSubmissions(request);
    expect(subs).toHaveLength(1);
    expect(subs[0].path).toBe(`/ats/${FIX.greenhouse}/submit`);
    expect(subs[0].fields).toMatchObject({ first_name: JORDAN.first, last_name: JORDAN.last, email: JORDAN.email, resume: PDF.name, 'job_application[gender]': 'decline' });
  });

  test('Greenhouse 4005: the first submit shows the site errors in place and keeps the values; the next one confirms', async ({ page, request }) => {
    await page.goto(atsUrl(FIX.invalid));
    const f = page.locator(MARKERS.greenhouse.form);
    await f.locator('#first_name').fill(JORDAN.first);
    await f.locator('#phone').fill('12');
    await f.locator('#resume').setInputFiles(PDF);
    // The browser's own required-field check is not what this fixture is about.
    await f.evaluate((form) => form.setAttribute('novalidate', ''));
    await page.locator(MARKERS.greenhouse.submit).click();
    await expect(page.locator('#error_explanation')).toContainText('Phone number is invalid.');
    await expect(page.locator('.field-error-msg[data-for="phone"]')).toHaveText('Phone number is invalid.');
    await expect(f.locator('#phone')).toHaveAttribute('aria-invalid', 'true');
    await expect(f.locator('#first_name')).toHaveValue(JORDAN.first);
    expect(await atsSubmissions(request)).toHaveLength(1);
    await f.locator('#phone').fill(JORDAN.phone);
    await page.locator(MARKERS.greenhouse.submit).click();
    await expect(page.locator(MARKERS.greenhouse.done)).toBeVisible();
    expect(await atsSubmissions(request)).toHaveLength(2);
  });

  test('Lever, Ashby (with its location combobox) and Workable submit to their confirmation pages', async ({ page, request }) => {
    await page.goto(atsUrl('lever/demo-robotics/0001/apply'));
    await page.locator('[name="resume"]').setInputFiles(PDF);
    await page.locator('[name="name"]').fill(JORDAN.name);
    await page.locator('[name="email"]').fill(JORDAN.email);
    await page.locator('[name="cards[demo-card-1][field0]"]').fill(USER_ANSWERS.custom_question);
    await page.locator('[name="cards[demo-card-1][field1]"][value="No"]').check();
    await page.locator('[name="consent[store]"]').check();
    await page.locator(MARKERS.lever.submit).click();
    await expect(page).toHaveURL(`${FIXTURE_ORIGIN}/ats/lever/demo-robotics/0001/thanks`);
    await expect(page.locator(MARKERS.lever.done)).toContainText(MARKERS.lever.doneText);

    await page.goto(atsUrl('ashby/demo-robotics/7d1e-0001/application'));
    await page.locator('[name="_systemfield_name"]').fill(JORDAN.name);
    await page.locator('[name="_systemfield_email"]').fill(JORDAN.email);
    await page.locator('[name="_systemfield_resume"]').setInputFiles(PDF);
    await page.locator('#_systemfield_location').fill('Springfield');
    await page.getByRole('option', { name: JORDAN.location, exact: true }).click();
    await expect(page.locator('#_systemfield_location')).toHaveValue(JORDAN.location);
    await page.getByLabel('Why Demo Robotics?').fill(USER_ANSWERS.custom_question);
    await page.locator(MARKERS.ashby.submit).click();
    await expect(page.locator(MARKERS.ashby.done)).toContainText(MARKERS.ashby.doneText);
    await expect(page.locator(MARKERS.ashby.form)).toHaveCount(0);

    await page.goto(atsUrl('workable/demo-robotics/j/ABC123/apply/'));
    await page.locator('[name="firstname"]').fill(JORDAN.first);
    await page.locator('[name="lastname"]').fill(JORDAN.last);
    await page.locator('[name="email"]').fill(JORDAN.email);
    await page.locator('[name="resume"]').setInputFiles(PDF);
    await page.locator('[name="QA_9001"]').fill(USER_ANSWERS.custom_question);
    await page.locator('[name="QA_9002"]').selectOption('No');
    await page.locator(MARKERS.workable.submit).click();
    await expect(page).toHaveURL(`${FIXTURE_ORIGIN}/ats/workable/demo-robotics/j/ABC123/apply/success/`);
    await expect(page.locator(MARKERS.workable.done)).toContainText(MARKERS.workable.doneText);

    const subs = await atsSubmissions(request);
    expect(subs.map((s) => s.path)).toEqual(['/ats/lever/demo-robotics/0001/apply', '/ats/ashby/demo-robotics/7d1e-0001/application', '/ats/workable/demo-robotics/j/ABC123/apply/']);
    expect(subs[0].fields).toMatchObject({ 'consent[store]': 'true', 'cards[demo-card-1][field1]': 'No', resume: PDF.name });
    expect(subs[1].fields).toMatchObject({ _systemfield_location: JORDAN.location, _systemfield_resume: PDF.name });
    expect(subs[2].fields).toMatchObject({ QA_9002: 'No', resume: PDF.name });
  });

  test('the hand: the CAPTCHA is completed, a value changed and the form sent "by the user"', async ({ page, request }) => {
    await page.goto(atsUrl(FIX.captcha));
    await expect(page.locator('.g-recaptcha[data-size="normal"]')).toBeVisible();
    await hand(request, { action: 'clear_captcha' });
    await expect(page.locator('.g-recaptcha')).toHaveCount(0);
    await hand(request, { action: 'set', name: 'email', value: 'jordan.changed@example.com' });
    await expect(page.locator('#email')).toHaveValue('jordan.changed@example.com');
    expect(await atsSubmissions(request)).toEqual([]);
    await hand(request, { action: 'submit' });
    await expect(page.locator(MARKERS.greenhouse.done)).toBeVisible();
    const subs = await atsSubmissions(request);
    expect(subs).toHaveLength(1);
    expect(subs[0].fields).toMatchObject({ email: 'jordan.changed@example.com', 'g-recaptcha-response': 'fixture-token' });
  });

  test('Greenhouse 4003 redirects to its sign-in page until the user signs in', async ({ page, request }) => {
    await page.goto(atsUrl(FIX.login));
    await expect(page).toHaveURL(new RegExp(`/ats/greenhouse/demo-robotics/login\\?next=`));
    await expect(page.locator('input[type=password]')).toBeVisible();
    await hand(request, { action: 'sign_in' });
    await expect(page).toHaveURL(atsUrl(FIX.login));
    await expect(page.locator(MARKERS.greenhouse.form)).toBeVisible();
    expect(await atsSubmissions(request)).toEqual([]);
  });

  test('Greenhouse 4006 moves to another host (the domain guard), where every fill is reported', async ({ page, request }) => {
    await page.goto(atsUrl(FIX.moved));
    await expect(page).toHaveURL(`${OFFSITE_ORIGIN}/ats/offsite/careers`);
    await expect(page.locator(MARKERS.greenhouse.form)).toBeVisible();
    expect((await atsLog(request)).touches).toEqual([]);
    await page.locator('#first_name').fill('x');
    await expect.poll(async () => (await atsLog(request)).touches.map((t) => `${t.host} ${t.name}`)).toContain(`localhost:${FIXTURE_PORT} first_name`);
  });

  test('the hand can follow a link off the ATS host', async ({ page, request }) => {
    await page.goto(atsUrl('ashby/demo-robotics/7d1e-0001/application'));
    await hand(request, { action: 'navigate', to: `${OFFSITE_ORIGIN}/ats/offsite/careers`, path: '/ats/ashby/' });
    await expect(page).toHaveURL(`${OFFSITE_ORIGIN}/ats/offsite/careers`);
  });
});

// ================================================================= Part 2: auto-apply in the HUD

/** Missions per fixture, built on first use. 4003 sits behind a sign-in and 4006 redirects off the host,
 * so their missions are built from the pasted listing with its URL as the source. */
const apps = {};
async function need(request, keys) {
  for (const k of keys) if (!apps[k]) apps[k] = await buildMission(request, FIX[k], { pasted: k === 'login' || k === 'moved' });
}

test.describe('Auto-apply in the HUD (D29)', () => {
  test.fixme(!APPLY_E2E, APPLY_PENDING);
  test.use({ baseURL: APPLY_BASE, permissions: ['clipboard-read', 'clipboard-write'] });
  test.setTimeout(300_000);

  test.beforeAll(async ({ request }) => {
    await resetAts(request);
    await ensureApplyReady(request);
  });

  test.afterAll(async ({ request }) => {
    await cancelLeftover(request);
  });

  // Cases 1, 9 (a11y), 2 and 3 share one Greenhouse 4001 session, so only they run as a chain.
  test.describe.serial('Greenhouse 4001: one session from fill to success', () => {
    let gh = null;

    test.afterAll(async ({ request }) => {
      await cancelLeftover(request);
    });

    test('1. Greenhouse fill and review: every row shows its source, and the values are the fictional profile', async ({ page, request }) => {
      await need(request, ['greenhouse']);
      await page.setViewportSize({ width: 1440, height: 900 });
      const sources = await expectFictionalProfile(request);
      const m = await mission(request, apps.greenhouse);
      const doc = await applyApi.missions(request);
      const row = doc.missions.find((x) => x.app_id === apps.greenhouse);
      expect(row).toMatchObject({ supported: true, ats: 'greenhouse', ats_label: 'Greenhouse', target_host: `127.0.0.1:${FIXTURE_PORT}`, employer: 'demo-robotics' });

      await openResumes(page, apps.greenhouse);
      const menu = await openApplyMenu(page, apps.greenhouse);
      await expect(menu.getByTestId('apply-auto')).toHaveText(/Auto-apply on Greenhouse/);
      await menu.getByTestId('apply-auto').click();
      await expect(card(page)).toBeVisible();
      await expect(card(page)).toContainText(`Your details go only to 127.0.0.1:${FIXTURE_PORT}`);
      gh = await waitForState(request, ['review', 'needs_input']);
      expect(gh.state).toBe('needs_input');
      expect(await atsSubmissions(request), 'nothing sent while filling').toEqual([]);

      // Values come from the profile (GET /api/profile/sources) and the mission's PDF.
      const by = (key) => gh.fields.find((f) => f.key === key);
      expect(by('first_name')).toMatchObject({ value: JORDAN.first, source: 'profile', status: 'filled' });
      expect(by('last_name')).toMatchObject({ value: JORDAN.last, source: 'profile' });
      expect(by('email').value).toBe(sources.basics.email);
      expect(by('phone').value).toBe(sources.basics.phone);
      expect(by('location').value).toBe(sources.basics.location);
      expect(by('linkedin').value).toBe(sources.links.linkedin.url);
      expect(by('resume')).toMatchObject({ source: 'resume', status: 'filled', value: m.pdf.split('/').pop() });
      expect(by('work_authorized')).toMatchObject({ source: 'preference', value: '1' });
      expect(by('needs_sponsorship')).toMatchObject({ source: 'preference', value: '0' });
      expect(by('notice_period')).toMatchObject({ source: 'needs_you', status: 'needs_input', blocking: true });
      // apply-agent-context: with Claude connected (the fake assistant), the generator's template is
      // replaced by a draft written for this job, still for review.
      expect(by('custom_question')).toMatchObject({ source: 'claude_draft', status: 'needs_review', blocking: true });
      expect(by('custom_question').value).toMatch(/Demo Robotics/);
      expect(by('eeo_gender')).toMatchObject({ status: 'left_for_you', value: '', can_decline: true });

      // The card shows the same, with the D11 chip labels.
      await expect(card(page).getByTestId('apply-fields')).toBeVisible();
      await expect(fieldRow(page, 'first_name').getByTestId('apply-field-source')).toHaveText('Profile');
      await expect(fieldRow(page, 'resume').getByTestId('apply-field-source')).toHaveText('Resume');
      await expect(fieldRow(page, 'work_authorized').getByTestId('apply-field-source')).toHaveText('Preferences');
      await expect(fieldRow(page, 'notice_period').getByTestId('apply-field-source')).toHaveText('Needs you');
      await expect(fieldRow(page, 'notice_period')).toHaveAttribute('data-blocking', 'true');
      await expect(fieldRow(page, 'custom_question').getByTestId('apply-field-source')).toHaveText('Drafted by Claude: review');
      await expect(card(page)).toContainText(/\d+ filled · 2 need you · \d+ skipped/);
      // The footer: the question, ghost Cancel, primary Submit last; blocked until the two rows are done.
      const footer = card(page).locator('.confirm-row');
      await expect(footer.locator('.q')).toHaveText('Submit this application to Demo Robotics on Greenhouse?');
      const buttons = footer.locator('button');
      await expect(buttons).toHaveCount(2);
      await expect(buttons.nth(0)).toHaveText('Cancel');
      await expect(buttons.nth(1)).toHaveText('Submit application to Demo Robotics');
      await expect(buttons.nth(1)).toHaveClass(/success solid/); // button-intents: Submit is the solid green action
      await expect(buttons.nth(1)).toHaveAttribute('aria-disabled', 'true');
      await expect(card(page).getByTestId('apply-submit-reason')).toHaveText('2 field(s) need you before you can submit.');
      // A blocked Submit sends nothing and moves focus to the first blocking row. It is aria-disabled,
      // which Playwright treats as not clickable: force the click a user (or a screen reader) can still make.
      await card(page).getByTestId('apply-submit').click({ force: true });
      await expect(card(page).locator('[data-blocking="true"]').first().locator(':focus')).toHaveCount(1);
      expect(await atsSubmissions(request)).toEqual([]);
    });

    test('1b. The card passes the a11y probe at 1440 and 1024, and stacks at 390', async ({ page, request }) => {
      await need(request, ['greenhouse']);
      for (const width of [1440, 1024]) {
        await page.setViewportSize({ width, height: 900 });
        await openResumes(page, apps.greenhouse);
        // Reopen the live session's card from the menu ("Show auto-apply (<state>)").
        const menu = await openApplyMenu(page, apps.greenhouse);
        await expect(menu.getByTestId('apply-auto')).toHaveText(/Show auto-apply/);
        await menu.getByTestId('apply-auto').click();
        await expect(card(page).getByTestId('apply-fields')).toBeVisible();
        const r = await page.evaluate(probe, '[data-testid="apply-card"]');
        expect(r.nameless, `${width}: controls without a name`).toEqual([]);
        expect(r.small, `${width}: targets under 24px`).toEqual([]);
        expect(r.primaries, `${width}: one primary per panel`).toEqual([]);
        await page.screenshot({ path: `${SHOTS}card-${width}.png` });
        // The card is modal: close it (the session goes on) before the next width reopens it.
        await page.keyboard.press('Escape');
        await expect(card(page)).toBeHidden();
      }
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({ path: `${SHOTS}card-390.png`, fullPage: true });
    });

    test('2. No submit without the click: not after 5 s, not after a re-check, not after closing and reopening the card', async ({ page, request }) => {
      await need(request, ['greenhouse']);
      await page.setViewportSize({ width: 1440, height: 900 });
      await openResumes(page, apps.greenhouse);
      await (await openApplyMenu(page, apps.greenhouse)).getByTestId('apply-auto').click();
      await expect(card(page).getByTestId('apply-fields')).toBeVisible();
      await page.waitForTimeout(5_000);
      expect(await atsSubmissions(request)).toEqual([]);
      // The re-check really ran: wait for its answer, not just for a state that already held.
      const before = (await snapshotOf(request)).state_since_ms;
      const [recheck] = await Promise.all([page.waitForResponse((r) => /\/rescan$/.test(new URL(r.url()).pathname)), card(page).getByTestId('apply-recheck').click()]);
      expect(recheck.status()).toBe(200);
      const after = await waitForState(request, ['review', 'needs_input']);
      expect(after.state_since_ms).toBeGreaterThanOrEqual(before);
      await page.waitForTimeout(1_000);
      expect(await atsSubmissions(request)).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(card(page)).toBeHidden();
      await expect(page.getByTestId('activity-apply')).toBeVisible();
      await page.getByTestId('activity-apply').click();
      await expect(card(page).getByTestId('apply-fields')).toBeVisible();
      await page.waitForTimeout(2_000);
      expect(await atsSubmissions(request)).toEqual([]);
      // The API refuses a submit outside review (D19 step 1: needs_input with blocking fields is
      // blocked_fields, with the fields to focus), clicking nothing.
      const snap = await snapshotOf(request);
      expect(snap.state).toBe('needs_input');
      const res = await applyApi.submit(request, snap.session_id, snap.review_rev);
      expect(res.status()).toBe(409);
      expect((await res.json()).code).toBe('blocked_fields');
      expect(await atsSubmissions(request)).toEqual([]);
    });

    test('3. Confirm and success: notice period typed, draft accepted, one click, the success view, Applied, one audit entry, one submission', async ({ page, request }) => {
      await need(request, ['greenhouse']);
      await page.setViewportSize({ width: 1440, height: 900 });
      await openResumes(page, apps.greenhouse);
      await (await openApplyMenu(page, apps.greenhouse)).getByTestId('apply-auto').click();
      const notice = fieldRow(page, 'notice_period');
      await notice.getByRole('button', { name: /Edit/ }).click();
      await notice.getByRole('textbox').fill(USER_ANSWERS.notice_period);
      await notice.getByRole('button', { name: 'Save' }).click();
      await expect(notice.getByTestId('apply-field-source')).toHaveText('You');
      await fieldRow(page, 'custom_question').getByTestId('apply-accept-draft').click();
      await expect(fieldRow(page, 'custom_question').getByTestId('apply-field-source')).toHaveText('Drafted by Claude: reviewed');
      await waitForState(request, 'review');
      const submit = card(page).getByTestId('apply-submit');
      await expect(submit).not.toHaveAttribute('aria-disabled', 'true');
      await expect(card(page).getByTestId('apply-submit-reason')).toHaveText('Nothing is sent until you press this.');
      expect(await atsSubmissions(request), 'nothing sent before the click').toEqual([]);

      await submit.click();
      const done = await waitForState(request, 'submitted', { timeout: 70_000 });
      expect(done.result).toMatchObject({ submitted_by: 'app' });
      const success = card(page).getByTestId('apply-success');
      await expect(success).toContainText('Application sent to Demo Robotics');
      await expect(success).toContainText('Marked Applied in your Pipeline');
      const shot = card(page).getByTestId('apply-screenshot');
      await expect(shot).toHaveAttribute('alt', 'Confirmation page from Greenhouse');
      await expect.poll(() => shot.evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);
      await page.screenshot({ path: `${SHOTS}success-1440.png` });

      // Exactly one submission, and it holds the fictional profile and the mission's PDF.
      const subs = await atsSubmissions(request);
      expect(subs).toHaveLength(1);
      const m = await mission(request, apps.greenhouse);
      expect(subs[0].fields).toMatchObject({
        first_name: JORDAN.first, last_name: JORDAN.last, email: JORDAN.email, phone: JORDAN.phone,
        resume: m.pdf.split('/').pop(), 'job_application[answers_attributes][5][text_value]': USER_ANSWERS.notice_period,
      });
      // The mission is Applied, with the apply event; the audit log has one ok entry and no email.
      expect(m.status).toBe('applied');
      expect(m.events.find((e) => e.kind === 'apply')?.detail).toBe(`greenhouse ${atsUrl(FIX.greenhouse)} ${done.attempt_id}`);
      // This mission's entries only: other specs on the apply server (apply-agent) add their own.
      const audit = await (await request.get('/api/audit-log?kind=apply')).json();
      const mine = audit.entries.filter((e) => e.target === apps.greenhouse);
      expect(mine).toHaveLength(1);
      expect(mine[0].outcome).toBe('ok');
      expect(JSON.stringify(mine[0])).not.toMatch(/@/);
      // A second auto-apply for the same mission is refused (once the finished session left the slot).
      await waitIdle(request);
      const again = await applyApi.start(request, apps.greenhouse);
      expect(again.status()).toBe(409);
      expect((await again.json()).code).toBe('already_submitted');
      expect(await atsSubmissions(request)).toHaveLength(1);
    });
  });

  // Every other case has its own session: a failure in one never skips the next.
  test.describe('One session per case', () => {
    test.beforeEach(async ({ request }) => {
      await cancelLeftover(request);
      await resetAts(request);
    });

    test.afterEach(async ({ request }) => {
      await cancelLeftover(request);
    });

    test('4. A site validation error (4005), and Submits at least 10 s apart: the phone is fixed, the second Submit confirms, two submissions', async ({ page, request }) => {
      await need(request, ['invalid']);
      await page.setViewportSize({ width: 1440, height: 900 });
      await resetAts(request);
      await openResumes(page, apps.invalid);
      await startFromMenu(page, apps.invalid);
      let snap = await waitForState(request, ['review', 'needs_input']);
      snap = await resolveBlocking(request, snap);
      expect(await atsSubmissions(request)).toEqual([]);
      await card(page).getByTestId('apply-submit').click();

      snap = await waitForState(request, 'needs_input', { timeout: 70_000 });
      expect(await atsSubmissions(request)).toHaveLength(1);
      const phone = snap.fields.find((f) => f.key === 'phone');
      expect(phone).toMatchObject({ status: 'site_error', site_error: 'Phone number is invalid.', blocking: true });
      const banner = card(page).getByTestId('apply-site-errors');
      await expect(banner).toHaveAttribute('role', 'alert');
      await expect(banner).toContainText('The site asked for changes:');
      await expect(banner).toContainText('Phone number is invalid.');
      await expect(fieldRow(page, 'phone').locator('.field-error')).toHaveText('Phone number is invalid.');
      await expect(fieldRow(page, 'phone').locator(':focus')).toHaveCount(1);

      // Fix the phone (as the user), then press Submit at once: the 10 s spacing holds.
      const fixed = await applyApi.overrides(request, snap.session_id, snap.review_rev, [{ field_id: phone.id, action: 'set', value: JORDAN.phone }]);
      expect(fixed.ok()).toBeTruthy();
      snap = await fixed.json();
      expect(snap.state).toBe('review');
      expect(snap.cooldown_until_ms).toBeGreaterThan(Date.now());
      const early = await applyApi.submit(request, snap.session_id, snap.review_rev);
      expect(early.status()).toBe(429);
      const body = await early.json();
      expect(body.code).toBe('cooldown');
      expect(body.retry_after_ms).toBeGreaterThan(0);
      expect(body.retry_after_ms).toBeLessThanOrEqual(10_000);
      await expect(card(page).getByTestId('apply-submit-reason')).toHaveText(/^You can submit again in ([1-9]|10) s\.$/);
      // aria-disabled during the gap: force the press (Playwright would otherwise wait the gap out).
      await card(page).getByTestId('apply-submit').click({ force: true });
      await page.waitForTimeout(500);
      expect(await atsSubmissions(request), 'a Submit inside the 10 s gap sends nothing').toHaveLength(1);

      await waitCooldown(request);
      await expect(card(page).getByTestId('apply-submit-reason')).toHaveText('Nothing is sent until you press this.');
      await card(page).getByTestId('apply-submit').click();
      await waitForState(request, 'submitted', { timeout: 70_000 });
      await expect(card(page).getByTestId('apply-success')).toContainText('Application sent to Demo Robotics');
      const subs = await atsSubmissions(request);
      expect(subs).toHaveLength(2);
      expect(subs[1].fields.phone).toBe(JORDAN.phone);
    });

    test('5a. Hand-off on a CAPTCHA (4002): the message, Continue while still blocked, the 3 s gap, then Continue after the user is done', async ({ page, request }) => {
      await need(request, ['captcha']);
      await page.setViewportSize({ width: 1440, height: 900 });
      await resetAts(request);
      await openResumes(page, apps.captcha);
      await startFromMenu(page, apps.captcha);
      let snap = await waitForState(request, 'handoff');
      expect(snap.handoff).toMatchObject({ reason: 'captcha', submit_clicked: false });
      const alert = card(page).getByTestId('apply-handoff');
      await expect(alert).toHaveAttribute('role', 'alert');
      await expect(alert).toContainText("This site wants you to prove you're human. Complete the check in the auto-apply window yourself. Bullmastiff never solves these.");
      await expect(alert).toContainText("Brave is waiting for you. When you're done there, press Continue.");
      const buttons = card(page).locator('.confirm-row button');
      await expect(card(page).getByTestId('apply-continue')).toHaveClass(/primary/);
      await expect(buttons.last()).toHaveText('Continue');

      // Continue with the CAPTCHA still there: still handoff; a second Continue within 3 s is 429.
      // Wait for the UI's own rescan to land first, so the API call below is the second one.
      const [first] = await Promise.all([page.waitForResponse((r) => /\/rescan$/.test(new URL(r.url()).pathname)), card(page).getByTestId('apply-continue').click()]);
      expect(first.status()).toBe(200);
      snap = await waitForState(request, 'handoff');
      expect(snap.handoff.reason).toBe('captcha');
      const quick = await applyApi.rescan(request, snap.session_id);
      expect(quick.status()).toBe(429);
      expect((await quick.json()).code).toBe('cooldown');

      // The user completes the check in Brave; Continue fills the form.
      await hand(request, { action: 'clear_captcha', path: `/ats/${FIX.captcha}` });
      await waitCooldown(request);
      await page.waitForTimeout(3_100);
      await card(page).getByTestId('apply-continue').click();
      snap = await waitForState(request, ['review', 'needs_input']);
      expect(snap.fields.find((f) => f.key === 'first_name')).toMatchObject({ value: JORDAN.first, status: 'filled' });
      expect(await atsSubmissions(request)).toEqual([]);

      // Cancel: nothing sent, the mission unchanged.
      await card(page).locator('.confirm-row').getByTestId('apply-cancel').click();
      await expect(page.getByLabel('Messages')).toContainText('Auto-apply cancelled. Nothing was sent.');
      expect((await snapshotOf(request)).state).toBe('cancelled');
      expect(await atsSubmissions(request)).toEqual([]);
      expect((await mission(request, apps.captcha)).status).toBe('generated');
    });

    test('5b. Sent by hand in Brave during a hand-off: "You sent it in Brave" asks "Mark as Applied?" and marks only on the click', async ({ page, request }) => {
      await need(request, ['captcha']);
      await page.setViewportSize({ width: 1440, height: 900 });
      await resetAts(request);
      await openResumes(page, apps.captcha);
      await startFromMenu(page, apps.captcha);
      await waitForState(request, 'handoff');
      expect(await atsSubmissions(request)).toEqual([]);
      // The user completes the CAPTCHA and presses the site's own submit button in Brave.
      await hand(request, { action: 'clear_captcha', path: `/ats/${FIX.captcha}` });
      await hand(request, { action: 'submit', path: `/ats/${FIX.captcha}` });
      const done = await waitForState(request, 'submitted', { timeout: 30_000 });
      expect(done.result.submitted_by).toBe('you_in_brave');
      expect(await atsSubmissions(request)).toHaveLength(1);
      await expect(card(page)).toContainText('You sent it in Brave');
      // The user decided: ask, never mark on our own.
      await expect(card(page)).toContainText(PENDING_UI.markAppliedQuestion);
      await expect(card(page)).not.toContainText('Marked Applied in your Pipeline');
      await page.waitForTimeout(1_000);
      expect((await mission(request, apps.captcha)).status, 'not marked before the answer').toBe('generated');
      await card(page).getByTestId(PENDING_UI.markApplied).click();
      await expect.poll(async () => (await mission(request, apps.captcha)).status).toBe('applied');
      await expect(card(page)).toContainText('Marked Applied in your Pipeline');
      expect(await atsSubmissions(request), 'the app sent nothing of its own').toHaveLength(1);
    });

    test('5c. Hand-off on a sign-in (4003): no field is filled, then Continue after the user signed in fills the form', async ({ page, request }) => {
      await need(request, ['login']);
      await page.setViewportSize({ width: 1440, height: 900 });
      await resetAts(request);
      await openResumes(page, apps.login);
      await startFromMenu(page, apps.login);
      let snap = await waitForState(request, 'handoff');
      expect(snap.handoff.reason).toBe('login');
      expect(snap.handoff.message).toBe("This listing asks you to sign in. Sign in in the auto-apply window (it's a separate browser profile just for auto-apply), then press Continue. Bullmastiff never creates accounts or types passwords.");
      expect(snap.fields.filter((f) => f.status === 'filled')).toEqual([]);
      await expect(card(page).getByTestId('apply-handoff')).toContainText('This listing asks you to sign in.');
      await hand(request, { action: 'sign_in', path: '/ats/greenhouse/demo-robotics/login' });
      await page.waitForTimeout(3_100);
      await card(page).getByTestId('apply-continue').click();
      snap = await waitForState(request, ['review', 'needs_input']);
      expect(snap.fields.find((f) => f.key === 'email')).toMatchObject({ value: JORDAN.email, status: 'filled' });
      expect(await atsSubmissions(request)).toEqual([]);
    });

    test('5d. Hand-off on an unknown required element (Lever 0002): the message names it', async ({ page, request }) => {
      await need(request, ['leverUnknown']);
      await page.setViewportSize({ width: 1440, height: 900 });
      await resetAts(request);
      await openResumes(page, apps.leverUnknown);
      await startFromMenu(page, apps.leverUnknown);
      const snap = await waitForState(request, 'handoff');
      expect(snap.handoff.reason).toBe('unknown_element');
      expect(snap.handoff.message).toBe('The form has a part Bullmastiff doesn\'t recognise: "Describe your ideal team". Fill it in the auto-apply window, then press Continue.');
      await expect(card(page).getByTestId('apply-handoff')).toContainText('Describe your ideal team');
      expect(await atsSubmissions(request)).toEqual([]);
    });

    test('5e. The domain guard: a listing that moves to another host (4006) hands off and nothing is filled there', async ({ page, request }) => {
      await need(request, ['moved']);
      await page.setViewportSize({ width: 1440, height: 900 });
      await resetAts(request);
      await openResumes(page, apps.moved);
      await startFromMenu(page, apps.moved);
      const snap = await waitForState(request, 'handoff');
      expect(snap.handoff.reason).toBe('off_domain');
      expect(snap.handoff.message).toBe(`The page moved to localhost:${FIXTURE_PORT}, outside 127.0.0.1:${FIXTURE_PORT}. Bullmastiff stopped filling. Go back in the browser, then press Continue, or Cancel.`);
      expect(snap.fields.filter((f) => f.status === 'filled')).toEqual([]);
      await page.waitForTimeout(2_000);
      const log = await atsLog(request);
      expect(log.touches, 'no value typed on the other host').toEqual([]);
      expect(log.submissions).toEqual([]);
    });

    test('5f. The domain guard while in review: the page leaves the ATS host, the watcher hands off, and nothing is filled or sent there', async ({ page, request }) => {
      await need(request, ['ashby']);
      await page.setViewportSize({ width: 1440, height: 900 });
      await resetAts(request);
      await openResumes(page, apps.ashby);
      await startFromMenu(page, apps.ashby);
      let snap = await waitForState(request, ['review', 'needs_input']);
      await hand(request, { action: 'navigate', to: `${OFFSITE_ORIGIN}/ats/offsite/careers`, path: '/ats/ashby/' });
      snap = await waitForState(request, 'handoff', { timeout: 15_000 });
      expect(snap.handoff.reason).toBe('off_domain');
      // An override now must not type into the other host's form.
      const f = snap.fields.find((x) => x.key === 'custom_question') ?? snap.fields[0];
      await applyApi.overrides(request, snap.session_id, snap.review_rev, [{ field_id: f.id, action: 'set', value: USER_ANSWERS.custom_question }]);
      await page.waitForTimeout(2_000);
      const log = await atsLog(request);
      expect(log.touches).toEqual([]);
      expect(log.submissions).toEqual([]);
    });

    test('6. Cancel during filling: cancelled, "Nothing was sent.", no submission, status unchanged', async ({ page, request }) => {
      await need(request, ['lever']);
      await page.setViewportSize({ width: 1440, height: 900 });
      await resetAts(request);
      await openResumes(page, apps.lever);
      await startFromMenu(page, apps.lever);
      // As early as the card offers it: in the progress view (or the footer, if filling already ended).
      await card(page).getByTestId('apply-cancel').first().click();
      await expect(page.getByLabel('Messages')).toContainText('Auto-apply cancelled. Nothing was sent.');
      const attempts = await applyApi.attempts(request, apps.lever);
      expect(attempts[0].state).toBe('cancelled');
      expect((await snapshotOf(request)).state).toBe('cancelled');
      await page.waitForTimeout(2_000);
      expect(await atsSubmissions(request)).toEqual([]);
      expect((await mission(request, apps.lever)).status).toBe('generated');
    });

    test('7a. Lever: the Kubernetes question and the consent are left for the user, never chosen; then success', async ({ page, request }) => {
      await need(request, ['lever']);
      await page.setViewportSize({ width: 1440, height: 900 });
      await resetAts(request);
      await openResumes(page, apps.lever);
      await startFromMenu(page, apps.lever);
      let snap = await waitForState(request, ['review', 'needs_input']);
      const k8s = snap.fields.find((f) => /Kubernetes/.test(f.label));
      expect(k8s).toMatchObject({ key: 'custom_choice', source: 'needs_you', status: 'needs_input', value: '', blocking: true });
      const consent = snap.fields.find((f) => f.key === 'consent');
      expect(consent).toMatchObject({ source: 'needs_you', status: 'needs_input', blocking: true });
      expect(consent.value === '' || consent.value === 'false').toBe(true);
      expect(snap.fields.find((f) => f.key === 'full_name')).toMatchObject({ value: JORDAN.name, source: 'profile' });
      await expect(fieldRow(page, 'consent').getByTestId('apply-field-source')).toHaveText('Needs you');
      expect(await atsSubmissions(request)).toEqual([]);
      snap = await resolveBlocking(request, snap);
      await card(page).getByTestId('apply-submit').click();
      await waitForState(request, 'submitted', { timeout: 70_000 });
      const subs = await atsSubmissions(request);
      expect(subs).toHaveLength(1);
      expect(subs[0].fields).toMatchObject({ name: JORDAN.name, email: JORDAN.email, 'consent[store]': 'true', 'cards[demo-card-1][field1]': 'No' });
    });

    for (const [key, label] of [['ashby', 'Ashby'], ['workable', 'Workable']]) {
      test(`7${key === 'ashby' ? 'b' : 'c'}. ${label}: fill, review, success`, async ({ page, request }) => {
        await need(request, [key]);
        await page.setViewportSize({ width: 1440, height: 900 });
        await resetAts(request);
        await openResumes(page, apps[key]);
        const menu = await openApplyMenu(page, apps[key]);
        await expect(menu.getByTestId('apply-auto')).toHaveText(`Auto-apply on ${label}`);
        await menu.getByTestId('apply-auto').click();
        let snap = await waitForState(request, ['review', 'needs_input']);
        expect(snap.ats_label).toBe(label);
        expect(snap.fields.find((f) => f.key === 'email')).toMatchObject({ value: JORDAN.email, source: 'profile' });
        expect(snap.fields.find((f) => f.key === 'resume')).toMatchObject({ source: 'resume', status: 'filled' });
        if (key === 'ashby') expect(snap.fields.find((f) => f.key === 'location')).toMatchObject({ control: 'combobox', value: JORDAN.location });
        if (key === 'workable') expect(snap.fields.find((f) => f.key === 'needs_sponsorship')).toMatchObject({ source: 'preference', value: 'No' });
        expect(await atsSubmissions(request)).toEqual([]);
        snap = await resolveBlocking(request, snap);
        await card(page).getByTestId('apply-submit').click();
        await waitForState(request, 'submitted', { timeout: 70_000 });
        await expect(card(page).getByTestId('apply-success')).toContainText('Application sent to Demo Robotics');
        expect(await atsSubmissions(request)).toHaveLength(1);
        expect((await mission(request, apps[key])).status).toBe('applied');
      });
    }

    test('8. An unsupported mission: "Auto-apply: not available for this site", and Copy application details works', async ({ page, request }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const res = await request.post('/api/runs', { data: { url: `${FIXTURE_ORIGIN}/jsonld.html` } });
      const { run_id } = await res.json();
      await expect.poll(async () => (await (await request.get(`/api/runs/${run_id}`)).json()).status, { timeout: 150_000 }).toBe('done');
      const appId = (await (await request.get(`/api/runs/${run_id}`)).json()).app_id;
      await openResumes(page, appId);
      const menu = await openApplyMenu(page, appId);
      const auto = menu.getByTestId('apply-auto');
      await expect(auto).toHaveText('Auto-apply: not available for this site');
      await expect(auto).toHaveAttribute('aria-disabled', 'true');
      await expect(menu.getByTestId('apply-open-listing')).toBeVisible();
      await menu.getByTestId('apply-copy-details').click();
      const panel = page.getByTestId('apply-details-panel');
      await expect(panel).toBeVisible();
      await panel.getByRole('button', { name: 'Copy Email' }).click();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(JORDAN.email);
      await expect(page.locator('#sr-status')).toContainText('Copied Email');
      expect(await atsSubmissions(request)).toEqual([]);
    });
  });
});
