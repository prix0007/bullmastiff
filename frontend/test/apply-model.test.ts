// add-auto-apply B2-B4 (design D1, D11, D18, D21, D23, D32): the pure helpers behind the Apply menu,
// the review card and the Activity row.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ApplyField, ApplySnapshot, MissionApply, MissionsDoc } from '../src/api';
import {
  blockingText,
  chipLabel,
  chipTone,
  cooldownLeft,
  groupFields,
  isBlocked,
  menuAuto,
  progressSteps,
  reapplyText,
  shortDate,
  stateLabel,
  submitReason,
  summaryText,
} from '../src/stages/resumes/apply-model';
import { applyBadge, applyStepText, statusText } from '../src/shell/activity-model';
import { applyContract } from './apply-contract';
import { applyBrowser } from '../src/lib/browser-name';

// These cases describe a user whose auto-apply browser is Brave (desktop-first-run D6: the copy names
// the chosen browser; test/browser-name.test.ts covers another one and the unknown case).
beforeEach(() => applyBrowser.set({ name: 'Brave' }));
afterEach(() => applyBrowser.set(null));

const needs = () => applyContract<ApplySnapshot>('session-needs-input.json');
const review = () => applyContract<ApplySnapshot>('session-review.json');
const field = (s: ApplySnapshot, key: string): ApplyField => s.fields.find((f) => f.key === key)!;
const doc = (): MissionsDoc => applyContract<MissionsDoc>('missions.json');
const m = (d: MissionsDoc, id: string): MissionApply => d.missions.find((x) => x.app_id === id)!;

describe('source chips (D11, D18.4)', () => {
  it('reads the D11 labels, and a reviewed draft says so', () => {
    const s = needs();
    expect(chipLabel(field(s, 'first_name'))).toBe('Profile');
    expect(chipLabel(field(s, 'resume'))).toBe('Resume');
    expect(chipLabel(field(s, 'work_authorized'))).toBe('Preferences');
    expect(chipLabel(field(s, 'notice_period'))).toBe('Needs you');
    expect(chipLabel(field(s, 'custom_question'))).toBe('Draft answer: review it');
    expect(chipLabel({ ...field(s, 'custom_question'), status: 'filled' })).toBe('Draft answer: reviewed');
    expect(chipLabel({ ...field(s, 'phone'), source: 'you' })).toBe('You');
    expect(chipLabel({ ...field(s, 'phone'), source: 'browser' })).toBe('Changed in Brave');
    expect(chipLabel({ ...field(s, 'eeo_gender'), source: 'declined' })).toBe('Declined to self-identify');
    expect(chipLabel({ ...field(s, 'cover_letter_file'), source: 'cover_letter' })).toBe('Approved cover letter');
    expect(chipLabel({ ...field(s, 'custom_question'), source: 'approved_answer' })).toBe('Approved answer');
  });

  it('tones: success for true sources, warning for drafts and what needs you, neutral otherwise', () => {
    const s = needs();
    expect(chipTone(field(s, 'first_name'))).toBe('ok');
    expect(chipTone(field(s, 'work_authorized'))).toBe('ok');
    expect(chipTone(field(s, 'custom_question'))).toBe('warn');
    expect(chipTone(field(s, 'notice_period'))).toBe('warn');
    expect(chipTone({ ...field(s, 'phone'), status: 'fill_failed' })).toBe('warn');
    expect(chipTone(field(s, 'salary_expectation'))).toBe('neutral');
    expect(chipTone({ ...field(s, 'phone'), source: 'you' })).toBe('neutral');
  });
});

