import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canCopyRich, copyMessage, copyRich, copyText, draftFor, richHtml, toPlainText } from '../src/lib/clipboard';
import { libraryContract } from './library-contract';

interface Case {
  name: string;
  in: string;
  out: string;
}
interface Messages {
  success: Record<'' | 'approval' | 'send', string>;
  unsaved_suffix: string;
  draft_by_item: Array<{ needs_approval?: boolean; kind?: string; status?: string; otherwise?: boolean; draft: string }>;
}

const realClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
function setClipboard(value: unknown): void {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true, writable: true });
}
function setSecure(on: boolean): void {
  Object.defineProperty(window, 'isSecureContext', { value: on, configurable: true });
}

beforeEach(() => {
  document.body.innerHTML = '';
  setSecure(true);
});
afterEach(() => {
  if (realClipboard) Object.defineProperty(navigator, 'clipboard', realClipboard);
  else delete (navigator as unknown as Record<string, unknown>).clipboard;
  delete (document as unknown as Record<string, unknown>).execCommand;
  vi.unstubAllGlobals();
});

describe('toPlainText (contract/plain-text-cases.json, design D6)', () => {
  const { cases } = libraryContract<{ cases: Case[] }>('plain-text-cases.json');
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(toPlainText(c.in)).toBe(c.out);
  });
  it('keeps a line of only spaces as a blank line and never adds a third newline', () => {
    expect(toPlainText('a\n   \n\t\nb')).toBe('a\n\nb');
  });
});

describe('copyText (design D10)', () => {
  it('uses navigator.clipboard.writeText in a secure context', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    const exec = vi.fn(() => true);
    (document as unknown as { execCommand: unknown }).execCommand = exec;
    expect(await copyText('Hello')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('Hello');
    expect(exec).not.toHaveBeenCalled();
  });

  it('falls back to a hidden readonly textarea and execCommand when navigator.clipboard is missing', async () => {
    setClipboard(undefined);
    let seen: HTMLTextAreaElement | null = null;
    const exec = vi.fn(() => {
      seen = document.querySelector('textarea');
      return true;
    });
    (document as unknown as { execCommand: unknown }).execCommand = exec;
    expect(await copyText('Line 1\nLine 2')).toBe(true);
    expect(exec).toHaveBeenCalledWith('copy');
    expect(seen).not.toBeNull();
    expect(seen!.value).toBe('Line 1\nLine 2');
    expect(seen!.readOnly).toBe(true);
    // removed afterwards
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('falls back when writeText rejects', async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error('denied')) });
    const exec = vi.fn(() => true);
    (document as unknown as { execCommand: unknown }).execCommand = exec;
    expect(await copyText('x')).toBe(true);
    expect(exec).toHaveBeenCalledWith('copy');
  });

  it('falls back outside a secure context', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    setSecure(false);
    const exec = vi.fn(() => true);
    (document as unknown as { execCommand: unknown }).execCommand = exec;
    expect(await copyText('x')).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
    expect(exec).toHaveBeenCalled();
  });

  it('restores the earlier focus after the fallback, without scrolling', async () => {
    setClipboard(undefined);
    const btn = document.createElement('button');
    document.body.append(btn);
    btn.focus();
    const focus = vi.spyOn(btn, 'focus');
    (document as unknown as { execCommand: unknown }).execCommand = vi.fn(() => true);
    await copyText('x');
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(document.activeElement).toBe(btn);
  });

  it('returns false when both ways fail', async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error('denied')) });
    (document as unknown as { execCommand: unknown }).execCommand = vi.fn(() => false);
    expect(await copyText('x')).toBe(false);
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('returns false when execCommand throws', async () => {
    setClipboard(undefined);
    (document as unknown as { execCommand: unknown }).execCommand = vi.fn(() => {
      throw new Error('nope');
    });
    expect(await copyText('x')).toBe(false);
    expect(document.querySelector('textarea')).toBeNull();
  });
});

describe('copyRich (design D10)', () => {
  it('builds escaped <p>, <ul> and <li> only', () => {
    const html = richHtml('Dear <team> & co,\n\nI saw:\n- one "a"\n- two\n\nThanks');
    expect(html).toBe('<p>Dear &lt;team&gt; &amp; co,</p><p>I saw:</p><ul><li>one &quot;a&quot;</li><li>two</li></ul><p>Thanks</p>');
    expect(html.replace(/<\/?(p|ul|li)>/g, '')).not.toMatch(/<|>/);
  });

  it('keeps single line breaks inside a paragraph as <br> free text (one paragraph per blank-line block)', () => {
    expect(richHtml('a\nb')).toBe('<p>a\nb</p>');
  });

  it('is offered only when ClipboardItem and clipboard.write exist', () => {
    vi.stubGlobal('ClipboardItem', undefined);
    setClipboard({ writeText: vi.fn() });
    expect(canCopyRich()).toBe(false);
    vi.stubGlobal('ClipboardItem', class {});
    expect(canCopyRich()).toBe(false);
    setClipboard({ writeText: vi.fn(), write: vi.fn() });
    expect(canCopyRich()).toBe(true);
  });

  it('writes text/plain and text/html', async () => {
    const items: Array<Record<string, Blob>> = [];
    vi.stubGlobal(
      'ClipboardItem',
      class {
        constructor(public data: Record<string, Blob>) {
          items.push(data);
        }
      },
    );
    const write = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText: vi.fn(), write });
    expect(await copyRich('Hi\r\n\r\n- a')).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    expect(Object.keys(items[0]!).sort()).toEqual(['text/html', 'text/plain']);
    expect(await items[0]!['text/plain']!.text()).toBe('Hi\n\n- a');
    expect(await items[0]!['text/html']!.text()).toBe('<p>Hi</p><ul><li>a</li></ul>');
  });

  it('returns false when write rejects', async () => {
    vi.stubGlobal('ClipboardItem', class {});
    setClipboard({ writeText: vi.fn(), write: vi.fn().mockRejectedValue(new Error('no')) });
    expect(await copyRich('x')).toBe(false);
  });
});

describe('copyMessage and draftFor (contract/copy-messages.json)', () => {
  const m = libraryContract<Messages>('copy-messages.json');
  it('uses the success texts', () => {
    for (const d of ['', 'approval', 'send'] as const) expect(copyMessage('T', d)).toBe(m.success[d].replace('{title}', 'T'));
  });
  it('appends a suffix', () => {
    expect(copyMessage('Recommendation from Avery Demo', '', m.unsaved_suffix)).toBe('Copied: Recommendation from Avery Demo (unsaved changes included)');
  });
  it('maps an item to its draft kind', () => {
    expect(draftFor({ kind: 'answers', status: 'draft', needs_approval: true })).toBe('approval');
    expect(draftFor({ kind: 'recommendation_letter', status: 'in_review', needs_approval: true })).toBe('approval');
    expect(draftFor({ kind: 'outreach_email', status: 'draft', needs_approval: false })).toBe('send');
    expect(draftFor({ kind: 'outreach_email', status: 'sent', needs_approval: false })).toBe('');
    expect(draftFor({ kind: 'outreach_email', status: 'failed', needs_approval: false })).toBe('');
    expect(draftFor({ kind: 'cover_letter', status: 'approved', needs_approval: false })).toBe('');
  });
});
