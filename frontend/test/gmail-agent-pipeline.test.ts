// gmail-agent-pipeline (task 2.6): the Inbox decision log (rows, filter chips with link hashes,
// Show more, Undo with a busy state, info tips, loading / empty / error states), the "N emails
// waiting for the agent" banner for each cause, the Settings card without the Claude switch
// ("Move at"), the bell's "Rejected · <company>" with Undo and "Agent 93%", the Pipeline line
// "N waiting for the agent", and no Pipeline mail strip. Every person and company is FICTIONAL.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Application } from '../src/api';
import type { AppMailItem, TrackingOverview, TrackingSettings, WaitCause } from '../src/lib/tracking-api';
import { aiChip, bellText, checkMessage, statusLine } from '../src/lib/tracking-model';
import { DECISIONS, agentChip, decisionText, filterFromHash, labelText, logHash, moveText, reasonTip, waitAction, waitText, type LogEntry, type LogPage } from '../src/stages/inbox/decision-log-model';
import { classify } from '../src/tutorials/sandbox';
import { deep, deepAll, fakeFetch, until } from './fake-fetch';
import { toasts } from '../src/lib/toast';
import '../src/stages/inbox/hud-app-emails';
import '../src/components/hud-gmail-tracking';
import '../src/stages/pipeline/hud-pipeline-sync';
import '../src/stages/pipeline/hud-stage-pipeline';
import '../src/shell/hud-bell';

const NOW = Date.now();
const GMAIL = 'https://mail.google.com/mail/?authuser=jordan.sample%40example.com#search/rfc822msgid:ql-0001%40quillfeather.example';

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

const overview = (o: Partial<TrackingOverview> = {}, s: Partial<TrackingSettings> = {}): TrackingOverview => ({
  settings: settings(s),
  items: [],
  unread: 0,
  waiting: 0,
  wait_cause: null,
  needs_you: 0,
  agent_ready: true,
  ...o,
});

const entry = (over: Partial<LogEntry> = {}): LogEntry => ({
  id: 10,
  at_ms: NOW - 60_000,
  decision: 'moved',
  by: 'agent',
  label: 'rejection',
  sentiment: 'negative',
  confidence: 0.93,
  app_id: 'quill-fe',
  mission: 'Senior Frontend Engineer · Quillfeather Labs',
  from_status: 'applied',
  to_status: 'rejected',
  domain: 'quillfeather.example',
  subject: 'Thank you for your application',
  reason: 'Says they will not be progressing the application.',
  evidence: ['not be progressing'],
  gmail_url: GMAIL,
  app_mail_id: 4,
  undo: true,
  version: 77,
  ...over,
});

const counts = (over: Partial<LogPage['counts']> = {}): LogPage['counts'] => ({ moved: 0, no_change: 0, needs_you: 0, skipped: 0, waiting: 0, undone: 0, ...over });
const page = (entries: LogEntry[], next_before: number | null = null, c: Partial<LogPage['counts']> = {}): LogPage => ({ entries, next_before, counts: counts(c) });

/** A needs-you email in the overview (the actions' data). */
const asked = (over: Partial<AppMailItem> = {}): AppMailItem => ({
  id: 'gm-7',
  from_domain: 'hcm.oraclecloud.com',
  subject: 'Submission confirmation',
  received_ms: NOW - 3_600_000,
  kind: 'ack',
  label: 'acknowledgment',
  cues: [],
  snippet: '',
  by_claude: true,
  app_id: null,
  job: null,
  status: null,
  candidates: [],
  state: 'unmatched',
  from_status: null,
  to_status: null,
  read: false,
  updated_ms: 5,
  can_undo: false,
  needs_you: true,
  ai: { state: 'suggested', app_id: 'spe-platform', job: 'Platform Engineer · Silver Pine', confidence: 0.72, reason: 'Silver Pine is named, but which role?' },
  new_mission: 'Data Engineer · Silver Pine',
  ...over,
});

const moved = (over: Partial<AppMailItem> = {}): AppMailItem =>
  asked({
    id: 'gm-4',
    subject: 'Thank you for your application',
    from_domain: 'quillfeather.example',
    kind: 'rejection',
    label: 'rejection',
    state: 'moved',
    app_id: 'quill-fe',
    job: 'Senior Frontend Engineer · Quillfeather Labs',
    status: 'rejected',
    from_status: 'applied',
    to_status: 'rejected',
    can_undo: true,
    needs_you: false,
    ai: { state: 'attached', app_id: 'quill-fe', job: 'Senior Frontend Engineer · Quillfeather Labs', confidence: 0.93, reason: 'Says they will not be progressing.' },
    ai_company: 'Quillfeather Labs',
    ...over,
  });

const app = (id: string, status: string, job: string): Application =>
  ({ id, job, slug: id, status, notes: '', created_ms: 1, updated_ms: NOW - 60_000, builds: 1, downloads: 0, last_download_ms: null, jd_file: '', pdf: '', tex: '', report: { match_pct: 80, source: null }, events: [] }) as unknown as Application;

const q = <T extends HTMLElement = HTMLElement>(el: Element, testid: string) => deep<T>(el.shadowRoot ?? el, `[data-testid="${testid}"]`);
const qa = <T extends HTMLElement = HTMLElement>(el: Element, testid: string) => deepAll<T>(el.shadowRoot ?? el, `[data-testid="${testid}"]`);
const query = (full: string) => new URL(full, 'http://x').searchParams;

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  toasts.clear();
  history.replaceState(null, '', '#inbox');
});
afterEach(() => {
  document.body.innerHTML = '';
});

