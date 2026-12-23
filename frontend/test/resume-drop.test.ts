// add-onboarding-sources, task 2.2: the resume drop zone (D15) with a fake XHR and the contract JSON.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImportDoc } from '../src/api';
import { resetAnnouncements } from '../src/lib/announce';
import '../src/sources/hud-resume-drop';
import type { HudResumeDrop } from '../src/sources/hud-resume-drop';
import { sandbox } from '../src/tutorials/sandbox';
import { FakeXhr, installFakeXhr } from './fake-xhr';
import { fakeFetch, until } from './fake-fetch';
import { ensureSrStatus } from './helpers';
import { contract } from './contract';

const IMPORT = () => contract<ImportDoc>('import-doc.json');

/** Every non-empty text the live region took, in order. */
function liveLog(): string[] {
  ensureSrStatus();
  const out: string[] = [];
  const region = document.getElementById('sr-status')!;
  new MutationObserver(() => {
    const t = region.textContent ?? '';
    if (t) out.push(t);
  }).observe(region, { childList: true, characterData: true, subtree: true });
  return out;
}

async function mountDrop(): Promise<HudResumeDrop> {
  const el = document.createElement('hud-resume-drop');
  document.body.append(el);
  await el.updateComplete;
  return el;
}

const q = <T extends HTMLElement = HTMLElement>(el: Element, id: string) => el.querySelector<T>(`[data-testid="${id}"]`);

function pick(el: HudResumeDrop, files: File[]): void {
  const input = q<HTMLInputElement>(el, 'resume-file')!;
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function drop(el: HudResumeDrop, files: File[]): void {
  const zone = q(el, 'resume-drop')!;
  const ev = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'dataTransfer', { value: { files, types: ['Files'] } });
  zone.dispatchEvent(ev);
}

const pdf = (bytes = 2_048) => new File([new Uint8Array(bytes)], 'demo-resume.pdf', { type: 'application/pdf' });

