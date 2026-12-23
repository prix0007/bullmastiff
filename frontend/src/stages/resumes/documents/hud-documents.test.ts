import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryDoc, LibraryItem, LibraryPage } from '../../../api';
import { libraryContract } from '../../../../test/library-contract';
import { deep, deepAll, until } from '../../../../test/fake-fetch';
import { toasts } from '../../../lib/toast';
import { sandbox } from '../../../tutorials/sandbox';
import type { HudDocuments } from './hud-documents';
import './hud-documents';

const LIST = libraryContract<LibraryPage>('list-response.json');
const DOCS: Record<string, LibraryDoc> = Object.fromEntries(
  ['item-cover-letter.json', 'item-answers.json', 'item-letter.json', 'item-email-sent.json', 'item-email-draft.json'].map((f) => {
    const d = libraryContract<LibraryDoc>(f);
    return [`${d.kind}/${d.id}`, d];
  }),
);
// The interview prep without a mission (list-response.json) has no item file: build its detail.
const prep = LIST.items.find((i) => i.kind === 'interview_prep')!;
DOCS[`interview_prep/${prep.id}`] = { ...prep, text: 'Likely question: Tell us about a React performance problem you solved.', subject: null, items: [], version: prep.updated_ms };

interface Call {
  url: string;
  signal: AbortSignal | null;
}
let calls: Call[] = [];
let listReply: (url: URL) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;
let detailReply: (kind: string, id: string) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;
let writeText: ReturnType<typeof vi.fn>;

function stubFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init: RequestInit = {}) => {
      calls.push({ url: String(input), signal: init.signal ?? null });
      const u = new URL(String(input), 'http://hud.test');
      const m = /^\/api\/library\/([^/]+)\/([^/]+)$/.exec(u.pathname);
      const r = m ? await detailReply(m[1]!, decodeURIComponent(m[2]!)) : u.pathname === '/api/library' ? await listReply(u) : { status: 404, body: { error: 'no fake' } };
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
    }),
  );
}

const page = (items: LibraryItem[], total = items.length, offset = 0): LibraryPage => ({ items, total, limit: 50, offset, next_offset: offset + items.length < total ? offset + items.length : null });
const listCalls = () => calls.filter((c) => new URL(c.url, 'http://hud.test').pathname === '/api/library').map((c) => new URL(c.url, 'http://hud.test').searchParams);

