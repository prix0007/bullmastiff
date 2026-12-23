// Round 12, group 9: sandbox safety (a8-1) and two shell details (a7-3, a7-4).
//
// a8-1 (HIGH, SAFETY): a demo answer that was still on its way when the tutorial ended (Exit, Esc,
// or Done after Skip) landed after the real reload, so Settings → Connections kept the demo Gmail
// card ("Connected as you@demo.example.com") and its Disconnect sent a REAL DELETE /api/mail/account.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, isAbort, request, type Method } from '../src/api';
import { HUD_EVENTS } from '../src/lib/events';
import { sandbox, classify, SANDBOX_ROUTES } from '../src/tutorials/sandbox';
import { TutorialEngine, type EngineHost } from '../src/tutorials/engine';
import type { TutorialDef } from '../src/tutorials/types';
import { unreadSummary } from '../src/shell/bell-model';
import '../src/stages/settings/tab-connections';
import '../src/shell/hud-activity';
import { deep, fakeFetch, until, type Call } from './fake-fetch';

const NOT_CONNECTED = {
  contacts: [],
  emails: [],
  replies: [],
  due_follow_ups: [],
  sent_today: 0,
  unseen_replies: 0,
  settings: { email: null, from_name: '', daily_cap: 20, follow_up_days: 5, configured: false, polish_available: false, last_check_ms: null, last_error: null },
};
const REAL_CONNECTED = { ...NOT_CONNECTED, settings: { ...NOT_CONNECTED.settings, email: 'real@gmail.test', configured: true } };

function realServer(overview: unknown = NOT_CONNECTED) {
  return fakeFetch({
    'GET /api/outreach': () => overview,
    'GET /api/chat/status': () => ({ available: false, provider: null, can_connect: true }),
    'DELETE /api/mail/account': () => ({ ok: true }),
  });
}

type Conn = HTMLElement & { active: boolean };
const q = <T extends HTMLElement = HTMLElement>(el: Element, testid: string) => deep<T>(el, `[data-testid="${testid}"]`);
const mailWrites = (calls: Call[]) => calls.filter((c) => c.method !== 'GET' && c.path.startsWith('/api/mail'));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function mountConnections(): Conn {
  const el = document.createElement('hud-settings-connections') as Conn;
  el.active = true;
  document.body.append(el);
  return el;
}

/** A one-step tutorial that turns the sandbox on, run by the real engine against the real sandbox. */
const DEF: TutorialDef = {
  id: 'g9-demo',
  title: 'G9 demo',
  area: 'settings-connections',
  summary: 'Test.',
  minutes: 1,
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sb', on: true },
    { kind: 'point', id: 'look', target: 'connections-claude-status', instruction: 'Look' },
    { kind: 'point', id: 'look2', target: 'connections-claude-status', instruction: 'Look again' },
  ],
} as unknown as TutorialDef;

function engine(): TutorialEngine {
  const host: EngineHost = {
    announce: () => {},
    save: () => {},
    sandbox: (on) => (on ? sandbox.start() : sandbox.stop()),
    watch: () => () => {},
  };
  return new TutorialEngine(host);
}

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  sandbox.delayMs = 0;
});