// ------------------------------------------------------------------ the model

describe('decision log model', () => {
  it('names the six decisions in order, each with a link hash', () => {
    expect(DECISIONS).toEqual(['moved', 'no_change', 'needs_you', 'skipped', 'waiting', 'undone']);
    expect(DECISIONS.map(decisionText)).toEqual(['Moved', 'No change', 'Needs you', 'Skipped', 'Waiting', 'Undone']);
    expect(logHash('skipped')).toBe('#inbox-log-skipped');
    expect(logHash('all')).toBe('#inbox-log-all');
    expect(filterFromHash('#inbox-log-needs_you')).toBe('needs_you');
    expect(filterFromHash('#inbox-log-all')).toBe('all');
    // The bell's and the Pipeline's old link still opens Needs you.
    expect(filterFromHash('#inbox-needs-you')).toBe('needs_you');
    expect(filterFromHash('#inbox')).toBe('all');
    expect(filterFromHash('#inbox-log-bogus')).toBeNull();
    expect(filterFromHash('#pipeline')).toBeNull();
  });

  it('words a move, the label line, the agent chip and the reason tip', () => {
    expect(moveText(entry())).toBe('Applied → Rejected');
    expect(moveText(entry({ from_status: null, to_status: null }))).toBe('');
    expect(labelText(entry())).toBe('Rejection · negative · 93%');
    expect(labelText(entry({ label: 'ack', sentiment: 'positive', confidence: 0.86 }))).toBe('Acknowledgment · positive · 86%');
    expect(labelText(entry({ label: null, sentiment: null, confidence: null }))).toBe('');
    expect(agentChip(entry())).toBe('Agent 93%');
    expect(agentChip(entry({ by: 'you' }))).toBeNull();
    expect(agentChip(entry({ confidence: null }))).toBeNull();
    const tip = reasonTip(entry());
    expect(tip).toContain('Says they will not be progressing the application.');
    expect(tip).toContain('not be progressing');
    expect(reasonTip(entry({ by: 'guard', reason: 'Looks like instructions to an AI', evidence: [] }))).toContain('guard');
  });

  it('says why emails wait and what to do for each cause', () => {
    const cases: Array<[WaitCause, string, 'settings' | 'check']> = [
      ['ai_off', '3 emails waiting for the agent · AI is off', 'settings'],
      ['signed_out', '3 emails waiting for the agent · Claude Code is not signed in', 'settings'],
      ['limit', '3 emails waiting for the agent · The usage limit was reached', 'settings'],
      ['offline', '3 emails waiting for the agent · The AI provider was offline', 'check'],
      ['timeout', '3 emails waiting for the agent · The AI provider timed out', 'check'],
      ['budget', '3 emails waiting for the agent · More than this check reads', 'check'],
    ];
    for (const [cause, text, action] of cases) {
      expect(waitText(3, cause)).toBe(text);
      expect(waitAction(cause)).toBe(action);
    }
    expect(waitText(1, 'ai_off')).toBe('1 email waiting for the agent · AI is off');
    expect(waitText(2, null)).toBe('2 emails waiting for the agent');
  });

  it('the check result says moved, needs you and waiting', () => {
    expect(checkMessage({ read: 9, moved: 2, needs_you: 1, skipped: 4, no_change: 1, waiting: 1 })).toBe('Gmail: 2 missions moved · 1 needs you · 1 waiting');
    expect(checkMessage({ read: 3, moved: 0, needs_you: 0, skipped: 3, no_change: 0, waiting: 0 })).toBe('Gmail: 3 emails read · nothing to move');
    expect(checkMessage({ read: 0, moved: 0, needs_you: 0, skipped: 0, no_change: 0, waiting: 0 })).toBe('Gmail: no new emails');
  });

  it('the status line says moved and how many need you', () => {
    expect(statusLine(settings(), NOW)).toBe('Last checked 3 min ago · 2 missions moved');
    expect(statusLine(settings(), NOW, 1)).toBe('Last checked 3 min ago · 2 missions moved · 1 needs you');
  });

  it('the bell says what moved and the agent chip', () => {
    expect(bellText(moved())).toBe('Rejected · Quillfeather Labs');
    expect(bellText(moved({ ai_company: '' }))).toBe('Rejected · Quillfeather Labs');
    expect(bellText(moved({ state: 'undone' }))).toBe('Undone · Quillfeather Labs');
    expect(aiChip(moved())).toBe('Agent 93%');
    expect(aiChip(asked())).toBeNull();
  });

  it('the tutorial sandbox answers the log', () => {
    expect(classify('GET', '/api/tracking/log')?.mode).toBe('mock');
  });
});

// ------------------------------------------------------------------ the log

/** The log element and a fake server around it; `log` answers each GET /api/tracking/log. */
function mountLog(routes: Record<string, (body: unknown, url: string, full: string) => unknown>) {
  const f = fakeFetch({ 'GET /api/applications': () => [], ...routes });
  const el = document.createElement('hud-app-emails');
  document.body.append(el);
  return { el, f };
}

