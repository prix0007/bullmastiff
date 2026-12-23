// add-assistant review round 1 (UX): focus after Accept, stale thread loads, no jump to the
// bottom on Accept, a send can't mix threads, Retry after Stop.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deep, fakeFetch, until } from './fake-fetch';
import type { HudAssistant } from '../src/components/hud-assistant';
import '../src/components/hud-assistant';
import { markOnly } from '../src/lib/assistant-unsaved';

const STATUS = { available: true, provider: 'api', plan: null, can_connect: false, usage: { used: 1, cap: 60, day: '2026-12-08' }, web: { search: true, fetch: true } };
const card = (over: Record<string, unknown> = {}) => ({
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
});
const answer = (session: string, content = 'Here it is.') => ({ role: 'assistant', content, session, actions: [card()], web: [], tools: [], notes: [] });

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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('hud-assistant', () => {
  it('moves focus to the card\'s Undo after Accept (the pressed button goes away)', async () => {
    fakeFetch({
      'GET /api/assistant/status': () => STATUS,
      'GET /api/assistant/threads': () => ({ threads: [{ id: 't-1', title: 'x', updated_ms: 1, count: 2 }] }),
      'GET /api/assistant/threads/t-1': () => ({ id: 't-1', title: 'x', messages: [{ role: 'user', content: 'add' }, answer('as-1')] }),
      'POST /api/assistant/accept': () => ({ applied: ['a1'], actions: [card({ status: 'applied', can_undo: true })], profile_can_undo: true }),
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-accept')).not.toBeNull());
    q(el, 'assistant-accept')!.click();
    await until(() => expect(q(el, 'assistant-undo')).not.toBeNull());
    await until(() => expect(el.shadowRoot!.activeElement?.getAttribute('data-testid')).toBe('assistant-undo'));
  });

  it('does not jump to the bottom when a card in an earlier answer changes', async () => {
    fakeFetch({
      'GET /api/assistant/status': () => STATUS,
      'GET /api/assistant/threads': () => ({ threads: [{ id: 't-1', title: 'x', updated_ms: 1, count: 4 }] }),
      'GET /api/assistant/threads/t-1': () => ({ id: 't-1', title: 'x', messages: [{ role: 'user', content: 'a' }, answer('as-1'), { role: 'user', content: 'b' }, { role: 'assistant', content: 'later', session: 'as-2', actions: [] }] }),
      'POST /api/assistant/reject': () => ({ applied: [], actions: [card({ status: 'rejected' })], profile_can_undo: false }),
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-reject')).not.toBeNull());
    const log = q(el, 'assistant-msgs')!;
    log.scrollTop = 0;
    const spy = vi.spyOn(log, 'scrollTop', 'set');
    q(el, 'assistant-reject')!.click();
    await until(() => expect(q(el, 'assistant-reject')).toBeNull());
    await el.updateComplete;
    expect(spy).not.toHaveBeenCalled();
  });

  it('ignores a thread that finishes loading after another was picked', async () => {
    let release: (v: unknown) => void = () => undefined;
    const slow = new Promise((r) => (release = r));
    fakeFetch({
      'GET /api/assistant/status': () => STATUS,
      'GET /api/assistant/threads': () => ({ threads: [{ id: 't-1', title: 'one', updated_ms: 2, count: 2 }, { id: 't-2', title: 'two', updated_ms: 1, count: 2 }] }),
      'GET /api/assistant/threads/t-1': async () => {
        await slow;
        return { id: 't-1', title: 'one', messages: [{ role: 'user', content: 'from one' }] };
      },
      'GET /api/assistant/threads/t-2': () => ({ id: 't-2', title: 'two', messages: [{ role: 'user', content: 'from two' }] }),
    });
    const el = await mount();
    await until(() => expect((el as unknown as { threads: unknown[] }).threads.length).toBe(2));
    await (el as unknown as { loadThread: (id: string) => Promise<void> }).loadThread('t-2');
    release(null);
    await new Promise((r) => setTimeout(r, 20));
    await el.updateComplete;
    expect(el.shadowRoot!.textContent).toContain('from two');
    expect(el.shadowRoot!.textContent).not.toContain('from one');
  });

  it('cannot send while a thread is loading', async () => {
    let release: (v: unknown) => void = () => undefined;
    const slow = new Promise((r) => (release = r));
    const f = fakeFetch({
      'GET /api/assistant/status': () => STATUS,
      'GET /api/assistant/threads': () => ({ threads: [{ id: 't-1', title: 'one', updated_ms: 2, count: 2 }] }),
      'GET /api/assistant/threads/t-1': async () => {
        await slow;
        return { id: 't-1', title: 'one', messages: [] };
      },
      'POST /api/assistant': () => ({ thread: 't-9', title: 'x', message: answer('as-9'), usage: STATUS.usage }),
    });
    const el = await mount();
    await until(() => expect(f.calls.some((c) => c.path === '/api/assistant/threads/t-1')).toBe(true));
    await (el as unknown as { send: (t: string) => Promise<void> }).send('hello');
    expect(f.calls.some((c) => c.method === 'POST' && c.path === '/api/assistant')).toBe(false);
    release(null);
  });

  it('offers Retry after Stop', async () => {
    fakeFetch({
      'GET /api/assistant/status': () => STATUS,
      'GET /api/assistant/threads': () => ({ threads: [] }),
      'POST /api/assistant': () => new Promise(() => undefined),
    });
    const el = await mount();
    await until(() => expect(q<HTMLTextAreaElement>(el, 'assistant-input')?.disabled).toBe(false));
    void (el as unknown as { send: (t: string) => Promise<void> }).send('hello');
    await until(() => expect(q(el, 'assistant-stop')).not.toBeNull());
    q(el, 'assistant-stop')!.click();
    await until(() => expect(q(el, 'assistant-retry')).not.toBeNull());
  });
});

describe('hud-assistant (review round 2)', () => {
  it('disables the composer when today\'s limit is used up', async () => {
    fakeFetch({
      'GET /api/assistant/status': () => ({ ...STATUS, usage: { used: 60, cap: 60, day: '2026-12-08' } }),
      'GET /api/assistant/threads': () => ({ threads: [] }),
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-cap')).not.toBeNull());
    expect(q<HTMLTextAreaElement>(el, 'assistant-input')!.disabled).toBe(true);
  });
});

describe('hud-assistant: unsaved edits hold a card (add-assistant 6.2)', () => {
  it('Accept waits while the letter has unsaved edits, says why, and comes back after a save', async () => {
    const letterCard = card({ name: 'letter.update_draft', area: 'letters', title: 'Rewrite the letter from Avery Example', before: 'Old.', after: 'New.', target: { kind: 'letter', id: 'lor-1-1' } });
    fakeFetch({
      'GET /api/assistant/status': () => STATUS,
      'GET /api/assistant/threads': () => ({ threads: [{ id: 't-1', title: 'x', updated_ms: 1, count: 2 }] }),
      'GET /api/assistant/threads/t-1': () => ({ id: 't-1', title: 'x', messages: [{ role: 'user', content: 'improve' }, { ...answer('as-1'), actions: [letterCard] }] }),
    });
    markOnly('letter', 'lor-1-1');
    const el = await mount();
    await until(() => expect(q(el, 'assistant-accept')).not.toBeNull());
    const accept = q<HTMLButtonElement>(el, 'assistant-accept')!;
    expect(accept.getAttribute('aria-disabled')).toBe('true');
    const held = q(el, 'assistant-card-held')!;
    expect(held.textContent).toContain('unsaved edits to this letter');
    expect(accept.getAttribute('aria-describedby')).toBe(held.id);
    markOnly('letter', null);
    await until(() => expect(q<HTMLButtonElement>(el, 'assistant-accept')!.hasAttribute('aria-disabled')).toBe(false));
    expect(q(el, 'assistant-card-held')).toBeNull();
  });
});

describe('hud-assistant review round 1 (UX)', () => {
  it('a held Accept stays focusable (aria-disabled) and pressing it applies nothing', async () => {
    const letterCard = card({ name: 'letter.update_draft', area: 'letters', title: 'Rewrite the letter', target: { kind: 'letter', id: 'lor-1-1' } });
    const f = fakeFetch({
      'GET /api/assistant/status': () => STATUS,
      'GET /api/assistant/threads': () => ({ threads: [{ id: 't-1', title: 'x', updated_ms: 1, count: 2 }] }),
      'GET /api/assistant/threads/t-1': () => ({ id: 't-1', title: 'x', messages: [{ role: 'user', content: 'improve' }, { ...answer('as-1'), actions: [letterCard] }] }),
    });
    markOnly('letter', 'lor-1-1');
    const el = await mount();
    await until(() => expect(q(el, 'assistant-accept')).not.toBeNull());
    const accept = q<HTMLButtonElement>(el, 'assistant-accept')!;
    expect(accept.disabled).toBe(false);
    expect(accept.getAttribute('aria-disabled')).toBe('true');
    accept.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(f.calls.some((c) => c.path === '/api/assistant/accept')).toBe(false);
    expect(q(el, 'assistant-card-held')!.getAttribute('role')).toBeNull();
    markOnly('letter', null);
  });

  it('a card on a profile item offers Go to item', async () => {
    const itemCard = card({ name: 'profile.update', title: 'Update summary', before: 'Old.', after: 'New.', target: { kind: 'profile_item', id: 'summary/0' }, goto: { kind: 'profile_item', section: 'summary', id: 'summary/0', text: 'New.', removed: false } } as never);
    fakeFetch({
      'GET /api/assistant/status': () => STATUS,
      'GET /api/assistant/threads': () => ({ threads: [{ id: 't-1', title: 'x', updated_ms: 1, count: 2 }] }),
      'GET /api/assistant/threads/t-1': () => ({ id: 't-1', title: 'x', messages: [{ role: 'user', content: 'review' }, { ...answer('as-1'), actions: [itemCard] }] }),
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-goto')).not.toBeNull());
    const got: unknown[] = [];
    const on = (e: Event) => got.push((e as CustomEvent).detail);
    window.addEventListener('hud-assistant-goto', on);
    q(el, 'assistant-goto')!.click();
    window.removeEventListener('hud-assistant-goto', on);
    // Go to item (lib/goto): the card's goto, through the router; the event still fires.
    expect(got).toEqual([{ kind: 'profile_item', section: 'summary', id: 'summary/0', text: 'New.', removed: false }]);
  });
});
