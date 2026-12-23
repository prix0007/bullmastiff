// add-assistant-auto-accept (AA1, AA5, AA6): the Auto-accept switch and badge, the cards that were
// auto-accepted or still ask, the "Applied N changes · Undo all" line, the unsaved keys sent with a
// turn, and the tutorial step. The server decides; the panel only shows and asks.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deep, fakeFetch, until } from './fake-fetch';
import type { HudAssistant } from '../src/components/hud-assistant';
import '../src/components/hud-assistant';
import { markOnly } from '../src/lib/assistant-unsaved';
import { autoSummary, needsOkText, statusText, undoAllAnnouncement } from '../src/components/assistant-model';
import type { ActionCard } from '../src/lib/assistant-api';
import { tutorialById, TUTORIALS } from '../src/tutorials/catalogue';
import { demoAssistantSettings, demoAssistantStatus, resetAssistant } from '../src/tutorials/demo-data/assistant';

const STATUS = { available: true, provider: 'api', plan: null, can_connect: false, usage: { used: 1, cap: 60, day: '2026-12-08' }, web: { search: true, fetch: true }, auto_accept: false };
const card = (over: Partial<ActionCard> = {}): ActionCard => ({
  id: 'a1',
  name: 'profile.update',
  area: 'profile',
  title: 'Update summary: Data Analyst with 6 years',
  summary: '',
  before: 'Old text.',
  after: 'New text.',
  destructive: false,
  source: { kind: 'profile', url: null, label: 'From your profile' },
  reason: '',
  guard: { status: 'ok' },
  status: 'open',
  can_undo: false,
  ...over,
});