afterEach(() => {
  sandbox.stop();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('a8-1: a demo answer never outlives the sandbox', () => {
  it('a mocked call still on its way when the sandbox stops is cancelled, not answered with demo data', async () => {
    realServer();
    sandbox.delayMs = 30;
    sandbox.start();
    const pending = api.outreach.overview().then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => ({ ok: false as const, e }),
    );
    sandbox.stop();
    const r = await pending;
    expect(r.ok).toBe(false);
    if (!r.ok) expect(isAbort(r.e)).toBe(true);
  });

  it('a call that started in one tutorial is not answered by the next one', async () => {
    realServer();
    sandbox.delayMs = 30;
    sandbox.start();
    const pending = api.outreach.overview().then(
      () => 'answered',
      () => 'cancelled',
    );
    sandbox.stop();
    sandbox.start();
    expect(await pending).toBe('cancelled');
  });

  for (const path of ['exit', 'esc', 'skip-then-done'] as const) {
    it(`Connections after ${path}: the real (not connected) Gmail form shows, never the demo card`, async () => {
      const f = realServer();
      sandbox.delayMs = 40;
      const el = mountConnections();
      await until(() => expect(q(el, 'gmail-email')).not.toBeNull());
      const e = engine();
      await e.start(DEF);
      expect(sandbox.active.get()).toBe(true);
      // The demo overview and chat status are on their way (40 ms) when the tutorial ends.
      if (path === 'exit' || path === 'esc') {
        // Esc on the coach card calls the same exit (hud-coachmark cardKey → tutorialRunner.exit).
        e.exit();
      } else {
        await e.skip();
        await e.skip();
        e.dismiss();
      }
      await until(() => expect(sandbox.active.get()).toBe(false));
      await sleep(120);
      expect(q(el, 'gmail-status')).toBeNull();
      expect(el.textContent).not.toContain('demo.example.com');
      expect(el.textContent).not.toContain('Demo Claude');
      expect(q(el, 'gmail-email')).not.toBeNull();
      expect(mailWrites(f.calls)).toEqual([]);
    });
  }

  it('Connections with a REAL Gmail connected: after Exit it shows the real account again, never the demo one', async () => {
    realServer(REAL_CONNECTED);
    sandbox.delayMs = 40;
    const el = mountConnections();
    await until(() => expect(q(el, 'gmail-status')?.textContent).toContain('real@gmail.test'));
    const e = engine();
    await e.start(DEF);
    e.exit();
    await sleep(120);
    expect(q(el, 'gmail-status')?.textContent).toContain('real@gmail.test');
    expect(el.textContent).not.toContain('demo.example.com');
  });
});

describe('a8-1 defence in depth: no real write to /api/mail/* while the sandbox is on, or from a demo card', () => {
  it('no /api/mail/* write rule is ever sent to the server in a tutorial', () => {
    const mailWritesRules = SANDBOX_ROUTES.filter((r) => r.pattern.startsWith('/api/mail') && r.method !== 'GET');
    expect(mailWritesRules.length).toBeGreaterThan(0);
    for (const r of mailWritesRules) expect(r.mode, `${r.method} ${r.pattern}`).not.toBe('server');
  });

  it('every write to /api/mail/* while the sandbox is on reaches no server', async () => {
    const f = realServer();
    sandbox.start();
    const methods: Method[] = ['POST', 'PUT', 'PATCH', 'DELETE'];
    for (const path of ['/api/mail/account', '/api/mail/settings', '/api/mail/anything']) {
      for (const m of methods) {
        expect(classify(m, path)?.mode ?? 'block').not.toBe('server');
        await request(m, path, {}).catch(() => {});
      }
    }
    await api.outreach.disconnectMail();
    expect(mailWrites(f.calls)).toEqual([]);
  });

  it('a demo Gmail card left on screen after the sandbox stopped cannot disconnect the real account', async () => {
    const f = realServer(REAL_CONNECTED);
    sandbox.start();
    const el = mountConnections();
    await until(() => expect(q(el, 'gmail-status')?.textContent).toContain('demo.example.com'));
    // Simulate the old race: the sandbox goes off but the demo card is put back before the reload.
    const demoMail = (el as unknown as { mail: unknown }).mail;
    sandbox.stop();
    (el as unknown as { mail: unknown }).mail = demoMail;
    await (el as unknown as { updateComplete: Promise<unknown> }).updateComplete;
    const btn = q<HTMLButtonElement>(el, 'gmail-disconnect');
    btn?.click();
    await sleep(5);
    q<HTMLButtonElement>(el, 'gmail-disconnect')?.click();
    await sleep(30);
    expect(mailWrites(f.calls)).toEqual([]);
  });

  it('the sandbox event fires after the interceptor is removed, so a reload on "off" is real', () => {
    realServer();
    sandbox.start();
    let interceptedAtOff: string | null = null;
    const h = (e: Event) => {
      if ((e as CustomEvent<{ on: boolean }>).detail.on === false) interceptedAtOff = String(sandbox.active.get());
    };
    window.addEventListener(HUD_EVENTS.sandbox, h);
    sandbox.stop();
    window.removeEventListener(HUD_EVENTS.sandbox, h);
    expect(interceptedAtOff).toBe('false');
  });
});

describe('a7-4: the bell says "All read" only when there are notifications', () => {
  it('unreadSummary', () => {
    expect(unreadSummary(0, 0)).toBe('');
    expect(unreadSummary(0, 3)).toBe('All read');
    expect(unreadSummary(2, 3)).toBe('2 unread');
  });
});

describe('a7-3: the Activity dock empty-state CTA and the open toggle', () => {
  it('the empty-state CTA is content-width, and the toggle has a pressed style while the dock is open', async () => {
    const el = document.createElement('hud-activity') as HTMLElement & { open: boolean; updateComplete: Promise<unknown> };
    el.open = true;
    document.body.append(el);
    await el.updateComplete;
    const cta = el.querySelector<HTMLElement>('[data-testid="activity-empty-cta"]');
    expect(cta).not.toBeNull();
    // Polish G1: both rules live in shell.css now (the toggle uses the shell's shared expanded .btn look).
    const css = readFileSync(join(process.cwd(), 'src/shell/shell.css'), 'utf8');
    expect(css).toMatch(/\[data-testid=['"]?activity-empty-cta['"]?\][^{]*\{[^}]*align-self:\s*flex-start/);
    expect(css).toMatch(/hud-app \.btn\[aria-expanded=['"]true['"]\][^{]*\{[^}]*var\(--/);
  });
});
