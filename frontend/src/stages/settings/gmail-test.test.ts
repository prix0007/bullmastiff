/**
 * Settings → Connections → Gmail: Test connection (desktop-first-run task 4.2, design D5). The
 * server streams one JSON line per step, then the result; the HUD shows the step as the busy label,
 * then the result as text with an icon in a live region, with any long help in an info tip.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lastTestText, readMailTest, testMailConnection, MAIL_TEST_STEP_LABEL } from '../../lib/mail-test';
import { deep, fakeFetch, until } from '../../../test/fake-fetch';
import './tab-connections';

const NOW = Date.now();

function overview(lastTest: unknown = null) {
  return {
    contacts: [],
    emails: [],
    replies: [],
    due_follow_ups: [],
    sent_today: 0,
    unseen_replies: 0,
    settings: {
      email: 'jordan.sample@example.com',
      from_name: 'Jordan Sample',
      daily_cap: 20,
      follow_up_days: 5,
      configured: true,
      polish_available: false,
      last_check_ms: NOW - 60_000,
      last_error: null,
      last_test: lastTest,
    },
  };
}

const lines = (...v: unknown[]) => v.map((x) => JSON.stringify(x)).join('\n') + '\n';

/** A Response whose body arrives in chunks (one per line), like the server's stream. */
function streamed(text: string): Response {
  const chunks = text.split(/(?<=\n)/);
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const ch of chunks) c.enqueue(new TextEncoder().encode(ch));
      c.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } });
}

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
});
afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('mail-test model', () => {
  it('reads the steps in order, then the result', async () => {
    const seen: string[] = [];
    const out = await readMailTest(streamed(lines({ step: 'signing_in' }, { step: 'checking_send' }, { done: true, ok: true, at_ms: NOW })), (s) => seen.push(s));
    expect(seen).toEqual(['signing_in', 'checking_send']);
    expect(out).toMatchObject({ ok: true, at_ms: NOW });
  });

  it('a failed result carries its code, short copy and help', async () => {
    const out = await readMailTest(
      streamed(lines({ step: 'signing_in' }, { done: true, ok: false, code: 'auth_failed', step: 'signing_in', message: 'Google rejected the password. Make a new app password and paste it.', help: 'Long help', at_ms: NOW })),
      () => {},
    );
    expect(out).toMatchObject({ ok: false, code: 'auth_failed', help: 'Long help' });
  });

  it('a stream with no result is an error, not a pass', async () => {
    await expect(readMailTest(streamed(lines({ step: 'signing_in' })), () => {})).rejects.toThrow();
  });

  it('step labels are short and end with an ellipsis', () => {
    expect(MAIL_TEST_STEP_LABEL.signing_in).toBe('Signing in…');
    expect(MAIL_TEST_STEP_LABEL.checking_send).toBe('Checking sending…');
  });

  it('the last result reads as text with its time', () => {
    expect(lastTestText(null, NOW)).toBe('');
    expect(lastTestText({ ok: true, at_ms: NOW - 120_000 }, NOW)).toBe('Last test passed 2m ago.');
    expect(lastTestText({ ok: false, code: 'timeout', message: "Gmail didn't answer in time. Try again.", at_ms: NOW - 60_000 }, NOW)).toMatch(/^Last test failed .*: Gmail didn't answer in time\. Try again\.$/);
  });

  it('POSTs the given credentials, or an empty body for the saved account', async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(init.body ? JSON.parse(String(init.body)) : undefined);
        return streamed(lines({ step: 'signing_in' }, { step: 'checking_send' }, { done: true, ok: true, at_ms: NOW }));
      }),
    );
    await testMailConnection({});
    await testMailConnection({ email: 'jordan.sample@example.com', app_password: 'abcd efgh ijkl mnop' });
    expect(bodies).toEqual([{}, { email: 'jordan.sample@example.com', app_password: 'abcd efgh ijkl mnop' }]);
  });
});

