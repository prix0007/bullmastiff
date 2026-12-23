// add-documents-library, review round 2 (UX): narrow rows really stack, readable selects, and the
// pane says when its item is not in the current list.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryPage } from '../../../api';
import { libraryContract } from '../../../../test/library-contract';
import { deep, until } from '../../../../test/fake-fetch';
import type { HudDocuments } from './hud-documents';
import './hud-documents';

const css = () => ((customElements.get('hud-documents') as unknown as { styles: Array<{ cssText: string }> }).styles ?? []).map((s) => s.cssText).join('\n');

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('UX review round 2', () => {
  it('H1: the narrow-list container rules come after the base row and toolbar rules (so they win)', () => {
    const s = css();
    expect(s.lastIndexOf('@container')).toBeGreaterThan(s.indexOf('li.row {'));
    expect(s.lastIndexOf('@container')).toBeGreaterThan(s.lastIndexOf('@media (max-width: 599px)'));
  });

  it('M3: the toolbar selects have room for their longest value', () => {
    expect(css()).toMatch(/\.toolbar sl-select\s*\{[^}]*min-width:\s*12rem/);
  });

  it('M4: the pane says when the open item is not in the current list', async () => {
    const LIST = libraryContract<LibraryPage>('list-response.json');
    const answers = libraryContract('item-answers.json');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        const u = new URL(String(input), 'http://hud.test');
        if (u.pathname.startsWith('/api/library/')) return new Response(JSON.stringify(libraryContract('item-cover-letter.json')), { status: 200 });
        const body = u.searchParams.get('kind') ? { ...LIST, items: [LIST.items[1]], total: 1 } : LIST;
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    void answers;
    const el = document.createElement('hud-documents') as HudDocuments;
    el.active = true;
    document.body.append(el);
    await until(() => expect(el.shadowRoot!.querySelectorAll('li.row').length).toBe(5));
    await el.open('cover_letter', 'doc-1796626000000-3');
    const type = deep(el.shadowRoot!, '[data-testid="doc-type"]') as HTMLElement & { value: string };
    type.value = 'answers';
    type.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
    await until(() => expect(el.shadowRoot!.querySelectorAll('li.row').length).toBe(1));
    await until(() => expect(deep(el.shadowRoot!, '[data-testid="doc-not-listed"]')?.textContent).toContain('Not in the current list'));
  });

  it('E2E round6: an inactive, never-shown view renders nothing busy (the audit waits for no aria-busy)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    const el = document.createElement('hud-documents') as HudDocuments;
    document.body.append(el);
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector('[aria-busy="true"]')).toBeNull();
    expect(deep(el.shadowRoot!, '[aria-busy="true"]')).toBeNull();
  });

  it('E2E 390 (D9): in the narrow list Type and Status share a row (no 12rem minimum there)', () => {
    const s = css();
    const block = s.slice(s.lastIndexOf('@container'));
    expect(block).toMatch(/\.toolbar sl-select,\s*\.toolbar \.group\s*\{[^}]*min-width:\s*0/);
  });
});