function viewport(wide: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation((q: string) => ({ matches: wide && q.includes('min-width'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList);
}

const q = <T extends HTMLElement = HTMLElement>(el: Element, testid: string) => deep<T>(el.shadowRoot!, `[data-testid="${testid}"]`);

async function mount(): Promise<HudAssistant> {
  const el = document.createElement('hud-assistant');
  document.body.append(el);
  el.open = true;
  await el.updateComplete;
  return el;
}

beforeEach(() => viewport(true));
afterEach(() => {
  document.body.innerHTML = '';
  markOnly('letter', null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('auto-accept model', () => {
  it('labels an auto-accepted card and says why another still asks', () => {
    expect(statusText(card({ status: 'applied', auto: true }))).toBe('Auto-accepted');
    expect(statusText(card({ status: 'applied' }))).toBe('Applied');
    expect(needsOkText(card({ needs_ok: 'it removes or replaces something', destructive: true }))).toBe('Needs your OK: it removes or replaces something');
    // A blocked card says Blocked, not "Needs your OK"; an applied or rejected one says nothing.
    expect(needsOkText(card({ needs_ok: 'the fact check blocked it', guard: { status: 'blocked', reason: 'adds numbers' } }))).toBeNull();
    expect(needsOkText(card({ needs_ok: 'x', status: 'rejected' }))).toBeNull();
    expect(needsOkText(card())).toBeNull();
    // UX review: stale and held cards have their own live note; "Needs your OK" doesn't repeat it.
    expect(needsOkText(card({ needs_ok: 'This line changed since', needs_ok_kind: 'stale', stale: 'This line changed since' }))).toBeNull();
    expect(needsOkText(card({ needs_ok: 'you have unsaved edits to this letter', needs_ok_kind: 'held' }))).toBeNull();
    expect(needsOkText(card({ needs_ok: 'one listing or company at a time', needs_ok_kind: 'alone' }))).toBe('Needs your OK: one listing or company at a time');
  });

  it('counts the answer\'s auto-accepted cards that are still applied', () => {
    expect(autoSummary([card()])).toBeNull();
    const cards = [card({ id: 'a1', status: 'applied', auto: true }), card({ id: 'a2', status: 'applied', auto: true }), card({ id: 'a3', status: 'applied', auto: true }), card({ id: 'a4', status: 'applied' })];
    expect(autoSummary(cards)).toEqual({ count: 3, text: 'Applied 3 changes' });
    expect(autoSummary([card({ status: 'applied', auto: true })])).toEqual({ count: 1, text: 'Applied 1 change' });
    expect(autoSummary([card({ status: 'open', auto: false })])).toBeNull();
  });

  it('reports what Undo all could not undo', () => {
    expect(undoAllAnnouncement(['a1', 'a2'], [])).toBe('Undid 2 changes.');
    expect(undoAllAnnouncement(['a2'], [{ id: 'a1', error: 'Your profile changed since.' }])).toBe("Undid 1 change. 1 couldn't be undone: Your profile changed since.");
    expect(undoAllAnnouncement([], [])).toBe('Nothing to undo.');
  });
});

describe('the Auto-accept switch', () => {
  it('is off by default, saves on the server, shows the badge and the help', async () => {
    let on = false;
    const f = fakeFetch({
      'GET /api/assistant/status': () => ({ ...STATUS, auto_accept: on }),
      'GET /api/assistant/threads': () => ({ threads: [] }),
      'PUT /api/assistant/settings': (b) => {
        on = (b as { auto_accept: boolean }).auto_accept;
        return { auto_accept: on };
      },
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-auto-accept')).not.toBeNull());
    const sw = q<HTMLElement & { checked: boolean; helpText: string }>(el, 'assistant-auto-accept')!;
    expect(sw.checked).toBe(false);
    expect(sw.textContent).toContain('Auto-accept');
    // no-hidden-text (round 13, shell-3): the help sits behind the info tip, so the row is one line.
    expect(sw.helpText).toBe('');
    expect(q(el, 'assistant-auto-help')?.getAttribute('text')).toBe("Applies Claude's changes without asking. Removals and anything blocked still ask. Every change can be undone.");
    expect(q(el, 'assistant-auto-badge')).toBeNull();
    sw.checked = true;
    sw.dispatchEvent(new Event('sl-change', { bubbles: true, composed: true }));
    await until(() => expect(f.calls.some((c) => c.method === 'PUT' && c.path === '/api/assistant/settings')).toBe(true));
    expect(f.calls.find((c) => c.method === 'PUT')!.body).toEqual({ auto_accept: true });
    await until(() => expect(q(el, 'assistant-auto-badge')?.textContent).toContain('Auto-accept on'));
  });

  it('stays enabled and focused while it saves, and says Saving (UX review: focus was lost)', async () => {
    let release: (v: unknown) => void = () => undefined;
    const slow = new Promise((r) => (release = r));
    fakeFetch({
      'GET /api/assistant/status': () => STATUS,
      'GET /api/assistant/threads': () => ({ threads: [] }),
      'PUT /api/assistant/settings': async () => {
        await slow;
        return { auto_accept: true };
      },
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-auto-accept')).not.toBeNull());
    const sw = q<HTMLElement & { checked: boolean; disabled: boolean; helpText: string }>(el, 'assistant-auto-accept')!;
    sw.checked = true;
    sw.dispatchEvent(new Event('sl-change', { bubbles: true, composed: true }));
    await until(() => expect(sw.helpText).toBe('Saving…'));
    expect(sw.disabled).toBe(false);
    expect(sw.hasAttribute('aria-busy')).toBe(false);
    release(null);
    await until(() => expect(sw.helpText).not.toBe('Saving…'));
  });

  it('puts the switch back and says why when the save fails', async () => {
    fakeFetch({
      'GET /api/assistant/status': () => STATUS,
      'GET /api/assistant/threads': () => ({ threads: [] }),
      'PUT /api/assistant/settings': () => ({ status: 500, body: { error: 'disk full', code: 'internal' } }),
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-auto-accept')).not.toBeNull());
    const sw = q<HTMLElement & { checked: boolean }>(el, 'assistant-auto-accept')!;
    sw.checked = true;
    sw.dispatchEvent(new Event('sl-change', { bubbles: true, composed: true }));
    // Said next to the switch (UX review: the thread's error line can be far below).
    await until(() => expect(q(el, 'assistant-auto-error')?.textContent).toContain("Couldn't change Auto-accept"));
    expect(q(el, 'assistant-auto-error')!.getAttribute('role')).toBe('alert');
    expect(q<HTMLElement & { checked: boolean }>(el, 'assistant-auto-accept')!.checked).toBe(false);
    expect(q(el, 'assistant-auto-badge')).toBeNull();
  });

  it('is in the drawer too', async () => {
    viewport(false);
    fakeFetch({ 'GET /api/assistant/status': () => ({ ...STATUS, auto_accept: true }), 'GET /api/assistant/threads': () => ({ threads: [] }) });
    const el = await mount();
    await until(() => expect(q<HTMLElement & { checked: boolean }>(el, 'assistant-auto-accept')?.checked).toBe(true));
    expect(q(el, 'assistant-auto-badge')).not.toBeNull();
  });
});

describe('an auto-accepted answer', () => {
  const auto = (status: 'applied' | 'open' = 'applied') => [
    card({ id: 'a1', status, auto: status === 'applied', can_undo: status === 'applied' }),
    card({ id: 'a2', name: 'profile.remove', title: 'Remove role: Junior Analyst', destructive: true, before: 'Junior Analyst', after: null, needs_ok: 'it removes or replaces something' }),
  ];

  it('shows the summary line, the labels, the note and sends the unsaved items with the turn', async () => {
    markOnly('letter', 'lor-1');
    const changed = vi.fn();
    window.addEventListener('hud-assistant-changed', changed);
    const f = fakeFetch({
      'GET /api/assistant/status': () => ({ ...STATUS, auto_accept: true }),
      'GET /api/assistant/threads': () => ({ threads: [] }),
      'POST /api/assistant': () => ({ thread: 't-1', title: 'x', message: { role: 'assistant', content: 'Done.', session: 'as-1', actions: auto(), auto: { applied: ['a1'], runs: [] } }, usage: STATUS.usage }),
    });
    const el = await mount();
    await until(() => expect(el.dataset.ready).toBe('true'));
    await (el as unknown as { send: (t: string) => Promise<void> }).send('tighten my summary and remove my old role');
    const sent = f.calls.find((c) => c.method === 'POST' && c.path === '/api/assistant')!.body as { unsaved: string[] };
    expect(sent.unsaved).toEqual(['letter:lor-1']);
    await until(() => expect(q(el, 'assistant-auto-summary')).not.toBeNull());
    expect(q(el, 'assistant-auto-summary')!.textContent).toContain('Applied 1 change');
    expect(q(el, 'assistant-undo-all')!.textContent).toContain('Undo all');
    const cards = [...el.shadowRoot!.querySelectorAll('[data-testid="assistant-card"]')];
    expect(cards[0]!.querySelector('[data-testid="assistant-card-status"]')!.textContent).toContain('Auto-accepted');
    expect(cards[0]!.querySelector('[data-testid="assistant-undo"]')).not.toBeNull();
    expect(cards[1]!.querySelector('[data-testid="assistant-card-needs-ok"]')!.textContent).toContain('Needs your OK: it removes or replaces something');
    expect(cards[1]!.querySelector('[data-testid="assistant-accept"]')).not.toBeNull();
    // The stages reload as after a manual accept.
    expect(changed).toHaveBeenCalled();
    expect((changed.mock.calls[0]![0] as CustomEvent).detail.areas).toEqual(['profile']);
    window.removeEventListener('hud-assistant-changed', changed);
  });

  it('Undo all undoes the answer and reports what it could not', async () => {
    const f = fakeFetch({
      'GET /api/assistant/status': () => ({ ...STATUS, auto_accept: true }),
      'GET /api/assistant/threads': () => ({ threads: [{ id: 't-1', title: 'x', updated_ms: 1, count: 2 }] }),
      'GET /api/assistant/threads/t-1': () => ({ id: 't-1', title: 'x', messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: 'Done.', session: 'as-1', actions: auto() }] }),
      'POST /api/assistant/undo-all': () => ({ applied: [], undone: [], failed: [{ id: 'a1', error: 'Your profile changed since.' }], actions: auto(), profile_can_undo: false, runs: [] }),
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-undo-all')).not.toBeNull());
    q(el, 'assistant-undo-all')!.click();
    await until(() => expect(f.calls.some((c) => c.path === '/api/assistant/undo-all')).toBe(true));
    expect(f.calls.find((c) => c.path === '/api/assistant/undo-all')!.body).toEqual({ session: 'as-1' });
    await until(() => expect(q(el, 'assistant-inline-error')?.textContent).toContain("couldn't be undone: Your profile changed since."));
  });

  it('after Undo all, focus goes to the first reopened card in the list', async () => {
    const two = (status: 'applied' | 'open') => [card({ id: 'a1', status, auto: status === 'applied', can_undo: status === 'applied' }), card({ id: 'a2', title: 'Add role: Demo', status, auto: status === 'applied', can_undo: status === 'applied' })];
    fakeFetch({
      'GET /api/assistant/status': () => ({ ...STATUS, auto_accept: true }),
      'GET /api/assistant/threads': () => ({ threads: [{ id: 't-1', title: 'x', updated_ms: 1, count: 2 }] }),
      'GET /api/assistant/threads/t-1': () => ({ id: 't-1', title: 'x', messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: 'Done.', session: 'as-1', actions: two('applied') }] }),
      // Newest first, as the server undoes them.
      'POST /api/assistant/undo-all': () => ({ applied: [], undone: ['a2', 'a1'], failed: [], actions: two('open'), profile_can_undo: false, runs: [] }),
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-undo-all')).not.toBeNull());
    q(el, 'assistant-undo-all')!.click();
    await until(() => expect(el.shadowRoot!.activeElement?.id).toBe('card-as-1-a1'));
  });

  it('the line goes away once nothing auto-accepted is applied', async () => {
    fakeFetch({
      'GET /api/assistant/status': () => ({ ...STATUS, auto_accept: true }),
      'GET /api/assistant/threads': () => ({ threads: [{ id: 't-1', title: 'x', updated_ms: 1, count: 2 }] }),
      'GET /api/assistant/threads/t-1': () => ({ id: 't-1', title: 'x', messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: 'Done.', session: 'as-1', actions: auto() }] }),
      'POST /api/assistant/undo-all': () => ({ applied: [], undone: ['a1'], failed: [], actions: auto('open'), profile_can_undo: false, runs: [] }),
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-undo-all')).not.toBeNull());
    q(el, 'assistant-undo-all')!.click();
    await until(() => expect(q(el, 'assistant-auto-summary')).toBeNull());
  });

  it('an approved item turned back into a draft says so', async () => {
    const c = card({ id: 'a1', name: 'letter.update_draft', area: 'letters', status: 'applied', auto: true, can_undo: true, demotes: 'It is a draft again: approve it yourself before you use it.' });
    fakeFetch({
      'GET /api/assistant/status': () => ({ ...STATUS, auto_accept: true }),
      'GET /api/assistant/threads': () => ({ threads: [{ id: 't-1', title: 'x', updated_ms: 1, count: 2 }] }),
      'GET /api/assistant/threads/t-1': () => ({ id: 't-1', title: 'x', messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: 'Done.', session: 'as-1', actions: [c] }] }),
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-card-demotes')?.textContent).toContain('draft again'));
  });
});

describe('the tutorial', () => {
  it('Meet your assistant ends by turning Auto-accept on (in the demo); the catalogue stays at 40', () => {
    const t = tutorialById('assistant-intro')!;
    const shown = t.steps.filter((s) => s.kind !== 'sandbox' && s.kind !== 'checkpoint');
    expect(shown.map((s) => ('target' in s ? s.target : ''))).toEqual(['assistant-toggle', 'assistant-context', 'assistant-send', 'assistant-accept', 'assistant-undo', 'assistant-auto-accept']);
    const step = shown.at(-1)!;
    expect(step.kind).toBe('do');
    expect('instruction' in step ? step.instruction : '').toBe('Turn on Auto-accept');
    expect(step.kind === 'do' ? step.until : null).toEqual({ kind: 'signal', name: 'assistant:auto-accept-on' });
    expect(TUTORIALS).toHaveLength(43); // add-resume-build-options: Settings → Resume defaults; assistant-full-coverage: Let the assistant act for you; missions-filter: Filter your missions
  });

  it('the demo assistant auto-accepts the demo role when the demo switch is on', async () => {
    resetAssistant();
    const { demoAssistantSend } = await import('../src/tutorials/demo-data/assistant');
    demoAssistantSettings({ auto_accept: true });
    const r = demoAssistantSend({ thread: null, message: 'Add a role', context: { stage: 'settings' } });
    expect(r.message.actions?.[0]).toMatchObject({ status: 'applied', auto: true });
    expect(r.message.auto?.applied).toEqual([r.message.actions?.[0]?.id]);
    resetAssistant();
  });

  it('the demo assistant answers the switch without the server', () => {
    resetAssistant();
    expect(demoAssistantStatus().auto_accept).toBe(false);
    expect(demoAssistantSettings({ auto_accept: true })).toEqual({ auto_accept: true });
    expect(demoAssistantStatus().auto_accept).toBe(true);
    resetAssistant();
    expect(demoAssistantStatus().auto_accept).toBe(false);
  });
});
