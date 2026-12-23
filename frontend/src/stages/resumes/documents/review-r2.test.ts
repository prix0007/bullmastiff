// add-documents-library, review round 2 (code): Show more during a running load, list freshness on
// a return to Documents, stale generator links, and the hand-copy fallback in a field.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryItem, LibraryPage } from '../../../api';
import { libraryContract } from '../../../../test/library-contract';
import { deep, deepAll, fakeFetch, until } from '../../../../test/fake-fetch';
import { toasts } from '../../../lib/toast';
import type { HudCopyButton } from '../../../components/hud-copy-button';
import '../../../components/hud-copy-button';
import type { HudDocuments } from './hud-documents';
import './hud-documents';
import type { HudStageResumes } from '../hud-stage-resumes';
import '../hud-stage-resumes';

const LIST = libraryContract<LibraryPage>('list-response.json');
const page = (items: LibraryItem[], total: number, offset: number): LibraryPage => ({ items, total, limit: 50, offset, next_offset: offset + items.length < total ? offset + items.length : null });

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  toasts.clear();
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('Show more while a load is running', () => {
  it('does nothing until the running load has answered', async () => {
    let releaseFilter!: () => void;
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const u = new URL(String(input), 'http://hud.test');
        calls.push(u.search);
        if (u.searchParams.get('status')) await new Promise<void>((r) => (releaseFilter = r));
        const off = Number(u.searchParams.get('offset') ?? 0);
        return new Response(JSON.stringify(page(LIST.items.slice(off, off + 2), 5, off)), { status: 200 });
      }),
    );
    const el = document.createElement('hud-documents') as HudDocuments;
    el.active = true;
    document.body.append(el);
    await until(() => expect(deepAll(el.shadowRoot!, '[data-testid="doc-row-open"]')).toHaveLength(2));
    const status = deep(el.shadowRoot!, '[data-testid="doc-status"]') as HTMLElement & { value: string };
    status.value = 'draft';
    status.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
    await until(() => expect(releaseFilter).toBeTypeOf('function'));
    const more = deep(el.shadowRoot!, '[data-testid="doc-more"]') as HTMLElement & { disabled: boolean };
    expect(more.disabled).toBe(true);
    releaseFilter();
    await until(() => expect((deep(el.shadowRoot!, '[data-testid="doc-more"]') as HTMLElement & { disabled: boolean }).disabled).toBe(false));
  });
});

describe('Resumes: returning to Documents reloads the list', () => {
  it('a route back into Documents while already there reloads the rows', async () => {
    const f = fakeFetch({
      'GET /api/applications': () => [],
      'GET /api/stats': () => ({ total: 0, by_status: {}, avg_match: 0, downloads: 0, top_gaps: [] }),
      'GET /api/runs': () => [],
      'GET /api/account': () => ({ account: null, suggested: null }),
      'GET /api/chat/status': () => ({ available: false }),
      'GET /api/chat/threads': () => ({}),
      'GET /api/library': () => LIST,
    });
    const el = document.createElement('hud-stage-resumes') as HudStageResumes;
    el.route = ['documents'];
    document.body.append(el);
    await until(() => expect(f.calls.filter((c) => c.path === '/api/library').length).toBe(1));
    el.route = ['documents'];
    await until(() => expect(f.calls.filter((c) => c.path === '/api/library').length).toBe(2));
  });

  it('a slow generator link does not override a later switch to Documents', async () => {
    let release!: () => void;
    const app = { id: 'app-1', job: 'J', status: 'generated', report: { source: null, matched: [], gaps: [], cut: [], document: [] }, events: [] };
    fakeFetch({
      'GET /api/applications': () => [app],
      'GET /api/stats': () => ({ total: 1, by_status: {}, avg_match: 0, downloads: 0, top_gaps: [] }),
      'GET /api/runs': () => [],
      'GET /api/account': () => ({ account: null, suggested: null }),
      'GET /api/chat/status': () => ({ available: false }),
      'GET /api/chat/threads': () => ({}),
      'GET /api/library': () => LIST,
      'GET /api/documents/doc-1': () => new Promise((r) => (release = () => r({ id: 'doc-1', app_id: 'app-1' }))),
    });
    const el = document.createElement('hud-stage-resumes') as HudStageResumes;
    document.body.append(el);
    await el.updateComplete;
    el.route = ['generate', 'doc-1'];
    await until(() => expect(release).toBeTypeOf('function'));
    el.route = ['documents'];
    await el.updateComplete;
    release();
    await new Promise((r) => setTimeout(r, 50));
    const view = el.shadowRoot!.querySelector('[data-testid="resumes-view"]') as HTMLElement & { value: string };
    expect(view.value).toBe('documents');
  });
});

describe('the hand-copy fallback in a field', () => {
  it('focuses and selects the field so ⌘C copies it', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('no')) }, configurable: true, writable: true });
    (document as unknown as { execCommand: unknown }).execCommand = vi.fn(() => false);
    const host = document.createElement('div');
    host.innerHTML = '<textarea id="body">Body text</textarea><hud-copy-button item-title="T" text="Body text" select-target="#body"></hud-copy-button>';
    document.body.append(host);
    const b = host.querySelector('hud-copy-button') as HudCopyButton;
    await b.updateComplete;
    await b.copy();
    const ta = host.querySelector('textarea')!;
    expect(document.activeElement).toBe(ta);
    expect([ta.selectionStart, ta.selectionEnd]).toEqual([0, 9]);
    delete (document as unknown as Record<string, unknown>).execCommand;
  });
});
