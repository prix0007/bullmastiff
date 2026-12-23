// add-feature-tutorials T2c: the Outreach, Inbox, Letters and Settings stages around a tutorial
// sandbox (design D28): demo data while it is on, the real data back when it turns off, typed
// signals after each outcome, and the risky controls that stay off in a tutorial.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api';
import { account, saveAccount } from '../src/lib/account';
import { HUD_EVENTS } from '../src/lib/events';
import { outreachStore } from '../src/lib/outreach-store';
import { sandbox } from '../src/tutorials/sandbox';
import { learning } from '../src/stages/settings/learning-store';
import '../src/stages/outreach/hud-stage-outreach';
import '../src/stages/inbox/hud-stage-inbox';
import '../src/stages/letters/hud-stage-letters';
import '../src/stages/settings/tab-privacy';
import '../src/stages/settings/tab-connections';
import { deep, deepText, fakeFetch, until } from './fake-fetch';

const NOW = Date.now();
const REAL_OVERVIEW = {
  contacts: [{ id: 'rc1', app_id: 'real-app', name: 'Real Person', email: 'real.person@real-company.test', role: 'Recruiter', added_ms: NOW }],
  emails: [{ id: 're1', app_id: 'real-app', contact_id: 'rc1', kind: 'initial', subject: 'Real subject', body: 'Real body', attach_pdf: true, status: 'draft', created_ms: NOW, sent_ms: null, message_id: null, in_reply_to: null, error: null, polished: false }],
  replies: [],
  due_follow_ups: [],
  sent_today: 0,
  unseen_replies: 0,
  settings: { email: null, from_name: '', daily_cap: 20, follow_up_days: 5, configured: false, polish_available: false, last_check_ms: null, last_error: null },
};
const REAL_PREFS = {
  remote_ok: true,
  remote_only: false,
  locations: [],
  seniority_min: null,
  seniority_max: null,
  exclude_title_words: [],
  exclude_companies: [],
  salary_floor: null,
  weights: { skill_coverage: 0.5 },
  rerank: { enabled: false, top_n: 20, daily_cap: 20 },
};
const REAL_APPS = [{ id: 'real-app', job: 'Real Job At Real Company', status: 'generated' }];

let signals: string[] = [];
const onSignal = (e: Event) => signals.push((e as CustomEvent<{ name: string }>).detail.name);

function realServer() {
  return fakeFetch({
    'GET /api/outreach': () => REAL_OVERVIEW,
    'GET /api/applications': () => REAL_APPS,
    'GET /api/sentiment': () => ({ summary: { contacted: 0, replied: 0, response_rate: 0, median_hours_to_reply: null, by_label: {}, net_sentiment: 0 }, apps: [] }),
    'GET /api/letters': () => ({ recommenders: [], letters: [], candidate_name: 'Real Name' }),
    'GET /api/profile/bullets': () => [{ id: 'real-b1', section: 'Real Co', text: 'Real bullet from the real profile' }],
    'GET /api/chat/status': () => ({ available: false, provider: null, can_connect: true }),
    'GET /api/audit-log': () => ({ entries: [], next_cursor: null }),
    'GET /api/portals': () => ({ categories: ['remote'], enabled_count: 1, portals: [{ id: 'real-portal', name: 'Real Portal', url: 'https://real.test', region: 'Global', categories: ['remote'], access: 'feed', enabled: true }] }),
    'GET /api/jobs/watchlist': () => ({ text: 'greenhouse:real', boards: [{}], invalid: [] }),
    'GET /api/preferences': () => ({ preferences: REAL_PREFS, saved: true, defaults: REAL_PREFS, levels: ['junior', 'senior'], currencies: ['USD'] }),
  });
}

const q = <T extends HTMLElement = HTMLElement>(el: Element, testid: string) => deep<T>(el.shadowRoot ?? el, `[data-testid="${testid}"]`);
const qs = <T extends HTMLElement = HTMLElement>(el: Element, sel: string) => deep<T>(el.shadowRoot ?? el, sel);
const type = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
  el.value = v;
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
};

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  outreachStore.reset();
  sandbox.delayMs = 0;
  signals = [];
  window.addEventListener(HUD_EVENTS.tutorialSignal, onSignal);
});

