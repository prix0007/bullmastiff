// desktop-ai-provider, ai-ui review round: the owner's setups (a remembered Claude Code choice with or
// without an env key) get consistent copy; every AI-gated Jobs action shares the needs-AI pattern;
// keyboard focus stays on the provider radio during a switch; and, until ai-core's /api/ai/provider
// lands, the radio group still connects and disconnects Claude Code through /api/chat.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiStatus } from '../src/lib/ai-api';
import { aiStatus } from '../src/lib/ai-state';
import { FOR_DEVELOPERS_TIP } from '../src/lib/ai-copy';
import type { MailView, OutreachEmail, OutreachOverview } from '../src/lib/outreach-api';
import { outreachStore } from '../src/lib/outreach-store';
import '../src/stages/outreach/hud-stage-outreach';
import '../src/stages/jobs/hud-stage-jobs';
import '../src/stages/settings/hud-settings-ai';
import { deep, fakeFetch, until, type Call } from './fake-fetch';
import { ensureSrStatus } from './helpers';

const status = (provider: AiStatus['provider'], over: Partial<AiStatus> = {}): AiStatus => ({
  provider,
  model: 'claude-opus-5-5',
  key: { stored: provider === 'api', last4: provider === 'api' ? 'a1F2' : null, source: provider === 'api' ? 'keychain' : null, unchecked: false },
  cli: { found: true, signed_in: true, version: '2.1.0', plan: 'max', outdated: false },
  state: 'ok',
  ...over,
});

beforeEach(() => ensureSrStatus());
afterEach(() => {
  document.body.innerHTML = '';
  aiStatus.set(undefined);
  vi.unstubAllGlobals();
});

const sent = (calls: Call[], key: string) => calls.filter((c) => `${c.method} ${c.path}` === key);

describe('copy', () => {
  it('the developer tip says the env key overrides only the saved key, never a Claude Code choice', () => {
    expect(FOR_DEVELOPERS_TIP).toMatch(/^For developers/);
    expect(FOR_DEVELOPERS_TIP).toContain('Claude Code');
  });
});

// ------------------------------------------------------------------ outreach polish

const NOW = Date.now();
const mail = (polish: boolean): MailView => ({ email: 'jordan.sample@example.com', from_name: 'Jordan', daily_cap: 20, follow_up_days: 5, configured: true, polish_available: polish, last_check_ms: null, last_error: null });
const draft: OutreachEmail = { id: 'e1', app_id: 'acme', contact_id: 'c1', kind: 'initial', subject: 'Acme Senior Frontend', body: 'Hi Jane,', attach_pdf: true, status: 'draft', created_ms: NOW, sent_ms: null, message_id: null, in_reply_to: null, error: null, polished: false };
const overview = (polish: boolean): OutreachOverview => ({
  contacts: [{ id: 'c1', app_id: 'acme', name: 'Jane Doe', email: 'jane@acme.com', role: 'Recruiter', added_ms: NOW }],
  emails: [draft],
  replies: [],
  due_follow_ups: [],
  sent_today: 0,
  unseen_replies: 0,
  settings: mail(polish),
});

async function polishGate(ai: AiStatus, polish: boolean) {
  outreachStore.reset();
  aiStatus.set(ai);
  fakeFetch({ 'GET /api/outreach': () => overview(polish), 'GET /api/applications': () => [{ id: 'acme', job: 'Acme Senior Frontend', status: 'generated' }] });
  const el = document.createElement('hud-stage-outreach');
  document.body.append(el);
  const q = (id: string) => deep<HTMLElement>(el.shadowRoot!, `[data-testid="${id}"]`);
  await until(() => expect(q('draft-btn')).not.toBeNull(), 2000);
  q('draft-btn')!.click();
  await until(() => expect(q('draft-polish')).not.toBeNull());
  const needed = el.shadowRoot!.querySelector('hud-ai-needed');
  return { needed, note: needed?.shadowRoot?.querySelector('.need')?.textContent?.replace(/\s+/g, ' ').trim() ?? '' };
}

describe('outreach Polish with Claude Code on and no API key', () => {
  // Since ai-core, polish runs on the chosen provider: Claude Code alone is enough.
  it('is the live Polish button (polish runs on Claude Code too)', async () => {
    const { needed } = await polishGate(status('claude-code'), true);
    expect(needed).toBeNull();
  });

  it('with AI off it is the usual needs-AI state', async () => {
    const { note } = await polishGate(status('off'), false);
    expect(note).toBe('Needs AI · Turn on in Settings');
  });

  it('with a key it is the live Polish button', async () => {
    const { needed } = await polishGate(status('api'), true);
    expect(needed).toBeNull();
  });
});

// ------------------------------------------------------------------ jobs rerank actions

type Jobs = HTMLElement & { updateComplete: Promise<boolean>; [k: string]: unknown };

