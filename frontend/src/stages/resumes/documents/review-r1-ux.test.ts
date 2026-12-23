// add-documents-library, review round 1 (UX): button height, keyshortcuts, the text region, the
// gone state, a visible DRAFT tag, row meta, the pane column, narrow list rows, a list heading.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryDoc, LibraryPage } from '../../../api';
import { libraryContract } from '../../../../test/library-contract';
import { deep, until } from '../../../../test/fake-fetch';
import type { HudCopyButton } from '../../../components/hud-copy-button';
import '../../../components/hud-copy-button';
import type { HudDocumentPane } from './hud-document-pane';
import './hud-document-pane';
import type { HudDocuments } from './hud-documents';
import './hud-documents';

const css = (tag: string) =>
  ((customElements.get(tag) as unknown as { styles: Array<{ cssText: string }> }).styles ?? []).map((s) => s.cssText).join('\n');

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));
});
afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

async function pane(d: LibraryDoc | null, props: Partial<HudDocumentPane> = {}) {
  const el = document.createElement('hud-document-pane') as HudDocumentPane;
  Object.assign(el, { doc: d, item: d, phase: d ? 'ready' : 'idle', ...props });
  document.body.append(el);
  await el.updateComplete;
  return el;
}

describe('UX review round 1', () => {
  it('H2: the Copy button keeps the standard control height (no min-height override on .btn)', () => {
    expect(css('hud-copy-button')).not.toMatch(/\.btn\s*\{[^}]*min-height:\s*var\(--target-min\)/);
  });

  it('M4: keyshortcuts reaches the focusable button', async () => {
    const el = document.createElement('hud-copy-button') as HudCopyButton;
    el.setAttribute('keyshortcuts', 'c');
    el.itemTitle = 'T';
    el.text = 'x';
    document.body.append(el);
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector('button')!.getAttribute('aria-keyshortcuts')).toBe('c');
  });

  it('M3: the text is a named region; M1: a visible DRAFT tag (aria-hidden) for a draft', async () => {
    const el = await pane(libraryContract<LibraryDoc>('item-answers.json'));
    const pre = deep(el.shadowRoot!, 'pre.doc-text')!;
    expect(pre.getAttribute('role')).toBe('region');
    expect(pre.getAttribute('aria-label')).toBe('Application answers text');
    const tag = deep(el.shadowRoot!, '.draft-tag')!;
    expect(tag.textContent?.trim()).toBe('DRAFT');
    expect(tag.getAttribute('aria-hidden')).toBe('true');
    const ok = await pane(libraryContract<LibraryDoc>('item-cover-letter.json'));
    expect(deep(ok.shadowRoot!, '.draft-tag')).toBeNull();
  });

  it('M5: a deleted item offers only "Refresh the list" (no Retry)', async () => {
    const d = libraryContract<LibraryDoc>('item-cover-letter.json');
    const el = await pane(null, { item: d, phase: 'gone' });
    const state = deep(el.shadowRoot!, 'hud-state[kind="error"]')!;
    await (state as unknown as { updateComplete: Promise<boolean> }).updateComplete;
    expect(state.shadowRoot!.querySelector('button.retry')).toBeNull();
    expect(deep(el.shadowRoot!, '[data-testid="doc-refresh"]')).not.toBeNull();
  });

  it('M6, H1, a heading: one meta line per row, the pane column only when an item is open, rows stack in a narrow list', async () => {
    const LIST = libraryContract<LibraryPage>('list-response.json');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(LIST), { status: 200 })));
    const el = document.createElement('hud-documents') as HudDocuments;
    el.active = true;
    document.body.append(el);
    await until(() => expect(el.shadowRoot!.querySelectorAll('li.row').length).toBe(5));
    const letterRow = el.shadowRoot!.querySelectorAll('li.row')[3]!;
    expect(letterRow.querySelector('.row-meta .where')?.textContent?.trim()).toBe('Demo Frontend Engineer · Example Corp · Riley Example');
    expect(el.shadowRoot!.querySelector('.pane-col')).toBeNull();
    expect(el.shadowRoot!.querySelector('h2')?.textContent?.trim()).toBe('Documents');
    const styles = css('hud-documents');
    expect(styles).toMatch(/container-type:\s*inline-size/);
    expect(styles).toMatch(/@container/);
  });
});
