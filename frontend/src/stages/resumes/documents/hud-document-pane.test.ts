import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryDoc } from '../../../api';
import { libraryContract } from '../../../../test/library-contract';
import { deep, deepAll } from '../../../../test/fake-fetch';
import { toasts } from '../../../lib/toast';
import type { HudDocumentPane } from './hud-document-pane';
import './hud-document-pane';

const doc = (f: string) => libraryContract<LibraryDoc>(f);

async function pane(d: LibraryDoc | null, props: Partial<HudDocumentPane> = {}): Promise<HudDocumentPane> {
  const el = document.createElement('hud-document-pane') as HudDocumentPane;
  Object.assign(el, { doc: d, item: d, phase: d ? 'ready' : 'idle', ...props });
  document.body.append(el);
  await el.updateComplete;
  return el;
}
const q = (el: Element, sel: string) => deep(el.shadowRoot!, sel);
const tid = (el: Element, id: string) => q(el, `[data-testid="${id}"]`);

let writeText: ReturnType<typeof vi.fn>;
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

describe('hud-document-pane (design D9)', () => {
  it('an approved cover letter: chip, h2 title, badge, meta, the text, and its actions in order', async () => {
    const el = await pane(doc('item-cover-letter.json'));
    expect(q(el, 'hud-chip')?.textContent).toContain('Cover letter');
    const h2 = q(el, 'h2')!;
    expect(h2.textContent?.trim()).toBe('Cover letter · Demo Frontend Engineer');
    expect(h2.getAttribute('tabindex')).toBe('-1');
    expect(q(el, 'sl-badge')?.getAttribute('variant')).toBe('success');
    expect(q(el, '.meta')?.textContent).toContain('Demo Frontend Engineer · Example Corp');
    expect(q(el, '.meta')?.textContent).toContain('Updated');
    const pre = q(el, 'pre.doc-text')!;
    expect(pre.textContent).toBe(doc('item-cover-letter.json').text);
    expect(pre.getAttribute('tabindex')).toBe('0');
    expect(pre.getAttribute('aria-label')).toBe('Cover letter text');
    expect(pre.classList.contains('draft')).toBe(false);
    expect(tid(el, 'doc-banner')).toBeNull();
    const order = deepAll(el.shadowRoot!, '.actions [data-testid]').map((a) => a.getAttribute('data-testid'));
    expect(order.filter((t) => t !== 'doc-copy-rich')).toEqual(['doc-copy', 'doc-open-source', 'doc-pdf', 'doc-save-txt']);
    const copy = tid(el, 'doc-copy')!;
    expect(copy.getAttribute('variant')).toBe('primary');
    expect(copy.getAttribute('data-tutorial')).toBe('documents-copy');
    expect(copy.getAttribute('keyshortcuts')).toBe('c');
    const open = tid(el, 'doc-open-source') as HTMLAnchorElement;
    expect(open.getAttribute('href')).toBe('#/resumes/generate/doc-1796626000000-3');
    expect(open.textContent).toContain('Open in Generator');
    expect(tid(el, 'doc-approve')).toBeNull();
    expect(deepAll(el.shadowRoot!, '.btn.primary').length).toBe(1); // the one primary: Copy (inside hud-copy-button)
  });

  it('a draft: the banner, the .draft watermark class, and Review and approve linking into the source', async () => {
    const el = await pane(doc('item-answers.json'));
    expect(tid(el, 'doc-banner')?.textContent).toContain('Draft: not approved yet. Approve it in its source before you use it.');
    expect(q(el, 'pre.doc-text')!.classList.contains('draft')).toBe(true);
    const approve = tid(el, 'doc-approve') as HTMLAnchorElement;
    expect(approve.getAttribute('href')).toBe('#/resumes/generate/doc-1796616000000-2/approve');
    expect(approve.textContent).toContain('Review and approve');
    expect(q(el, '#doc-approve-help')?.textContent).toContain('Approval happens in Generator, where you confirm you read this exact text.');
    expect(tid(el, 'doc-copy')?.getAttribute('draft')).toBe('approval');
    // answers carry no PDF
    expect(tid(el, 'doc-pdf')).toBeNull();
  });

  it('the watermark is CSS-only and never in the text', async () => {
    const el = await pane(doc('item-answers.json'));
    expect(q(el, 'pre.doc-text')!.textContent).not.toContain('DRAFT');
    const css = (customElements.get('hud-document-pane') as unknown as { styles: Array<{ cssText: string }> }).styles.map((s) => s.cssText).join('');
    expect(css).toMatch(/\.doc-text\.draft::before[\s\S]*content:\s*'DRAFT'\s*\/\s*''/);
    expect(css).toMatch(/pointer-events:\s*none/);
  });

  it('a letter: "Open in Letters" and an Open PDF link', async () => {
    const el = await pane(doc('item-letter.json'));
    expect(tid(el, 'doc-open-source')?.textContent).toContain('Open in Letters');
    const pdf = tid(el, 'doc-pdf') as HTMLAnchorElement;
    expect(pdf.tagName).toBe('A');
    expect(pdf.getAttribute('href')).toBe('/letters/lor-1796606000000-1/pdf');
    expect(pdf.getAttribute('target')).toBe('_blank');
  });

  it('an email: the Subject line with its own Copy subject, and Open in Outreach', async () => {
    const el = await pane(doc('item-email-sent.json'));
    expect(q(el, '.subject')?.textContent).toContain('Following up on the Example Corp role');
    const subj = tid(el, 'doc-copy-subject')!;
    expect(subj.getAttribute('label')).toBe('Copy subject');
    expect(subj.getAttribute('size')).toBe('sm');
    expect(tid(el, 'doc-open-source')?.textContent).toContain('Open in Outreach');
    expect(tid(el, 'doc-copy')?.getAttribute('draft')).toBe('');
    const draft = await pane(doc('item-email-draft.json'));
    expect(tid(draft, 'doc-copy')?.getAttribute('draft')).toBe('send');
    expect(q(draft, 'pre.doc-text')!.classList.contains('draft')).toBe(false);
    expect(tid(draft, 'doc-approve')).toBeNull();
  });

  it('made outside a mission: no Open in, a note instead', async () => {
    const d = { ...doc('item-cover-letter.json'), mission_id: null, source_link: null, approve_link: null, needs_approval: true, status: 'draft' as const, status_label: 'Draft' };
    const el = await pane(d);
    expect(tid(el, 'doc-open-source')).toBeNull();
    expect(tid(el, 'doc-approve')).toBeNull();
    expect(tid(el, 'doc-outside')?.textContent).toContain('Made outside a mission: it can only be read and copied here.');
  });

  it('Copy writes the plain text and says so; copy() is what c calls', async () => {
    const el = await pane(doc('item-cover-letter.json'));
    expect(await el.copy()).toBe(true);
    expect(writeText).toHaveBeenCalledWith(doc('item-cover-letter.json').text);
    expect(toasts.list().at(-1)!.message).toBe('Copied: Cover letter · Demo Frontend Engineer');
  });

  it('Save as .txt saves the text client-side under a slug name', async () => {
    const el = await pane(doc('item-cover-letter.json'));
    const created: Blob[] = [];
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => (created.push(b), 'blob:x'), revokeObjectURL: () => undefined }));
    const clicks: string[] = [];
    const orig = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      clicks.push(this.download);
    };
    try {
      (tid(el, 'doc-save-txt') as HTMLButtonElement).click();
    } finally {
      HTMLAnchorElement.prototype.click = orig;
    }
    expect(clicks).toEqual(['cover-letter-demo-frontend-engineer.txt']);
    expect(await created[0]!.text()).toBe(doc('item-cover-letter.json').text);
  });

  it('Copy as rich text shows only where the browser supports it', async () => {
    vi.stubGlobal('ClipboardItem', undefined);
    const off = await pane(doc('item-cover-letter.json'));
    expect(tid(off, 'doc-copy-rich')).toBeNull();
    vi.stubGlobal('ClipboardItem', class {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText, write: vi.fn().mockResolvedValue(undefined) }, configurable: true, writable: true });
    const on = await pane(doc('item-cover-letter.json'));
    expect(tid(on, 'doc-copy-rich')).not.toBeNull();
  });

  it('loading is a compact loading state', async () => {
    const el = await pane(null, { phase: 'loading' });
    expect(q(el, 'hud-state[kind="loading"]')?.hasAttribute('compact')).toBe(true);
  });

  it('in a drawer: no sl-tooltip anywhere, the buttons carry title and aria-label', async () => {
    const el = await pane(doc('item-email-sent.json'), { inModal: true });
    expect(tid(el, 'doc-copy')?.hasAttribute('in-modal')).toBe(true);
    expect(tid(el, 'doc-copy-subject')?.hasAttribute('in-modal')).toBe(true);
    expect(deep(el.shadowRoot!, 'sl-tooltip')).toBeNull();
  });
});