describe('the field list (D18.4)', () => {
  it('groups in the D18 order with their headings, and skips empty groups', () => {
    const groups = groupFields(needs().fields);
    expect(groups.map((g) => g.label)).toEqual(['About you', 'Links', 'Documents', 'Questions', 'Eligibility and pay', 'Voluntary self-identification']);
    expect(groups[0]!.fields.map((f) => f.key)).toEqual(['first_name', 'last_name', 'email', 'phone', 'location']);
  });

  it('the summary counts what blocks as "need you"', () => {
    expect(summaryText(needs())).toBe('10 filled · 2 need you · 1 skipped');
    expect(summaryText(review())).toBe('12 filled · 0 need you · 1 skipped');
  });

  it('Submit is blocked outside review or with blocking fields, with the reason text', () => {
    const now = 1765100070000;
    expect(isBlocked(needs())).toBe(true);
    expect(isBlocked(review())).toBe(false);
    expect(blockingText(2)).toBe('2 field(s) need you before you can submit.');
    expect(submitReason(needs(), now)).toBe('2 field(s) need you before you can submit.');
    expect(submitReason(review(), now)).toBe('Nothing is sent until you press this.');
    const cool = { ...review(), cooldown_until_ms: now + 6_000 };
    expect(cooldownLeft(cool, now)).toBe(6);
    expect(submitReason(cool, now)).toBe('You can submit again in 6 s.');
    expect(cooldownLeft(cool, now + 6_001)).toBe(0);
    expect(submitReason(cool, now + 6_001)).toBe('Nothing is sent until you press this.');
  });
});

describe('progress (D18.3)', () => {
  it('marks the five steps done, current or pending', () => {
    const s = applyContract<ApplySnapshot>('start-response.json');
    expect(progressSteps(s).map((x) => `${x.name}:${x.state}`)).toEqual([
      'Starting Brave:current',
      'Opening the listing:pending',
      'Reading the form:pending',
      'Filling the fields:pending',
      'Submitting:pending',
    ]);
    const filling = { ...s, state: 'filling' as const, progress: { done: 4, total: 14 } };
    expect(progressSteps(filling).map((x) => `${x.name}:${x.state}`)).toEqual([
      'Starting Brave:done',
      'Opening the listing:done',
      'Reading the form:done',
      'Filling 14 fields:current',
      'Submitting:pending',
    ]);
    expect(progressSteps({ ...s, state: 'submitting' as const }).at(-1)?.state).toBe('current');
  });

  it('state labels for "Show auto-apply (<state>)"', () => {
    expect(stateLabel('needs_input')).toBe('needs you');
    expect(stateLabel('review')).toBe('ready to submit');
    expect(stateLabel('handoff')).toBe('waiting for you in Brave');
    expect(stateLabel('filling')).toBe('filling');
    expect(stateLabel('submitted')).toBe('sent');
  });
});