afterEach(() => {
  window.removeEventListener(HUD_EVENTS.tutorialSignal, onSignal);
  sandbox.stop();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('the shared outreach store follows the sandbox', () => {
  it('shows demo data while the sandbox is on and the real data again when it turns off', async () => {
    realServer();
    await outreachStore.refresh();
    expect(outreachStore.state.get().data?.contacts[0]?.name).toBe('Real Person');
    sandbox.start();
    await until(() => expect(outreachStore.state.get().apps.length).toBeGreaterThan(0));
    expect(outreachStore.state.get().apps.every((a) => a.id.startsWith('tutorial-'))).toBe(true);
    expect(JSON.stringify(outreachStore.state.get())).not.toContain('Real');
    expect(outreachStore.state.get().data?.settings.configured).toBe(true);
    sandbox.stop();
    await until(() => expect(outreachStore.state.get().data?.contacts[0]?.name).toBe('Real Person'));
    expect(outreachStore.state.get().apps.map((a) => a.id)).toEqual(['real-app']);
  });
});

describe('Outreach in the sandbox', () => {
  it('adds a demo contact, drafts, attaches and dry-runs the named-confirm send, with a signal after each outcome', async () => {
    const f = realServer();
    const el = document.createElement('hud-stage-outreach');
    document.body.append(el);
    await until(() => expect(deepText(el)).toContain('Real Person'));
    sandbox.start();
    await until(() => expect(q<HTMLSelectElement>(el, 'outreach-app')?.value).toMatch(/^tutorial-/));
    expect(deepText(el)).not.toContain('Real Person');
    type(q<HTMLInputElement>(el, 'contact-name')!, 'Sam Example');
    type(q<HTMLInputElement>(el, 'contact-email')!, 'sam@demo.example.com');
    q(el, 'contact-add')!.click();
    await until(() => expect(signals).toContain('outreach:contact-added'));
    expect(qs(el, '[data-testid="contacts"] [data-testid="tutorial-chip"]')?.textContent).toBe('Tutorial');
    q(el, 'draft-btn')!.click();
    await until(() => expect(signals).toContain('outreach:drafted'));
    const attach = q<HTMLInputElement>(el, 'draft-attach')!;
    expect(attach.checked).toBe(false);
    attach.click();
    q(el, 'draft-send')!.click();
    await until(() => expect(q(el, 'draft-send-confirm')?.textContent).toContain('Confirm: send to sam@demo.example.com with resume'));
    expect(signals).not.toContain('outreach:sent');
    q(el, 'draft-send-confirm')!.click();
    await until(() => expect(q(el, 'draft-state')?.textContent).toBe('Sent (tutorial: nothing was sent)'));
    expect(signals).toContain('outreach:sent');
    expect(f.calls.filter((c) => c.method !== 'GET')).toEqual([]);
    sandbox.stop();
    await until(() => expect(deepText(el)).toContain('Real Person'));
    expect(q(el, 'draft-editor')).toBeNull();
    expect(q<HTMLInputElement>(el, 'contact-name')?.value).toBe('');
  });
});

describe('Inbox in the sandbox', () => {
  it('Check inbox brings a demo reply; opening it marks it seen; both signal', async () => {
    const f = realServer();
    const el = document.createElement('hud-stage-inbox');
    document.body.append(el);
    await until(() => expect(q(el, 'replies')).not.toBeNull());
    sandbox.start();
    await until(() => expect(q<HTMLButtonElement>(el, 'inbox-check')?.disabled).toBe(false));
    await until(() => expect(deepText(q(el, 'sentiment-summary')!)).toContain('replied'));
    q(el, 'inbox-check')!.click();
    await until(() => expect(signals).toContain('inbox:checked'));
    await until(() => expect(q(el, 'inbox-unread')?.textContent).toContain('1 unread'));
    expect(qs(el, '[data-testid="replies"] [data-testid="tutorial-chip"]')).not.toBeNull();
    qs(el, '[data-tutorial="inbox-reply"]')!.click();
    await until(() => expect(signals).toContain('inbox:seen'));
    await until(() => expect(q(el, 'inbox-unread')).toBeNull());
    expect(f.calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });
});

describe('the stage heading survives a sandbox switch (found in Brave: focus could not return to Learn this)', () => {
  it('Outreach, Inbox and Letters keep the same Learn this element while their data reloads', async () => {
    realServer();
    for (const tag of ['hud-stage-outreach', 'hud-stage-inbox', 'hud-stage-letters']) {
      const el = document.createElement(tag);
      document.body.append(el);
      await until(() => expect(qs(el, 'hud-learn-this')).not.toBeNull());
      const learn = qs(el, 'hud-learn-this')!;
      sandbox.start();
      await until(() => expect(deepText(el)).toContain('Demo'));
      sandbox.stop();
      await until(() => expect(deepText(el)).not.toContain('Demo'));
      expect(qs(el, 'hud-learn-this'), tag).toBe(learn);
      expect(learn.isConnected, tag).toBe(true);
      el.remove();
    }
  });
});

describe('Letters in the sandbox', () => {
  it('uses demo bullets, drafts and renders a demo letter without a PDF, and confirms dry runs', async () => {
    const f = realServer();
    const el = document.createElement('hud-stage-letters');
    document.body.append(el);
    await until(() => expect(deepText(el)).toContain('Real bullet from the real profile'));
    sandbox.start();
    await until(() => expect(deepText(el)).toContain('Demo '));
    expect(deepText(el)).not.toContain('Real bullet');
    type(q<HTMLInputElement>(el, 'rec-name')!, 'Alex Demo');
    type(q<HTMLInputElement>(el, 'rec-email')!, 'alex@demo.example.com');
    type(q<HTMLInputElement>(el, 'rec-title')!, 'Demo engineering lead');
    type(q<HTMLInputElement>(el, 'rec-org')!, 'Sample Studio');
    type(q<HTMLInputElement>(el, 'rec-relationship')!, 'Demo manager');
    type(q<HTMLInputElement>(el, 'rec-since')!, '2023');
    qs<HTMLInputElement>(el, '[data-tutorial="rec-evidence"]')!.click();
    q(el, 'rec-save')!.click();
    await until(() => expect(signals).toContain('letters:recommender-saved'));
    q(el, 'letter-generate')!.click();
    await until(() => expect(signals).toContain('letters:generated'));
    q(el, 'letter-render')!.click();
    await until(() => expect(signals).toContain('letters:rendered'));
    expect(q(el, 'letter-state')?.textContent).toContain('tutorial');
    expect(q<HTMLIFrameElement>(el, 'letter-preview')?.hidden).toBe(true);
    q(el, 'letter-send')!.click();
    await until(() => expect(q(el, 'letter-send-confirm')).not.toBeNull());
    q(el, 'letter-send-confirm')!.click();
    await until(() => expect(signals).toContain('letters:sent'));
    expect(q(el, 'letter-state')?.textContent).toBe('Sent for review (tutorial: nothing was sent)');
    q(el, 'letter-approve')!.click();
    await until(() => expect(q(el, 'letter-approve-confirm')).not.toBeNull());
    q(el, 'letter-approve-confirm')!.click();
    await until(() => expect(signals).toContain('letters:approved'));
    expect(f.calls.filter((c) => c.method !== 'GET')).toEqual([]);
    sandbox.stop();
    await until(() => expect(deepText(el)).toContain('Real bullet from the real profile'));
    expect(deepText(el)).not.toContain('Alex Demo');
  });
});

describe('Settings tabs in the sandbox', () => {
  it('Privacy: Delete everything stays off with "(tutorial: disabled)", and Export offers a demo bundle without saving a file', async () => {
    realServer();
    const create = vi.fn(() => 'blob:x');
    vi.stubGlobal('URL', Object.assign(Object.create(URL), { createObjectURL: create, revokeObjectURL: vi.fn() }));
    sandbox.start();
    const el = document.createElement('hud-settings-privacy') as HTMLElement & { active: boolean; updateComplete: Promise<boolean> };
    el.active = true;
    document.body.append(el);
    await until(() => expect(q(el, 'audit-row')).not.toBeNull());
    type(q<HTMLInputElement>(el, 'delete-phrase')!, 'delete everything');
    await el.updateComplete;
    const del = q<HTMLButtonElement>(el, 'delete-confirm')!;
    expect(del.disabled).toBe(true);
    expect(del.textContent).toContain('Delete everything (tutorial: disabled)');
    const btn = q(el, 'export-btn') as HTMLElement & { run: () => Promise<void> };
    await btn.run();
    await until(() => expect(q(el, 'export-done')?.textContent).toContain('tutorial-demo-export'));
    expect(signals).toContain('settings:exported');
    expect(create).not.toHaveBeenCalled();
  });

  it('Connections: the Gmail connect button says "(tutorial: disabled)", the AI card shows the demo, and nothing is sent', async () => {
    const f = realServer();
    sandbox.start();
    await api.outreach.disconnectMail();
    const el = document.createElement('hud-settings-connections') as HTMLElement & { active: boolean };
    el.active = true;
    document.body.append(el);
    await until(() => expect(q(el, 'gmail-connect')).not.toBeNull());
    const gmail = q<HTMLButtonElement>(el, 'gmail-connect')!;
    expect(gmail.disabled).toBe(true);
    expect(gmail.textContent).toContain('(tutorial: disabled)');
    // T3: the sandbox answers a demo AI status; the AI card names it as the tutorial's demo and
    // offers no provider, key or limit to change (desktop-ai-provider 8.2).
    await until(() => expect(q(el, 'claude-demo-state'), q(el, 'settings-ai')?.innerHTML).not.toBeNull());
    expect(q(el, 'settings-ai')!.textContent).toContain('Demo AI for this tutorial');
    const radios = [...q(el, 'settings-ai')!.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.length).toBe(3);
    expect(radios.every((r) => r.disabled && !r.checked)).toBe(true);
    expect(q(el, 'settings-ai')!.querySelectorAll('input:not([type="radio"]), button')).toHaveLength(0);
    expect(f.calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });

  it('Account: a demo save changes the shown account only until the sandbox turns off', async () => {
    realServer();
    account.set({ name: 'Real Name', email: 'real@real-company.test', tour_done: true });
    sandbox.start();
    await saveAccount('Demo Learner', 'learner@demo.example.com');
    expect(account.get()?.name).toBe('Demo Learner');
    sandbox.stop();
    expect(account.get()).toEqual({ name: 'Real Name', email: 'real@real-company.test', tour_done: true });
  });

  it('Learning: Cancel signals, and the real status is reloaded when the sandbox turns off', async () => {
    const f = realServer();
    f.set('GET /api/learning/status', () => ({ labelled: 2, min_events: 30, in_use: 'weights', use_learned: false, decision: null }));
    await learning.load();
    expect(learning.status.get()?.labelled).toBe(2);
    sandbox.start();
    await until(() => expect(learning.status.get()?.labelled).toBeGreaterThanOrEqual(30));
    sandbox.delayMs = 5;
    await learning.retrain();
    expect(signals).toContain('settings:retrained');
    const slow = learning.retrain();
    await new Promise((r) => setTimeout(r, 40));
    expect(learning.retraining.get()).toBe(true);
    learning.cancel();
    await slow;
    expect(signals).toContain('settings:retrain-cancelled');
    sandbox.stop();
    await until(() => expect(learning.status.get()?.labelled).toBe(2));
  });
});

describe('Learning across the sandbox boundary (T3)', () => {
  it('a status load still in flight when the sandbox turns off is redone from the real server', async () => {
    const f = realServer();
    f.set('GET /api/learning/status', () => ({ labelled: 2, min_events: 30, in_use: 'weights', use_learned: false, decision: null }));
    sandbox.delayMs = 30;
    sandbox.start();
    learning.status.set(null);
    const first = learning.load();
    // The tutorial ends (Done) while the demo status is still on its way.
    sandbox.stop();
    await first;
    await until(() => expect(learning.status.get()?.labelled).toBe(2));
    expect(learning.loading.get()).toBe(false);
  });
});

describe('your unsaved work survives a tutorial (design D28: real state is kept aside)', () => {
  const settle = async (el: Element) => {
    for (let i = 0; i < 3; i++) await (el as unknown as { updateComplete: Promise<boolean> }).updateComplete;
  };

  async function roundTrip(el: Element, demoText = 'Demo') {
    sandbox.start();
    await until(() => expect(deepText(el)).toContain(demoText));
    sandbox.stop();
    await until(() => expect(deepText(el)).not.toContain(demoText));
    await settle(el);
  }

  it('Outreach: an open draft with unsaved edits, and typed contact fields, come back', async () => {
    realServer();
    const el = document.createElement('hud-stage-outreach');
    document.body.append(el);
    await until(() => expect(q(el, 'draft-btn')).not.toBeNull());
    q(el, 'draft-btn')!.click();
    await until(() => expect(q<HTMLTextAreaElement>(el, 'draft-body')?.value).toBe('Real body'));
    type(q<HTMLTextAreaElement>(el, 'draft-body')!, 'Real body, edited and not saved');
    type(q<HTMLInputElement>(el, 'contact-name')!, 'Half-typed name');
    await roundTrip(el);
    await until(() => expect(q<HTMLTextAreaElement>(el, 'draft-body')?.value).toBe('Real body, edited and not saved'));
    expect(q<HTMLInputElement>(el, 'contact-name')?.value).toBe('Half-typed name');
  });

  it('Letters: a half-filled recommender form comes back', async () => {
    realServer();
    const el = document.createElement('hud-stage-letters');
    document.body.append(el);
    await until(() => expect(q(el, 'rec-name')).not.toBeNull());
    type(q<HTMLInputElement>(el, 'rec-name')!, 'Half-typed recommender');
    await roundTrip(el);
    await until(() => expect(q<HTMLInputElement>(el, 'rec-name')?.value).toBe('Half-typed recommender'));
  });

  it('Settings: unsaved Preferences, watchlist text, account fields and the Gmail form come back', async () => {
    realServer();
    await import('../src/stages/settings/tab-preferences');
    await import('../src/stages/settings/tab-sources');
    await import('../src/stages/settings/tab-account');
    account.set({ name: 'Real Name', email: 'real@real-company.test', tour_done: true });
    const mount = async (tag: string) => {
      const el = document.createElement(tag) as HTMLElement & { active: boolean };
      el.active = true;
      document.body.append(el);
      await settle(el);
      return el;
    };
    const prefs = await mount('hud-settings-preferences');
    await until(() => expect(q(prefs, 'prefs-salary-amount')).not.toBeNull());
    type(q<HTMLInputElement>(prefs, 'prefs-salary-amount')!, '70000');
    const sources = await mount('hud-settings-sources');
    await until(() => expect(q<HTMLTextAreaElement>(sources, 'jobs-watchlist')?.value).toBe('greenhouse:real'));
    type(q<HTMLTextAreaElement>(sources, 'jobs-watchlist')!, 'greenhouse:real\nlever:unsaved');
    const acct = await mount('hud-settings-account');
    await until(() => expect(q<HTMLInputElement>(acct, 'account-name')?.value).toBe('Real Name'));
    type(q<HTMLInputElement>(acct, 'account-name')!, 'Real Name, unsaved');
    const conn = await mount('hud-settings-connections');
    await until(() => expect(q(conn, 'gmail-email')).not.toBeNull());
    type(q<HTMLInputElement>(conn, 'gmail-email')!, 'typed@real-company.test');
    sandbox.start();
    await until(() => expect(q(conn, 'gmail-status')?.textContent).toContain('demo.example.com'));
    sandbox.stop();
    await until(() => expect(q<HTMLInputElement>(conn, 'gmail-email')?.value).toBe('typed@real-company.test'));
    await until(() => expect(q<HTMLInputElement>(prefs, 'prefs-salary-amount')?.value).toBe('70000'));
    expect(q(prefs, 'prefs-save')!.hasAttribute('disabled')).toBe(false);
    await until(() => expect(q<HTMLTextAreaElement>(sources, 'jobs-watchlist')?.value).toBe('greenhouse:real\nlever:unsaved'));
    expect(q<HTMLInputElement>(acct, 'account-name')?.value).toBe('Real Name, unsaved');
  });
});
