import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Application } from '../src/api';
import type { AppMailItem, TrackingOverview, TrackingSettings } from '../src/lib/tracking-api';
import { agoShort, aiChip, aiTip, assignChoices, bellItems, bellText, checkMessage, evidence, gmailTag, kindVariant, listed, moveIntent, moveLabel, needsYou, openGmailLabel, stateText, statusLine, thresholdError } from '../src/lib/tracking-model';
import { gatedRequest, gateWords, GATE_KINDS } from '../src/lib/assistant-gate';
import { classify } from '../src/tutorials/sandbox';
import { cardOf } from '../src/stages/pipeline/pipeline-model';
import { deep, fakeFetch, until } from './fake-fetch';
import { toasts } from '../src/lib/toast';
import '../src/components/hud-gmail-tracking';
import '../src/stages/inbox/hud-app-emails';
import '../src/shell/hud-bell';

const NOW = Date.now();

const settings = (over: Partial<TrackingSettings> = {}): TrackingSettings => ({
  enabled: true,
  chosen: null,
  interval_min: 15,
  gmail_connected: true,
  last_check_ms: NOW - 3 * 60_000,
  last_moved: 2,
  last_error: null,
  next_check_ms: NOW + 12 * 60_000,
  running: false,
  ai_match_threshold: 0.8,
  ...over,
});

const item = (over: Partial<AppMailItem> = {}): AppMailItem => ({
  id: 'gm-1',
  from_domain: 'us.greenhouse-mail.io',
  subject: 'Thank you for applying to Northwind Labs',
  received_ms: Date.UTC(2026, 11, 8),
  kind: 'ack',
  label: 'acknowledgment',
  cues: ['thank you for applying'],
  snippet: 'Thank you for your application for the Senior Frontend Engineer role',
  by_claude: false,
  app_id: 'northwind-fe',
  job: 'Senior Frontend Engineer · Northwind Labs',
  status: 'applied',
  candidates: [],
  state: 'moved',
  from_status: 'generated',
  to_status: 'applied',
  read: false,
  updated_ms: 100,
  can_undo: true,
  ...over,
});

const app = (events: Application['events'], status = 'applied'): Application =>
  ({ id: 'northwind-fe', job: 'Senior Frontend Engineer · Northwind Labs', slug: 'northwind-fe', status, notes: '', created_ms: 1, updated_ms: 2, builds: 1, downloads: 0, last_download_ms: null, jd_file: '', pdf: '', tex: '', report: { match_pct: 80, source: null }, events }) as unknown as Application;

