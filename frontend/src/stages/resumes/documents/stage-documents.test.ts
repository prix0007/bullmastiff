import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryPage } from '../../../api';
import { libraryContract } from '../../../../test/library-contract';
import { deep, fakeFetch, until, type Handler } from '../../../../test/fake-fetch';
import { toasts } from '../../../lib/toast';
import type { HudStageResumes } from '../hud-stage-resumes';
import '../hud-stage-resumes';

const LIST = libraryContract<LibraryPage>('list-response.json');
const app = { id: 'app-1796536000000-1', job: 'Demo Frontend Engineer', slug: 'demo', status: 'generated', notes: '', created_ms: 1, updated_ms: 2, builds: 1, downloads: 0, last_download_ms: null, jd_file: '', pdf: 'x.pdf', tex: '', report: { match_pct: 80, claim_pct: 0, verified_pct: null, headline: '', total_terms: 0, matched: [], cut: [], gaps: [], unknown: [], trimmed: [], lost_in_pdf: [], pages: 1, confidence: [], confidence_score: 0, rounds: [], source: null, document: [] }, events: [] };
const genDoc = { id: 'doc-1', kind: 'cover_letter', label: 'Cover letter', app_id: app.id, job: app.job, status: 'draft', body: 'Dear team', items: [], updated_ms: 5, version: 5 };

function routes(extra: Record<string, Handler> = {}) {
  return fakeFetch({
    'GET /api/applications': () => [app],
    'GET /api/stats': () => ({ total: 1, by_status: { generated: 1 }, avg_match: 80, downloads: 0, top_gaps: [] }),
    'GET /api/runs': () => [],
    'GET /api/account': () => ({ account: null, suggested: null }),
    'GET /api/chat/status': () => ({ available: false }),
    'GET /api/chat/threads': () => ({}),
    'GET /api/library': () => LIST,
    'GET /api/documents/doc-1': () => genDoc,
    ...extra,
  });
}

async function mountStage(route: string[] = []): Promise<HudStageResumes> {
  const el = document.createElement('hud-stage-resumes') as HudStageResumes;
  el.route = route;
  document.body.append(el);
  await el.updateComplete;
  await until(() => expect(el.shadowRoot!.querySelector('[data-testid="resumes-view"]')).not.toBeNull());
  return el;
}
const view = (el: Element) => el.shadowRoot!.querySelector<HTMLElement & { value: string }>('[data-testid="resumes-view"]')!;
const docsEl = (el: Element) => el.shadowRoot!.querySelector<HTMLElement & { active: boolean }>('hud-documents');

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  toasts.clear();
  history.replaceState(null, '', '#resumes');
});
afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('Resumes: the Missions | Documents switch (design D1)', () => {
  it('sits in the heading row as a small labelled sl-radio-group, Missions by default', async () => {
    routes();
    const el = await mountStage();
    const v = view(el);
    expect(v.tagName).toBe('SL-RADIO-GROUP');
    expect(v.closest('.stage-head')).not.toBeNull();
    expect(v.getAttribute('size')).toBe('small');
    expect(v.getAttribute('aria-label')).toBe('Resumes view');
    expect(v.getAttribute('data-tutorial')).toBe('resumes-view');
    expect([...v.querySelectorAll('sl-radio-button')].map((b) => [b.getAttribute('value'), b.textContent?.trim()])).toEqual([
      ['missions', 'Missions'],
      ['documents', 'Documents'],
    ]);
    expect(v.value).toBe('missions');
    expect(el.shadowRoot!.querySelector('.main')).not.toBeNull();
  });

  it('choosing Documents shows the list instead of the command bar and columns, and replaces the hash', async () => {
    routes();
    const el = await mountStage();
    const before = history.length;
    const v = view(el);
    v.value = 'documents';
    v.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
    await el.updateComplete;
    expect(location.hash).toBe('#/resumes/documents');
    expect(history.length).toBe(before);
    expect(docsEl(el)?.hidden).toBe(false);
    expect(docsEl(el)?.active).toBe(true);
    expect(el.shadowRoot!.querySelector<HTMLElement>('.main')?.hidden ?? true).toBe(true);
    expect(el.shadowRoot!.querySelector<HTMLElement>('.command')?.hidden ?? true).toBe(true);
    // The generator stays mounted in both views.
    expect(el.shadowRoot!.querySelector('hud-generator')).not.toBeNull();
    v.value = 'missions';
    v.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
    await el.updateComplete;
    expect(location.hash).toBe('#resumes');
    expect(docsEl(el)?.active ?? false).toBe(false);
  });

  it('#/resumes/documents and #resumes-documents select Documents', async () => {
    routes();
    const el = await mountStage(['documents']);
    expect(view(el).value).toBe('documents');
    el.route = [];
    await el.updateComplete;
    expect(view(el).value).toBe('missions');
  });

  it('#/resumes/documents/{kind}/{id} opens that item in the pane', async () => {
    const f = routes({ 'GET /api/library/answers/doc-1796616000000-2': () => libraryContract('item-answers.json') });
    const el = await mountStage(['documents', 'answers', 'doc-1796616000000-2']);
    await until(() => expect(f.calls.some((c) => c.path === '/api/library/answers/doc-1796616000000-2')).toBe(true));
    await until(() => expect(deep(el.shadowRoot!, 'pre.doc-text')?.textContent).toContain('Why Example Corp?'));
  });

  it('"Go to Missions" from the empty state switches back and focuses the first mission\'s Generate', async () => {
    routes({ 'GET /api/library': () => ({ items: [], total: 0, limit: 50, offset: 0, next_offset: null }) });
    const el = await mountStage(['documents']);
    await until(() => expect(deep(el.shadowRoot!, 'hud-state[kind="empty"]')).not.toBeNull());
    docsEl(el)!.dispatchEvent(new CustomEvent('hud-documents-missions', { bubbles: true, composed: true }));
    await until(() => expect(view(el).value).toBe('missions'));
    await until(() => expect(el.shadowRoot!.activeElement?.getAttribute('data-testid')).toBe('generate-btn'));
  });
});

