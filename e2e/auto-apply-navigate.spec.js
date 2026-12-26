// The navigator (src/apply/navigate.rs) in a real browser: from a listing to its form, and forms built
// from custom controls. The fake ATS pages under /ats/generic, the scripted Claude (RESUME_FAKE_ASSISTANT)
// and the fictional Jordan Sample only. Every trap on these pages leads to a sign-in page, so a wrong
// press shows up as a `login` hand-off.
import { test, expect } from '@playwright/test';
import {
  APPLY_BASE, APPLY_E2E, APPLY_PENDING, JORDAN, applyApi, atsSubmissions, buildMission, cancelLeftover, card, ensureApplyReady, hand, openApplyMenu, openResumes, resetAts,
  resolveBlocking, trackSession, waitCooldown, waitForState,
} from './apply.helpers.js';

const G = 'generic/demo-robotics/';
const byLabel = (snap, label) => snap.fields.find((f) => f.label.includes(label));

async function go(request, path) {
  const res = await applyApi.start(request, await buildMission(request, `${G}${path}`));
  expect(res.status(), await res.text()).toBe(202);
  trackSession(await res.json());
  return waitForState(request, ['needs_input', 'review', 'handoff', 'failed'], { timeout: 90_000 });
}

/** The user's one Submit; the single submission's fields. */
async function send(request, snap) {
  expect(await atsSubmissions(request), 'nothing sent before Submit').toEqual([]);
  const ready = await resolveBlocking(request, snap);
  await waitCooldown(request);
  const res = await applyApi.submit(request, ready.session_id, ready.review_rev);
  expect(res.ok(), await res.text()).toBeTruthy();
  await waitForState(request, 'submitted');
  const subs = await atsSubmissions(request);
  expect(subs).toHaveLength(1);
  return subs[0].fields;
}

test.describe('Auto-apply finds its way to the form', () => {
  test.fixme(!APPLY_E2E, APPLY_PENDING);
  test.use({ baseURL: APPLY_BASE });
  test.setTimeout(240_000);

  test.beforeAll(async ({ request }) => {
    await resetAts(request);
    await ensureApplyReady(request);
    expect((await request.put('/api/apply/fill-all', { data: { enabled: false } })).ok()).toBeTruthy();
  });
  test.beforeEach(async ({ request }) => {
    await cancelLeftover(request);
    await resetAts(request);
  });
  test.afterAll(async ({ request }) => cancelLeftover(request));

  test('1. Apply, then "Apply manually" in the dialog; every custom control is read, filled and sent once', async ({ page, request }) => {
    const snap = await go(request, 'job-dialog');
    expect(snap.handoff, JSON.stringify(snap.handoff)).toBeNull();
    expect(snap.trail.map((t) => t.text)).toEqual(['Pressed "Apply now"', 'Pressed "Apply manually"']);
    expect(byLabel(snap, 'Phone'), 'the closed section was opened').toMatchObject({ value: JORDAN.phone, status: 'filled' });
    expect(byLabel(snap, 'What do you enjoy building?')).toMatchObject({ control: 'textarea', required: true });
    expect(byLabel(snap, 'How did you hear').options.map((o) => o.label)).toEqual(['Job board', 'Referral', 'Event']);
    expect(byLabel(snap, 'Preferred office').options.map((o) => o.label)).toEqual(['Springfield', 'Remote']);
    expect(byLabel(snap, 'visa sponsorship')).toMatchObject({ control: 'radio', value: 'No' });
    expect(byLabel(snap, 'Keep my details')).toMatchObject({ control: 'checkbox' });

    await openResumes(page, snap.app_id);
    await (await openApplyMenu(page, snap.app_id)).getByTestId('apply-auto').click();
    await expect(card(page).getByTestId('apply-trail')).toContainText('Found the form in 2 steps');

    // A choice in the react-select style box stays, though its input is empty.
    let now = await applyApi.session(request, snap.session_id);
    const set = await applyApi.overrides(request, now.session_id, now.review_rev, [{ field_id: byLabel(now, 'Preferred office').id, action: 'set', value: 'Remote' }]);
    expect(set.ok(), await set.text()).toBeTruthy();
    now = await set.json();
    expect(byLabel(now, 'Preferred office')).toMatchObject({ value: 'Remote', status: 'filled' });
    const posted = await send(request, now);
    expect(posted).toMatchObject({ full_name: JORDAN.name, email: JORDAN.email, phone: JORDAN.phone, visa: 'No', office: 'Remote' });
    expect(posted.enjoy.trim().length).toBeGreaterThan(10);
    expect(['Job board', 'Referral', 'Event']).toContain(posted.source);
    expect(posted.resume).toMatch(/\.pdf$/);
  });

  test('2. An oddly worded way: Claude picks it and says why; an application without a form element is filled and sent', async ({ request }) => {
    const snap = await go(request, 'job-worded');
    expect(snap.handoff, JSON.stringify(snap.handoff)).toBeNull();
    expect(snap.trail).toEqual([{ text: 'Pressed "Become a candidate"', why: 'It leads to the application form.' }]);
    expect(await send(request, snap)).toMatchObject({ full_name: JORDAN.name, email: JORDAN.email, phone: JORDAN.phone });
  });

  test("3. A listing that embeds its job board's form opens that form", async ({ request }) => {
    const snap = await go(request, 'job-embed');
    expect(snap.handoff, JSON.stringify(snap.handoff)).toBeNull();
    expect(snap).toMatchObject({ ats: 'greenhouse', trail: [{ text: 'The form is on Greenhouse' }] });
    expect(snap.fields.find((f) => f.key === 'email')).toMatchObject({ value: JORDAN.email, status: 'filled' });
    expect(await atsSubmissions(request)).toEqual([]);
  });

  test('5. A check in front of the form: handed over, then auto-apply carries on without Continue', async ({ page, request }) => {
    let snap = await go(request, 'job-check');
    expect(snap).toMatchObject({ state: 'handoff', handoff: { reason: 'captcha', submit_clicked: false }, fields: [] });
    await openResumes(page, snap.app_id);
    await (await openApplyMenu(page, snap.app_id)).getByTestId('apply-auto').click();
    await expect(card(page).getByTestId('apply-handoff')).toContainText("Auto-apply carries on when you're done.");
    // Continue with the check still there changes nothing.
    const still = await applyApi.rescan(request, snap.session_id);
    expect(await still.json()).toMatchObject({ state: 'handoff', handoff: { reason: 'captcha' } });
    await hand(request, { action: 'clear_captcha', path: `/ats/${G}job-check` });
    snap = await waitForState(request, ['review', 'needs_input']);
    expect(byLabel(snap, 'Full name')).toMatchObject({ value: JORDAN.name, status: 'filled' });
    expect(await atsSubmissions(request)).toEqual([]);
  });

  test('4. A closed job: nothing is pressed or sent', async ({ request }) => {
    const snap = await go(request, 'job-nowhere');
    expect(snap.trail).toEqual([]);
    expect(await atsSubmissions(request)).toEqual([]);
  });
});