describe('Inbox decision log', () => {
  it('shows a loading skeleton, then one row per decision with its words', async () => {
    let release: () => void = () => {};
    const { el } = mountLog({
      'GET /api/tracking': () => overview(),
      'GET /api/tracking/log': () =>
        new Promise((r) =>
          (release = () =>
            r(
              page(
                [
                  entry(),
                  entry({ id: 9, decision: 'skipped', by: 'agent', label: null, sentiment: 'neutral', confidence: 0.97, app_id: null, mission: null, from_status: null, to_status: null, subject: 'Your order has shipped', domain: 'shop.example', reason: 'Not about a job application: shop receipt', evidence: [], undo: false, app_mail_id: 3, gmail_url: null }),
                ],
                null,
                { moved: 1, skipped: 1 },
              ),
            )),
        ),
    });
    await until(() => expect(q(el, 'log-skeleton')).not.toBeNull());
    expect(q(el, 'log-skeleton')!.getAttribute('aria-busy')).toBe('true');
    release();
    await until(() => expect(qa(el, 'log-row')).toHaveLength(2));
    expect(q(el, 'log-skeleton')).toBeNull();
    const [mv, sk] = qa(el, 'log-row');
    expect(mv!.dataset.decision).toBe('moved');
    expect(q(mv!, 'log-decision')!.textContent!.trim()).toBe('Moved');
    expect(mv!.textContent).toContain('Thank you for your application');
    expect(mv!.textContent).toContain('quillfeather.example');
    expect(q(mv!, 'log-move')!.textContent).toContain('Applied → Rejected');
    expect(q(mv!, 'log-move')!.textContent).toContain('Senior Frontend Engineer · Quillfeather Labs');
    expect(q(mv!, 'log-label')!.textContent!.trim()).toBe('Rejection · negative · 93%');
    expect(q(mv!, 'log-agent')!.textContent!.trim()).toBe('Agent 93%');
    expect(q(mv!, 'log-reason')!.textContent).toContain('Says they will not be progressing the application.');
    expect(q(mv!, 'log-reason-tip')!.tagName).toBe('HUD-INFO-TIP');
    expect(q(mv!, 'log-reason-tip')!.getAttribute('text')).toContain('not be progressing');
    expect(q(mv!, 'log-undo')).not.toBeNull();
    const gm = q<HTMLAnchorElement>(mv!, 'log-gmail')!;
    expect(gm.getAttribute('href')).toBe(GMAIL);
    expect(gm.getAttribute('target')).toBe('_blank');
    expect(gm.getAttribute('rel')).toBe('noopener noreferrer');
    expect(q(sk!, 'log-decision')!.textContent!.trim()).toBe('Skipped');
    expect(q(sk!, 'log-reason')!.textContent).toContain('Not about a job application: shop receipt');
    expect(q(sk!, 'log-undo')).toBeNull();
    expect(q(sk!, 'log-gmail')).toBeNull();
  });

  it('filter chips carry counts and link hashes, and narrow the list', async () => {
    const { el, f } = mountLog({
      'GET /api/tracking': () => overview(),
      'GET /api/tracking/log': (_b, _u, full) => {
        const d = query(full).get('decision');
        const all = [entry(), entry({ id: 9, decision: 'skipped', undo: false, reason: 'Not about a job application: shop receipt' })];
        return page(d ? all.filter((e) => e.decision === d) : all, null, { moved: 1, skipped: 1 });
      },
    });
    await until(() => expect(qa(el, 'log-row')).toHaveLength(2));
    const chips = qa<HTMLAnchorElement>(el, 'log-filter');
    expect(chips.map((c) => c.dataset.decision)).toEqual(['all', ...DECISIONS]);
    expect(chips.map((c) => c.getAttribute('href'))).toEqual(['#inbox-log-all', ...DECISIONS.map((d) => `#inbox-log-${d}`)]);
    expect(chips[0]!.textContent!.replace(/\s+/g, ' ').trim()).toBe('All 2');
    expect(chips[1]!.textContent!.replace(/\s+/g, ' ').trim()).toBe('Moved 1');
    expect(chips[0]!.getAttribute('aria-current')).toBe('true');
    const skipped = chips.find((c) => c.dataset.decision === 'skipped')!;
    skipped.click();
    await until(() => expect(qa(el, 'log-row')).toHaveLength(1));
    expect(qa(el, 'log-row')[0]!.dataset.decision).toBe('skipped');
    expect(f.calls.some((c) => c.path === '/api/tracking/log')).toBe(true);
    expect(location.hash).toBe('#inbox-log-skipped');
    expect(qa<HTMLAnchorElement>(el, 'log-filter').find((c) => c.dataset.decision === 'skipped')!.getAttribute('aria-current')).toBe('true');
  });

  it('opens on the filter in the link', async () => {
    history.replaceState(null, '', '#inbox-log-needs_you');
    const seen: Array<string | null> = [];
    const { el } = mountLog({
      'GET /api/tracking': () => overview(),
      'GET /api/tracking/log': (_b, _u, full) => {
        seen.push(query(full).get('decision'));
        return page([]);
      },
    });
    await until(() => expect(seen).toContain('needs_you'));
    await until(() => expect(q(el, 'log-none')).not.toBeNull());
  });

  it('Show more pages with next_before', async () => {
    const asked_for: Array<string | null> = [];
    const { el } = mountLog({
      'GET /api/tracking': () => overview(),
      'GET /api/tracking/log': (_b, _u, full) => {
        const before = query(full).get('before');
        asked_for.push(before);
        return before === '9' ? page([entry({ id: 8, decision: 'no_change', undo: false })], null) : page([entry(), entry({ id: 9, decision: 'no_change', undo: false })], 9);
      },
    });
    await until(() => expect(qa(el, 'log-row')).toHaveLength(2));
    const more = q<HTMLButtonElement>(el, 'log-more')!;
    expect(more.textContent).toContain('Show more');
    more.click();
    await until(() => expect(qa(el, 'log-row')).toHaveLength(3));
    expect(asked_for).toEqual([null, '9']);
    expect(q(el, 'log-more')).toBeNull();
  });

  it('Undo is busy until done, then the Undone row is at the top and the result announced', async () => {
    let undone = false;
    let release: () => void = () => {};
    const { el, f } = mountLog({
      'GET /api/tracking': () => overview(),
      'GET /api/tracking/log': () => page(undone ? [entry({ id: 11, decision: 'undone', by: 'you', undo: false }), entry({ undo: false })] : [entry()]),
      'POST /api/tracking/gm-4/undo': () =>
        new Promise((r) =>
          (release = () => {
            undone = true;
            r({ item: moved({ state: 'undone', can_undo: false }), unread: 0 });
          }),
        ),
    });
    await until(() => expect(q(el, 'log-undo')).not.toBeNull());
    const undo = q<HTMLButtonElement>(el, 'log-undo')!;
    expect(undo.getAttribute('aria-label')).toContain('Thank you for your application');
    undo.click();
    await until(() => expect(q(el, 'log-undo')!.getAttribute('aria-busy')).toBe('true'));
    expect(q<HTMLButtonElement>(el, 'log-undo')!.disabled).toBe(true);
    release();
    await until(() => expect(qa(el, 'log-row')[0]!.dataset.decision).toBe('undone'));
    expect(f.calls.some((c) => c.method === 'POST' && c.path === '/api/tracking/gm-4/undo')).toBe(true);
    await until(() => expect(document.getElementById('sr-status')!.textContent).toContain('Undone'));
    expect(document.getElementById('sr-status')!.textContent).toContain('Applied');
  });

  it('a needs-you row keeps Add to mission, New mission, Not a job email and Ignore; a rejection moves at once', async () => {
    let resolved = false;
    const { el, f } = mountLog({
      'GET /api/tracking': () => overview({ items: resolved ? [] : [asked({ id: 'gm-7' })], needs_you: resolved ? 0 : 1 }),
      'GET /api/applications': () => [app('spe-platform', 'applied', 'Platform Engineer · Silver Pine'), app('quill-fe', 'applied', 'Senior Frontend Engineer · Quillfeather Labs')],
      'GET /api/tracking/log': () =>
        page([entry({ id: 12, decision: resolved ? 'moved' : 'needs_you', by: resolved ? 'you' : 'agent', app_mail_id: 7, confidence: 0.72, undo: resolved, subject: 'Submission confirmation', reason: 'Silver Pine is named, but which role?' })]),
      'POST /api/tracking/gm-7/assign': () => {
        resolved = true;
        return { item: asked({ state: 'moved', app_id: 'spe-platform', can_undo: true }), unread: 0 };
      },
    });
    await until(() => expect(q(el, 'app-email-assign')).not.toBeNull());
    const row = qa(el, 'log-row')[0]!;
    expect(row.dataset.decision).toBe('needs_you');
    const pick = q<HTMLSelectElement>(row, 'app-email-pick')!;
    await until(() => expect(pick.options.length).toBe(2));
    expect(pick.selectedOptions[0]!.textContent).toContain('Suggested (72%)');
    expect(q(row, 'app-email-new-mission')!.getAttribute('aria-label')).toBe('New mission: Data Engineer · Silver Pine');
    expect(q(row, 'app-email-not-job')!.textContent!.trim()).toBe('Not a job email');
    expect(q(row, 'app-email-dismiss')!.textContent!.trim()).toBe('Ignore');
    const kind = q<HTMLSelectElement>(row, 'app-email-kind')!;
    kind.value = 'rejection';
    kind.dispatchEvent(new Event('change'));
    q<HTMLButtonElement>(row, 'app-email-assign')!.click();
    await until(() => expect(f.calls.find((c) => c.path === '/api/tracking/gm-7/assign')?.body).toEqual({ app_id: 'spe-platform', kind: 'rejection' }));
    await until(() => expect(document.getElementById('sr-status')!.textContent).toContain('Rejected'));
    await until(() => expect(qa(el, 'log-row')[0]!.dataset.decision).toBe('moved'));
    expect(q(qa(el, 'log-row')[0]!, 'log-undo')).not.toBeNull();
  });

  it('empty: "No emails read yet" with Check now', async () => {
    let checked = false;
    const { el, f } = mountLog({
      'GET /api/tracking': () => overview(),
      'GET /api/tracking/log': () => page(checked ? [entry()] : []),
      'POST /api/tracking/check': () => {
        checked = true;
        return { read: 1, moved: 1, needs_you: 0, skipped: 0, no_change: 0, waiting: 0 };
      },
    });
    await until(() => expect(q(el, 'log-empty')).not.toBeNull());
    expect(q(el, 'log-empty')!.getAttribute('message')).toContain('No emails read yet');
    const btn = q<HTMLButtonElement>(el, 'log-empty-check')!;
    expect(btn.textContent).toContain('Check now');
    btn.click();
    await until(() => expect(f.calls.some((c) => c.path === '/api/tracking/check')).toBe(true));
    await until(() => expect(qa(el, 'log-row')).toHaveLength(1));
    expect(document.getElementById('sr-status')!.textContent).toContain('1 mission moved');
  });

  it('an error says what to do next and retries', async () => {
    let fail = true;
    const { el } = mountLog({
      'GET /api/tracking': () => overview(),
      'GET /api/tracking/log': () => (fail ? { status: 500, body: { error: 'database is locked' } } : page([entry()])),
    });
    await until(() => expect(q(el, 'log-error')).not.toBeNull());
    const err = q(el, 'log-error')!;
    expect(err.getAttribute('heading')).toBe("Couldn't load the email log");
    expect(err.getAttribute('note')).toContain('Retry');
    fail = false;
    err.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(qa(el, 'log-row')).toHaveLength(1));
  });

  it('long help sits behind an info tip, short copy visible', async () => {
    const { el } = mountLog({ 'GET /api/tracking': () => overview(), 'GET /api/tracking/log': () => page([entry()]) });
    await until(() => expect(qa(el, 'log-row')).toHaveLength(1));
    const tip = q(el, 'log-help')!;
    expect(tip.tagName).toBe('HUD-INFO-TIP');
    expect(tip.getAttribute('text')).toMatch(/every/i);
    expect(q(el, 'log-hint')!.textContent!.trim().length).toBeLessThan(60);
  });
});

