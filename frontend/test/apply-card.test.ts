// add-auto-apply B3 (design D18, D19, D20, D21, D32): the review card. Each contract snapshot renders
// its view; the footer is the confirm standard (question, ghost Cancel, primary Submit last); a blocked
// Submit sends nothing and moves focus; conflicts reload; the fact guard is shown inline; Esc keeps the
// session; Mark as Applied only on its click; and the D32 warning before a second application.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Application, ApplySnapshot, MissionApply } from '../src/api';
import { applySession, applyStore } from '../src/lib/apply-store';
import { applyBrowser } from '../src/lib/browser-name';
import { toasts } from '../src/lib/toast';
import '../src/stages/resumes/hud-apply-card';
import type { HudApplyCard } from '../src/stages/resumes/hud-apply-card';
import { applyContract } from './apply-contract';
import { deep, deepAll, fakeFetch as rawFakeFetch, until } from './fake-fetch';
import { ensureSrStatus, settle, srStatus } from './helpers';

/** fakeFetch, counting only API calls (sl-icon fetches its SVGs through fetch too). */
function fakeFetch(routes: Parameters<typeof rawFakeFetch>[0]) {
  const f = rawFakeFetch(routes);
  return {
    get calls() {
      return f.calls.filter((c) => c.path.startsWith('/api/'));
    },
  };
}

class NoES {
  addEventListener(): void {}
  close(): void {}
}

const snap = (name: string) => applyContract<ApplySnapshot>(name);
const APP = { id: 'demo-robotics-frontend-engineer', job: 'Demo Robotics Frontend Engineer', status: 'generated', report: { source: { url: 'https://job-boards.greenhouse.io/demo-robotics/jobs/4001' } } } as unknown as Application;
const missionDoc = () => applyContract<{ missions: MissionApply[] }>('missions.json').missions;

let card: HudApplyCard;
const root = () => card.shadowRoot!;
const q = <T extends HTMLElement = HTMLElement>(sel: string) => root().querySelector<T>(sel);
const qa = (sel: string) => [...root().querySelectorAll<HTMLElement>(sel)];
const text = () => root().textContent?.replace(/\s+/g, ' ') ?? '';
/** Visible primaries in the card (plain buttons and primary busy buttons). */
// The one call to action: a primary or a solid intent (button-intents: Submit and Mark as applied are solid green).
const primaries = () => [...qa('.btn.primary'), ...qa('.btn.solid'), ...qa('hud-busy-button[variant="primary"]')];

async function mountWith(s: ApplySnapshot | null): Promise<void> {
  if (s) applyStore.track(s);
  card = document.createElement('hud-apply-card') as HudApplyCard;
  document.body.append(card);
  await card.updateComplete;
  if (s) card.show();
  await settle(card);
}

beforeEach(() => {
  vi.stubGlobal('EventSource', NoES);
  // A user whose auto-apply browser is Brave (desktop-first-run D6); browser-name.test.ts covers others.
  applyBrowser.set({ name: 'Brave' });
  applyStore.reset();
  ensureSrStatus();
  toasts.items.set([]);
});

