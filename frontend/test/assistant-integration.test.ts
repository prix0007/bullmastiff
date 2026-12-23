// add-assistant integration (the four tracks merged): the side panel from 1024 (the drawer only
// below), Accept all that fails part-way, stale line-edit cards, a draft typed while the latest
// thread loads, and the panel's readiness for the E2E helpers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deep, fakeFetch, until } from './fake-fetch';
import type { HudAssistant } from '../src/components/hud-assistant';
import { ASSISTANT_CHANGED, SIDE_MIN_WIDTH } from '../src/components/hud-assistant';
import '../src/components/hud-assistant';
import { acceptAllIds } from '../src/components/assistant-model';
import { HUD_EVENTS } from '../src/lib/events';
import type { ActionCard } from '../src/lib/assistant-api';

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
const lineCard = (over: Record<string, unknown> = {}) =>
  card({ name: 'mission.edit_line', area: 'missions', title: 'Edit a line on Demo Labs Analyst (this resume only)', before: 'Built a dashboard', after: 'Built a sharper dashboard', ...over });

/** A viewport `width` px wide: `(min-width: Npx)` and `(max-width: Npx)` queries answer for it. */
function viewport(width: number) {
  vi.spyOn(window, 'matchMedia').mockImplementation((q: string) => {
    const min = /min-width:\s*(\d+)px/.exec(q);
    const max = /max-width:\s*(\d+)px/.exec(q);
    const matches = (!min || width >= Number(min[1])) && (!max || width <= Number(max[1]));
    return { matches, media: q, addEventListener: () => undefined, removeEventListener: () => undefined } as unknown as MediaQueryList;
  });
}

const q = <T extends HTMLElement = HTMLElement>(el: Element, testid: string) => deep<T>(el.shadowRoot!, `[data-testid="${testid}"]`);

async function mount(): Promise<HudAssistant> {
  const el = document.createElement('hud-assistant');
  document.body.append(el);
  el.open = true;
  await el.updateComplete;
  return el;
}

beforeEach(() => viewport(1440));
afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('D1: a side panel from 1024, the modal drawer only below', () => {
  const routes = () => ({
    'GET /api/assistant/status': () => STATUS,
    'GET /api/assistant/threads': () => ({ threads: [] }),
  });

  it('is a non-modal side panel (an aside, no drawer) at 1024', async () => {
    viewport(1024);
    fakeFetch(routes());
    const el = await mount();
    expect(SIDE_MIN_WIDTH).toBe(1024);
    expect(el.layout).toBe('side');
    expect(el.shadowRoot!.querySelector('aside[data-testid="assistant-panel"]')).not.toBeNull();
    expect(el.shadowRoot!.querySelector('hud-drawer')).toBeNull();
  });

  it('is the modal drawer at 1023', async () => {
    viewport(1023);
    fakeFetch(routes());
    const el = await mount();
    expect(el.layout).toBe('drawer');
    expect(el.shadowRoot!.querySelector('hud-drawer')).not.toBeNull();
  });

  it('the shell gives the stage a minimum width beside a narrower panel from 1024 to 1279', () => {
    const css = readFileSync(join(process.cwd(), 'src/shell/shell.css'), 'utf8');
    // The class is only set from SIDE_MIN_WIDTH (1024) up, so the narrower panel sits under the lg edge.
    const blocks = [...css.matchAll(/@media \(max-width: 1279px\)\s*\{([\s\S]*?)\n  \}/g)].map((m) => m[1] ?? '');
    const block = blocks.find((b) => b.includes('.assistant-side')) ?? '';
    expect(block).toMatch(/--assistant-w:\s*\d+px/);
    expect(block).toMatch(/--stage-min:\s*\d+px/);
    expect(css).toMatch(/minmax\(var\(--stage-min[^)]*\),\s*1fr\)\s*var\(--assistant-w/);
  });
});

describe('Accept all that fails part-way', () => {
  it('shows what was applied (with Undo), keeps the error, and tells the stages to reload', async () => {
    const a1 = card({ id: 'a1', name: 'recommender.update', area: 'letters', title: 'Update recommender: Avery Example' });
    const a2 = card({ id: 'a2', title: 'Add bullet to Junior Analyst at Sample Retail Co' });
    fakeFetch({
      'GET /api/assistant/status': () => STATUS,
      'GET /api/assistant/threads': () => ({ threads: [{ id: 't-1', title: 'x', updated_ms: 1, count: 2 }] }),
      'GET /api/assistant/threads/t-1': () => ({ id: 't-1', title: 'x', messages: [{ role: 'user', content: 'both' }, { role: 'assistant', content: 'Here.', session: 'as-1', actions: [a1, a2], web: [], tools: [], notes: [] }] }),
      'POST /api/assistant/accept': () => ({
        status: 409,
        body: { error: 'That role is no longer in your profile', code: 'stale', ids: ['a2'], applied: ['a1'], actions: [{ ...a1, status: 'applied', can_undo: true }, a2], profile_can_undo: false },
      }),
    });
    const areas: string[][] = [];
    window.addEventListener(ASSISTANT_CHANGED, (e) => areas.push((e as CustomEvent<{ areas: string[] }>).detail.areas));
    const el = await mount();
    await until(() => expect(q(el, 'assistant-accept-all')).not.toBeNull());
    q(el, 'assistant-accept-all')!.click();
    // The applied card shows applied with its Undo; the other stays open; the error is said.
    await until(() => expect(q(el, 'assistant-undo')).not.toBeNull());
    expect(el.shadowRoot!.querySelectorAll('[data-testid="assistant-card"]').length).toBe(2);
    await until(() => expect(q(el, 'assistant-inline-error')?.textContent).toContain('no longer in your profile'));
    expect(areas).toEqual([['letters']]);
  });
});