// ------------------------------------------------------------------ the waiting banner

describe('waiting for the agent banner', () => {
  it('AI off: "3 emails waiting for the agent · AI is off" with Open AI settings', async () => {
    const { el } = mountLog({ 'GET /api/tracking': () => overview({ waiting: 3, wait_cause: 'ai_off', agent_ready: false }), 'GET /api/tracking/log': () => page([entry({ decision: 'waiting', undo: false })]) });
    await until(() => expect(q(el, 'agent-waiting')).not.toBeNull());
    expect(q(el, 'agent-waiting-text')!.textContent!.trim()).toBe('3 emails waiting for the agent · AI is off');
    const a = q<HTMLAnchorElement>(el, 'agent-waiting-settings')!;
    expect(a.textContent).toContain('Open AI settings');
    expect(a.getAttribute('href')).toBe('#settings-connections');
    expect(q(el, 'agent-waiting-check')).toBeNull();
  });

  for (const cause of ['signed_out', 'limit'] as const) {
    it(`${cause}: offers Open AI settings`, async () => {
      const { el } = mountLog({ 'GET /api/tracking': () => overview({ waiting: 2, wait_cause: cause }), 'GET /api/tracking/log': () => page([]) });
      await until(() => expect(q(el, 'agent-waiting')).not.toBeNull());
      expect(q(el, 'agent-waiting-text')!.textContent).toContain(waitText(2, cause));
      expect(q(el, 'agent-waiting-settings')).not.toBeNull();
    });
  }

  for (const cause of ['offline', 'timeout', 'budget'] as const) {
    it(`${cause}: offers Check now, busy while it runs`, async () => {
      let release: () => void = () => {};
      const { el } = mountLog({
        'GET /api/tracking': () => overview({ waiting: 2, wait_cause: cause }),
        'GET /api/tracking/log': () => page([]),
        'POST /api/tracking/check': () => new Promise((r) => (release = () => r({ read: 2, moved: 0, needs_you: 0, skipped: 0, no_change: 2, waiting: 0 }))),
      });
      await until(() => expect(q(el, 'agent-waiting-check')).not.toBeNull());
      expect(q(el, 'agent-waiting-text')!.textContent).toContain(waitText(2, cause));
      q<HTMLButtonElement>(el, 'agent-waiting-check')!.click();
      await until(() => expect(q(el, 'agent-waiting-check')!.getAttribute('aria-busy')).toBe('true'));
      release();
      await until(() => expect(q(el, 'agent-waiting-check')?.getAttribute('aria-busy') ?? 'false').toBe('false'));
    });
  }

  it('is not shown when nothing waits', async () => {
    const { el } = mountLog({ 'GET /api/tracking': () => overview(), 'GET /api/tracking/log': () => page([entry()]) });
    await until(() => expect(qa(el, 'log-row')).toHaveLength(1));
    expect(q(el, 'agent-waiting')).toBeNull();
  });
});