let log: string[];
beforeEach(() => {
  installFakeXhr();
  resetAnnouncements();
  sandbox.delayMs = 0;
  document.body.innerHTML = '';
  log = liveLog();
});
afterEach(() => {
  sandbox.stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('hud-resume-drop: markup (D15)', () => {
  it('a labelled group with the hint, a hidden file input, a real Choose button and the drop target', async () => {
    const el = await mountDrop();
    const group = el.querySelector('[role="group"]')!;
    expect(document.getElementById(group.getAttribute('aria-labelledby')!)?.textContent).toContain('Resume file');
    expect(el.textContent).toContain('PDF, DOCX, TXT or MD, up to 10 MB. It stays on this computer.');
    const input = q<HTMLInputElement>(el, 'resume-file')!;
    expect(input.type).toBe('file');
    expect(input.accept).toContain('.pdf,.docx,.txt,.md');
    expect(input.tabIndex).toBe(-1);
    expect(q(el, 'resume-choose')?.tagName).toBe('BUTTON');
    expect(q(el, 'resume-drop')).toBeTruthy();
  });
});

describe('hud-resume-drop: client checks, no request (D15)', () => {
  it.each([
    ['a wrong type', [new File(['x'], 'notes.rtf')], 'Use a PDF, DOCX, TXT or MD file.'],
    ['an empty file', [new File([], 'resume.txt')], 'This file is empty.'],
    ['two files', [pdf(), pdf()], 'Drop one file at a time.'],
  ])('%s', async (_n, files, message) => {
    const el = await mountDrop();
    q(el, 'resume-choose')!.focus();
    drop(el, files as File[]);
    await el.updateComplete;
    const alert = q(el, 'resume-check')!;
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain(message);
    expect(FakeXhr.all).toHaveLength(0);
    expect(document.activeElement).toBe(q(el, 'resume-choose'));
  });

  it('over 10 MB', async () => {
    const el = await mountDrop();
    const big = new File(['x'], 'big.pdf');
    Object.defineProperty(big, 'size', { value: 10 * 1024 * 1024 + 1 });
    pick(el, [big]);
    await el.updateComplete;
    expect(q(el, 'resume-check')?.textContent).toContain('This file is larger than 10 MB.');
    expect(FakeXhr.all).toHaveLength(0);
  });
});

describe('hud-resume-drop: upload, read, done (D15)', () => {
  it('shows progress, then reading, then the file chip; announces each once and emits the import', async () => {
    const el = await mountDrop();
    const ready = vi.fn();
    el.addEventListener('hud-import-ready', (e) => ready((e as CustomEvent<{ doc: ImportDoc }>).detail.doc));
    pick(el, [pdf(4_800_000)]);
    await el.updateComplete;
    const x = FakeXhr.last!;
    x.progress(2_016_000, 4_800_000);
    await el.updateComplete;
    expect(q<HTMLProgressElement>(el, 'resume-progress')?.value).toBe(42);
    expect(el.textContent).toContain('Uploading… 42% (2.0 MB of 4.8 MB)');
    expect(q(el, 'resume-cancel')).toBeTruthy();
    x.progress(4_800_000, 4_800_000);
    x.uploadDone();
    await el.updateComplete;
    expect(el.textContent).toContain('Reading your resume on this computer…');
    expect(q(el, 'resume-cancel')).toBeTruthy();
    x.respond(201, IMPORT());
    await until(() => expect(q(el, 'resume-chip')).toBeTruthy());
    expect(q(el, 'resume-chip')!.textContent).toMatch(/demo-resume\.pdf[\s\S]*PDF[\s\S]*25 KB/);
    expect(ready).toHaveBeenCalledOnce();
    expect(log.filter((t) => t === 'Uploading resume')).toHaveLength(1);
    expect(log.filter((t) => t === 'Reading your resume')).toHaveLength(1);
    expect(log.filter((t) => t === 'Found 18 entries to review')).toHaveLength(1);
    expect(log.some((t) => /%/.test(t))).toBe(false);
  });

  it('Cancel while uploading aborts the request, returns to idle with focus on Choose, and says so', async () => {
    const el = await mountDrop();
    pick(el, [pdf()]);
    await el.updateComplete;
    q(el, 'resume-cancel')!.click();
    await el.updateComplete;
    expect(FakeXhr.last!.aborted).toBe(true);
    expect(q(el, 'resume-progress')).toBeNull();
    await until(() => expect(document.activeElement).toBe(q(el, 'resume-choose')));
    expect(log.filter((t) => t === 'Upload cancelled')).toHaveLength(1);
  });

  it('Cancel while reading drops the request too', async () => {
    const el = await mountDrop();
    pick(el, [pdf()]);
    await el.updateComplete;
    FakeXhr.last!.uploadDone();
    await el.updateComplete;
    q(el, 'resume-cancel')!.click();
    expect(FakeXhr.last!.aborted).toBe(true);
  });

  it("a server error shows its message with Retry, which re-sends the same File; 'Choose another file' is offered", async () => {
    const el = await mountDrop();
    const file = pdf();
    pick(el, [file]);
    await el.updateComplete;
    FakeXhr.last!.respond(422, contract('error-no-text.json'));
    await until(() => expect(q(el, 'resume-error')).toBeTruthy());
    expect(q(el, 'resume-error')!.getAttribute('message') ?? q(el, 'resume-error')!.textContent).toContain("We couldn't find any text in this file.");
    expect(q(el, 'resume-other')).toBeTruthy();
    q(el, 'resume-error')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await el.updateComplete;
    expect(FakeXhr.all).toHaveLength(2);
    expect((FakeXhr.last!.body as FormData).get('file')).toBe(file);
    FakeXhr.last!.respond(201, IMPORT());
    await until(() => expect(q(el, 'resume-chip')).toBeTruthy());
  });

  it('Remove deletes the stored import and returns to idle', async () => {
    const f = fakeFetch({ 'DELETE /api/profile/imports/imp-1765065600000-a1b2c3': () => ({ ok: true }) });
    const el = await mountDrop();
    const removed = vi.fn();
    el.addEventListener('hud-import-removed', removed);
    el.importDoc = IMPORT();
    await el.updateComplete;
    q(el, 'resume-remove')!.click();
    await until(() => expect(removed).toHaveBeenCalledOnce());
    expect(f.calls.filter((c) => c.path.startsWith('/api/')).map((c) => c.method)).toEqual(['DELETE']);
    await el.updateComplete;
    expect(q(el, 'resume-chip')).toBeNull();
  });
});

describe('hud-resume-drop: in the tutorial sandbox (D15, sources-tutorials)', () => {
  it('offers only the demo resume; a real file is refused, never read or sent', async () => {
    sandbox.start();
    const el = await mountDrop();
    expect(q(el, 'resume-demo')).toBeTruthy();
    expect(q(el, 'resume-choose')).toBeNull();
    const file = pdf();
    const text = vi.spyOn(file, 'text');
    drop(el, [file]);
    await el.updateComplete;
    expect(q(el, 'resume-check')?.textContent).toContain('In a tutorial, use the demo resume. Your files are not read or sent.');
    expect(FakeXhr.all).toHaveLength(0);
    expect(text).not.toHaveBeenCalled();
  });

  it('Use the demo resume gives the demo import with no request', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    sandbox.start();
    const el = await mountDrop();
    q(el, 'resume-demo')!.click();
    await until(() => expect(q(el, 'resume-chip')).toBeTruthy());
    expect(FakeXhr.all).toHaveLength(0);
    // Local icon files (the chip's trash icon, polish G8) may load; nothing reaches the API.
    expect(fetchSpy.mock.calls.filter(([u]) => String(u).includes('/api/'))).toEqual([]);
  });
});

describe('review round 1 (code and UX review findings)', () => {
  it('HIGH: focus moves to Cancel when an upload starts, stays on it while reading, and goes to Retry on an error', async () => {
    const el = await mountDrop();
    q(el, 'resume-choose')!.focus();
    pick(el, [pdf()]);
    await until(() => expect(document.activeElement).toBe(q(el, 'resume-cancel')));
    const cancel = q(el, 'resume-cancel');
    FakeXhr.last!.uploadDone();
    await el.updateComplete;
    expect(q(el, 'resume-cancel')).toBe(cancel);
    expect(document.activeElement).toBe(cancel);
    FakeXhr.last!.respond(500, { error: 'Disk full' });
    await until(() => expect(document.activeElement).toBe(q(el, 'resume-error')));
  });

  it('HIGH: a failed Remove shows the error with Retry and keeps the chip', async () => {
    fakeFetch({ 'DELETE /api/profile/imports/imp-1765065600000-a1b2c3': () => ({ status: 500, body: { error: 'Disk busy' } }) });
    const el = await mountDrop();
    el.importDoc = IMPORT();
    await el.updateComplete;
    q(el, 'resume-remove')!.click();
    await until(() => expect(q(el, 'resume-remove-error')).toBeTruthy());
    expect(q(el, 'resume-chip')).toBeTruthy();
  });

  // Setup-wizard W1 (d10-1): aria-disabled, so a focused button is never disabled under the focus.
  it('MEDIUM: Replace is disabled while Remove runs', async () => {
    fakeFetch({ 'DELETE /api/profile/imports/imp-1765065600000-a1b2c3': () => new Promise(() => undefined) });
    const el = await mountDrop();
    el.importDoc = IMPORT();
    await el.updateComplete;
    q(el, 'resume-remove')!.click();
    await el.updateComplete;
    const replace = q<HTMLButtonElement>(el, 'resume-replace')!;
    expect(replace.getAttribute('aria-disabled')).toBe('true');
    const pick = vi.fn();
    q<HTMLInputElement>(el, 'resume-file')!.addEventListener('click', pick);
    replace.click();
    expect(pick).not.toHaveBeenCalled();
  });
});
