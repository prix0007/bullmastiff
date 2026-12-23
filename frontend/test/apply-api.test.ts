// add-auto-apply B1 (design D26, D32): the auto-apply API client. Every route's URL, method and body,
// the error codes as ApiError, and the contract examples as the answers.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../src/api';
import { applyContract } from './apply-contract';
import { fakeFetch } from './fake-fetch';

const SID = 'ap-1765000000000-0a1b2c';
const APP = 'demo-robotics-frontend-engineer';

afterEach(() => vi.unstubAllGlobals());

describe('api.apply: every route (D26)', () => {
  it('sends each route to its URL with its method and body', async () => {
    const snap = applyContract('session-review.json');
    const f = fakeFetch({
      'GET /api/apply/missions': () => applyContract('missions.json'),
      [`GET /api/apply/${APP}/details`]: () => applyContract('details.json'),
      [`POST /api/apply/${APP}/start`]: () => ({ status: 202, body: applyContract('start-response.json') }),
      'GET /api/apply/current': () => applyContract('current-none.json'),
      [`GET /api/apply/sessions/${SID}`]: () => snap,
      [`POST /api/apply/sessions/${SID}/fill-overrides`]: () => snap,
      [`POST /api/apply/sessions/${SID}/rescan`]: () => snap,
      [`POST /api/apply/sessions/${SID}/submit`]: () => ({ status: 202, body: applyContract('submit-response.json') }),
      [`POST /api/apply/sessions/${SID}/cancel`]: () => applyContract('cancel-response.json'),
      [`POST /api/apply/sessions/${SID}/focus`]: () => ({ ok: true }),
      [`POST /api/apply/sessions/${SID}/mark-applied`]: () => applyContract('mark-applied-response.json'),
      'GET /api/apply/attempts': () => applyContract('attempts.json'),
      'GET /api/apply/defaults': () => applyContract('defaults-empty.json'),
      'PUT /api/apply/defaults': (b) => b,
    });
    expect((await api.apply.missions()).missions.length).toBeGreaterThan(0);
    expect((await api.apply.details(APP)).rows.length).toBeGreaterThan(0);
    expect((await api.apply.start(APP)).state).toBe('detecting');
    await api.apply.start(APP, { confirm: true });
    expect(await api.apply.current()).toEqual({ session: null });
    expect((await api.apply.session(SID)).state).toBe('review');
    const overrides = applyContract('fill-overrides-request.json') as never;
    await api.apply.overrides(SID, overrides);
    await api.apply.rescan(SID);
    expect((await api.apply.submit(SID, 7)).state).toBe('submitting');
    await api.apply.cancel(SID);
    expect(await api.apply.focus(SID)).toEqual({ ok: true });
    expect((await api.apply.markApplied(SID)).result?.applied).toBe(true);
    expect((await api.apply.attempts(APP)).attempts[0]?.attempt_id).toMatch(/^ap-/);
    const empty = await api.apply.defaults();
    expect(empty.work_authorized).toBeNull();
    await api.apply.saveDefaults(applyContract('defaults.json') as never);

    expect(f.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /api/apply/missions',
      `GET /api/apply/${APP}/details`,
      `POST /api/apply/${APP}/start`,
      `POST /api/apply/${APP}/start`,
      'GET /api/apply/current',
      `GET /api/apply/sessions/${SID}`,
      `POST /api/apply/sessions/${SID}/fill-overrides`,
      `POST /api/apply/sessions/${SID}/rescan`,
      `POST /api/apply/sessions/${SID}/submit`,
      `POST /api/apply/sessions/${SID}/cancel`,
      `POST /api/apply/sessions/${SID}/focus`,
      `POST /api/apply/sessions/${SID}/mark-applied`,
      'GET /api/apply/attempts',
      'GET /api/apply/defaults',
      'PUT /api/apply/defaults',
    ]);
    const body = (i: number) => f.calls[i]?.body;
    expect(body(2), 'a plain start').toEqual({});
    expect(body(3), 'Apply again anyway (D32)').toEqual({ confirm: true });
    expect(body(6)).toEqual(applyContract('fill-overrides-request.json'));
    expect(body(7)).toEqual({});
    expect(body(8), 'the one click carries the rev the user saw').toEqual({ review_rev: 7, confirm: true });
    expect(body(9)).toEqual({});
    expect(body(10)).toEqual({});
    expect(body(11)).toEqual({});
    expect(body(14)).toEqual(applyContract('defaults.json'));
  });

  it('asks for the attempts of one mission by query, and builds the stream and screenshot URLs', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ attempts: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    await api.apply.attempts(APP);
    expect(String((fetchSpy.mock.calls[0] as unknown[])[0])).toBe(`/api/apply/attempts?app_id=${APP}`);
    expect(api.apply.eventsUrl(SID)).toBe(`/api/apply/sessions/${SID}/events`);
    expect(api.apply.screenshotUrl(SID)).toBe(`/api/apply/attempts/${SID}/screenshot`);
  });

  it('turns every contract error into an ApiError with its code and extra fields', async () => {
    const errors = applyContract<Record<string, { status: number; body: Record<string, unknown> }>>('errors.json');
    for (const [code, ex] of Object.entries(errors)) {
      if (code === 'tutorial_sandbox') continue;
      fakeFetch({ [`POST /api/apply/${APP}/start`]: () => ({ status: ex.status, body: ex.body }) });
      const err = await api.apply.start(APP).catch((e: unknown) => e);
      expect(err, code).toBeInstanceOf(ApiError);
      const e = err as ApiError;
      expect(e.code, code).toBe(code);
      expect(e.status, code).toBe(ex.status);
      for (const k of Object.keys(ex.body)) expect(e.body?.[k], `${code}.${k}`).toEqual(ex.body[k]);
    }
  });

  it('maybe_applied (D32) carries when and who, so the card can warn', async () => {
    fakeFetch({ [`POST /api/apply/${APP}/start`]: () => ({ status: 409, body: applyContract<Record<string, { body: unknown }>>('errors.json').maybe_applied!.body }) });
    const e = (await api.apply.start(APP).catch((x: unknown) => x)) as ApiError;
    expect(e.code).toBe('maybe_applied');
    expect(e.body).toMatchObject({ at_ms: 1765000360000, by: 'app', company: 'Demo Robotics' });
  });
});
