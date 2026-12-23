// p4 T5: UI audit round 4 (docs/ux-audits/2026-12-06-round-4.md). The state and wiring findings:
// S3 (an error and an empty state at once), S7 (the tour's step-3 target), S12 (one icon per action).
// The layout findings are measured in Brave by e2e/round4.spec.js.
import { afterEach, describe, expect, it } from 'vitest';
import type { Application, AppStatus } from '../src/api';
import '../src/shell/hud-bell';
import '../src/stages/pipeline/hud-stage-pipeline';
import '../src/stages/outreach/hud-stage-outreach';
import { TOUR_STEPS } from '../src/shell/tour-steps';
import { deep, deepAll, deepText, fakeFetch, until } from './fake-fetch';

type El = HTMLElement & { updateComplete: Promise<boolean>; route?: readonly string[] };

const app = (id: string, status: AppStatus, job: string): Application =>
  ({ id, job, slug: id, status, notes: '', created_ms: 1, updated_ms: Date.now(), builds: 1, downloads: 0, last_download_ms: null, jd_file: '', pdf: '', tex: '', report: { match_pct: 82, source: null }, events: [] }) as unknown as Application;

const fail = () => ({ status: 500, body: { error: 'tracker locked (injected)' } });

afterEach(() => {
  document.body.innerHTML = '';
});

describe('S3: the notifications drawer when the list cannot be loaded', () => {
  it('shows only the error with Retry (no "No notifications yet"), and no Mark all read', async () => {
    fakeFetch({ 'GET /api/notifications': fail });
    const el = document.createElement('hud-bell') as El;
    document.body.append(el);
    await until(() => expect(el.querySelector('[data-testid="notif-error"]')).not.toBeNull());
    await el.updateComplete;
    const err = el.querySelector('[data-testid="notif-error"]')!;
    expect(err.getAttribute('role')).toBe('alert');
    await (err as El).updateComplete;
    expect(deepText(err.shadowRoot!)).toContain('Retry');
    expect(el.querySelector('[data-testid="notif-empty-cta"]')).toBeNull();
    expect(el.textContent).not.toContain('No notifications yet');
    // Nothing loaded, nothing to mark read: no Mark all read at all (round 8 V7).
    expect(el.querySelector('[data-testid="notif-read-all"]')).toBeNull();
  });

  it('Retry loads the list, and then the empty state shows', async () => {
    const f = fakeFetch({ 'GET /api/notifications': fail });
    const el = document.createElement('hud-bell') as El;
    document.body.append(el);
    await until(() => expect(el.querySelector('[data-testid="notif-error"]')).not.toBeNull());
    f.set('GET /api/notifications', () => ({ items: [], unread: 0 }));
    deep<HTMLButtonElement>(el, '[data-testid="notif-error"] button.retry, button.retry')!.click();
    await until(() => expect(el.querySelector('[data-testid="notif-empty-cta"]')).not.toBeNull());
    expect(el.querySelector('[data-testid="notif-error"]')).toBeNull();
  });
});

describe('S3: Pipeline when a reload fails', () => {
  const mountStage = async (): Promise<El> => {
    const el = document.createElement('hud-stage-pipeline') as El;
    document.body.append(el);
    await el.updateComplete;
    return el;
  };
  const revisit = async (el: El) => {
    el.route = ['again'];
    await el.updateComplete;
  };

  it('with nothing loaded before, shows only the error with Retry: no empty state, no "showing what was loaded before"', async () => {
    const f = fakeFetch({ 'GET /api/applications': () => [] });
    const el = await mountStage();
    el.route = [];
    await until(() => expect(deepText(el.shadowRoot!)).toContain('No applications yet'));
    f.set('GET /api/applications', fail);
    await revisit(el);
    await until(() => expect(deep(el.shadowRoot!, 'hud-error[variant="block"]')).not.toBeNull());
    const text = deepText(el.shadowRoot!);
    expect(text).not.toContain('No applications yet');
    expect(text).not.toContain('Showing what was loaded before');
    expect(deep(el.shadowRoot!, '[data-testid="refresh-error"]')).toBeNull();
  });

  it('with cards loaded before, keeps the board and says it is showing what was loaded before', async () => {
    const f = fakeFetch({ 'GET /api/applications': () => [app('novalabs', 'applied', 'Nova Labs Analytics Engineer')] });
    const el = await mountStage();
    el.route = [];
    await until(() => expect(deep(el.shadowRoot!, '[data-app-id="novalabs"]')).not.toBeNull());
    f.set('GET /api/applications', fail);
    await revisit(el);
    await until(() => expect(deep(el.shadowRoot!, '[data-testid="refresh-error"]')).not.toBeNull());
    expect(deep(el.shadowRoot!, '[data-testid="refresh-error"]')!.getAttribute('role')).toBe('alert');
    expect(deepText(el.shadowRoot!)).toContain('Showing what was loaded before');
    expect(deep(el.shadowRoot!, '[data-app-id="novalabs"]')).not.toBeNull();
  });
});

describe('S7: the tour points step 3 at the job link', () => {
  it('"Paste a job, get a resume" targets url-input first', () => {
    const step = TOUR_STEPS.find((s) => s.title.startsWith('Paste a job'));
    expect(step?.target?.[0]).toBe('[data-testid="url-input"]');
  });
});

describe('S12: one icon per action', () => {
  it('"Build a resume" uses the hammer everywhere (Outreach empty state included)', async () => {
    fakeFetch({
      'GET /api/applications': () => [],
      'GET /api/outreach': () => ({
        contacts: [],
        emails: [],
        replies: [],
        due_follow_ups: [],
        sent_today: 0,
        unseen_replies: 0,
        settings: { email: null, from_name: '', daily_cap: 20, follow_up_days: 5, configured: false, polish_available: false, last_check_ms: null, last_error: null },
      }),
    });
    const el = document.createElement('hud-stage-outreach') as El;
    document.body.append(el);
    await until(() => expect(deepAll(el.shadowRoot!, 'a[href="#resumes"]').length).toBeGreaterThan(0), 2000);
    const icons = deepAll(el.shadowRoot!, 'a[href="#resumes"] sl-icon').map((i) => i.getAttribute('name'));
    expect(icons.length).toBeGreaterThan(0);
    for (const name of icons) expect(name).toBe('hammer');
  });
});