describe('Resumes: #/resumes/generate/{id}[/approve] (design D8)', () => {
  it('opens the mission and calls hud-generator.openDocument with the intent, then clears the hash', async () => {
    routes();
    history.replaceState(null, '', '#/resumes/generate/doc-1/approve');
    const el = document.createElement('hud-stage-resumes') as HudStageResumes;
    document.body.append(el);
    await el.updateComplete;
    const gen = el.shadowRoot!.querySelector('hud-generator') as unknown as { openDocument: (id: string, i: string) => Promise<void> };
    const spy = vi.fn().mockResolvedValue(undefined);
    gen.openDocument = spy;
    el.route = ['generate', 'doc-1', 'approve'];
    await until(() => expect(spy).toHaveBeenCalledWith('doc-1', 'approve'));
    expect(view(el).value).toBe('missions');
    expect(location.hash).toBe('#resumes');
    await until(() => expect(el.shadowRoot!.querySelector(`.mcard.active[data-app-id="${app.id}"]`)).not.toBeNull());
  });

  it('a missing document is an error toast and nothing opens', async () => {
    routes({ 'GET /api/documents/doc-gone': () => ({ status: 404, body: { error: 'document not found' } }) });
    const el = await mountStage();
    const gen = el.shadowRoot!.querySelector('hud-generator') as unknown as { openDocument: (id: string, i: string) => Promise<void> };
    const spy = vi.fn().mockResolvedValue(undefined);
    gen.openDocument = spy;
    el.route = ['generate', 'doc-gone'];
    await until(() => expect(toasts.list().at(-1)?.message).toBe('That document no longer exists'));
    expect(toasts.list().at(-1)?.variant).toBe('error');
    expect(spy).not.toHaveBeenCalled();
  });

  it('a failed generator link from Documents leaves the view on Documents (review r1)', async () => {
    routes({ 'GET /api/documents/doc-gone': () => ({ status: 404, body: { error: 'document not found' } }) });
    const el = await mountStage(['documents']);
    history.replaceState(null, '', '#/resumes/generate/doc-gone');
    el.route = ['generate', 'doc-gone'];
    await until(() => expect(toasts.list().at(-1)?.message).toBe('That document no longer exists'));
    expect(view(el).value).toBe('documents');
    expect(location.hash).toBe('#/resumes/documents');
  });

  it('a document whose mission was deleted is an error toast and nothing opens', async () => {
    routes({ 'GET /api/documents/doc-1': () => ({ ...genDoc, app_id: 'app-deleted' }) });
    const el = await mountStage();
    const gen = el.shadowRoot!.querySelector('hud-generator') as unknown as { openDocument: (id: string, i: string) => Promise<void> };
    const spy = vi.fn().mockResolvedValue(undefined);
    gen.openDocument = spy;
    el.route = ['generate', 'doc-1'];
    await until(() => expect(toasts.list().at(-1)?.message).toBe('Its mission was deleted: open it from Documents'));
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('the shortcuts dialog lists c', () => {
  it('in shell/hud-app.ts', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(`${process.cwd()}/src/shell/hud-app.ts`, 'utf8');
    expect(src).toMatch(/<dt><kbd>c<\/kbd><\/dt>\s*<dd>Copy the open document \(Resumes → Documents\)<\/dd>/);
  });
});
