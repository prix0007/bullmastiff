// gmail-ack-flow: "N waiting for you" and the bell's grouped "N emails need you" row (the Pipeline
// card strip and the item-based Inbox list were replaced by gmail-agent-pipeline's decision log,
// tested in gmail-agent-pipeline.test.ts). Every company and person is FICTIONAL.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppMailItem, TrackingOverview, TrackingSettings } from '../src/lib/tracking-api';
import { bellGroups, KIND_CHOICES, needsYouText, newMissionJob, waitingCount, evidence } from '../src/lib/tracking-model';
import { gatedRequest, gateWords, GATE_KINDS } from '../src/lib/assistant-gate';
import { classify } from '../src/tutorials/sandbox';
import { deep, deepAll, fakeFetch, until } from './fake-fetch';
import { toasts } from '../src/lib/toast';
import '../src/stages/pipeline/hud-pipeline-sync';
import '../src/shell/hud-bell';

const NOW = Date.now();

const settings = (over: Partial<TrackingSettings> = {}): TrackingSettings => ({
  enabled: true,
  chosen: null,
  interval_min: 15,
  gmail_connected: true,
  last_check_ms: NOW - 4 * 60_000,
  last_moved: 0,
  last_error: null,
  next_check_ms: NOW + 11 * 60_000,
  running: false,
  ai_match_threshold: 0.8,
  ...over,
});

const item = (over: Partial<AppMailItem> = {}): AppMailItem => ({
  id: 'gm-1',
  from_domain: 'us.greenhouse-mail.io',
  subject: 'Your application to Globex',
  received_ms: Date.UTC(2026, 11, 9),
  kind: 'rejection',
  label: 'rejection',
  cues: ['move forward with other candidates'],
  snippet: 'we have decided to move forward with other candidates',
  by_claude: false,
  app_id: 'globex-platform',
  job: 'Platform Engineer · Globex',
  status: 'applied',
  candidates: [],
  state: 'suggested',
  from_status: 'applied',
  to_status: 'rejected',
  read: false,
  updated_ms: 55,
  can_undo: false,
  ...over,
});

/** A needs-you email: Claude's pick and question, the company it names. */
const asked = (over: Partial<AppMailItem> = {}): AppMailItem =>
  item({
    id: 'gm-7',
    subject: 'Submission confirmation',
    from_domain: 'hcm.oraclecloud.com',
    kind: 'ack',
    label: 'acknowledgment',
    state: 'unmatched',
    app_id: null,
    job: null,
    status: null,
    from_status: null,
    to_status: null,
    by_claude: true,
    needs_you: true,
    ai: { state: 'suggested', app_id: 'spe-platform', job: 'Platform Engineer · SPE', confidence: 0.6, reason: 'Looks like a confirmation, but which SPE role?' },
    ai_company: 'Silver Pine Energy',
    ai_title: '',
    new_mission: null,
    ...over,
  });