// ------------------------------------------------------------------ Settings

describe('Settings → Connections tracking card', () => {
  it('has no Claude switch, a "Move at" field, and the agent tip', async () => {
    fakeFetch({ 'GET /api/tracking': () => overview({ needs_you: 1 }) });
    const el = document.createElement('hud-gmail-tracking');
    document.body.append(el);
    await until(() => expect(q(el, 'tracking-threshold')).not.toBeNull());
    expect(q(el, 'tracking-claude')).toBeNull();
    expect(q(el, 'tracking-claude-input')).toBeNull();
    expect(el.textContent).not.toContain('Use Claude');
    expect(el.textContent).not.toContain('Auto-attach');
    expect(el.querySelector('label[for="tracking-threshold"]')!.textContent!.trim()).toBe('Move at');
    expect(q<HTMLInputElement>(el, 'tracking-threshold')!.disabled).toBe(false);
    const tip = q(el, 'tracking-tip')!.getAttribute('text')!;
    expect(tip).toMatch(/reads every new inbox email/);
    expect(tip).toMatch(/sure/);
    expect(tip).toMatch(/log/);
    expect(q(el, 'tracking-status')!.textContent).toContain('2 missions moved · 1 needs you');
    expect(q(el, 'tracking-ai-off')).toBeNull();
  });

  it('Move at saves on Enter and refuses a bad value without a request', async () => {
    const f = fakeFetch({
      'GET /api/tracking': () => overview(),
      'PATCH /api/tracking/settings': (b) => ({ settings: settings({ ai_match_threshold: (b as { ai_match_threshold: number }).ai_match_threshold }) }),
    });
    const el = document.createElement('hud-gmail-tracking');
    document.body.append(el);
    await until(() => expect(q(el, 'tracking-threshold')).not.toBeNull());
    const input = q<HTMLInputElement>(el, 'tracking-threshold')!;
    input.value = '100';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await until(() => expect(q(el, 'tracking-threshold-error')).not.toBeNull());
    expect(f.calls.some((c) => c.method === 'PATCH')).toBe(false);
    input.value = '90';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await until(() => expect(f.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ ai_match_threshold: 0.9 }));
  });

  it('AI off: one line that emails wait, with a link to AI settings', async () => {
    fakeFetch({ 'GET /api/tracking': () => overview({ agent_ready: false, waiting: 2, wait_cause: 'ai_off' }) });
    const el = document.createElement('hud-gmail-tracking');
    document.body.append(el);
    await until(() => expect(q(el, 'tracking-ai-off')).not.toBeNull());
    expect(q(el, 'tracking-ai-off')!.textContent).toContain('Emails wait until AI is on');
    expect(q<HTMLAnchorElement>(el, 'tracking-ai-off')!.querySelector('a')!.getAttribute('href')).toBe('#settings-connections');
  });

  it('Check now toasts moved, needs you and waiting', async () => {
    fakeFetch({
      'GET /api/tracking': () => overview(),
      'POST /api/tracking/check': () => ({ read: 5, moved: 1, needs_you: 1, skipped: 2, no_change: 0, waiting: 1 }),
    });
    const el = document.createElement('hud-gmail-tracking');
    document.body.append(el);
    await until(() => expect(q(el, 'tracking-check')).not.toBeNull());
    q(el, 'tracking-check')!.click();
    await until(() => expect(toasts.items.get().some((t) => t.message === 'Gmail: 1 mission moved · 1 needs you · 1 waiting')).toBe(true));
  });
});