async function mountDocs(): Promise<HudDocuments> {
  const el = document.createElement('hud-documents') as HudDocuments;
  el.active = true;
  document.body.append(el);
  await el.updateComplete;
  return el;
}
const q = <T extends HTMLElement = HTMLElement>(el: Element, sel: string) => deep<T>(el.shadowRoot!, sel);
const tid = <T extends HTMLElement = HTMLElement>(el: Element, id: string) => q<T>(el, `[data-testid="${id}"]`);
const rows = (el: Element) => deepAll(el.shadowRoot!, '[data-testid="doc-row-open"]');
const typeIn = (input: HTMLInputElement, value: string) => {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
};
function choose(sel: HTMLElement, value: string) {
  (sel as unknown as { value: string }).value = value;
  sel.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
}
function narrow(on: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: on && query.includes('959'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
}

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  calls = [];
  toasts.clear();
  listReply = () => ({ status: 200, body: LIST });
  detailReply = (kind, id) => (DOCS[`${kind}/${id}`] ? { status: 200, body: DOCS[`${kind}/${id}`] } : { status: 404, body: { error: 'document not found', retryable: false } });
  stubFetch();
  narrow(false);
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true, writable: true });
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  history.replaceState(null, '', '#/resumes/documents');
});
afterEach(() => {
  sandbox.stop();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('hud-documents: the list (design D9)', () => {
  it('shows "Loading documents…" first, then one row per item with chip, meta, badge, time and Copy', async () => {
    let release!: () => void;
    listReply = () => new Promise((r) => (release = () => r({ status: 200, body: LIST })));
    const el = await mountDocs();
    await until(() => expect(q(el, 'hud-state[kind="loading"]')?.getAttribute('heading')).toBe('Loading documents…'));
    release();
    await until(() => expect(rows(el)).toHaveLength(5));
    const first = q(el, 'li.row')!;
    expect(first.querySelector('hud-chip')?.textContent).toContain('Cover letter');
    expect(first.textContent).toContain('Demo Frontend Engineer · Example Corp');
    const badge = first.querySelector('sl-badge')!;
    expect(badge.getAttribute('variant')).toBe('success');
    expect(badge.textContent).toContain('Approved');
    expect(first.querySelector('time')?.getAttribute('datetime')).toBe('2026-12-07T06:46:40.000Z');
    expect(first.querySelector('time')?.getAttribute('title')).toBeTruthy();
    const copy = first.querySelector('hud-copy-button')!;
    expect(copy.getAttribute('size')).toBe('sm');
    expect(copy.getAttribute('data-testid')).toBe('doc-row-copy');
    expect(tid(el, 'doc-result')?.textContent?.trim()).toBe('5 documents');
    expect(tid(el, 'doc-result')?.getAttribute('role')).toBe('status');
  });

  it('a list error shows the error state with Retry, and Retry loads again', async () => {
    listReply = () => ({ status: 500, body: { error: 'database is locked', retryable: true } });
    const el = await mountDocs();
    await until(() => expect(q(el, 'hud-state[kind="error"]')?.getAttribute('message')).toContain('database is locked'));
    listReply = () => ({ status: 200, body: LIST });
    q(el, 'hud-state[kind="error"]')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(rows(el)).toHaveLength(5));
  });

  it('no documents at all: "No documents yet" with the primary "Go to Missions"', async () => {
    listReply = () => ({ status: 200, body: page([]) });
    const el = await mountDocs();
    const seen: string[] = [];
    el.addEventListener('hud-documents-missions', () => seen.push('missions'));
    await until(() => expect(q(el, 'hud-state[kind="empty"]')?.getAttribute('heading')).toBe('No documents yet'));
    const state = q(el, 'hud-state[kind="empty"]')!;
    expect(state.getAttribute('message')).toBe('Cover letters, answers, interview prep, recommendation letters and outreach emails you create show up here, ready to copy.');
    const cta = state.querySelector<HTMLButtonElement>('button.btn.primary')!;
    expect(cta.textContent).toContain('Go to Missions');
    cta.click();
    expect(seen).toEqual(['missions']);
  });

  it('filters that match nothing: compact "No documents match these filters" with Clear filters, which resets and focuses Search', async () => {
    const el = await mountDocs();
    await until(() => expect(rows(el)).toHaveLength(5));
    listReply = () => ({ status: 200, body: page([]) });
    choose(tid(el, 'doc-status')!, 'failed');
    await until(() => expect(q(el, 'hud-state[compact]')?.textContent ?? q(el, 'hud-state[compact]')?.getAttribute('message')).toBeTruthy());
    const state = q(el, 'hud-state[compact]')!;
    expect(state.getAttribute('message')).toBe('No documents match these filters');
    listReply = () => ({ status: 200, body: LIST });
    state.querySelector<HTMLButtonElement>('button')!.click();
    await until(() => expect(rows(el)).toHaveLength(5));
    const last = listCalls().at(-1)!;
    expect(last.has('status')).toBe(false);
    expect(el.shadowRoot!.activeElement?.getAttribute('data-testid')).toBe('doc-search');
  });

  it('each filter reloads with the right query', async () => {
    const el = await mountDocs();
    await until(() => expect(rows(el)).toHaveLength(5));
    choose(tid(el, 'doc-type')!, 'cover_letter');
    await until(() => expect(listCalls().at(-1)!.get('kind')).toBe('cover_letter'));
    choose(tid(el, 'doc-status')!, 'approved');
    await until(() => expect(listCalls().at(-1)!.get('status')).toBe('approved'));
    expect(listCalls().at(-1)!.get('kind')).toBe('cover_letter');
    choose(tid(el, 'doc-sort')!, 'title');
    await until(() => expect(listCalls().at(-1)!.get('sort')).toBe('title'));
    choose(tid(el, 'doc-type')!, 'all');
    await until(() => expect(listCalls().at(-1)!.has('kind')).toBe(false));
  });

  it('search is debounced by 250 ms and Esc clears it', async () => {
    const el = await mountDocs();
    await until(() => expect(rows(el)).toHaveLength(5));
    const before = listCalls().length;
    const input = tid<HTMLInputElement>(el, 'doc-search')!;
    expect(input.type).toBe('search');
    expect(input.getAttribute('placeholder')).toBe('Title, job, company or text');
    typeIn(input, 'ex');
    typeIn(input, 'exam');
    await new Promise((r) => setTimeout(r, 120));
    expect(listCalls().length).toBe(before);
    await until(() => expect(listCalls().at(-1)!.get('q')).toBe('exam'), 1000);
    expect(listCalls().length).toBe(before + 1);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    expect(input.value).toBe('');
    await until(() => expect(listCalls().at(-1)!.has('q')).toBe(false));
  });

  it('Group by job asks for sort=job, has aria-pressed, and shows one h3 per job with "No job" last', async () => {
    const el = await mountDocs();
    await until(() => expect(rows(el)).toHaveLength(5));
    const g = tid(el, 'doc-group')!;
    expect(g.getAttribute('aria-pressed')).toBe('false');
    g.click();
    await until(() => expect(listCalls().at(-1)!.get('sort')).toBe('job'));
    await until(() => expect(deepAll(el.shadowRoot!, 'h3.group-head').length).toBe(2));
    expect(tid(el, 'doc-group')!.getAttribute('aria-pressed')).toBe('true');
    const heads = deepAll(el.shadowRoot!, 'h3.group-head').map((h) => h.textContent?.replace(/\s+/g, ' ').trim());
    expect(heads[0]).toMatch(/^Demo Frontend Engineer.*4/);
    expect(heads[1]).toMatch(/^No job.*1/);
  });

  it('Show more loads the next page and keeps focus on itself; when none are left, focus goes to the first new row', async () => {
    const many = [...LIST.items, ...LIST.items.map((i) => ({ ...i, id: `${i.id}-b` }))].slice(0, 7);
    listReply = (u) => {
      const off = Number(u.searchParams.get('offset') ?? 0);
      return { status: 200, body: page(many.slice(off, off + 3), 7, off) };
    };
    const el = await mountDocs();
    await until(() => expect(rows(el)).toHaveLength(3));
    expect(tid(el, 'doc-result')?.textContent?.trim()).toBe('3 of 7 shown');
    const more = tid(el, 'doc-more')!;
    expect(more.getAttribute('label')).toBe('Show more (4 left)');
    const inner = more.shadowRoot!.querySelector<HTMLButtonElement>('button')!;
    inner.focus();
    inner.click();
    await until(() => expect(rows(el)).toHaveLength(6));
    expect(listCalls().at(-1)!.get('offset')).toBe('3');
    expect(el.shadowRoot!.activeElement).toBe(more);
    expect(more.shadowRoot!.activeElement).toBe(inner);
    await until(() => expect(tid(el, 'doc-more')?.getAttribute('label')).toBe('Show more (1 left)'));
    inner.click();
    await until(() => expect(rows(el)).toHaveLength(7));
    await until(() => expect(el.shadowRoot!.activeElement).toBe(rows(el)[6]));
  });

  it('the toolbar is a labelled search landmark', async () => {
    const el = await mountDocs();
    const bar = q(el, '[role="search"]')!;
    expect(bar.getAttribute('aria-label')).toBe('Find documents');
    expect(q(el, 'label[for="doc-search"]')?.textContent).toContain('Search');
    for (const id of ['doc-type', 'doc-status', 'doc-sort']) {
      const s = tid(el, id)!;
      expect(s.tagName).toBe('SL-SELECT');
      expect(s.getAttribute('size')).toBe('small');
      expect(s.hasAttribute('hoist')).toBe(true);
      expect(s.getAttribute('label')).toBeTruthy();
    }
  });

  it('the sandbox on and off restores the filters the user had', async () => {
    const el = await mountDocs();
    await until(() => expect(rows(el)).toHaveLength(5));
    choose(tid(el, 'doc-status')!, 'draft');
    await until(() => expect(listCalls().at(-1)!.get('status')).toBe('draft'));
    sandbox.delayMs = 0;
    sandbox.start();
    // sl-select cannot hold an empty value: "All" is the sentinel 'all'.
    await until(() => expect((tid(el, 'doc-status') as unknown as { value: string }).value).toBe('all'));
    await until(() => expect(rows(el).some((r) => r.textContent?.includes('Avery Demo') || r.textContent?.includes('Demo'))).toBe(true));
    sandbox.stop();
    await until(() => expect((tid(el, 'doc-status') as unknown as { value: string }).value).toBe('draft'));
    await until(() => expect(listCalls().at(-1)!.get('status')).toBe('draft'));
  });
});

describe('hud-documents: opening an item (design D9, D10)', () => {
  it('opens a draft in the pane: banner, watermark, focus on its title, hash and announcement', async () => {
    const el = await mountDocs();
    await until(() => expect(rows(el)).toHaveLength(5));
    rows(el)[1]!.click();
    const pane = await until(() => expect(q(el, 'hud-document-pane')).not.toBeNull()).then(() => q(el, 'hud-document-pane')!);
    await until(() => expect(deep(pane.shadowRoot!, 'pre.doc-text')?.textContent).toContain('Why Example Corp?'));
    expect(deep(pane.shadowRoot!, 'pre.doc-text')!.classList.contains('draft')).toBe(true);
    expect(deep(pane.shadowRoot!, '[data-testid="doc-banner"]')?.textContent).toContain('Draft: not approved yet. Approve it in its source before you use it.');
    expect(location.hash).toBe('#/resumes/documents/answers/doc-1796616000000-2');
    expect(rows(el)[1]!.getAttribute('aria-current')).toBe('true');
    await until(() => expect(pane.shadowRoot!.activeElement?.tagName).toBe('H2'));
    await until(() => expect(document.getElementById('sr-status')?.textContent).toBe('Application answers · Demo Frontend Engineer opened, Draft'));
  });

  it('opening another item aborts the earlier detail request', async () => {
    detailReply = (kind, id) => new Promise(() => void [kind, id]);
    const el = await mountDocs();
    await until(() => expect(rows(el)).toHaveLength(5));
    rows(el)[0]!.click();
    await until(() => expect(calls.filter((c) => c.url.includes('/api/library/cover_letter/'))).toHaveLength(1));
    const first = calls.find((c) => c.url.includes('/api/library/cover_letter/'))!;
    rows(el)[1]!.click();
    await until(() => expect(first.signal?.aborted).toBe(true));
  });

  it('a 404 shows "This document no longer exists" with "Refresh the list"', async () => {
    detailReply = () => ({ status: 404, body: { error: 'document not found', retryable: false } });
    const el = await mountDocs();
    await until(() => expect(rows(el)).toHaveLength(5));
    rows(el)[0]!.click();
    const pane = await until(() => expect(q(el, 'hud-document-pane')).not.toBeNull()).then(() => q(el, 'hud-document-pane')!);
    await until(() => expect(deep(pane.shadowRoot!, 'hud-state[kind="error"]')?.getAttribute('heading')).toBe('This document no longer exists'));
    const refresh = deep(pane.shadowRoot!, '[data-testid="doc-refresh"]')!;
    expect(refresh.textContent).toContain('Refresh the list');
    const before = listCalls().length;
    refresh.click();
    await until(() => expect(listCalls().length).toBe(before + 1));
  });

  it('open(kind, id) from a deep link loads that item even when it is not listed', async () => {
    listReply = () => ({ status: 200, body: page([]) });
    const el = await mountDocs();
    await el.open('recommendation_letter', 'lor-1796606000000-1');
    const pane = q(el, 'hud-document-pane')!;
    await until(() => expect(deep(pane.shadowRoot!, 'pre.doc-text')?.textContent).toContain('I am writing to recommend Jordan Sample'));
    expect(deep(pane.shadowRoot!, '[data-testid="doc-banner"]')?.textContent).toContain('In review: not approved yet.');
  });

  it('below 960 px the item opens in a drawer, and closing it returns focus to the row', async () => {
    narrow(true);
    const el = await mountDocs();
    await until(() => expect(rows(el)).toHaveLength(5));
    const row = rows(el)[2]!;
    row.focus();
    row.click();
    const drawer = await until(() => expect(tid(el, 'doc-drawer')).not.toBeNull()).then(() => tid(el, 'doc-drawer')!);
    await until(() => expect((drawer as unknown as { open: boolean }).open).toBe(true));
    expect(drawer.getAttribute('label')).toBe('Recommendation from Avery Demo · Demo Frontend Engineer');
    const pane = drawer.querySelector('hud-document-pane')!;
    await until(() => expect(deep(pane.shadowRoot!, '[data-testid="doc-copy"]')?.hasAttribute('in-modal')).toBe(true));
    expect(deep(pane.shadowRoot!, 'sl-tooltip')).toBeNull();
    drawer.dispatchEvent(new CustomEvent('hud-drawer-close', { detail: { reason: 'close' }, bubbles: true, composed: true }));
    await until(() => expect((drawer as unknown as { open: boolean }).open).toBe(false));
    await until(() => expect(el.shadowRoot!.activeElement).toBe(row));
  });

  it('a row Copy fetches the text and copies it with the draft wording', async () => {
    const el = await mountDocs();
    await until(() => expect(rows(el)).toHaveLength(5));
    const copy = deepAll(el.shadowRoot!, '[data-testid="doc-row-copy"]')[1] as unknown as { copy: () => Promise<boolean> };
    expect(await copy.copy()).toBe(true);
    expect(writeText).toHaveBeenCalledWith(DOCS['answers/doc-1796616000000-2']!.text);
    expect(toasts.list().at(-1)!.message).toBe('Copied draft (not approved yet): Application answers · Demo Frontend Engineer');
  });
});

describe('the c shortcut (design D10)', () => {
  const press = (key: string, target: EventTarget = document) => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, composed: true }));

  it('copies the open item without moving focus, only while the view is active and an item is open', async () => {
    const el = await mountDocs();
    await until(() => expect(rows(el)).toHaveLength(5));
    press('c');
    await new Promise((r) => setTimeout(r, 20));
    expect(writeText).not.toHaveBeenCalled();
    rows(el)[0]!.click();
    await until(() => expect(q(el, 'hud-document-pane')).not.toBeNull());
    const pane = q(el, 'hud-document-pane')!;
    await until(() => expect(deep(pane.shadowRoot!, 'pre.doc-text')?.textContent).toContain('Dear Example Corp'));
    const text = deep(pane.shadowRoot!, 'pre.doc-text')!;
    text.focus();
    press('c');
    await until(() => expect(writeText).toHaveBeenCalledWith(DOCS['cover_letter/doc-1796626000000-3']!.text));
    expect(toasts.list().at(-1)!.message).toBe('Copied: Cover letter · Demo Frontend Engineer');
    expect(pane.shadowRoot!.activeElement).toBe(text);
    writeText.mockClear();
    el.active = false;
    await el.updateComplete;
    press('c');
    await new Promise((r) => setTimeout(r, 20));
    expect(writeText).not.toHaveBeenCalled();
  });

  it('is ignored while typing in Search', async () => {
    const el = await mountDocs();
    await until(() => expect(rows(el)).toHaveLength(5));
    rows(el)[0]!.click();
    await until(() => expect(q(el, 'hud-document-pane') && deep(q(el, 'hud-document-pane')!.shadowRoot!, 'pre.doc-text')).toBeTruthy());
    const input = tid<HTMLInputElement>(el, 'doc-search')!;
    input.focus();
    press('c', input);
    await new Promise((r) => setTimeout(r, 20));
    expect(writeText).not.toHaveBeenCalled();
  });
});