const overview = (items: AppMailItem[], s: Partial<TrackingSettings> = {}, skipped: TrackingOverview['skipped'] = []): TrackingOverview => ({ settings: settings(s), items, unread: items.filter((i) => !i.read).length, skipped });
const q = <T extends HTMLElement = HTMLElement>(el: Element, testid: string) => deep<T>(el.shadowRoot ?? el, `[data-testid="${testid}"]`);

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  toasts.clear();
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('the model', () => {
  it('counts what waits for the user and words the grouped bell row', () => {
    expect(waitingCount([item(), asked(), item({ id: 'gm-3', state: 'moved' }), item({ id: 'gm-4', state: 'dismissed' })])).toBe(2);
    expect(needsYouText(1)).toBe('1 email needs you');
    expect(needsYouText(2)).toBe('2 emails need you');
    const g = bellGroups([item(), asked(), asked({ id: 'gm-8' }), asked({ id: 'gm-9', read: true }), item({ id: 'gm-5', state: 'moved' })]);
    // A legacy suggestion waits for the user too: grouped, never its own move button.
    expect(g.needs).toBe(3);
    expect(g.rest.map((i) => i.id)).toEqual(['gm-5']);
  });

  it('offers the five labels and New mission only with a company and a role', () => {
    expect(KIND_CHOICES.map((k) => k.label)).toEqual(['Confirmation', 'Interview', 'Rejection', 'Offer', 'Just info']);
    expect(KIND_CHOICES.map((k) => k.value)).toEqual(['ack', 'interview', 'rejection', 'offer', 'other']);
    expect(newMissionJob(asked({ new_mission: 'Data Engineer · Globex' }))).toBe('Data Engineer · Globex');
    expect(newMissionJob(asked())).toBeNull();
  });

  it('a Claude move is not "a suggestion only"', () => {
    expect(evidence(item({ by_claude: true, state: 'moved', kind: 'ack', label: 'acknowledgment' }))).toContain('Labelled by Claude.');
    expect(evidence(item({ by_claude: true, state: 'suggested' }))).toContain('a suggestion only');
  });

  it('the assistant card adds one email to its suggested mission', () => {
    expect(GATE_KINDS).toContain('assign_email');
    expect(gatedRequest({ kind: 'assign_email', id: 'gm-7', version: 12, sid: 'spe-platform', date: 'ack' })).toEqual({ method: 'POST', path: '/api/tracking/gm-7/assign', body: { app_id: 'spe-platform', kind: 'ack', expect: 12 } });
    expect(gatedRequest({ kind: 'assign_email', id: 'gm-7', version: 12, sid: '', date: 'ack' })).toBeNull();
    expect(gateWords('assign_email').busy).toBe('Adding…');
  });

  it('the tutorial sandbox classifies Not a job email', () => {
    expect(classify('POST', '/api/tracking/gm-1/not-job')).not.toBeNull();
  });
});

describe('"N waiting for you" on the Gmail sync line', () => {
  it('links to Inbox filtered to Needs you when something waits', async () => {
    fakeFetch({ 'GET /api/tracking': () => overview([item(), asked(), asked({ id: 'gm-8' }), item({ id: 'gm-3', state: 'moved' })]) });
    const el = document.createElement('hud-pipeline-sync');
    document.body.append(el);
    await until(() => expect(q(el, 'gmail-sync-waiting')).not.toBeNull());
    const a = q<HTMLAnchorElement>(el, 'gmail-sync-waiting')!;
    expect(a.textContent!.trim()).toBe('3 waiting for you');
    expect(a.getAttribute('href')).toBe('#inbox-needs-you');
    expect(a.getAttribute('aria-label')).toBe('3 application emails waiting for you in Inbox');
  });

  it('says nothing when nothing waits', async () => {
    fakeFetch({ 'GET /api/tracking': () => overview([item({ state: 'moved' })]) });
    const el = document.createElement('hud-pipeline-sync');
    document.body.append(el);
    await until(() => expect(q(el, 'gmail-sync')).not.toBeNull());
    expect(q(el, 'gmail-sync-waiting')).toBeNull();
  });
});

describe('the bell groups emails that need you', () => {
  it('shows one row "3 emails need you" linking to Needs you', async () => {
    fakeFetch({
      'GET /api/tracking': () => overview([asked(), asked({ id: 'gm-8', subject: 'Another' }), item()]),
      'GET /api/notifications': () => ({ items: [], unread: 0 }),
    });
    const el = document.createElement('hud-bell');
    document.body.append(el);
    await until(() => expect(q(el, 'notif-gmail-needs')).not.toBeNull());
    expect(deepAll(el.shadowRoot ?? el, '[data-testid="notif-gmail-needs"]')).toHaveLength(1);
    expect(q(el, 'notif-gmail-needs')!.textContent).toContain('3 emails need you');
    expect(q<HTMLAnchorElement>(el, 'notif-gmail-needs-open')!.getAttribute('href')).toBe('#inbox-needs-you');
    // A legacy suggestion is grouped with them; none has a row of its own.
    expect(deepAll<HTMLElement>(el.shadowRoot ?? el, '[data-testid="notif-gmail-item"]')).toHaveLength(0);
  });
});
