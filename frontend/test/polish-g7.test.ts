// Polish G7 (polish-ui-components): the other Settings tabs (Account, Profile, Connections, Job
// sources, Saved searches, Privacy & data) on the standard controls, with inline validation and
// saves that wait for a commit.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../src/stages/settings/tab-connections';
import '../src/stages/settings/tab-profile';
import '../src/stages/settings/tab-saved';
import '../src/stages/settings/tab-sources';
import '../src/stages/settings/tab-privacy';
import '../src/stages/settings/tab-account';
import type { SavedItem } from '../src/stages/settings/saved-model';
import { fakeFetch, until, type Call } from './fake-fetch';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const src = (f: string) => readFileSync(join(process.cwd(), 'src/stages/settings', f), 'utf8');
const writes = (calls: Call[], path: string) => calls.filter((c) => c.method !== 'GET' && c.path === path);
type Tab = HTMLElement & { active: boolean; updateComplete: Promise<boolean> };

function mount(tag: string): Tab {
  const el = document.createElement(tag) as Tab;
  el.active = true;
  document.body.append(el);
  return el;
}

function typeNumber(input: HTMLInputElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  // A spin-button step also fires `change` at once.
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

const OUTREACH = {
  contacts: [],
  emails: [],
  replies: [],
  due_follow_ups: [],
  sent_today: 2,
  unseen_replies: 0,
  settings: { email: 'me@gmail.test', from_name: 'Me', daily_cap: 20, follow_up_days: 5, configured: true, polish_available: false, last_check_ms: null, last_error: null },
};
const NOT_CONNECTED = { ...OUTREACH, settings: { ...OUTREACH.settings, email: null, configured: false } };

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('polish G7 · Connections (p5-10 … p5-16)', () => {
  it('p5-10: three arrow steps on the daily cap send one PATCH, after the field is still', async () => {
    const f = fakeFetch({
      'GET /api/outreach': () => OUTREACH,
      'GET /api/chat/status': () => ({ available: true, provider: 'api', can_connect: true }),
      'PATCH /api/mail/settings': (b) => ({ ...OUTREACH.settings, ...(b as object) }),
    });
    const el = mount('hud-settings-connections');
    await until(() => expect(el.querySelector('#cap')).not.toBeNull());
    const cap = el.querySelector<HTMLInputElement>('#cap')!;
    expect(cap.classList.contains('field-input')).toBe(true);
    expect(el.querySelector('#cap-help')?.textContent).toMatch(/1 to 100/);
    typeNumber(cap, '21');
    typeNumber(cap, '22');
    typeNumber(cap, '23');
    await sleep(100);
    expect(writes(f.calls, '/api/mail/settings')).toHaveLength(0);
    await until(() => expect(writes(f.calls, '/api/mail/settings')).toHaveLength(1), 2000);
    expect(writes(f.calls, '/api/mail/settings')[0]?.body).toEqual({ daily_cap: 23 });
  });

  it('p5-10: an out-of-range value is flagged inline, never sent, and Escape reverts it', async () => {
    const f = fakeFetch({
      'GET /api/outreach': () => OUTREACH,
      'GET /api/chat/status': () => ({ available: false, provider: null, can_connect: true }),
      'PATCH /api/mail/settings': () => OUTREACH.settings,
    });
    const el = mount('hud-settings-connections');
    await until(() => expect(el.querySelector('#fdays')).not.toBeNull());
    const days = el.querySelector<HTMLInputElement>('#fdays')!;
    typeNumber(days, '45');
    await el.updateComplete;
    expect(days.getAttribute('aria-invalid')).toBe('true');
    expect(el.querySelector('[data-testid="fdays-error"]')?.textContent).toMatch(/0 to 30/);
    days.dispatchEvent(new Event('blur'));
    await sleep(900);
    expect(writes(f.calls, '/api/mail/settings')).toHaveLength(0);
    days.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await el.updateComplete;
    expect(days.value).toBe('5');
    expect(el.querySelector('[data-testid="fdays-error"]')).toBeNull();
  });

  it('p5-11, p5-14: the inbox check sits under the status, Disconnect beside it', async () => {
    fakeFetch({ 'GET /api/outreach': () => OUTREACH, 'GET /api/chat/status': () => ({ available: false, provider: null, can_connect: true }) });
    const el = mount('hud-settings-connections');
    await until(() => expect(el.querySelector('[data-testid="gmail-status"]')).not.toBeNull());
    const row = el.querySelector('.state-row')!;
    expect(row.querySelector('[data-testid="gmail-inbox-status"]')?.textContent).toMatch(/Inbox not checked yet/);
    expect(row.querySelector('[data-testid="gmail-disconnect"]')).not.toBeNull();
  });

  it('p5-13: missing fields are inline errors (no request); a rejected password is inline, not a banner', async () => {
    const f = fakeFetch({
      'GET /api/outreach': () => NOT_CONNECTED,
      'GET /api/chat/status': () => ({ available: false, provider: null, can_connect: true }),
      'PUT /api/mail/account': () => ({ status: 400, body: { error: 'Gmail refused the app password' } }),
    });
    const el = mount('hud-settings-connections');
    await until(() => expect(el.querySelector('#gmail-password')).not.toBeNull());
    el.querySelector<HTMLInputElement>('#gmail-email')!.value = 'me@gmail.test';
    el.querySelector('[data-testid="gmail-connect"]')!.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await until(() => expect(el.querySelector('[data-testid="gmail-password-error"]')).not.toBeNull());
    expect(writes(f.calls, '/api/mail/account')).toHaveLength(0);
    expect(el.querySelector('#gmail-password')?.getAttribute('aria-invalid')).toBe('true');

    el.querySelector<HTMLInputElement>('#gmail-password')!.value = 'abcd efgh ijkl mnop';
    el.querySelector('[data-testid="gmail-connect"]')!.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await until(() => expect(writes(f.calls, '/api/mail/account')).toHaveLength(1));
    await until(() => expect(el.querySelector('[data-testid="gmail-password-error"]')?.textContent).toMatch(/refused/));
    expect(el.querySelector('[data-testid="gmail-error"]')).toBeNull();
  });

  it('p5-15: with an API key working, the AI card adds no second primary', async () => {
    fakeFetch({
      'GET /api/outreach': () => NOT_CONNECTED,
      'GET /api/ai/status': () => ({ provider: 'api', key: { stored: true, last4: 'a1F2', source: 'keychain' }, cli: { found: true, signed_in: true } }),
      'GET /api/ai/usage': () => ({ api_usd_estimate: 0, calls: 0, tokens: 0, as_of: '2026-11-03', cap: null }),
    });
    const el = mount('hud-settings-connections');
    await until(() => expect(el.querySelector('[data-testid="ai-key-row"]')).not.toBeNull());
    await until(() => expect(el.querySelector('[data-testid="gmail-connect"]')).not.toBeNull());
    expect(el.querySelectorAll('.btn.primary')).toHaveLength(1);
  });
});

const DOC = {
  headlines: [{ id: 'h1', text: 'Frontend engineer' }],
  summaries: [{ id: 's1', text: 'Builds UIs.' }],
  skills: [{ id: 'k1', text: 'TypeScript', category: 'Languages' }],
  experience: [
    {
      index: 0,
      title: 'Engineer',
      company: 'Acme',
      dates: '2020 – now',
      max_bullets: 4,
      bullets: [
        { id: 'b1', text: 'Shipped a thing', pin: true, boost: 0 },
        { id: 'b2', text: 'Fixed a thing', pin: false, boost: 1 },
      ],
    },
  ],
  projects: [],
  can_undo: false,
};

function profileServer() {
  return fakeFetch({
    'GET /api/profile/doc': () => DOC,
    'POST /api/profile/ops': () => ({ ok: true }),
    'GET /api/profile/sources': () => ({ links: {}, resumes: [] }),
  });
}

describe('polish G7 · Profile (p5-3 … p5-22)', () => {
  it('p5-4: saving an empty line shows an inline error and sends nothing; Cancel clears it', async () => {
    const f = profileServer();
    const el = mount('hud-settings-profile');
    await until(() => expect(el.querySelector('.pitem[data-id="h1"] [data-testid="pitem-edit"]')).not.toBeNull());
    el.querySelector<HTMLButtonElement>('.pitem[data-id="h1"] [data-testid="pitem-edit"]')!.click();
    await el.updateComplete;
    const ta = el.querySelector<HTMLTextAreaElement>('.pitem[data-id="h1"] textarea')!;
    ta.value = '   ';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    el.querySelector<HTMLButtonElement>('.pitem[data-id="h1"] [data-testid="pitem-save"]')!.click();
    await el.updateComplete;
    expect(el.querySelector('.pitem[data-id="h1"] [data-testid="pitem-error"]')).not.toBeNull();
    expect(ta.getAttribute('aria-invalid')).toBe('true');
    expect(writes(f.calls, '/api/profile/ops')).toHaveLength(0);
    // p5-22: no empty toolbar row while editing.
    expect(el.querySelector('.pitem[data-id="h1"] .pactions')).toBeNull();
    el.querySelector<HTMLButtonElement>('.pitem[data-id="h1"] [data-testid="pitem-cancel"]')!.click();
    await el.updateComplete;
    expect(el.querySelector('[data-testid="pitem-error"]')).toBeNull();
  });

  it('Priority saves once on commit, not on every arrow step', async () => {
    const f = profileServer();
    const el = mount('hud-settings-profile');
    await until(() => expect(el.querySelector('.pitem[data-id="b2"] [data-testid="pitem-priority"]')).not.toBeNull());
    const prio = el.querySelector<HTMLInputElement>('.pitem[data-id="b2"] [data-testid="pitem-priority"]')!;
    expect(el.querySelector(`label[for="${prio.id}"]`)?.textContent).toMatch(/Priority/);
    prio.focus();
    typeNumber(prio, '1.5');
    typeNumber(prio, '2');
    typeNumber(prio, '2.5');
    await sleep(50);
    expect(writes(f.calls, '/api/profile/ops')).toHaveLength(0);
    prio.dispatchEvent(new Event('blur'));
    await until(() => expect(writes(f.calls, '/api/profile/ops')).toHaveLength(1));
    expect(writes(f.calls, '/api/profile/ops')[0]?.body).toEqual({ op: 'boost', id: 'b2', boost: 2.5 });
  });

  it('p5-5 … p5-8: pinned is an icon (not amber text), moves are a group, roles are h3, an empty Projects says so', async () => {
    profileServer();
    const el = mount('hud-settings-profile');
    await until(() => expect(el.querySelector('.pitem[data-id="b1"]')).not.toBeNull());
    expect(el.querySelector('.pitem[data-id="b1"] .ptext .pin-mark')).not.toBeNull();
    expect(el.querySelector('.pitem[data-id="b1"] .btn-group[role="group"]')?.querySelectorAll('button')).toHaveLength(2);
    expect(el.querySelector('.pitem[data-id="b1"] [title]')).toBeNull();
    expect([...el.querySelectorAll('h3.sub')].map((h) => h.textContent).join('|')).toMatch(/Engineer · Acme/);
    expect(el.querySelector('[data-testid="profile-empty-projects"]')).not.toBeNull();
  });
});

const ITEM: SavedItem = { id: 7, query: { q: 'rust engineer' }, interval_hours: 24, min_score: 60, enabled: true, next_run_ms: Date.now() + 3600_000, last_run: null, backoff: [] };

describe('polish G7 · Saved searches (p6-9 … p6-11)', () => {
  it('p6-9: a score out of range is an inline error and nothing is sent; the interval is an sl-select', async () => {
    const f = fakeFetch({ 'PUT /api/saved-searches/7': () => ITEM });
    const row = document.createElement('hud-saved-row') as HTMLElement & { item: SavedItem; updateComplete: Promise<boolean> };
    row.item = ITEM;
    document.body.append(row);
    await row.updateComplete;
    row.querySelector<HTMLButtonElement>('[data-testid="saved-edit"]')!.click();
    await row.updateComplete;
    expect(row.querySelector('[data-testid="saved-edit-interval"]')?.localName).toBe('sl-select');
    const min = row.querySelector<HTMLInputElement>('[data-testid="saved-edit-min"]')!;
    min.value = '150';
    row.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await row.updateComplete;
    expect(row.querySelector('[data-testid="saved-edit-min-error"]')?.textContent).toMatch(/0 to 100/);
    expect(min.getAttribute('aria-invalid')).toBe('true');
    expect(f.calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    // One control height: the Save and Cancel buttons are not .sm.
    expect(row.querySelector('[data-testid="saved-edit-save"]')?.classList.contains('sm')).toBe(false);
  });

  it('p6-10, p6-11: Delete is hud-confirm-delete; the switch is an sl-switch in the row head', async () => {
    fakeFetch({});
    const row = document.createElement('hud-saved-row') as HTMLElement & { item: SavedItem; updateComplete: Promise<boolean> };
    row.item = ITEM;
    document.body.append(row);
    await row.updateComplete;
    expect(row.querySelector('[data-testid="saved-delete"]')?.localName).toBe('hud-confirm-delete');
    const sw = row.querySelector('[data-testid="saved-enabled"]');
    expect(sw?.localName).toBe('sl-switch');
    expect(sw?.closest('.saved-head')).not.toBeNull();
    expect(row.querySelector('.switch-track')).toBeNull();
  });
});

describe('polish G7 · Job sources (p6-12 … p6-14)', () => {
  const PORTALS = {
    categories: ['remote', 'security'],
    enabled_count: 1,
    portals: [
      { id: 'a', name: 'Alpha', url: 'https://alpha.test', region: 'Remote', categories: ['remote'], access: 'feed', enabled: true },
      { id: 'b', name: 'Beta', url: 'https://beta.test', region: 'Remote', categories: ['remote'], access: 'link', enabled: false, no_automation: true },
    ],
  };

  it('uses sl-select for Category, radio buttons for Show and sl-switch per portal; access is a chip', async () => {
    fakeFetch({ 'GET /api/portals': () => PORTALS, 'GET /api/jobs/watchlist': () => ({ text: 'bogus', boards: [], invalid: ['bogus'] }) });
    const el = mount('hud-settings-sources');
    await until(() => expect(el.querySelector('[data-testid="portal-row"]')).not.toBeNull());
    expect(el.querySelector('[data-testid="portals-category"]')?.localName).toBe('sl-select');
    expect(el.querySelector('[data-testid="portals-show"]')?.localName).toBe('sl-radio-group');
    expect(el.querySelectorAll('[data-testid="portals-show"] sl-radio-button')).toHaveLength(3);
    expect(el.querySelector('[data-testid="portal-switch"]')?.localName).toBe('sl-switch');
    expect(el.querySelector('[data-testid="portal-switch"]')?.getAttribute('data-tutorial')).toBe('sources-switch');
    expect(el.querySelector('[data-testid="portal-access"] hud-chip[tone="ok"]')).not.toBeNull();
    expect(el.querySelector('[data-portal-id="b"] sl-tooltip hud-chip')).not.toBeNull();
    expect((el.querySelector<HTMLInputElement>('#portals-search')!.placeholder ?? '').length).toBeLessThanOrEqual(30);
    // p6-14: lines not understood are a warning, and Save is the primary.
    await until(() => expect(el.querySelector('[data-testid="jobs-watchlist-bad"]')).not.toBeNull());
    expect(el.querySelector('[data-testid="jobs-watchlist-bad"]')?.classList.contains('tone-warn')).toBe(true);
    expect(el.querySelector('[data-testid="jobs-watchlist-save"]')?.classList.contains('primary')).toBe(true);
  });

  it('a Show pick filters the list (and echoes a composed input for tutorials)', async () => {
    fakeFetch({ 'GET /api/portals': () => PORTALS, 'GET /api/jobs/watchlist': () => ({ text: '', boards: [], invalid: [] }) });
    const el = mount('hud-settings-sources');
    await until(() => expect(el.querySelectorAll('[data-testid="portal-row"]')).toHaveLength(2));
    const group = el.querySelector<HTMLElement & { value: string }>('[data-testid="portals-show"]')!;
    let echoed = false;
    document.addEventListener('input', () => (echoed = true), { once: true, capture: true });
    group.value = 'off';
    group.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
    await until(() => expect(el.querySelectorAll('[data-testid="portal-row"]')).toHaveLength(1));
    expect(echoed).toBe(true);
  });
});

describe('polish G7 · Privacy & data (p6-1 … p6-17)', () => {
  it('the audit filter is an sl-select; the cells carry the classes the phone card layout uses', async () => {
    fakeFetch({
      'GET /api/audit-log': () => ({ entries: [{ id: 1, at_ms: Date.now(), kind: 'export', summary: 'Exported', outcome: 'ok' }], next_cursor: null }),
      'GET /api/applications': () => [],
    });
    const el = mount('hud-settings-privacy');
    await until(() => expect(el.querySelector('[data-testid="audit-row"]')).not.toBeNull());
    expect(el.querySelector('[data-testid="audit-kind"]')?.localName).toBe('sl-select');
    for (const c of ['when', 'kind', 'what', 'result']) expect(el.querySelector(`[data-testid="audit-row"] td.${c}`)).not.toBeNull();
  });

  it('p6-1, p6-16: the stylesheet stacks the audit table below 600 and pins the cards’ actions to their foot', () => {
    const css = src('tab-privacy.ts');
    expect(css).toMatch(/@media \(max-width: 599px\)\s*\{\s*table\.audit,/);
    // Final polish F3 (q6-3): the cards share rows (subgrid), so the actions line up whatever shows under them.
    expect(css).toMatch(/\.privacy-cards > \.panel \{[^}]*grid-template-rows: subgrid;/);
  });
});

describe('polish G7 · Account', () => {
  it('fields use formStyles (.field, .field-label, .field-input); errors stay inline', async () => {
    const el = mount('hud-settings-account');
    await el.updateComplete;
    expect(el.querySelectorAll('.field > label.field-label + input.field-input')).toHaveLength(2);
    el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await until(() => expect(el.querySelector('.field .field-error')).not.toBeNull());
  });
});

describe('polish G7 · no retired controls left in the G7 tabs', () => {
  it.each(['tab-sources.ts', 'tab-saved.ts', 'tab-privacy.ts', 'tab-connections.ts', 'tab-profile.ts', 'tab-account.ts'])('%s has no native select, switch-track or title= on a control', (f) => {
    const s = src(f);
    expect(s).not.toMatch(/<select\b/);
    expect(s).not.toContain('switch-track');
    expect(s).not.toMatch(/<button[^>]*\stitle=/);
    expect(s).not.toMatch(/@keyframes/);
  });
});