describe('tracking model', () => {
  it('says when it last checked and how many missions moved', () => {
    expect(statusLine(settings(), NOW)).toBe('Last checked 3 min ago · 2 missions moved');
    expect(statusLine(settings({ last_moved: 1 }), NOW)).toBe('Last checked 3 min ago · 1 mission moved');
    expect(statusLine(settings({ gmail_connected: false }), NOW)).toBe('Connect Gmail to use this.');
    expect(statusLine(settings({ running: true }), NOW)).toBe('Checking…');
    expect(statusLine(settings({ last_error: 'login failed' }), NOW)).toContain('login failed');
    expect(statusLine(settings({ last_check_ms: null }), NOW)).toBe('Not checked yet.');
    expect(agoShort(NOW - 30_000, NOW)).toBe('just now');
  });

  it('words a check result', () => {
    expect(checkMessage({ read: 6, moved: 2, needs_you: 2, skipped: 1, no_change: 0, waiting: 1 })).toBe('Gmail: 2 missions moved · 2 need you · 1 waiting');
    expect(checkMessage({ read: 0, moved: 0, needs_you: 0, skipped: 0, no_change: 0, waiting: 0 })).toBe('Gmail: no new emails');
  });

  it('colours rejections red and offers green', () => {
    expect(kindVariant('rejection')).toBe('danger');
    expect(kindVariant('offer')).toBe('success');
    expect(moveIntent('rejected')).toBe('danger');
    expect(moveIntent('offer')).toBe('success');
    expect(moveLabel('rejected')).toBe('Move to rejected');
  });

  it('says what happened and lists the evidence', () => {
    expect(stateText(item())).toBe('Moved to Applied');
    expect(stateText(item({ state: 'suggested', to_status: 'offer', by_claude: true }))).toBe('Claude suggests Offer');
    expect(stateText(item({ state: 'superseded' }))).toBe('Your change kept');
    const ev = evidence(item());
    expect(ev).toContain('us.greenhouse-mail.io');
    expect(ev).toContain('2026-12-08');
    expect(ev).toContain('thank you for applying');
  });

  it('lists all but dismissed items, and the bell only unread notifications', () => {
    const items = [item(), item({ id: 'gm-2', state: 'dismissed' }), item({ id: 'gm-3', state: 'info', read: true }), item({ id: 'gm-4', state: 'unmatched', app_id: null, job: null })];
    expect(listed(items).map((i) => i.id)).toEqual(['gm-1', 'gm-3', 'gm-4']);
    expect(bellItems(items).map((i) => i.id)).toEqual(['gm-1', 'gm-4']);
    expect(needsYou(items[3]!)).toBe(true);
    expect(bellText(items[0]!)).toBe('Applied · Northwind Labs');
  });

  it('tags a mission whose last status change came from Gmail, not after Undo or a manual change', () => {
    const moved = app([
      { at_ms: 1, kind: 'built', detail: '' },
      { at_ms: 5, kind: 'status', detail: 'generated -> applied' },
      { at_ms: 5, kind: 'gmail', detail: 'generated -> applied · acknowledgment · Thank you for applying · 2026-12-08' },
    ]);
    expect(gmailTag(moved)).toContain('Thank you for applying');
    const manual = app([...moved.events, { at_ms: 9, kind: 'status', detail: 'applied -> interview' }]);
    expect(gmailTag(manual)).toBeNull();
    const undone = app([...moved.events, { at_ms: 9, kind: 'status', detail: 'applied -> generated' }, { at_ms: 9, kind: 'gmail', detail: 'undone · applied -> generated' }], 'generated');
    expect(gmailTag(undone)).toBeNull();
    expect(cardOf(moved).gmail).toContain('Thank you for applying');
    expect(cardOf(manual).gmail).toBeUndefined();
  });
});

describe('the assistant gate for a Gmail move', () => {
  it('runs the Inbox confirm with the version the card showed', () => {
    expect(GATE_KINDS).toContain('confirm_move');
    expect(gatedRequest({ kind: 'confirm_move', id: 'gm-12', version: 1234 })).toEqual({ method: 'POST', path: '/api/tracking/gm-12/confirm', body: { expect: 1234 } });
    expect(gatedRequest({ kind: 'confirm_move', id: '../x', version: 1 })).toBeNull();
    expect(gatedRequest({ kind: 'confirm_move', id: 'gm-1', version: null })).toBeNull();
    expect(gateWords('confirm_move').done).toBe('Moved');
  });
});

describe('the tutorial sandbox classifies the tracking routes', () => {
  it('reads are mocked and actions blocked or mocked, never unclassified', () => {
    for (const [m, p] of [
      ['GET', '/api/tracking'],
      ['PATCH', '/api/tracking/settings'],
      ['POST', '/api/tracking/check'],
      ['POST', '/api/tracking/gm-1/undo'],
      ['POST', '/api/tracking/gm-1/confirm'],
      ['POST', '/api/tracking/gm-1/assign'],
      ['POST', '/api/tracking/gm-1/dismiss'],
      ['POST', '/api/tracking/gm-1/read'],
      ['POST', '/api/tracking/read-all'],
    ] as const) {
      expect(classify(m, p), `${m} ${p}`).not.toBeNull();
    }
    expect(classify('GET', '/api/tracking')?.mode).toBe('mock');
  });
});

// ------------------------------------------------------------------ components

