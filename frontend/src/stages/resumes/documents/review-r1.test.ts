// add-documents-library, review round 1 (code): stale pages, copy snapshot, gesture-safe row copy,
// href hygiene, failed generator links, demo links, and a failed Outreach refresh.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryDoc, LibraryItem, LibraryPage } from '../../../api';
import { libraryContract } from '../../../../test/library-contract';
import { deep, deepAll, until } from '../../../../test/fake-fetch';
import { toasts } from '../../../lib/toast';
import type { HudCopyButton } from '../../../components/hud-copy-button';
import '../../../components/hud-copy-button';
import type { HudDocuments } from './hud-documents';
import './hud-documents';
import type { HudDocumentPane } from './hud-document-pane';
import './hud-document-pane';
import { DEMO_LIBRARY, demoLibraryList } from '../../../tutorials/demo-data/library';

const LIST = libraryContract<LibraryPage>('list-response.json');
const page = (items: LibraryItem[], total: number, offset: number): LibraryPage => ({ items, total, limit: 50, offset, next_offset: offset + items.length < total ? offset + items.length : null });

let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  toasts.clear();
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true, writable: true });
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('Show more never adds a stale page', () => {
  it('a filter change while Show more is loading drops the old page', async () => {
    let releaseMore!: () => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init: RequestInit = {}) => {
        const u = new URL(String(input), 'http://hud.test');
        const off = Number(u.searchParams.get('offset') ?? 0);
        if (off > 0) {
          await new Promise<void>((r) => {
            releaseMore = r;
            init.signal?.addEventListener('abort', () => r());
          });
          if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
          return new Response(JSON.stringify(page(LIST.items.slice(2), 5, 2)), { status: 200 });
        }
        const body = u.searchParams.get('status') ? page([LIST.items[0]!], 5, 0) : page(LIST.items.slice(0, 2), 5, 0);
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    const el = document.createElement('hud-documents') as HudDocuments;
    el.active = true;
    document.body.append(el);
    await until(() => expect(deepAll(el.shadowRoot!, '[data-testid="doc-row-open"]')).toHaveLength(2));
    const more = deep(el.shadowRoot!, '[data-testid="doc-more"]')!;
    more.shadowRoot!.querySelector('button')!.click();
    await until(() => expect(releaseMore).toBeTypeOf('function'));
    const status = deep(el.shadowRoot!, '[data-testid="doc-status"]') as HTMLElement & { value: string };
    status.value = 'approved';
    status.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
    await until(() => expect(deepAll(el.shadowRoot!, '[data-testid="doc-row-open"]')).toHaveLength(1));
    releaseMore();
    await new Promise((r) => setTimeout(r, 30));
    expect(deepAll(el.shadowRoot!, '[data-testid="doc-row-open"]')).toHaveLength(1);
  });
});

describe('hud-copy-button snapshots what it copies', () => {
  it('the toast names the item whose text was fetched, even if the button is reused meanwhile', async () => {
    let resolve!: (s: string) => void;
    const el = document.createElement('hud-copy-button') as HudCopyButton;
    el.itemTitle = 'First';
    el.draft = 'approval';
    el.getText = () => new Promise<string>((r) => (resolve = r));
    document.body.append(el);
    await el.updateComplete;
    const done = el.copy();
    await Promise.resolve();
    await Promise.resolve();
    el.itemTitle = 'Second';
    el.draft = '';
    resolve('first text');
    await done;
    expect(toasts.list().at(-1)!.message).toBe('Copied draft (not approved yet): First');
  });

  it('with an async getText, writes a ClipboardItem with a promise inside the click (keeps the user gesture)', async () => {
    const write = vi.fn(async (items: Array<{ data: Record<string, Promise<Blob>> }>) => {
      await items[0]!.data['text/plain'];
    });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText, write }, configurable: true, writable: true });
    vi.stubGlobal(
      'ClipboardItem',
      class {
        constructor(public data: Record<string, Promise<Blob>>) {}
      },
    );
    const el = document.createElement('hud-copy-button') as HudCopyButton;
    el.itemTitle = 'T';
    el.getText = () => Promise.resolve('Line\r\n');
    document.body.append(el);
    await el.updateComplete;
    const p = el.copy();
    // write is called synchronously, before getText has answered.
    expect(write).toHaveBeenCalledTimes(1);
    expect(await p).toBe(true);
    const blob = (await (write.mock.calls[0]![0] as Array<{ data: Record<string, Promise<Blob>> }>)[0]!.data['text/plain'])!;
    expect(await blob.text()).toBe('Line');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('falls back to writeText when the promise ClipboardItem is refused', async () => {
    const write = vi.fn().mockRejectedValue(new Error('NotAllowed'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText, write }, configurable: true, writable: true });
    vi.stubGlobal('ClipboardItem', class {});
    const el = document.createElement('hud-copy-button') as HudCopyButton;
    el.itemTitle = 'T';
    el.getText = () => Promise.resolve('x');
    document.body.append(el);
    await el.updateComplete;
    expect(await el.copy()).toBe(true);
    expect(writeText).toHaveBeenCalledWith('x');
  });
});

describe('the pane renders only safe links', () => {
  it('a javascript: or off-site link from the server is never an href', async () => {
    const d = { ...libraryContract<LibraryDoc>('item-answers.json'), source_link: 'javascript:alert(1)', approve_link: 'https://evil.example.com/x', pdf_url: '//evil.example.com/p.pdf', has_pdf: true };
    const el = document.createElement('hud-document-pane') as HudDocumentPane;
    Object.assign(el, { doc: d, item: d, phase: 'ready' });
    document.body.append(el);
    await el.updateComplete;
    for (const a of deepAll<HTMLAnchorElement>(el.shadowRoot!, 'a[href]')) expect(a.getAttribute('href')).toMatch(/^(#\/|\/(?!\/))/);
    expect(deep(el.shadowRoot!, '[data-testid="doc-open-source"]')).toBeNull();
    expect(deep(el.shadowRoot!, '[data-testid="doc-approve"]')).toBeNull();
  });

  it('"Made outside a mission" only for an item without a mission', async () => {
    const d = { ...libraryContract<LibraryDoc>('item-answers.json'), source_link: null, approve_link: null };
    const el = document.createElement('hud-document-pane') as HudDocumentPane;
    Object.assign(el, { doc: d, item: d, phase: 'ready' });
    document.body.append(el);
    await el.updateComplete;
    expect(deep(el.shadowRoot!, '[data-testid="doc-outside"]')).toBeNull();
  });
});

describe('the demo library never links to items the sandbox does not have', () => {
  it('the fixed demo items carry no source or approve link', () => {
    for (const d of DEMO_LIBRARY) {
      expect(d.source_link, d.id).toBeNull();
      expect(d.approve_link, d.id).toBeNull();
    }
    expect(demoLibraryList('/api/library').items.filter((i) => i.id.startsWith('tutorial-lib-')).every((i) => i.source_link === null)).toBe(true);
  });
});
