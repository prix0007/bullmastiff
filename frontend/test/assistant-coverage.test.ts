// assistant-full-coverage: the panel's side of the new actions.
// - C2 stage actions: an accepted card with `client` is run by the HUD (Jobs through Go to item);
// - C3 user-gated cards: green or red by intent, the exact confirm text, the full preview, the
//   source and the web note; never in Accept all; the click calls /api/assistant/gate, then the
//   UI's own endpoint with the card's version, then /api/assistant/gate-done;
// - C4 chips for the new actions; C5 the tutorial count and the server's copy of the ids.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { deep, fakeFetch, until } from './fake-fetch';
import type { HudAssistant } from '../src/components/hud-assistant';
import '../src/components/hud-assistant';
import { acceptAllIds, suggestionsFor } from '../src/components/assistant-model';
import { gatedRequest, GATE_KINDS } from '../src/lib/assistant-gate';
import { pendingGoto } from '../src/lib/goto';
import { TUTORIALS } from '../src/tutorials/catalogue';
import type { ActionCard } from '../src/lib/assistant-api';

const STATUS = { available: true, provider: 'api', plan: null, can_connect: false, usage: { used: 1, cap: 60, day: '2026-12-09' }, web: { search: true, fetch: true } };

const card = (over: Partial<ActionCard> & Record<string, unknown> = {}): ActionCard =>
  ({
    id: 'a1',
    name: 'profile.add',
    area: 'profile',
    title: 'Add role: Data Intern at Demo Labs',
    summary: '',
    before: null,
    after: 'Data Intern · Demo Labs',
    destructive: false,
    source: { kind: 'message', url: null, label: 'From your message' },
    reason: '',
    guard: { status: 'ok' },
    status: 'open',
    can_undo: false,
    ...over,
  }) as ActionCard;

const sendCard = (over: Record<string, unknown> = {}) =>
  card({
    id: 'a2',
    name: 'outreach.send_email',
    area: 'outreach',
    kind: 'user_gated',
    title: 'Send this email to Avery Example at Demo Labs',
    after: null,
    source: { kind: 'profile', url: null, label: 'From your Outreach draft' },
    reason: 'The follow-up is due.',
    gate: {
      kind: 'send_email',
      id: 'e-1',
      version: 'abc123def4567890',
      intent: 'success',
      confirm: 'Send this email to Avery Example at Demo Labs',
      button: 'Send',
      preview: { fields: [{ label: 'To', value: 'Avery Example <avery.example@example.com>' }, { label: 'Subject', value: 'Following up' }, { label: 'Attachment', value: 'Your resume (PDF)' }], body: 'Hi Avery,\n\nFollowing up on my application.\n\nJordan' },
      web_note: null,
    },
    ...over,
  });

const q = <T extends HTMLElement = HTMLElement>(el: Element, testid: string) => deep<T>(el.shadowRoot!, `[data-testid="${testid}"]`);