const overview = (items: AppMailItem[] = [item()], s: Partial<TrackingSettings> = {}): TrackingOverview => ({ settings: settings(s), items, unread: items.filter((i) => !i.read).length });
const q = <T extends HTMLElement = HTMLElement>(el: Element, testid: string) => deep<T>(el, `[data-testid="${testid}"]`);

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  toasts.clear();
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('hud-gmail-tracking (Settings → Connections)', () => {
  it('shows the switch, the interval, the status line and Check now', async () => {
    fakeFetch({ 'GET /api/tracking': () => overview() });
    const el = document.createElement('hud-gmail-tracking');
    document.body.append(el);
    await until(() => expect(q(el, 'tracking-status')?.textContent).toContain('Last checked 3 min ago · 2 missions moved'));
    expect(q(el, 'tracking-switch')).not.toBeNull();
    expect(q(el, 'tracking-switch')?.textContent).toContain('Update missions from Gmail');
    expect(q<HTMLInputElement>(el, 'tracking-interval')?.value).toBe('15');
    expect(q(el, 'tracking-check')?.textContent).toContain('Check now');
    expect(q(el, 'tracking-claude')).toBeNull();
  });

  it('saves the switch and runs Check now with progress', async () => {
    let release: () => void = () => undefined;
    const f = fakeFetch({
      'GET /api/tracking': () => overview(),
      'PATCH /api/tracking/settings': (b) => ({ settings: settings({ enabled: (b as { enabled: boolean }).enabled, chosen: false }) }),
      'POST /api/tracking/check': () => new Promise((r) => (release = () => r({ read: 2, moved: 1, needs_you: 1, skipped: 0, no_change: 0, waiting: 0 }))),
    });
    const el = document.createElement('hud-gmail-tracking');
    document.body.append(el);
    await until(() => expect(q(el, 'tracking-check')).not.toBeNull());
    q<HTMLInputElement>(el, 'tracking-switch-input')!.click();
    await until(() => expect(f.calls.some((c) => c.method === 'PATCH' && (c.body as { enabled: boolean }).enabled === false)).toBe(true));
    q(el, 'tracking-check')!.click();
    await until(() => expect(q(el, 'tracking-check')?.getAttribute('aria-busy')).toBe('true'));
    release();
    await until(() => expect(toasts.items.get().some((t) => t.message.includes('1 mission moved'))).toBe(true));
  });

  it('rejects an interval outside 5-60 without a request', async () => {
    const f = fakeFetch({ 'GET /api/tracking': () => overview() });
    const el = document.createElement('hud-gmail-tracking');
    document.body.append(el);
    await until(() => expect(q(el, 'tracking-interval')).not.toBeNull());
    const input = q<HTMLInputElement>(el, 'tracking-interval')!;
    input.value = '3';
    input.dispatchEvent(new Event('change'));
    await until(() => expect(q(el, 'tracking-interval-error')).not.toBeNull());
    expect(f.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('renders nothing on a server without the feature', async () => {
    fakeFetch({});
    const el = document.createElement('hud-gmail-tracking');
    document.body.append(el);
    await new Promise((r) => setTimeout(r, 30));
    expect(q(el, 'tracking-switch')).toBeNull();
  });
});

describe('Open in Gmail (open-app-email-and-brand)', () => {
  const URL_ = 'https://mail.google.com/mail/?authuser=jordan.sample%40example.com#search/rfc822msgid:gh-ack-0001%40us.greenhouse-mail.io';

  it('names the link with the subject and says it opens a new tab', () => {
    expect(openGmailLabel(item())).toBe('Open in Gmail: Thank you for applying to Northwind Labs (opens in a new tab)');
    expect(openGmailLabel(item({ subject: '' }))).toBe('Open in Gmail: (no subject) (opens in a new tab)');
  });

  it('the bell has the link on a From Gmail item', async () => {
    fakeFetch({
      'GET /api/tracking': () => overview([item({ gmail_url: URL_ })]),
      'GET /api/notifications': () => ({ items: [], unread: 0 }),
    });
    const el = document.createElement('hud-bell');
    document.body.append(el);
    await until(() => expect(deep(el, '[data-testid="notif-gmail-item"]')).not.toBeNull());
    const a = deep<HTMLAnchorElement>(el, 'a[data-testid="notif-gmail-gmail"]')!;
    expect(a).not.toBeNull();
    expect(a.getAttribute('href')).toBe(URL_);
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    expect(a.getAttribute('aria-label')).toContain('Thank you for applying to Northwind Labs');
  });
});

describe('AI matches (gmail-ai-match)', () => {
  const attached = (over: Partial<AppMailItem> = {}) =>
    item({ id: 'gm-9', by_claude: true, subject: 'We received your application', ai: { state: 'attached', app_id: 'northwind-fe', job: 'Senior Frontend Engineer · Northwind Labs', confidence: 0.86, reason: 'Northwind Labs is named in the body.' }, ...over });
  const suggested = (over: Partial<AppMailItem> = {}) =>
    item({ id: 'gm-8', state: 'unmatched', app_id: null, job: null, can_undo: false, subject: 'Thanks for applying to Acme Widgets', candidates: [{ id: 'acme-fe', job: 'Frontend · Acme' }, { id: 'acme-platform', job: 'Platform · Acme' }], ai: { state: 'suggested', app_id: 'acme-platform', job: 'Platform · Acme', confidence: 0.72, reason: 'Acme Widgets is named.' }, ...over });

  it('names the chip, its tip and the suggested pick', () => {
    expect(aiChip(attached())).toBe('Agent 86%');
    expect(aiChip(item())).toBeNull();
    expect(aiChip(suggested())).toBeNull();
    expect(aiTip(attached())).toBe('The agent is 86% sure: Northwind Labs is named in the body.');
    const c = assignChoices(suggested(), []);
    expect(c[0]).toEqual({ id: 'acme-platform', job: 'Suggested (72%): Platform · Acme' });
    expect(c.map((x) => x.id)).toEqual(['acme-platform', 'acme-fe']);
    // No candidates: the open missions, the suggestion first even when it is not among them.
    const open = [{ id: 'acme-fe', job: 'Frontend · Acme' }];
    expect(assignChoices(suggested({ candidates: [] }), open).map((x) => x.id)).toEqual(['acme-platform', 'acme-fe']);
    expect(assignChoices(item({ state: 'unmatched', candidates: [] }), open)).toEqual(open);
    expect(evidence(attached())).toContain('The agent is 86% sure');
  });

  it('checks the threshold as a whole percentage, 50 to 99', () => {
    expect(thresholdError('80')).toBe('');
    expect(thresholdError('50')).toBe('');
    expect(thresholdError('99')).toBe('');
    for (const bad of ['49', '100', '', '80.5', 'abc']) expect(thresholdError(bad)).toContain('50 to 99');
  });

  it('the bell shows the chip on an AI-attached item', async () => {
    fakeFetch({ 'GET /api/tracking': () => overview([attached()]), 'GET /api/notifications': () => ({ items: [], unread: 0 }) });
    const el = document.createElement('hud-bell');
    document.body.append(el);
    await until(() => expect(deep(el, '[data-testid="notif-gmail-ai"]')).not.toBeNull());
    expect(deep(el, '[data-testid="notif-gmail-ai"]')?.textContent?.trim()).toBe('Agent 86%');
  });

  it('Settings shows Move at, saves it and refuses a bad one', async () => {
    const f = fakeFetch({
      'GET /api/tracking': () => overview([]),
      'PATCH /api/tracking/settings': (b) => ({ settings: settings({ ai_match_threshold: (b as { ai_match_threshold: number }).ai_match_threshold }) }),
    });
    const el = document.createElement('hud-gmail-tracking');
    document.body.append(el);
    await until(() => expect(q(el, 'tracking-threshold')).not.toBeNull());
    const input = q<HTMLInputElement>(el, 'tracking-threshold')!;
    expect(input.value).toBe('80');
    expect(input.disabled).toBe(false);
    input.value = '40';
    input.dispatchEvent(new Event('change'));
    await until(() => expect(q(el, 'tracking-threshold-error')).not.toBeNull());
    expect(f.calls.some((c) => c.method === 'PATCH')).toBe(false);
    input.value = '90';
    input.dispatchEvent(new Event('change'));
    await until(() => expect(f.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ ai_match_threshold: 0.9 }));
    expect(q(el, 'tracking-threshold-error')).toBeNull();
  });
});
