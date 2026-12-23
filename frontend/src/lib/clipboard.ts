/**
 * Copying text to the clipboard (add-documents-library, design D6 and D10). Everything here is
 * client-side: no server call, no audit entry. The text is always the stored data, cleaned by
 * `toPlainText`, never read back from the DOM (so no DRAFT watermark, labels or markup).
 */

/** Zero-width characters (U+200B to U+200D, U+FEFF) and C0 controls other than LF and TAB. */
// eslint-disable-next-line no-control-regex
const DROPPED = /[​-‍﻿\u0000-\u0008\u000B-\u001F]/g;

/**
 * The plain text Copy writes, the same rule as the server's `store::library::plain_text`
 * (contract/plain-text-cases.json): CRLF and CR to LF, zero-width and control characters removed,
 * trailing spaces and tabs trimmed from each line, runs of blank lines collapsed to one, trimmed.
 */
export function toPlainText(raw: string): string {
  const kept = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(DROPPED, '');
  let out = '';
  let newlines = 0;
  kept.split('\n').forEach((full, i) => {
    if (i > 0) newlines++;
    const line = full.replace(/[ \t]+$/, '');
    if (!line) return;
    if (out) out += newlines >= 2 ? '\n\n' : '\n';
    newlines = 0;
    out += line;
  });
  return out.trim();
}

/** Whether `navigator.clipboard.writeText` may be used here. */
function asyncClipboard(): Clipboard | null {
  const c = typeof navigator !== 'undefined' ? (navigator.clipboard as Clipboard | undefined) : undefined;
  return c && typeof c.writeText === 'function' && window.isSecureContext ? c : null;
}

/** The focused element, followed into open shadow roots (to restore it after the fallback). */
function focused(): HTMLElement | null {
  let a: Element | null = document.activeElement;
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  return a instanceof HTMLElement ? a : null;
}

/**
 * The fallback for a browser without the Clipboard API (or one that refuses it): a hidden,
 * read-only textarea, selected and copied with `execCommand('copy')`, then removed. Focus goes back
 * to where it was, without scrolling.
 */
function copyByTextarea(text: string): boolean {
  const before = focused();
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.readOnly = true;
  ta.setAttribute('aria-hidden', 'true');
  ta.tabIndex = -1;
  // Off screen but rendered (a display:none textarea cannot be selected). No inline style attribute
  // in markup: the strict CSP allows CSSOM changes.
  Object.assign(ta.style, { position: 'fixed', top: '0', left: '0', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none' });
  document.body.append(ta);
  let ok = false;
  try {
    ta.select();
    ta.setSelectionRange?.(0, text.length);
    const exec = (document as Document & { execCommand?: (cmd: string) => boolean }).execCommand;
    ok = typeof exec === 'function' ? exec.call(document, 'copy') === true : false;
  } catch {
    ok = false;
  } finally {
    ta.remove();
    before?.focus({ preventScroll: true });
  }
  return ok;
}

/** Copy plain text: the Clipboard API when allowed, else the textarea fallback. True when copied. */
export async function copyText(text: string): Promise<boolean> {
  const c = asyncClipboard();
  if (c) {
    try {
      await c.writeText(text);
      return true;
    } catch {
      /* refused (no permission, no focus): try the fallback */
    }
  }
  return copyByTextarea(text);
}

/** Whether the clipboard can be written now with contents that arrive later (a ClipboardItem promise). */
export function canCopyLater(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && typeof (window as unknown as { ClipboardItem?: unknown }).ClipboardItem === 'function' && typeof navigator.clipboard?.write === 'function';
}

/**
 * Write plain text that is still being fetched, called synchronously inside the click: the browser
 * sees the user gesture now and waits for the text. False when refused (the caller falls back).
 */
export async function copyLater(text: Promise<string>): Promise<boolean> {
  try {
    const Item = (window as unknown as { ClipboardItem: new (data: Record<string, Promise<Blob>>) => ClipboardItem }).ClipboardItem;
    const blob = text.then((t) => {
      if (!t) throw new Error('Nothing to copy');
      return new Blob([t], { type: 'text/plain' });
    });
    await navigator.clipboard.write([new Item({ 'text/plain': blob })]);
    return true;
  } catch {
    return false;
  }
}

/** "Copy as rich text" is offered only where the browser can write more than one type. */
export function canCopyRich(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as { ClipboardItem?: unknown }).ClipboardItem === 'function' && typeof navigator.clipboard?.write === 'function';
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/**
 * The HTML for "Copy as rich text": blank-line-separated paragraphs become `<p>`, runs of lines
 * starting with "- " become `<ul><li>`. The text is escaped; nothing else is added.
 */
export function richHtml(text: string): string {
  const plain = toPlainText(text);
  if (!plain) return '';
  let out = '';
  for (const block of plain.split('\n\n')) {
    let para: string[] = [];
    let list: string[] = [];
    const flushPara = () => {
      if (para.length) out += `<p>${escapeHtml(para.join('\n'))}</p>`;
      para = [];
    };
    const flushList = () => {
      if (list.length) out += `<ul>${list.map((li) => `<li>${escapeHtml(li)}</li>`).join('')}</ul>`;
      list = [];
    };
    for (const line of block.split('\n')) {
      if (line.startsWith('- ')) {
        flushPara();
        list.push(line.slice(2));
      } else {
        flushList();
        para.push(line);
      }
    }
    flushPara();
    flushList();
  }
  return out;
}

/** Copy as text/plain and text/html (the reading pane's "Copy as rich text"). True when copied. */
export async function copyRich(text: string): Promise<boolean> {
  if (!canCopyRich()) return false;
  const plain = toPlainText(text);
  try {
    const Item = (window as unknown as { ClipboardItem: new (data: Record<string, Blob>) => ClipboardItem }).ClipboardItem;
    const item = new Item({
      'text/plain': new Blob([plain], { type: 'text/plain' }),
      'text/html': new Blob([richHtml(plain)], { type: 'text/html' }),
    });
    await navigator.clipboard.write([item]);
    return true;
  } catch {
    return false;
  }
}

/** Whether the copied text still needs approval, still needs sending, or neither. */
export type CopyDraft = '' | 'approval' | 'send';

export const COPY_TEXTS = {
  success: {
    '': 'Copied: {title}',
    approval: 'Copied draft (not approved yet): {title}',
    send: 'Copied draft (not sent yet): {title}',
  } as Record<CopyDraft, string>,
  unsavedSuffix: ' (unsaved changes included)',
  failure: "Couldn't copy. Select the text and press ⌘C (Ctrl+C on Windows or Linux).",
  emptyTooltip: 'Nothing to copy yet',
  busyLabel: 'Copying…',
  doneLabel: 'Copied',
  doneMs: 1500,
  toastKey: 'copy',
} as const;

/** The toast and announcement after a copy (contract/copy-messages.json). */
export function copyMessage(title: string, draft: CopyDraft, suffix = ''): string {
  return COPY_TEXTS.success[draft].replace('{title}', title) + suffix;
}

/** An approval flow not yet done says "not approved yet"; an unsent email "not sent yet". */
export function draftFor(item: { kind: string; status: string; needs_approval: boolean }): CopyDraft {
  if (item.needs_approval) return 'approval';
  if (item.kind === 'outreach_email' && item.status === 'draft') return 'send';
  return '';
}
