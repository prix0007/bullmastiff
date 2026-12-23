import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Application, GeneratedDoc } from '../../api';
import { deep, fakeFetch, until } from '../../../test/fake-fetch';
import { toasts } from '../../lib/toast';
import type { HudGenerator } from './hud-generator';
import './hud-generator';

const app = { id: 'app-1', job: 'Demo Frontend Engineer', slug: 'app-1', status: 'generated', notes: '', created_ms: 0 } as unknown as Application;
const doc = (id: string, over: Partial<GeneratedDoc> = {}): GeneratedDoc => ({
  id,
  kind: 'cover_letter',
  label: 'Cover letter',
  app_id: app.id,
  job: app.job,
  company: 'Example Corp',
  role: null,
  questions: [],
  status: 'draft',
  watermarked: true,
  body: `Dear team,\n\nThis is ${id}.`,
  word_count: 4,
  covered: [],
  missing: [],
  notes: [],
  items: [],
  guard: { ok: true, polish_requested: false, polish_applied: false },
  polished: false,
  version: 3,
  created_ms: 1,
  updated_ms: 1,
  approved_ms: null,
  edited: false,
  pdf_url: `/pdf/doc/${id}`,
  ...over,
});

let writeText: ReturnType<typeof vi.fn>;
async function panel(): Promise<HudGenerator> {
  const el = document.createElement('hud-generator') as HudGenerator;
  document.body.append(el);
  await el.updateComplete;
  return el;
}
const q = (el: Element, id: string) => deep(el.shadowRoot!, `[data-testid="${id}"]`);

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  toasts.clear();
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true, writable: true });
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
});
afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('generator drawer: Copy (design D14)', () => {
  it('shows gen-copy in the footer with in-modal, the draft wording and the body as its text', async () => {
    fakeFetch({ 'GET /api/documents': () => ({ documents: [doc('doc-b')] }) });
    const el = await panel();
    el.show(app, 'cover_letter');
    await until(() => expect(q(el, 'gen-copy')).not.toBeNull());
    const c = q(el, 'gen-copy')!;
    expect(c.tagName).toBe('HUD-COPY-BUTTON');
    expect(c.hasAttribute('in-modal')).toBe(true);
    expect(c.getAttribute('draft')).toBe('approval');
    expect(c.getAttribute('item-title')).toBe('Cover letter · Demo Frontend Engineer');
    expect(c.closest('[slot="footer"]')).not.toBeNull();
    // Before Download PDF
    const foot = c.closest('[slot="footer"]')!;
    const ids = [...foot.querySelectorAll('[data-testid]')].map((x) => x.getAttribute('data-testid'));
    expect(ids.indexOf('gen-copy')).toBeLessThan(ids.indexOf('gen-pdf'));
  });

  it('copies the body without changing the document, with "Copied draft (not approved yet): …"', async () => {
    const f = fakeFetch({ 'GET /api/documents': () => ({ documents: [doc('doc-b')] }) });
    const el = await panel();
    el.show(app, 'cover_letter');
    await until(() => expect(q(el, 'gen-copy')).not.toBeNull());
    const before = f.calls.length;
    expect(await (q(el, 'gen-copy') as unknown as { copy: () => Promise<boolean> }).copy()).toBe(true);
    expect(writeText).toHaveBeenCalledWith('Dear team,\n\nThis is doc-b.');
    expect(toasts.list().at(-1)!.message).toBe('Copied draft (not approved yet): Cover letter · Demo Frontend Engineer');
    expect(f.calls.slice(before).filter((c) => c.path.startsWith('/api/'))).toEqual([]);
    expect(q(el, 'gen-status')?.textContent).toMatch(/draft/i);
  });

  it('an approved document says "Copied: …"', async () => {
    fakeFetch({ 'GET /api/documents': () => ({ documents: [doc('doc-b', { status: 'approved', watermarked: false, approved_ms: 2 })] }) });
    const el = await panel();
    el.show(app, 'cover_letter');
    await until(() => expect(q(el, 'gen-copy')).not.toBeNull());
    expect(q(el, 'gen-copy')!.getAttribute('draft')).toBe('');
  });

  it('is hidden while editing', async () => {
    fakeFetch({ 'GET /api/documents': () => ({ documents: [doc('doc-b')] }) });
    const el = await panel();
    el.show(app, 'cover_letter');
    await until(() => expect(q(el, 'gen-copy')).not.toBeNull());
    (q(el, 'gen-edit') as HTMLButtonElement).click();
    await until(() => expect(q(el, 'gen-edit-text')).not.toBeNull());
    expect(q(el, 'gen-copy')).toBeNull();
    (q(el, 'gen-edit-cancel') as HTMLButtonElement).click();
    await until(() => expect(q(el, 'gen-copy')).not.toBeNull());
  });
});

describe('generator drawer: openDocument (design D8)', () => {
  it("'read' shows that exact document, even when a newer one exists", async () => {
    fakeFetch({
      'GET /api/documents': () => ({ documents: [doc('doc-new', { updated_ms: 9 }), doc('doc-old', { updated_ms: 1 })] }),
      'GET /api/documents/doc-old': () => doc('doc-old', { updated_ms: 1 }),
    });
    const el = await panel();
    el.app = app;
    await el.openDocument('doc-old', 'read');
    await until(() => expect(q(el, 'gen-body')?.textContent).toContain('This is doc-old.'));
    expect((el as unknown as { open: boolean }).open).toBe(true);
    await until(() => expect(el.shadowRoot!.activeElement?.getAttribute('data-testid')).toBe('gen-doc-status'));
  });

  it("'approve' focuses Approve without arming it", async () => {
    fakeFetch({ 'GET /api/documents/doc-old': () => doc('doc-old') });
    const el = await panel();
    el.app = app;
    await el.openDocument('doc-old', 'approve');
    await until(() => expect(el.shadowRoot!.activeElement?.getAttribute('data-testid')).toBe('gen-approve'));
    expect(q(el, 'gen-approve-row')).toBeNull();
    expect(q(el, 'gen-approve')?.getAttribute('aria-expanded')).toBe('false');
  });

  it('a missing document is an error toast and the drawer stays closed', async () => {
    fakeFetch({ 'GET /api/documents/doc-gone': () => ({ status: 404, body: { error: 'document not found' } }) });
    const el = await panel();
    el.app = app;
    await el.openDocument('doc-gone', 'read');
    expect(toasts.list().at(-1)?.message).toBe('That document no longer exists');
    expect((el as unknown as { open: boolean }).open).toBe(false);
  });

  it('a document of another mission (its own was deleted) is an error toast', async () => {
    fakeFetch({ 'GET /api/documents/doc-x': () => doc('doc-x', { app_id: 'app-gone' }) });
    const el = await panel();
    el.app = app;
    await el.openDocument('doc-x', 'read');
    expect(toasts.list().at(-1)?.message).toBe('Its mission was deleted: open it from Documents');
    expect((el as unknown as { open: boolean }).open).toBe(false);
  });
});