describe('Settings → Connections → Gmail: Test connection', () => {
  async function mount(lastTest: unknown = null) {
    fakeFetch({ 'GET /api/outreach': () => overview(lastTest) });
    const el = document.createElement('hud-settings-connections');
    (el as unknown as { active: boolean }).active = true;
    document.body.append(el);
    await until(() => expect(el.querySelector('[data-testid="gmail-test"]')).not.toBeNull());
    return el;
  }

  it('shows the last result with its time in an empty-then-filled live region', async () => {
    const el = await mount({ ok: true, at_ms: NOW - 120_000 });
    const status = el.querySelector('[data-testid="gmail-test-status"]')!;
    expect(status.getAttribute('role')).toBe('status');
    expect(status.textContent).toMatch(/Last test passed/);
  });

  it('runs the test on the saved account, shows each step, then the result as text with an icon', async () => {
    const el = await mount();
    const status = el.querySelector('[data-testid="gmail-test-status"]')!;
    expect(status.textContent!.trim()).toBe('');
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const sent: unknown[] = [];
    const prev = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        if (String(url).startsWith('/api/mail/test')) {
          sent.push(init.body ? JSON.parse(String(init.body)) : undefined);
          const enc = new TextEncoder();
          const body = new ReadableStream<Uint8Array>({
            async start(c) {
              c.enqueue(enc.encode(lines({ step: 'signing_in' })));
              await gate;
              c.enqueue(enc.encode(lines({ step: 'checking_send' }, { done: true, ok: false, code: 'auth_failed', step: 'checking_send', message: 'Google rejected the password. Make a new app password and paste it.', help: 'Google Account → Security → App passwords.', at_ms: Date.now() })));
              c.close();
            },
          });
          return new Response(body, { status: 200 });
        }
        return prev(url, init);
      }),
    );
    const btn = el.querySelector<HTMLElement & { run(): Promise<void> }>('[data-testid="gmail-test"]')!;
    const done = btn.run();
    await until(() => expect(deep(btn.shadowRoot!, 'button')!.textContent).toContain('Signing in…'));
    release();
    await done;
    expect(sent).toEqual([{}]);
    await until(() => expect(status.textContent).toContain('Google rejected the password. Make a new app password and paste it.'));
    expect(status.querySelector('sl-icon')).not.toBeNull();
    const tip = el.querySelector('[data-testid="gmail-test-help"]');
    expect(tip?.getAttribute('text')).toContain('App passwords');
  });

  it('a reconnect after a failed test shows the server\'s newer result, not the stale failure', async () => {
    let lastTest: unknown = null;
    fakeFetch({ 'GET /api/outreach': () => overview(lastTest) });
    const prev = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => {
        if (String(url).startsWith('/api/mail/test')) {
          return streamed(lines({ step: 'signing_in' }, { done: true, ok: false, code: 'auth_failed', step: 'signing_in', message: 'Google rejected the password. Make a new app password and paste it.', help: 'Make a new app password.', at_ms: Date.now() - 1000 }));
        }
        return prev(url, init);
      }),
    );
    const el = document.createElement('hud-settings-connections');
    (el as unknown as { active: boolean }).active = true;
    document.body.append(el);
    await until(() => expect(el.querySelector('[data-testid="gmail-test"]')).not.toBeNull());
    const status = el.querySelector('[data-testid="gmail-test-status"]')!;
    await el.querySelector<HTMLElement & { run(): Promise<void> }>('[data-testid="gmail-test"]')!.run();
    await until(() => expect(status.textContent).toContain('Google rejected the password'));
    // Disconnect, then connect again with a new app password: the server records a passing test.
    lastTest = { ok: true, at_ms: Date.now() };
    await (el as unknown as { loadMail(): Promise<void> }).loadMail();
    await until(() => expect(status.textContent).toMatch(/Last test passed/));
    expect(el.querySelector('[data-testid="gmail-test-help"]')).toBeNull();
  });
});