async function jobs(): Promise<Jobs> {
  fakeFetch({
    'GET /api/preferences': () => ({ preferences: { work_regions: [] }, saved: true }),
    'GET /api/jobs/filter-options': () => ({ regions: [], posted_within: ['any'], work_modes: [], employment_types: [], sources: [], currencies: ['USD'], levels: [] }),
    'GET /api/jobs/shortlist': () => ({ items: [] }),
    'GET /api/portals': () => ({ portals: [] }),
  });
  const el = document.createElement('hud-stage-jobs') as unknown as Jobs;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

const inAiNeeded = (el: Jobs, id: string) =>
  [...el.shadowRoot!.querySelectorAll('hud-ai-needed')].some((n) => n.shadowRoot?.querySelector(`[data-testid="${id}"]`));

describe('jobs rerank actions with AI off share the needs-AI pattern', () => {
  it('"Rank N more with Claude" (unranked)', async () => {
    aiStatus.set(status('off'));
    const el = await jobs();
    el.rerank = { kind: 'unranked', n: 3 };
    await until(() => expect(inAiNeeded(el, 'jobs-rank-more')).toBe(true));
    expect(el.shadowRoot!.querySelector('button[data-testid="jobs-rank-more"]')).toBeNull();
  });

  it('"Retry ranking" (a fallback note)', async () => {
    aiStatus.set(status('off'));
    const el = await jobs();
    el.rerank = { kind: 'note', message: 'Ranking failed.', retry: true, fallback: true, action: 'retry' };
    await until(() => expect(inAiNeeded(el, 'jobs-rank-retry')).toBe(true));
    expect(el.shadowRoot!.querySelector('button[data-testid="jobs-rank-retry"]')).toBeNull();
  });

  it('with AI on they stay live buttons', async () => {
    aiStatus.set(status('claude-code'));
    const el = await jobs();
    el.rerank = { kind: 'unranked', n: 3 };
    await until(() => expect(el.shadowRoot!.querySelector('button[data-testid="jobs-rank-more"]')).not.toBeNull());
  });
});

// ------------------------------------------------------------------ the provider radio group

type Card = HTMLElement & { active: boolean; updateComplete: Promise<boolean> };

async function card(): Promise<Card> {
  const el = document.createElement('hud-settings-ai') as Card;
  el.active = true;
  document.body.append(el);
  await until(() => expect(el.querySelector('fieldset')).not.toBeNull());
  return el;
}

function choose(el: Card, value: string, focus = true): HTMLInputElement {
  const r = el.querySelector<HTMLInputElement>(`input[value="${value}"]`)!;
  if (focus) r.focus();
  r.checked = true;
  r.dispatchEvent(new Event('change', { bubbles: true }));
  return r;
}

describe('provider switch keeps keyboard focus', () => {
  it('the radios stay enabled (aria-disabled) while a switch runs, and focus stays on the chosen one', async () => {
    let s = status('api');
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    fakeFetch({
      'GET /api/ai/status': () => s,
      'GET /api/ai/usage': () => ({ api_usd_estimate: 0, calls: 0, tokens: 0, cli_equivalent_usd: null, as_of: '2026-11-03', cap: null }),
      'PUT /api/ai/provider': async (b) => {
        await gate;
        s = { ...s, provider: (b as { provider: AiStatus['provider'] }).provider };
        return s;
      },
    });
    const el = await card();
    const off = choose(el, 'off');
    await until(() => expect(el.querySelector('fieldset')!.getAttribute('aria-busy')).toBe('true'));
    const radios = [...el.querySelectorAll<HTMLInputElement>('fieldset input[type="radio"]')];
    expect(radios.every((r) => !r.disabled)).toBe(true);
    expect(radios.every((r) => r.getAttribute('aria-disabled') === 'true')).toBe(true);
    expect(document.activeElement).toBe(off);
    // A second pick while busy is ignored and the radio shows the switch in progress.
    choose(el, 'api', false);
    await el.updateComplete;
    expect(el.querySelector<HTMLInputElement>('input[value="off"]')!.checked).toBe(true);
    release();
    await until(() => expect(el.querySelector('fieldset')!.getAttribute('aria-busy')).toBe('false'));
    expect(document.activeElement).toBe(off);
    expect(radios.every((r) => r.getAttribute('aria-disabled') !== 'true')).toBe(true);
  });
});

describe('before ai-core: the radio group uses /api/chat when /api/ai/provider is missing', () => {
  function legacy(initial: { available: boolean; provider: string | null }, connect: () => unknown = () => ({ ok: true, provider: 'claude-code', plan: 'max' })) {
    let chat = { ...initial, plan: null as string | null, can_connect: true };
    const f = fakeFetch({
      'GET /api/ai/status': () => ({ status: 404, body: { error: 'not found' } }),
      'GET /api/ai/usage': () => ({ status: 404, body: { error: 'not found' } }),
      'GET /api/chat/status': () => chat,
      'POST /api/chat/connect': () => {
        const out = connect();
        if (!(out && typeof out === 'object' && 'status' in out)) chat = { ...chat, available: true, provider: 'claude-code', plan: 'max' };
        return out;
      },
      'POST /api/chat/disconnect': () => {
        chat = { ...chat, available: false, provider: null, plan: null };
        return { ok: true, available: false };
      },
    });
    return f;
  }

  it('Claude Code connects the subscription; Off disconnects it', async () => {
    const f = legacy({ available: false, provider: null });
    const el = await card();
    choose(el, 'claude-code');
    await until(() => expect(sent(f.calls, 'POST /api/chat/connect')).toHaveLength(1));
    await until(() => expect(aiStatus.get()?.provider).toBe('claude-code'));
    await until(() => expect(el.querySelector('[data-testid="ai-status"]')!.textContent).toContain('On · Claude Code'));
    expect(el.querySelector('[data-testid="ai-provider-error"]')).toBeNull();
    choose(el, 'off');
    await until(() => expect(sent(f.calls, 'POST /api/chat/disconnect')).toHaveLength(1));
    await until(() => expect(aiStatus.get()?.provider).toBe('off'));
  });

  it('a signed-out Claude Code is refused with plain copy', async () => {
    const f = legacy({ available: false, provider: null }, () => ({ status: 409, body: { code: 'cli_signed_out', error: 'x' } }));
    const el = await card();
    choose(el, 'claude-code');
    await until(() => expect(el.querySelector('[data-testid="ai-provider-error"]')?.textContent).toContain('Claude Code is signed out'));
    expect(sent(f.calls, 'POST /api/chat/connect')).toHaveLength(1);
    expect(el.querySelector<HTMLInputElement>('input[value="off"]')!.checked).toBe(true);
  });
});