afterEach(() => {
  applyStore.reset();
  applyBrowser.set(null);
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('each snapshot renders its view (D18)', () => {
  it('detecting: the progress view with five steps and Cancel', async () => {
    await mountWith(snap('start-response.json'));
    const p = q('[data-testid="apply-progress"]')!;
    expect(p.getAttribute('role')).toBe('status');
    expect(p.getAttribute('aria-busy')).toBe('true');
    expect(p.textContent).toContain('Starting Brave');
    expect(p.textContent).toContain('Watch it fill in the Brave window. Nothing is sent until you press Submit.');
    expect(q('[data-testid="apply-cancel"]')?.textContent?.trim()).toBe('Cancel');
    expect(text()).toContain('Your details go only to job-boards.greenhouse.io/demo-robotics');
  });

  it('needs_input: the header strip, the grouped fields with sources, and the summary', async () => {
    await mountWith(snap('session-needs-input.json'));
    expect(q('[data-testid="apply-fields"]')).toBeTruthy();
    expect(text()).toContain('10 filled · 2 need you · 1 skipped');
    expect(qa('section.panel h3').map((h) => h.textContent?.trim())).toEqual(['About you', 'Links', 'Documents', 'Questions', 'Eligibility and pay', 'Voluntary self-identification']);
    const row = (key: string) => q(`[data-testid="apply-field"][data-field-key="${key}"]`)!;
    expect(row('first_name').querySelector('[data-testid="apply-field-source"]')?.textContent?.trim()).toBe('Profile');
    expect(row('notice_period').getAttribute('data-blocking')).toBe('true');
    expect(row('notice_period').textContent).toContain('Required');
    expect(row('custom_question').querySelector('[data-testid="apply-accept-draft"]')).toBeTruthy();
    expect(row('eeo_gender').querySelector('[data-testid="apply-decline"]')).toBeTruthy();
    expect(row('work_authorized').textContent, 'a choice shows its option label').toContain('Yes');
    expect(q('[data-testid="apply-recheck"]')).toBeTruthy();
    expect(q('[data-testid="apply-show-browser"]')).toBeTruthy();
    expect(qa('hud-chip').some((c) => c.textContent?.trim() === 'Greenhouse')).toBe(true);
  });

  it('handoff: the alert with the D21 message, then Cancel and Continue (primary, last)', async () => {
    await mountWith(snap('session-handoff.json'));
    const alert = q('[data-testid="apply-handoff"]')!;
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain("This site wants you to prove you're human.");
    expect(alert.textContent).toContain("Brave is waiting for you. Auto-apply carries on when you're done.");
    const buttons = qa('.confirm-row button');
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Cancel', 'Continue']);
    expect(buttons[1]!.classList.contains('primary')).toBe(true);
    expect(primaries()).toHaveLength(1);
  });

  it('a sign-in, or a check after the Submit click, still asks for Continue', async () => {
    const s = snap('session-handoff.json');
    await mountWith({ ...s, handoff: { ...s.handoff!, submit_clicked: true } });
    expect(q('[data-testid="apply-handoff"]')!.textContent).toContain("When you're done there, press Continue.");
    applyStore.track({ ...s, event_seq: s.event_seq + 1, handoff: { ...s.handoff!, reason: 'login' } });
    await settle(card);
    expect(q('[data-testid="apply-handoff"]')!.textContent).toContain("When you're done there, press Continue.");
  });

  it("a CAPTCHA on the form: says so, offers the window, and Submit sends nothing until it's done", async () => {
    const f = fakeFetch({});
    const s = { ...snap('session-review.json'), captcha_waiting: true, can_submit: false };
    await mountWith(s);
    expect(q('[data-testid="apply-captcha"]')!.getAttribute('role')).toBe('alert');
    expect(q('[data-testid="apply-captcha-show"]')?.textContent?.trim()).toBe('Show the CAPTCHA');
    const submit = q<HTMLButtonElement>('[data-testid="apply-submit"]')!;
    expect(submit.getAttribute('aria-disabled')).toBe('true');
    expect(q('[data-testid="apply-submit-reason"]')?.textContent?.trim()).toBe('Complete the CAPTCHA in the Brave window first.');
    submit.click();
    await settle(card);
    expect(f.calls.filter((c) => c.method === 'POST')).toEqual([]);
    applyStore.track({ ...s, event_seq: s.event_seq + 1, captcha_waiting: false, can_submit: true });
    await settle(card);
    expect(q('[data-testid="apply-captcha"]')).toBeNull();
    expect(q('[data-testid="apply-submit"]')!.getAttribute('aria-disabled')).toBe('false');
  });

  it('failed: hud-error with the message and Retry, Show in Brave and Close Brave', async () => {
    await mountWith(snap('session-failed.json'));
    const err = q('[data-testid="apply-error"]')!;
    expect(err.getAttribute('message')).toBe("The listing didn't finish loading in 45 seconds.");
    expect(err.hasAttribute('no-retry')).toBe(false);
    expect(q('[data-testid="apply-close-brave"]')?.textContent?.trim()).toBe('Close Brave');
  });

  it('submitted by the app: sent, Marked Applied, the screenshot, Open Pipeline and Done (primary)', async () => {
    await mountWith(snap('session-submitted.json'));
    const ok = q('[data-testid="apply-success"]')!;
    expect(ok.textContent).toContain('Application sent to Demo Robotics');
    expect(ok.textContent).toContain('Marked Applied in your Pipeline');
    const img = q<HTMLImageElement>('[data-testid="apply-screenshot"]')!;
    expect(img.getAttribute('alt')).toBe('Confirmation page from Greenhouse');
    expect(img.getAttribute('src')).toBe('/api/apply/attempts/ap-1765100000000-3fa9c1/screenshot');
    expect(primaries().map((b) => b.textContent?.trim())).toEqual(['Done']);
  });

  it('sent in Brave: "Mark as Applied?" with Not now and Mark as Applied (last); marks only on the click', async () => {
    const s = snap('session-you-in-brave.json');
    const marked = { ...s, result: { ...s.result!, applied: true, needs_mark_applied: false } };
    const f = fakeFetch({ [`POST /api/apply/sessions/${s.session_id}/mark-applied`]: () => marked });
    await mountWith(s);
    expect(text()).toContain('You sent it in Brave');
    expect(text()).toContain('Mark as Applied?');
    expect(text()).not.toContain('Marked Applied in your Pipeline');
    const row = qa('.confirm-row button').map((b) => b.dataset.testid);
    expect(row).toEqual(['apply-mark-not-now', 'apply-mark-applied']);
    expect(primaries()).toHaveLength(1);
    expect(f.calls).toHaveLength(0);
    q('[data-testid="apply-mark-applied"]')!.click();
    await until(() => expect(text()).toContain('Marked Applied in your Pipeline'));
    expect(f.calls.map((c) => c.path)).toEqual([`/api/apply/sessions/${s.session_id}/mark-applied`]);
  });

  it('sent in Brave, Not now: closes the card, sends nothing', async () => {
    const f = fakeFetch({});
    await mountWith(snap('session-you-in-brave.json'));
    q('[data-testid="apply-mark-not-now"]')!.click();
    await settle(card);
    expect(card.open).toBe(false);
    expect(f.calls).toHaveLength(0);
  });

  it('site errors: the banner (role alert) and the field error, focus on the row', async () => {
    await mountWith(snap('session-site-errors.json'));
    const banner = q('[data-testid="apply-site-errors"]')!;
    expect(banner.getAttribute('role')).toBe('alert');
    expect(banner.textContent).toContain('The site asked for changes:');
    expect(banner.textContent).toContain('Phone number is invalid.');
    const row = q('[data-testid="apply-field"][data-field-key="phone"]')!;
    expect(row.querySelector('.field-error')?.textContent?.trim()).toBe('Phone number is invalid.');
    await until(() => expect(row.contains(root().activeElement)).toBe(true));
  });
});

describe('the footer (D18.5): the confirm standard and the one click', () => {
  it('question, ghost Cancel, primary Submit last; one primary', async () => {
    await mountWith(snap('session-review.json'));
    const row = q('.confirm-row')!;
    expect(row.querySelector('.q')?.textContent?.trim()).toBe('Submit this application to Demo Robotics on Greenhouse?');
    const buttons = [...row.querySelectorAll<HTMLButtonElement>('button')];
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Cancel', 'Submit application to Demo Robotics']);
    expect(buttons[0]!.classList.contains('ghost')).toBe(true);
    expect(buttons[1]!.classList.contains('success')).toBe(true);
    expect(buttons[1]!.classList.contains('solid')).toBe(true);
    expect(buttons[1]!.getAttribute('aria-disabled')).toBe('false');
    expect(q('[data-testid="apply-submit-reason"]')?.textContent?.trim()).toBe('Nothing is sent until you press this.');
    expect(primaries()).toHaveLength(1);
  });

  it('a blocked Submit sends nothing and moves focus to the first blocking row', async () => {
    const f = fakeFetch({});
    await mountWith(snap('session-needs-input.json'));
    const submit = q<HTMLButtonElement>('[data-testid="apply-submit"]')!;
    expect(submit.getAttribute('aria-disabled')).toBe('true');
    expect(submit.disabled, 'still focusable').toBe(false);
    expect(q('[data-testid="apply-submit-reason"]')?.textContent?.trim()).toBe('2 field(s) need you before you can submit.');
    submit.click();
    await settle(card);
    expect(f.calls.filter((c) => c.method === 'POST')).toEqual([]);
    const first = q('[data-blocking="true"]')!;
    expect(first.dataset.fieldId).toBe('f10');
    await until(() => expect(first.contains(root().activeElement)).toBe(true));
  });

  it('in review, Submit posts once with the review_rev the user saw', async () => {
    const s = snap('session-review.json');
    const f = fakeFetch({ [`POST /api/apply/sessions/${s.session_id}/submit`]: () => ({ status: 202, body: snap('submit-response.json') }) });
    await mountWith(s);
    q<HTMLButtonElement>('[data-testid="apply-submit"]')!.click();
    await until(() => expect(f.calls.some((c) => c.path.endsWith('/submit'))).toBe(true));
    const sub = f.calls.filter((c) => c.path.endsWith('/submit'));
    expect(sub).toHaveLength(1);
    expect(sub[0]!.body).toEqual({ review_rev: 3, confirm: true });
    await until(() => expect(q('[data-testid="apply-progress"]')).toBeTruthy());
    expect(text()).toContain("Sending… you can't cancel now");
  });

  it('rev_conflict and form_changed reload the snapshot; nothing is clicked twice', async () => {
    const s = snap('session-review.json');
    const changed = { ...s, review_rev: 5, fields: s.fields.map((x) => (x.key === 'email' ? { ...x, value: 'jordan.s@example.com', source: 'browser' as const } : x)) };
    let n = 0;
    const f = fakeFetch({
      [`POST /api/apply/sessions/${s.session_id}/submit`]: () =>
        ++n === 1
          ? { status: 409, body: { error: 'The form changed.', code: 'rev_conflict', review_rev: 4 } }
          : { status: 409, body: { error: 'Some values changed in Brave.', code: 'form_changed', session: changed } },
      [`GET /api/apply/sessions/${s.session_id}`]: () => ({ ...s, review_rev: 4 }),
    });
    await mountWith(s);
    q<HTMLButtonElement>('[data-testid="apply-submit"]')!.click();
    await until(() => expect(applySession.get()?.review_rev).toBe(4));
    expect(f.calls.some((c) => c.method === 'GET')).toBe(true);
    await until(() => expect(q<HTMLButtonElement>('[data-testid="apply-submit"]')?.getAttribute('aria-busy')).not.toBe('true'));
    q<HTMLButtonElement>('[data-testid="apply-submit"]')!.click();
    await until(() => expect(applySession.get()?.review_rev).toBe(5));
    await settle(card);
    const email = q('[data-testid="apply-field"][data-field-key="email"]')!;
    expect(email.querySelector('[data-testid="apply-field-source"]')?.textContent?.trim()).toBe('Changed in Brave');
    expect(text()).toMatch(/press Submit again/i);
  });

  it('the cooldown: the reason counts down and Submit sends nothing meanwhile', async () => {
    const s = { ...snap('session-review.json'), cooldown_until_ms: Date.now() + 6_000 };
    const f = fakeFetch({});
    await mountWith(s);
    expect(q('[data-testid="apply-submit-reason"]')?.textContent?.trim()).toMatch(/^You can submit again in [56] s\.$/);
    q<HTMLButtonElement>('[data-testid="apply-submit"]')!.click();
    await settle(card);
    expect(f.calls.filter((c) => c.method === 'POST')).toEqual([]);
  });

  it('Cancel posts cancel, closes the card and says nothing was sent', async () => {
    const s = snap('session-needs-input.json');
    const f = fakeFetch({ [`POST /api/apply/sessions/${s.session_id}/cancel`]: () => ({ ...s, state: 'cancelled', error: { code: 'cancelled', message: 'Cancelled.', retryable: true } }) });
    await mountWith(s);
    q('.confirm-row [data-testid="apply-cancel"]')!.click();
    await until(() => expect(card.open).toBe(false));
    expect(f.calls.map((c) => c.path)).toEqual([`/api/apply/sessions/${s.session_id}/cancel`]);
    expect(toasts.list().map((t) => t.message)).toContain('Auto-apply cancelled. Nothing was sent.');
  });
});

describe('row actions (D18.4, D17)', () => {
  it('Edit, type, Save sends a set override; the fact guard shows inline and keeps the text', async () => {
    const s = snap('session-needs-input.json');
    const f = fakeFetch({
      [`POST /api/apply/sessions/${s.session_id}/fill-overrides`]: () => ({ status: 422, body: { error: 'Initech is not in your profile', code: 'fact_guard', field_id: 'f10', problem: 'Initech is not in your profile' } }),
    });
    await mountWith(s);
    const row = q('[data-testid="apply-field"][data-field-key="custom_question"]')!;
    row.querySelector<HTMLButtonElement>('[data-testid="apply-edit"]')!.click();
    await settle(card);
    const input = row.querySelector<HTMLTextAreaElement>('[data-testid="apply-edit-input"]')!;
    expect(input.tagName).toBe('TEXTAREA');
    input.value = 'I led 40 engineers at Initech.';
    input.dispatchEvent(new Event('input'));
    row.querySelector<HTMLButtonElement>('[data-testid="apply-edit-save"]')!.click();
    await until(() => expect(row.querySelector('.field-error')?.textContent).toContain('Initech is not in your profile. Remove that claim, or add it to your profile first if it is true.'));
    expect(f.calls[0]!.body).toEqual({ review_rev: 2, overrides: [{ field_id: 'f10', action: 'set', value: 'I led 40 engineers at Initech.' }] });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(row.querySelector<HTMLTextAreaElement>('[data-testid="apply-edit-input"]')!.value).toBe('I led 40 engineers at Initech.');
  });

  it('Use this answer and Decline to self-identify are one click each', async () => {
    const s = snap('session-needs-input.json');
    const f = fakeFetch({ [`POST /api/apply/sessions/${s.session_id}/fill-overrides`]: () => ({ ...s, review_rev: 3 }) });
    await mountWith(s);
    q('[data-field-key="custom_question"] [data-testid="apply-accept-draft"]')!.click();
    await until(() => expect(f.calls).toHaveLength(1));
    expect(f.calls[0]!.body).toEqual({ review_rev: 2, overrides: [{ field_id: 'f10', action: 'accept_draft' }] });
    await settle(card);
    q('[data-field-key="eeo_gender"] [data-testid="apply-decline"]')!.click();
    await until(() => expect(f.calls).toHaveLength(2));
    expect(f.calls[1]!.body).toEqual({ review_rev: 3, overrides: [{ field_id: 'f15', action: 'decline' }] });
  });

  it('a preference key offers "Save for next time in Preferences"', async () => {
    const s = snap('session-needs-input.json');
    const f = fakeFetch({ [`POST /api/apply/sessions/${s.session_id}/fill-overrides`]: () => ({ ...s, review_rev: 3 }) });
    await mountWith(s);
    const row = q('[data-field-key="notice_period"]')!;
    row.querySelector<HTMLButtonElement>('[data-testid="apply-edit"]')!.click();
    await settle(card);
    const input = row.querySelector<HTMLInputElement>('[data-testid="apply-edit-input"]')!;
    input.value = '4 weeks';
    input.dispatchEvent(new Event('input'));
    const save = row.querySelector<HTMLInputElement>('[data-testid="apply-save-default"]')!;
    save.checked = true;
    save.dispatchEvent(new Event('change'));
    row.querySelector<HTMLButtonElement>('[data-testid="apply-edit-save"]')!.click();
    await until(() => expect(f.calls).toHaveLength(1));
    expect(f.calls[0]!.body).toEqual({ review_rev: 2, overrides: [{ field_id: 'f13', action: 'set', value: '4 weeks', save_to_defaults: true }] });
  });
});

describe('closing and the D32 warning', () => {
  it('Esc (the drawer closing) hides the card, keeps the session and says where it is', async () => {
    const s = snap('session-needs-input.json');
    await mountWith(s);
    const closed = vi.fn();
    card.addEventListener('hud-apply-close', closed);
    q('hud-drawer')!.dispatchEvent(new CustomEvent('hud-drawer-close', { detail: { reason: 'escape' }, bubbles: true, composed: true }));
    await settle(card);
    expect(card.open).toBe(false);
    expect(applySession.get()?.session_id).toBe(s.session_id);
    expect(closed).toHaveBeenCalledOnce();
    await until(() => expect(srStatus()).toContain('Auto-apply is still waiting. Open it from Activity.'));
  });

  it('maybe applied: the warning first; Cancel sends nothing; Apply again anyway sends confirm: true', async () => {
    const m = missionDoc().find((x) => x.maybe_applied)!;
    const app = { ...APP, id: m.app_id } as Application;
    const f = fakeFetch({ [`POST /api/apply/${m.app_id}/start`]: () => ({ status: 202, body: { ...snap('start-response.json'), app_id: m.app_id } }) });
    await mountWith(null);
    card.start(app, m);
    await settle(card);
    const warn = q('[data-testid="apply-reapply"]')!;
    expect(warn.getAttribute('role')).toBe('alert');
    expect(warn.textContent).toContain('You may have already applied to Demo Robotics on');
    expect(qa('.confirm-row button').map((b) => b.textContent?.trim())).toEqual(['Cancel', 'Apply again anyway']);
    expect(f.calls).toHaveLength(0);
    await until(() => expect(root().activeElement?.getAttribute('data-testid')).toBe('apply-reapply-cancel'));
    q('[data-testid="apply-reapply-cancel"]')!.click();
    await settle(card);
    expect(card.open).toBe(false);
    expect(f.calls).toHaveLength(0);
    card.start(app, m);
    await settle(card);
    q('[data-testid="apply-reapply-confirm"]')!.click();
    await until(() => expect(f.calls).toHaveLength(1));
    expect(f.calls[0]!.body).toEqual({ confirm: true });
    await until(() => expect(q('[data-testid="apply-progress"]')).toBeTruthy());
  });

  it('a start that answers maybe_applied (a stale doc) shows the same warning', async () => {
    const m = { ...missionDoc()[0]!, maybe_applied: null };
    const body = applyContract<Record<string, { body: unknown }>>('errors.json').maybe_applied!.body;
    const f = fakeFetch({ [`POST /api/apply/${m.app_id}/start`]: () => ({ status: 409, body }) });
    await mountWith(null);
    card.start(APP, m);
    await until(() => expect(q('[data-testid="apply-reapply"]')).toBeTruthy());
    expect(f.calls[0]!.body).toEqual({});
  });

  it('a plain start posts {} and follows the session', async () => {
    const m = missionDoc()[0]!;
    const f = fakeFetch({ [`POST /api/apply/${m.app_id}/start`]: () => ({ status: 202, body: snap('start-response.json') }) });
    await mountWith(null);
    card.start(APP, m);
    await until(() => expect(applySession.get()?.state).toBe('detecting'));
    expect(f.calls[0]!.body).toEqual({});
    expect(card.open).toBe(true);
  });

  it('a refused start shows why, with Retry only when it may pass', async () => {
    const m = missionDoc()[0]!;
    fakeFetch({ [`POST /api/apply/${m.app_id}/start`]: () => ({ status: 503, body: { error: "No supported browser found. Install Brave, Chrome or Edge, then Check again.", code: 'browser_unavailable' } }) });
    await mountWith(null);
    card.start(APP, m);
    await until(() => expect(q('[data-testid="apply-start-error"]')).toBeTruthy());
    expect(q('[data-testid="apply-start-error"]')!.getAttribute('message')).toBe("No supported browser found. Install Brave, Chrome or Edge, then Check again.");
    expect(deep(card.shadowRoot!, '[data-testid="apply-start-error"]')).toBeTruthy();
    expect(deepAll(card.shadowRoot!, '.btn.primary').length).toBeLessThanOrEqual(1);
  });
});