function viewport(wide: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation((s: string) => ({ matches: wide && s.includes('min-width'), media: s, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList);
}

async function mount(): Promise<HudAssistant> {
  const el = document.createElement('hud-assistant');
  document.body.append(el);
  el.open = true;
  await el.updateComplete;
  return el;
}

function thread(actions: ActionCard[]) {
  return {
    'GET /api/assistant/status': () => STATUS,
    'GET /api/assistant/threads': () => ({ threads: [{ id: 't-1', title: 'x', updated_ms: 1, count: 2 }] }),
    'GET /api/assistant/threads/t-1': () => ({ id: 't-1', title: 'x', messages: [{ role: 'user', content: 'do it' }, { role: 'assistant', content: 'Here.', session: 'as-1', actions, web: [], tools: [], notes: [] }] }),
  };
}

beforeEach(() => viewport(true));
afterEach(() => {
  document.body.innerHTML = '';
  pendingGoto.set(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('C3 the gate request is the UI request', () => {
  it('builds the same request as each stage', () => {
    expect(gatedRequest({ kind: 'send_email', id: 'e-1', version: 'abc' })).toEqual({ method: 'POST', path: '/api/emails/e-1/send', body: { confirm: true, expect: 'abc' } });
    expect(gatedRequest({ kind: 'approve_letter', id: 'l-1', version: 17 })).toEqual({ method: 'POST', path: '/api/letters/l-1/approve', body: { confirm: true, version: 17 } });
    // review round 1: a letter send names the digest of the text and recipient it showed.
    expect(gatedRequest({ kind: 'send_letter', id: 'l-1', version: 'd1', date: '9 December 2026' })).toEqual({ method: 'POST', path: '/api/letters/l-1/send', body: { confirm: true, date: '9 December 2026', expect: 'd1' } });
    expect(gatedRequest({ kind: 'approve_document', id: 'd-1', version: 5 })).toEqual({ method: 'POST', path: '/api/documents/d-1/approve', body: { confirm: true, version: 5 } });
    expect(gatedRequest({ kind: 'submit_application', id: 'app-1', sid: 's-1', version: 3 })).toEqual({ method: 'POST', path: '/api/apply/sessions/s-1/submit', body: { review_rev: 3, confirm: true } });
    expect(gatedRequest({ kind: 'mark_applied', id: 'app-1', sid: 's-1', version: 'x' })).toEqual({ method: 'POST', path: '/api/apply/sessions/s-1/mark-applied', body: {} });
    // final-lows 3: a delete names the version the card showed (409 on the server when it changed).
    expect(gatedRequest({ kind: 'delete_application', id: 'demo-labs', version: 'x' })).toEqual({ method: 'DELETE', path: '/api/applications/demo-labs?expect=x' });
    expect(gatedRequest({ kind: 'delete_contact', id: 'c-1', version: 'x' })).toEqual({ method: 'DELETE', path: '/api/contacts/c-1?expect=x' });
    expect(gatedRequest({ kind: 'delete_recommender', id: 'r-1', version: 'x' })).toEqual({ method: 'DELETE', path: '/api/recommenders/r-1?expect=x' });
    expect(gatedRequest({ kind: 'delete_letter', id: 'l-1', version: 1796000000000 })).toEqual({ method: 'DELETE', path: '/api/letters/l-1?expect=1796000000000' });
    expect(gatedRequest({ kind: 'delete_draft', id: 'e-1', version: 'x' })).toEqual({ method: 'DELETE', path: '/api/emails/e-1?expect=x' });
    expect(gatedRequest({ kind: 'delete_saved_search', id: '4', version: 'a b&c' })).toEqual({ method: 'DELETE', path: '/api/saved-searches/4?expect=a%20b%26c' });
    // A delete card without a version is not run (review round 1).
    expect(gatedRequest({ kind: 'delete_contact', id: 'c-1', version: null })).toBeNull();
    expect(GATE_KINDS).toHaveLength(14); // + assign_email (gmail-ack-flow), + confirm_move (track-applications-from-gmail)
  });

  it('refuses a kind it does not know and odd ids', () => {
    expect(gatedRequest({ kind: 'send_all', id: 'e-1', version: 'x' })).toBeNull();
    expect(gatedRequest({ kind: 'send_email', id: '../account', version: 'x' })).toBeNull();
    expect(gatedRequest({ kind: 'submit_application', id: 'app-1', version: 3 })).toBeNull();
  });
});

describe('C3 Accept all and the chips', () => {
  it('Accept all never takes a gated or a stage card', () => {
    const cards = [card({ id: 'a1' }), card({ id: 'a2', kind: 'user_gated' } as Partial<ActionCard>), card({ id: 'a3', kind: 'stage' } as Partial<ActionCard>), card({ id: 'a4' })];
    expect(acceptAllIds(cards)).toEqual(['a1', 'a4']);
  });

  it('every stage suggests its new actions', () => {
    const labels = (ctx: Parameters<typeof suggestionsFor>[0]) => suggestionsFor(ctx).map((s) => s.label);
    expect(labels({ stage: 'jobs' })).toContain('Search for senior frontend roles in Bengaluru');
    expect(labels({ stage: 'jobs', item: { kind: 'job', id: 'j-1', label: '' } })).toContain('Make a resume for this job');
    expect(labels({ stage: 'resumes' })).toContain('Make a resume for this job');
    expect(labels({ stage: 'resumes', item: { kind: 'application', id: 'demo-labs', label: 'Demo Labs Analyst' } })).toContain('Write a cover letter');
    expect(labels({ stage: 'outreach', item: { kind: 'contact', id: 'c-1', label: 'Avery Example' } })).toContain('Send the follow-up to Avery Example');
    expect(labels({ stage: 'inbox' })).toContain('Check for new mail');
    expect(labels({ stage: 'letters' })).toContain('Add a recommender');
    expect(labels({ stage: 'settings', item: { kind: 'settings_tab', id: 'saved', label: 'Saved searches' } })).toContain('Start a tutorial');
  });
});

describe('C3 the gated card', () => {
  it('is green with the exact confirm text, the full preview, the source and no Accept', async () => {
    fakeFetch(thread([card(), sendCard()]));
    const el = await mount();
    await until(() => expect(q(el, 'assistant-gate-confirm')).not.toBeNull());
    const btn = q(el, 'assistant-gate-confirm')!;
    expect(btn.textContent?.trim()).toBe('Send');
    expect(btn.classList.contains('success')).toBe(true);
    // review round 1: the name starts with the visible word (label in name).
    expect(btn.getAttribute('aria-label')).toBe('Send: Send this email to Avery Example at Demo Labs');
    const gated = deep(el.shadowRoot!, '[data-card="a2"]')!;
    expect(gated.querySelector('[data-testid="assistant-accept"]')).toBeNull();
    expect(gated.querySelector('[data-testid="assistant-gate-what"]')!.textContent).toContain('Send this email to Avery Example at Demo Labs');
    const preview = gated.querySelector('[data-testid="assistant-gate-preview"]')!.textContent!;
    expect(preview).toContain('avery.example@example.com');
    expect(preview).toContain('Following up on my application.');
    expect(gated.querySelector('[data-testid="assistant-card-source"]')!.textContent).toContain('From your Outreach draft');
    expect(gated.querySelector('[data-testid="assistant-gate-note"]')!.textContent).toContain("Claude's note");
    expect(gated.querySelector('[data-testid="assistant-gate-only-you"]')!.textContent).toMatch(/^Only your click on Send does this. There is no Undo/); // review round 1: one sentence, no Undo first
    // Accept all is not offered for one safe card plus a gated one.
    expect(q(el, 'assistant-accept-all')).toBeNull();
  });

  it('is red for a delete and shows a web note', async () => {
    fakeFetch(
      thread([
        sendCard({
          id: 'a1',
          name: 'contact.delete',
          title: 'Delete contact Avery Example',
          gate: { kind: 'delete_contact', id: 'c-1', version: 'v', intent: 'danger', confirm: 'Delete contact Avery Example', button: 'Delete', preview: { fields: [{ label: 'Contact', value: 'Avery Example <avery.example@example.com>' }], body: null }, web_note: 'Claude read jobs.example.com in this answer: check the preview.' },
        }),
      ]),
    );
    const el = await mount();
    await until(() => expect(q(el, 'assistant-gate-confirm')).not.toBeNull());
    expect(q(el, 'assistant-gate-confirm')!.classList.contains('danger')).toBe(true);
    expect(q(el, 'assistant-gate-web')!.textContent).toContain('jobs.example.com');
  });

  it('calls the gate, then the UI endpoint with the version, then gate-done', async () => {
    const f = fakeFetch({
      ...thread([sendCard({ id: 'a1' })]),
      'POST /api/assistant/gate': () => ({ gate: sendCard().gate }),
      'POST /api/emails/e-1/send': () => ({ id: 'e-1', status: 'sent' }),
      'POST /api/assistant/gate-done': () => ({ applied: ['a1'], actions: [sendCard({ id: 'a1', status: 'applied' })], profile_can_undo: false }),
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-gate-confirm')).not.toBeNull());
    q(el, 'assistant-gate-confirm')!.click();
    await until(() => expect(f.calls.some((c) => c.path === '/api/assistant/gate-done')).toBe(true));
    const order = f.calls.filter((c) => c.method === 'POST').map((c) => c.path);
    expect(order).toEqual(['/api/assistant/gate', '/api/emails/e-1/send', '/api/assistant/gate-done']);
    expect(f.calls.find((c) => c.path === '/api/emails/e-1/send')!.body).toEqual({ confirm: true, expect: 'abc123def4567890' });
    await until(() => expect(q(el, 'assistant-gate-confirm')).toBeNull());
  });

  it('a stale gate stops before the endpoint and says so', async () => {
    const f = fakeFetch({
      ...thread([sendCard({ id: 'a1' })]),
      'POST /api/assistant/gate': () => ({ status: 409, body: { error: 'This email changed since the card was made. Nothing was sent; ask again.', code: 'stale' } }),
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-gate-confirm')).not.toBeNull());
    q(el, 'assistant-gate-confirm')!.click();
    await until(() => expect(q(el, 'assistant-inline-error')).not.toBeNull());
    expect(q(el, 'assistant-inline-error')!.textContent).toContain('Nothing was sent');
    expect(f.calls.some((c) => c.path.startsWith('/api/emails/'))).toBe(false);
  });
});

describe('C2 stage actions', () => {
  it('an accepted search runs in Jobs through Go to item', async () => {
    const search = card({ id: 'a1', name: 'jobs.search', area: 'jobs', kind: 'stage', title: 'Search Jobs: senior frontend in Bengaluru' } as Partial<ActionCard>);
    fakeFetch({
      ...thread([search]),
      'POST /api/assistant/accept': () => ({ applied: ['a1'], actions: [{ ...search, status: 'applied', client: { kind: 'jobs_run', op: 'search', q: 'senior frontend', location: 'Bengaluru', remote_only: false } }], profile_can_undo: false }),
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-accept')).not.toBeNull());
    expect(q(el, 'assistant-accept')!.textContent).toContain('Run');
    q(el, 'assistant-accept')!.click();
    await until(() => expect(pendingGoto.get()?.kind).toBe('jobs_run'));
    expect(pendingGoto.get()).toMatchObject({ op: 'search', q: 'senior frontend', location: 'Bengaluru' });
  });
});

describe('C5 tutorials', () => {
  it('lists 42 tutorials with "Let the assistant act for you"', () => {
    expect(TUTORIALS).toHaveLength(43); // missions-filter
    expect(TUTORIALS.find((t) => t.id === 'assistant-act')?.title).toBe('Let the assistant act for you');
  });

  it("the server's tutorial ids are the catalogue's", () => {
    const rust = readFileSync(`${process.cwd()}/../src/ai/assistant/catalogue.rs`, 'utf8');
    const ids = [...rust.matchAll(/\("([a-z0-9-]+)", "[^"]+"\)/g)].map((m) => m[1]).sort();
    expect(ids).toEqual(TUTORIALS.map((t) => t.id).sort());
  });
});

describe('review round 1 (UX)', () => {
  it('HIGH: a send that went through but could not be confirmed never says "Not done"', async () => {
    fakeFetch({
      ...thread([sendCard({ id: 'a1' })]),
      'POST /api/assistant/gate': () => ({ gate: sendCard().gate }),
      'POST /api/emails/e-1/send': () => ({ id: 'e-1', status: 'sent' }),
      'POST /api/assistant/gate-done': () => ({ status: 500, body: { error: 'internal', code: 'internal' } }),
      'GET /api/outreach': () => ({ contacts: [], emails: [], replies: [], due_follow_ups: [], sent_today: 1, unseen_replies: 0, settings: {} }),
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-gate-confirm')).not.toBeNull());
    q(el, 'assistant-gate-confirm')!.click();
    await until(() => expect(q(el, 'assistant-inline-error')).not.toBeNull());
    const t = q(el, 'assistant-inline-error')!.textContent!;
    expect(t).not.toMatch(/not done/i);
    expect(t).toMatch(/^Sent, but the assistant couldn't confirm it/);
  });

  it('HIGH: the confirm button shows it is working through the three steps', async () => {
    let release: () => void = () => undefined;
    fakeFetch({
      ...thread([sendCard({ id: 'a1' })]),
      'POST /api/assistant/gate': () => ({ gate: sendCard().gate }),
      'POST /api/emails/e-1/send': () => new Promise((r) => (release = () => r({ id: 'e-1', status: 'sent' }))),
      'POST /api/assistant/gate-done': () => ({ applied: ['a1'], actions: [sendCard({ id: 'a1', status: 'applied', applied_label: 'Sent' })], profile_can_undo: false }),
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-gate-confirm')).not.toBeNull());
    q(el, 'assistant-gate-confirm')!.click();
    await until(() => expect(q(el, 'assistant-gate-confirm')!.textContent).toMatch(/Sending…/));
    expect(q(el, 'assistant-gate-confirm')!.querySelector('.spin')).not.toBeNull();
    expect(q(el, 'assistant-gate-confirm')!.getAttribute('aria-busy')).toBe('true');
    release();
    await until(() => expect(q(el, 'assistant-gate-confirm')).toBeNull());
  });

  it('a failed send says it was not sent', async () => {
    fakeFetch({
      ...thread([sendCard({ id: 'a1' })]),
      'POST /api/assistant/gate': () => ({ gate: sendCard().gate }),
      'POST /api/emails/e-1/send': () => ({ status: 502, body: { error: 'smtp refused' } }),
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-gate-confirm')).not.toBeNull());
    q(el, 'assistant-gate-confirm')!.click();
    await until(() => expect(q(el, 'assistant-inline-error')).not.toBeNull());
    expect(q(el, 'assistant-inline-error')!.textContent).toMatch(/^Not sent: smtp refused/);
  });

  it('a delete asks for a second click', async () => {
    const del = sendCard({
      id: 'a1',
      name: 'contact.delete',
      title: 'Delete contact Avery Example',
      gate: { kind: 'delete_contact', id: 'c-1', version: 'v', intent: 'danger', confirm: 'Delete contact Avery Example', button: 'Delete contact', preview: { fields: [{ label: 'Contact', value: 'Avery Example' }], body: null }, web_note: null },
    });
    const f = fakeFetch({ ...thread([del]), 'POST /api/assistant/gate': () => ({ gate: del.gate }), 'DELETE /api/contacts/c-1': () => ({}), 'POST /api/assistant/gate-done': () => ({ applied: ['a1'], actions: [{ ...del, status: 'applied' }], profile_can_undo: false }) });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-gate-confirm')).not.toBeNull());
    q(el, 'assistant-gate-confirm')!.click();
    await el.updateComplete;
    expect(f.calls.some((c) => c.path === '/api/assistant/gate')).toBe(false);
    expect(q(el, 'assistant-gate-confirm')!.textContent).toMatch(/Click again to delete/);
    q(el, 'assistant-gate-confirm')!.click();
    await until(() => expect(f.calls.some((c) => c.method === 'DELETE' && c.path === '/api/contacts/c-1')).toBe(true));
  });

  it('the button names its word and what happens; the preview is a labelled section', async () => {
    fakeFetch(thread([sendCard({ id: 'a1', gate: { ...sendCard().gate!, button: 'Send email' } })]));
    const el = await mount();
    await until(() => expect(q(el, 'assistant-gate-confirm')).not.toBeNull());
    expect(q(el, 'assistant-gate-confirm')!.getAttribute('aria-label')).toBe('Send email: Send this email to Avery Example at Demo Labs');
    const sec = q(el, 'assistant-gate-preview')!;
    expect(sec.tagName).toBe('SECTION');
    expect(sec.querySelector('dl > pre')).toBeNull();
    expect(sec.getAttribute('aria-label')).toMatch(/^Preview/);
  });
});