describe('a stale line-edit card', () => {
  it('says why, and its Accept is disabled; Accept all leaves it out', async () => {
    const stale = lineCard({ stale: 'This line changed since Claude suggested this. Ask again.' });
    fakeFetch({
      'GET /api/assistant/status': () => STATUS,
      'GET /api/assistant/threads': () => ({ threads: [{ id: 't-1', title: 'x', updated_ms: 1, count: 2 }] }),
      'GET /api/assistant/threads/t-1': () => ({ id: 't-1', title: 'x', messages: [{ role: 'user', content: 'punchier' }, { role: 'assistant', content: 'Here.', session: 'as-1', actions: [stale], web: [], tools: [], notes: [] }] }),
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-card-stale')).not.toBeNull());
    expect(q(el, 'assistant-card-stale')!.textContent).toContain('This line changed');
    const accept = q<HTMLButtonElement>(el, 'assistant-accept');
    expect(accept === null || accept.disabled).toBe(true);
    expect(acceptAllIds([stale as unknown as ActionCard])).toEqual([]);
  });

  it('turns stale when a line is saved in Resumes (the panel reads its cards again)', async () => {
    let lineChanged = false;
    fakeFetch({
      'GET /api/assistant/status': () => STATUS,
      'GET /api/assistant/threads': () => ({ threads: [{ id: 't-1', title: 'x', updated_ms: 1, count: 2 }] }),
      'GET /api/assistant/threads/t-1': () => ({
        id: 't-1',
        title: 'x',
        messages: [{ role: 'user', content: 'punchier' }, { role: 'assistant', content: 'Here.', session: 'as-1', actions: [lineCard(lineChanged ? { stale: 'This line changed since Claude suggested this. Ask again.' } : {})], web: [], tools: [], notes: [] }],
      }),
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-accept')).not.toBeNull());
    expect(q(el, 'assistant-card-stale')).toBeNull();
    lineChanged = true;
    window.dispatchEvent(new CustomEvent(HUD_EVENTS.linesChanged));
    await until(() => expect(q(el, 'assistant-card-stale')).not.toBeNull());
  });
});

describe('a draft typed while the latest thread loads', () => {
  it('is kept, the input stays usable, and Send is enabled once the thread is open', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    fakeFetch({
      'GET /api/assistant/status': () => STATUS,
      'GET /api/assistant/threads': () => ({ threads: [{ id: 't-1', title: 'x', updated_ms: 1, count: 2 }] }),
      'GET /api/assistant/threads/t-1': async () => {
        await gate;
        return { id: 't-1', title: 'x', messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'Hello.', session: 'as-1', actions: [], web: [], tools: [], notes: [] }] };
      },
    });
    const el = await mount();
    await until(() => expect(el.shadowRoot!.querySelector('hud-state[heading="Opening the thread…"]')).not.toBeNull());
    expect(el.dataset.ready).toBe('false');
    const ta = q<HTMLTextAreaElement>(el, 'assistant-input')!;
    expect(ta.disabled).toBe(false);
    ta.value = 'What should I follow up on?';
    ta.dispatchEvent(new Event('input'));
    await el.updateComplete;
    expect(q<HTMLButtonElement>(el, 'assistant-send')!.disabled).toBe(true);
    release();
    await until(() => expect(q<HTMLButtonElement>(el, 'assistant-send')!.disabled).toBe(false));
    expect(q<HTMLTextAreaElement>(el, 'assistant-input')!.value).toBe('What should I follow up on?');
    expect(el.dataset.ready).toBe('true');
  });
});

describe('a tutorial step whose control is scrolled out of its pane (tutorials-t3 settings-profile 6-7)', () => {
  // With the assistant open beside Settings → Profile the pane is narrower and longer: after
  // "Add a bullet" the toolbar (Rebuild all, Undo) sat above the pane's top, under the top bar,
  // where the window-only off-screen check missed it and the coach ring lay over the stats.
  it('counts as off screen when its middle is outside its scroller, so the coach scrolls it into view', async () => {
    const { outOfScroller } = await import('../src/tutorials/scroll');
    const pane = document.createElement('main');
    pane.style.overflowY = 'auto';
    Object.defineProperty(pane, 'scrollHeight', { value: 3000 });
    Object.defineProperty(pane, 'clientHeight', { value: 850 });
    const target = document.createElement('button');
    pane.append(target);
    document.body.append(pane);
    const rect = (top: number, height: number) => ({ top, height, bottom: top + height, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    pane.getBoundingClientRect = () => rect(48, 852);
    target.getBoundingClientRect = () => rect(16, 32);
    expect(outOfScroller(target)).toBe(true);
    target.getBoundingClientRect = () => rect(300, 32);
    expect(outOfScroller(target)).toBe(false);
    target.getBoundingClientRect = () => rect(890, 32);
    expect(outOfScroller(target)).toBe(true);
  });
});