describe('the Apply menu item (D1, D32)', () => {
  const app = (id: string, status = 'generated') => ({ id, status }) as never;

  it('a supported mission: "Auto-apply on <ATS>", enabled', () => {
    const d = doc();
    const id = 'demo-robotics-frontend-engineer';
    expect(menuAuto(app(id), m(d, id), d, null)).toEqual({ mode: 'start', enabled: true, text: 'Auto-apply on Greenhouse' });
  });

  it('each disabled reason, in its own text', () => {
    const d = doc();
    expect(menuAuto(app('sample-co-ui-engineer'), m(d, 'sample-co-ui-engineer'), d, null).text).toBe('Auto-apply: not available for this site');
    expect(menuAuto(app('pasted-jd-designer'), m(d, 'pasted-jd-designer'), d, null).text).toBe('Auto-apply: needs a job link');
    const noBrave = { ...d, browser: { available: false, reason: "No supported browser found. Install Brave, Chrome or Edge, then Check again." } };
    const gh = 'demo-robotics-frontend-engineer';
    expect(menuAuto(app(gh), m(noBrave, gh), noBrave, null)).toMatchObject({ enabled: false, text: 'Auto-apply: no supported browser found' });
    const sent = menuAuto(app('demo-robotics-platform-engineer', 'applied'), m(d, 'demo-robotics-platform-engineer'), d, null);
    expect(sent.enabled).toBe(false);
    expect(sent.text).toBe(`Auto-apply: already sent on ${shortDate(1765000095000)}`);
    const busy = { ...d, active_session_id: 'ap-1765000000009-aaaaaa' };
    expect(menuAuto(app(gh), m(busy, gh), busy, null)).toMatchObject({ enabled: false, text: 'Auto-apply: another application is in progress' });
  });

  it('while this mission has a session: "Show auto-apply (<state>)"', () => {
    const d = doc();
    const s = needs();
    const id = s.app_id;
    expect(menuAuto(app(id), m(d, id), { ...d, active_session_id: s.session_id }, s)).toEqual({ mode: 'show', enabled: true, text: 'Show auto-apply (needs you)' });
    // Another mission's session makes this one busy.
    const other = { ...s, app_id: 'someone-else' };
    expect(menuAuto(app(id), m(d, id), { ...d, active_session_id: s.session_id }, other).text).toBe('Auto-apply: another application is in progress');
  });

  it('a mission that may have been applied to (D32) asks first: enabled, mode reapply', () => {
    const d = doc();
    const id = 'demo-robotics-data-analyst';
    expect(menuAuto(app(id), m(d, id), d, null)).toEqual({ mode: 'reapply', enabled: true, text: 'Auto-apply on Greenhouse' });
    expect(reapplyText('Demo Robotics', 1765000360000)).toBe(`You may have already applied to Demo Robotics on ${shortDate(1765000360000)}.`);
  });

  it('a portal whose terms forbid automation: disabled, a short reason and the Copy details note (D4)', () => {
    const d = doc();
    const id = 'sample-co-ui-engineer';
    const board: MissionApply = { ...m(d, id), reason: 'portal_forbids_automation' };
    expect(menuAuto(app(id), board, d, null)).toEqual({
      mode: 'disabled',
      enabled: false,
      text: 'Auto-apply: not allowed on this site',
      note: "This site's terms don't allow automated forms. Use Copy details instead.",
    });
    // Other reasons carry no note.
    expect(menuAuto(app(id), m(d, id), d, null).note).toBeUndefined();
  });

  it('no doc yet: checking, disabled', () => {
    expect(menuAuto(app('x'), undefined, null, null)).toEqual({ mode: 'disabled', enabled: false, text: 'Auto-apply: checking…' });
  });
});

describe('the Activity row (D23)', () => {
  it('badges by state and the step text', () => {
    expect(applyBadge({ ...needs(), state: 'filling' })).toEqual({ variant: 'primary', text: 'Filling', busy: true });
    expect(applyBadge(needs())).toEqual({ variant: 'warning', text: 'Needs you', busy: false });
    expect(applyBadge({ ...needs(), state: 'handoff' })).toEqual({ variant: 'warning', text: 'Waiting for you', busy: false });
    expect(applyBadge(review())).toEqual({ variant: 'primary', text: 'Ready to submit', busy: false });
    expect(applyBadge({ ...review(), captcha_waiting: true })).toEqual({ variant: 'warning', text: 'Needs you', busy: false });
    expect(applyStepText({ ...review(), captcha_waiting: true })).toMatch(/^Complete the CAPTCHA in .+, then submit\.$/);
    expect(applyBadge(applyContract<ApplySnapshot>('session-submitted.json'))).toEqual({ variant: 'success', text: 'Sent', busy: false });
    expect(applyBadge(applyContract<ApplySnapshot>('session-failed.json'))).toEqual({ variant: 'danger', text: 'Failed', busy: false });
    expect(applyStepText(applyContract<ApplySnapshot>('session-failed.json'))).toBe("The listing didn't finish loading in 45 seconds.");
    expect(applyStepText(needs())).toBe('10 filled · 2 need you · 1 skipped');
  });

  it('the topbar counts an active apply session', () => {
    expect(statusText([], true)).toBe('applying');
    expect(statusText([{ status: 'running' } as never], true)).toBe('1 building · applying');
    expect(statusText([{ status: 'running' } as never])).toBe('1 building');
  });
});