// ------------------------------------------------------------------ the bell

describe('the bell', () => {
  it('"Rejected · Quillfeather Labs" with Agent 93% and Undo', async () => {
    let done = false;
    const f = fakeFetch({
      'GET /api/tracking': () => overview({ items: [done ? moved({ state: 'undone', can_undo: false }) : moved()] }),
      'GET /api/notifications': () => ({ items: [], unread: 0 }),
      'POST /api/tracking/gm-4/undo': () => {
        done = true;
        return { item: moved({ state: 'undone', can_undo: false }), unread: 1 };
      },
    });
    const el = document.createElement('hud-bell');
    document.body.append(el);
    await until(() => expect(q(el, 'notif-gmail-item')).not.toBeNull());
    expect(q(el, 'notif-gmail-item')!.textContent).toContain('Rejected · Quillfeather Labs');
    expect(q(el, 'notif-gmail-ai')!.textContent!.trim()).toBe('Agent 93%');
    expect(q(el, 'notif-gmail-move')).toBeNull();
    q<HTMLButtonElement>(el, 'notif-gmail-undo')!.click();
    await until(() => expect(f.calls.some((c) => c.path === '/api/tracking/gm-4/undo')).toBe(true));
    await until(() => expect(q(el, 'notif-gmail-item')!.textContent).toContain('Undone · Quillfeather Labs'));
    expect(q(el, 'notif-gmail-undo')).toBeNull();
  });
});

// ------------------------------------------------------------------ the Pipeline

describe('the Pipeline', () => {
  it('the Gmail line adds "N waiting for the agent"', async () => {
    fakeFetch({ 'GET /api/tracking': () => overview({ waiting: 4, wait_cause: 'limit', needs_you: 1, items: [asked()] }) });
    const el = document.createElement('hud-pipeline-sync');
    document.body.append(el);
    await until(() => expect(q(el, 'gmail-sync-agent')).not.toBeNull());
    const a = q<HTMLAnchorElement>(el, 'gmail-sync-agent')!;
    expect(a.textContent!.trim()).toBe('4 waiting for the agent');
    expect(a.getAttribute('href')).toBe('#inbox-log-waiting');
    expect(q(el, 'gmail-sync-waiting')!.textContent!.trim()).toBe('1 waiting for you');
  });

  it('says nothing about the agent when nothing waits', async () => {
    fakeFetch({ 'GET /api/tracking': () => overview() });
    const el = document.createElement('hud-pipeline-sync');
    document.body.append(el);
    await until(() => expect(q(el, 'gmail-sync')).not.toBeNull());
    expect(q(el, 'gmail-sync-agent')).toBeNull();
  });

  it('cards have no mail strip, even with a legacy suggestion', async () => {
    fakeFetch({
      'GET /api/applications': () => [app('quill-fe', 'applied', 'Senior Frontend Engineer · Quillfeather Labs')],
      'GET /api/tracking': () => overview({ items: [moved({ state: 'suggested', can_undo: false })] }),
    });
    const el = document.createElement('hud-stage-pipeline');
    document.body.append(el);
    await until(() => expect(deep(el.shadowRoot!, '[data-app-id="quill-fe"]')).not.toBeNull());
    await new Promise((r) => setTimeout(r, 30));
    expect(q(el, 'card-mail-strip')).toBeNull();
    expect(q(el, 'card-mail-move')).toBeNull();
  });
});

