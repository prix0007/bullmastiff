// add-auto-apply B5 (design D28): the "Auto-apply to a listing" tutorial. Every api.apply call is
// mocked in the sandbox (nothing reaches the server, no browser), the demo session steps to
// needs_input with one notice period for the user, one draft answer and one EEO question left for
// them, and the dry-run submit says nothing was sent.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type ApplySnapshot } from '../src/api';
import { classify, sandbox } from '../src/tutorials/sandbox';
import { tutorialById } from '../src/tutorials/catalogue';
import * as ap from '../src/tutorials/demo-data/apply';
import { applyContract } from './apply-contract';

type Fn = (...args: unknown[]) => Promise<unknown>;
const SID = 'ap-1765000000000-0a1b2c';

let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchSpy);
  sandbox.delayMs = 0;
});
afterEach(() => {
  sandbox.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const ARGS: Record<string, unknown[]> = {
  missions: [],
  details: ['tutorial-app'],
  start: ['tutorial-app'],
  current: [],
  session: [SID],
  overrides: [SID, { review_rev: 0, overrides: [] }],
  rescan: [SID],
  submit: [SID, 0],
  cancel: [SID],
  focus: [SID],
  markApplied: [SID],
  attempts: ['tutorial-app'],
  defaults: [],
  saveDefaults: [{ v: 1, work_authorized: null, needs_sponsorship: null, notice_period: null, salary_expectation: null, eeo: { gender: null, race: null, hispanic_latino: null, veteran: null, disability: null } }],
  fillAll: [],
  saveFillAll: [{ enabled: true, confirm: true }],
  browser: [],
  chooseBrowser: ['/Applications/Chromium.app/Contents/MacOS/Chromium'],
  testBrowser: [],
  openBrowserPermission: [],
  resetBrowserProfile: [],
};

describe('the sandbox mocks every auto-apply route (D28)', () => {
  it('every api.apply call is answered in the page: nothing is sent, nothing is blocked', async () => {
    sandbox.start();
    const fns = Object.entries(api.apply).filter(([, v]) => typeof v === 'function' && !/Url$/.test(String(v.name))) as Array<[string, Fn]>;
    for (const [name, fn] of fns) {
      if (name === 'eventsUrl' || name === 'screenshotUrl') continue;
      fetchSpy.mockClear();
      const args = ARGS[name];
      expect(args, `sample args for api.apply.${name}`).toBeDefined();
      await fn(...args!);
      expect(fetchSpy, `api.apply.${name} reached the network`).not.toHaveBeenCalled();
    }
    expect(sandbox.unclassified()).toEqual([]);
  });

  it('every /api/apply route of D26 is a mock row, none is server', () => {
    const routes: Array<[string, string]> = [
      ['GET', '/api/apply/missions'],
      ['GET', '/api/apply/demo-app/details'],
      ['POST', '/api/apply/demo-app/start'],
      ['GET', '/api/apply/current'],
      ['GET', `/api/apply/sessions/${SID}`],
      ['GET', `/api/apply/sessions/${SID}/events`],
      ['POST', `/api/apply/sessions/${SID}/fill-overrides`],
      ['POST', `/api/apply/sessions/${SID}/rescan`],
      ['POST', `/api/apply/sessions/${SID}/submit`],
      ['POST', `/api/apply/sessions/${SID}/cancel`],
      ['POST', `/api/apply/sessions/${SID}/focus`],
      ['POST', `/api/apply/sessions/${SID}/mark-applied`],
      ['GET', '/api/apply/attempts?app_id=demo-app'],
      ['GET', `/api/apply/attempts/${SID}/screenshot`],
      ['GET', '/api/apply/defaults'],
      ['PUT', '/api/apply/defaults'],
      ['GET', '/api/apply/browser'],
      ['PUT', '/api/apply/browser'],
      ['POST', '/api/apply/browser/test'],
      ['DELETE', '/api/apply/browser/profile'],
    ];
    for (const [m, p] of routes) {
      const rule = classify(m as never, p);
      expect(rule?.mode, `${m} ${p}`).toBe('mock');
      expect(rule?.pattern, `${m} ${p} is not shadowed by another apply row`).toBe(
        p.split('?')[0]!.replace(SID, ':id').replace('demo-app', ':id'),
      );
    }
  });
});

describe('the demo session (demo-data/apply)', () => {
  beforeEach(() => ap.resetApply());

  it('lists the demo missions as supported on a fictional ATS', () => {
    const doc = ap.demoApplyMissions([{ id: 'tutorial-a', job: 'Demo Visual Designer' }] as never);
    expect(doc.browser.available).toBe(true);
    expect(doc.missions[0]).toMatchObject({ app_id: 'tutorial-a', supported: true, ats: 'greenhouse', ats_label: 'Greenhouse (demo)', target_host: 'demo-ats.example.com', maybe_applied: null, last_attempt: null });
  });

  it('steps detecting → opening → filling → needs_input on 400 ms timers, with every snapshot key', () => {
    vi.useFakeTimers();
    const s = ap.demoApplyStart('/api/apply/tutorial-a/start') as ApplySnapshot;
    expect(s.state).toBe('detecting');
    const keys = Object.keys(applyContract('session-needs-input.json')).sort();
    expect(Object.keys(s).sort()).toEqual(keys);
    const at = (ms: number) => {
      vi.advanceTimersByTime(ms);
      return (ap.demoApplySession(`/api/apply/sessions/${s.session_id}`) as ApplySnapshot).state;
    };
    expect(at(400)).toBe('opening');
    expect(at(400)).toBe('filling');
    expect(at(400)).toBe('needs_input');
    const n = ap.demoApplySession(`/api/apply/sessions/${s.session_id}`) as ApplySnapshot;
    expect(Object.keys(n).sort()).toEqual(keys);
    expect(n.fields.filter((f) => f.source === 'needs_you' && f.status === 'needs_input').map((f) => f.key)).toEqual(['notice_period']);
    expect(n.fields.filter((f) => f.source === 'draft_answer').map((f) => f.key)).toEqual(['custom_question']);
    expect(n.fields.filter((f) => f.status === 'left_for_you').map((f) => f.key)).toEqual(['eeo_gender']);
    expect(n.fields.find((f) => f.key === 'eeo_gender')?.can_decline).toBe(true);
    expect(n.blocking.length).toBe(2);
    expect(n.target_host).toBe('demo-ats.example.com');
    expect(n.ats_label).toBe('Greenhouse (demo)');
    expect(n.submit_label).toBe('Submit application to Demo Robotics');
    expect((ap.demoApplyCurrent() as { session: ApplySnapshot | null }).session?.session_id).toBe(s.session_id);
  });

  it('the notice period and the reviewed draft make it reviewable; Submit is a dry run', () => {
    vi.useFakeTimers();
    const s = ap.demoApplyStart('/api/apply/tutorial-a/start') as ApplySnapshot;
    vi.advanceTimersByTime(1600);
    const n = ap.demoApplySession(`/api/apply/sessions/${s.session_id}`) as ApplySnapshot;
    const id = (k: string) => n.fields.find((f) => f.key === k)!.id;
    const path = (p: string) => `/api/apply/sessions/${s.session_id}/${p}`;
    const r1 = ap.demoApplyOverrides(path('fill-overrides'), { review_rev: n.review_rev, overrides: [{ field_id: id('notice_period'), action: 'set', value: '4 weeks' }] }) as ApplySnapshot;
    expect(r1.review_rev).toBe(n.review_rev + 1);
    expect(r1.fields.find((f) => f.key === 'notice_period')).toMatchObject({ value: '4 weeks', source: 'you', status: 'filled', blocking: false });
    expect(r1.state).toBe('needs_input');
    const r2 = ap.demoApplyOverrides(path('fill-overrides'), { review_rev: r1.review_rev, overrides: [{ field_id: id('custom_question'), action: 'accept_draft' }] }) as ApplySnapshot;
    expect(r2.fields.find((f) => f.key === 'custom_question')).toMatchObject({ source: 'draft_answer', status: 'filled', blocking: false });
    expect(r2.state).toBe('review');
    expect(r2.blocking).toEqual([]);
    const done = ap.demoApplySubmit(path('submit'), { review_rev: r2.review_rev, confirm: true }) as ApplySnapshot;
    expect(done.state).toBe('submitted');
    expect(done.result).toMatchObject({ submitted_by: 'app', warnings: ['Tutorial: nothing was sent.'], needs_mark_applied: false, screenshot_url: null });
    expect(ap.demoApplyFocus()).toEqual({ ok: true });
    expect(ap.demoApplyAttempts()).toEqual({ attempts: [] });
  });

  it('the details and defaults are the demo person, and defaults are never stored', () => {
    const d = ap.demoApplyDetails('/api/apply/tutorial-a/details');
    expect(d.rows.some((r) => r.key === 'email' && r.copyable)).toBe(true);
    expect(ap.demoApplyDefaults().work_authorized).toBeNull();
    const body = { ...ap.demoApplyDefaults(), notice_period: '4 weeks' };
    expect(ap.demoSaveApplyDefaults(body)).toEqual(body);
    expect(ap.demoApplyDefaults().notice_period).toBeNull();
  });

  it('holds no employer or phone from tests/fixtures/profile.toml', () => {
    const profile = readFileSync(join(process.cwd(), '..', 'tests/fixtures/profile.toml'), 'utf8');
    // The fixture and the demo share one FICTIONAL persona (Jordan Sample, jordan.sample@example.com),
    // so only the fixture's own employers and phone must stay out of the demo. Real personal data
    // is kept out of every tracked file by scripts/check-personal-data.py.
    const facts = [...profile.matchAll(/^(company|phone)\s*=\s*"([^"]+)"/gm)].map((m) => m[2]!.toLowerCase());
    const words = facts.flatMap((f) => [f, ...f.split(/[\s,]+/)]).filter((w) => w.length >= 4 && w !== 'labs' && w !== 'studio');
    vi.useFakeTimers();
    const s = ap.demoApplyStart('/api/apply/tutorial-a/start') as ApplySnapshot;
    vi.advanceTimersByTime(2000);
    const text = JSON.stringify([ap.demoApplySession(`/api/apply/sessions/${s.session_id}`), ap.demoApplyDetails('/x/details'), ap.demoApplyMissions([{ id: 'a', job: 'Demo' }] as never)]).toLowerCase();
    for (const w of words) expect(text.includes(w), w).toBe(false);
  });
});

describe('the tutorial definition (D28)', () => {
  const t = tutorialById('resumes-auto-apply');

  it('is registered, sandboxed, in Resumes, with the D28 summary', () => {
    expect(t).toMatchObject({ title: 'Auto-apply to a listing', area: 'resumes', sandbox: true, minutes: 3 });
    expect(t?.summary).toBe('Let Bullmastiff fill a demo application, review what it filled, and send it with one click (a demo: nothing is sent).');
  });

  it('walks the six shown steps with their targets and signals, each with Show me (Done closes the card: the finished card then clears the stage)', () => {
    const shown = t!.steps.filter((s) => s.kind === 'do');
    expect(shown.map((s) => [s.instruction, s.target, s.kind === 'do' && s.until.kind === 'signal' ? s.until.name : null])).toEqual([
      ['Open Apply, then Auto-apply', 'resumes-apply', 'resumes:apply-opened'],
      ['Watch it fill the form', 'apply-card', 'apply:review'],
      ['Fill in the notice period', 'apply-needs-you', 'apply:field-set'],
      ['Review the draft answer', 'apply-accept-draft', 'apply:draft-accepted'],
      ['Click Submit application', 'apply-submit', 'apply:submitted'],
      ['Click Done', 'apply-done', 'apply:closed'],
    ]);
    for (const s of shown) {
      expect(s.instruction.length).toBeLessThanOrEqual(40);
      expect(typeof (s as { showMe?: unknown }).showMe, s.id).toBe('function');
    }
    expect(t!.steps[0]).toMatchObject({ kind: 'sandbox', on: true });
    const details = shown.map((s) => s.detail ?? '').join(' ');
    for (const line of ['Each field shows where its value came from.', 'Draft answers need your review.', 'Nothing is sent until you press Submit.', 'On a real site, CAPTCHAs and logins are handed to you.']) expect(details).toContain(line);
  });
});