// ------------------------------------------------------------------ review 5.2 (ECC code, security and UX review)

describe('review 5.2: the decision log', () => {
  it('Undo sends the version and the entry it was clicked on, and keeps focus in the log', async () => {
    let undone = false;
    const { el, f } = mountLog({
      'GET /api/tracking': () => overview(),
      'GET /api/tracking/log': () => page(undone ? [entry({ id: 11, decision: 'undone', by: 'you', undo: false }), entry({ undo: false })] : [entry()]),
      'POST /api/tracking/gm-4/undo': () => {
        undone = true;
        return { item: moved({ state: 'undone', can_undo: false }), unread: 0 };
      },
    });
    await until(() => expect(q(el, 'log-undo')).not.toBeNull());
    const undo = q<HTMLButtonElement>(el, 'log-undo')!;
    undo.focus();
    undo.click();
    await until(() => expect(qa(el, 'log-row')[0]!.dataset.decision).toBe('undone'));
    expect(f.calls.find((c) => c.path === '/api/tracking/gm-4/undo')?.body).toEqual({ expect: 77, entry: 10 });
    await until(() => expect(document.activeElement).not.toBe(document.body));
    expect(el.contains(document.activeElement)).toBe(true);
  });

  it('Add, Not a job email and Ignore keep focus in the log when the row changes', async () => {
    let done = false;
    const { el } = mountLog({
      'GET /api/tracking': () => overview({ items: done ? [] : [asked()], needs_you: done ? 0 : 1 }),
      'GET /api/applications': () => [app('spe-platform', 'applied', 'Platform Engineer · Silver Pine')],
      'GET /api/tracking/log': () => page(done ? [entry({ id: 13, decision: 'skipped', by: 'you', app_mail_id: 7, undo: false })] : [entry({ id: 12, decision: 'needs_you', app_mail_id: 7, undo: false })]),
      'POST /api/tracking/gm-7/dismiss': () => {
        done = true;
        return { item: asked({ state: 'dismissed' }), unread: 0 };
      },
    });
    await until(() => expect(q(el, 'app-email-dismiss')).not.toBeNull());
    const b = q<HTMLButtonElement>(el, 'app-email-dismiss')!;
    b.focus();
    b.click();
    await until(() => expect(qa(el, 'log-row')[0]!.dataset.decision).toBe('skipped'));
    await until(() => expect(document.activeElement).not.toBe(document.body));
    expect(el.contains(document.activeElement)).toBe(true);
  });

  it('a needs-you row with no suggestion starts on "Pick a mission" and Add waits for a pick', async () => {
    const { el, f } = mountLog({
      'GET /api/tracking': () => overview({ items: [asked({ ai: null, candidates: [] })], needs_you: 1 }),
      'GET /api/applications': () => [app('orbit-ui', 'interview', 'UI Engineer · Orbit Analytics'), app('quill-fe', 'applied', 'Senior Frontend Engineer · Quillfeather Labs')],
      'GET /api/tracking/log': () => page([entry({ id: 12, decision: 'needs_you', app_mail_id: 7, confidence: 0.1, undo: false })]),
      'POST /api/tracking/gm-7/assign': () => ({ item: asked({ state: 'moved' }), unread: 0 }),
    });
    await until(() => expect(q(el, 'app-email-assign')).not.toBeNull());
    const pick = q<HTMLSelectElement>(el, 'app-email-pick')!;
    await until(() => expect(pick.options.length).toBe(3));
    expect(pick.value).toBe('');
    expect(pick.selectedOptions[0]!.textContent).toContain('Pick a mission');
    const add = q<HTMLButtonElement>(el, 'app-email-assign')!;
    expect(add.disabled).toBe(true);
    add.click();
    expect(f.calls.some((c) => c.path === '/api/tracking/gm-7/assign')).toBe(false);
    pick.value = 'quill-fe';
    pick.dispatchEvent(new Event('change'));
    await until(() => expect(q<HTMLButtonElement>(el, 'app-email-assign')!.disabled).toBe(false));
    q<HTMLButtonElement>(el, 'app-email-assign')!.click();
    await until(() => expect(f.calls.find((c) => c.path === '/api/tracking/gm-7/assign')?.body).toEqual({ app_id: 'quill-fe' }));
  });

  it('a needs-you entry carries its own controls, beyond the overview items', async () => {
    const { el } = mountLog({
      'GET /api/tracking': () => overview({ items: [], needs_you: 1 }),
      'GET /api/applications': () => [app('spe-platform', 'applied', 'Platform Engineer · Silver Pine')],
      'GET /api/tracking/log': () => page([{ ...entry({ id: 12, decision: 'needs_you', app_mail_id: 7, undo: false }), item: asked() }], null, { needs_you: 1 }),
    });
    await until(() => expect(q(el, 'app-email-assign')).not.toBeNull());
    await until(() => expect(q<HTMLSelectElement>(el, 'app-email-pick')!.selectedOptions[0]!.textContent).toContain('Suggested (72%)'));
  });

  it('an old rule-made suggestion says "Suggested" with no made-up percentage', async () => {
    const old = asked({ by_claude: false, ai: { state: 'suggested', app_id: 'spe-platform', job: 'Platform Engineer · Silver Pine', confidence: null, reason: '' } });
    const { el } = mountLog({
      'GET /api/tracking': () => overview({ items: [old], needs_you: 1 }),
      'GET /api/applications': () => [app('spe-platform', 'applied', 'Platform Engineer · Silver Pine')],
      'GET /api/tracking/log': () => page([entry({ id: 12, decision: 'needs_you', by: 'system', confidence: null, app_mail_id: 7, undo: false })]),
    });
    await until(() => expect(q(el, 'app-email-pick')).not.toBeNull());
    const text = q<HTMLSelectElement>(el, 'app-email-pick')!.selectedOptions[0]!.textContent!;
    expect(text).toContain('Suggested: Platform Engineer · Silver Pine');
    expect(text).not.toContain('%');
  });

  it('an old suggestion to move (from before the agent) offers its move, with the version seen', async () => {
    const legacy = asked({ id: 'gm-8', state: 'suggested', app_id: 'quill-fe', job: 'Senior Frontend Engineer · Quillfeather Labs', to_status: 'applied', from_status: 'generated', ai: null, updated_ms: 41 });
    const { el, f } = mountLog({
      'GET /api/tracking': () => overview({ items: [], needs_you: 1 }),
      'GET /api/tracking/log': () => page([{ ...entry({ id: 14, decision: 'needs_you', by: 'system', app_mail_id: 8, undo: false }), item: legacy }]),
      'POST /api/tracking/gm-8/confirm': () => ({ item: legacy, unread: 0 }),
    });
    await until(() => expect(q(el, 'log-confirm')).not.toBeNull());
    const b = q<HTMLButtonElement>(el, 'log-confirm')!;
    expect(b.textContent).toContain('Move to Applied');
    b.click();
    await until(() => expect(f.calls.find((c) => c.path === '/api/tracking/gm-8/confirm')?.body).toEqual({ expect: 41 }));
  });

  it('Show more drops a page that comes back after the filter changed', async () => {
    let release: () => void = () => {};
    const { el } = mountLog({
      'GET /api/tracking': () => overview(),
      'GET /api/tracking/log': (_b, _u, full) => {
        const p = query(full);
        if (p.get('before') === '9') return new Promise((r) => (release = () => r(page([entry({ id: 8, decision: 'no_change', subject: 'Stale page row', undo: false })], 3))));
        if (p.get('decision') === 'skipped') return page([entry({ id: 20, decision: 'skipped', subject: 'A skipped one', undo: false })]);
        return page([entry(), entry({ id: 9, decision: 'no_change', undo: false })], 9);
      },
    });
    await until(() => expect(q(el, 'log-more')).not.toBeNull());
    q<HTMLButtonElement>(el, 'log-more')!.click();
    await until(() => expect(q(el, 'log-more')!.getAttribute('aria-busy')).toBe('true'));
    qa<HTMLAnchorElement>(el, 'log-filter').find((a) => a.dataset.decision === 'skipped')!.click();
    await until(() => expect(qa(el, 'log-row').map((r) => r.dataset.decision)).toEqual(['skipped']));
    release();
    await new Promise((r) => setTimeout(r, 30));
    expect(qa(el, 'log-row').map((r) => r.dataset.decision)).toEqual(['skipped']);
    expect(el.textContent).not.toContain('Stale page row');
  });

  it('at a narrow width the row head wraps, the subject on its own line', async () => {
    const { appEmailsStyles } = await import('../src/stages/inbox/hud-app-emails');
    const text = appEmailsStyles.cssText.replace(/\s+/g, ' ');
    expect(text).toMatch(/\.log-row \.line\.head \{[^}]*flex-wrap: wrap/);
    expect(text).toMatch(/@media \(max-width: 30rem\) \{[^@]*\.log-row \.subj \{[^}]*flex-basis: 100%/);
    expect(text).toMatch(/\.log-row \.subj \{[^}]*overflow-wrap: break-word/);
  });
});

describe('review 5.2: the bell', () => {
  it('Undo sends the version seen, then the item says Undone and focus stays in the bell', async () => {
    let done = false;
    const f = fakeFetch({
      'GET /api/tracking': () => overview({ items: [done ? moved({ state: 'undone', can_undo: false }) : moved({ updated_ms: 55 })] }),
      'GET /api/notifications': () => ({ items: [], unread: 0 }),
      'POST /api/tracking/gm-4/undo': () => {
        done = true;
        return { item: moved({ state: 'undone', can_undo: false }), unread: 1 };
      },
    });
    const el = document.createElement('hud-bell');
    document.body.append(el);
    await until(() => expect(q(el, 'notif-gmail-undo')).not.toBeNull());
    const b = q<HTMLButtonElement>(el, 'notif-gmail-undo')!;
    b.focus();
    b.click();
    await until(() => expect(f.calls.find((c) => c.path === '/api/tracking/gm-4/undo')?.body).toEqual({ expect: 55 }));
    await until(() => expect(q(el, 'notif-gmail-item')!.textContent).toContain('Undone · Quillfeather Labs'));
    await until(() => {
      const active = el.shadowRoot?.activeElement ?? document.activeElement;
      expect(active).not.toBe(document.body);
      expect(active).not.toBeNull();
    });
  });
});
