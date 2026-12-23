// Setup-wizard fixer W1 (add-onboarding-sources, audit d10):
// - d10-1: Save links (and the other busy buttons of Your links and resume and the drop zone) stay
//   focusable while busy (aria-disabled, not disabled); after the save, focus goes to Retry on a
//   failure and back to Save links on a success, with an announcement.
// - d10-4: the drop zone's error phase offers the banner (Retry) and "Choose another file" only.
// - d10-5: upload progress uses the file chip's size format (KB for small files).
// - d10-6: Replace deletes the previous upload once the new one is in.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, type ImportDoc, type SourcesDoc, type SourcesSaved } from '../api';
import { deep, until } from '../../test/fake-fetch';
import { resetSourcesDraft, type HudProfileSources } from '../stages/settings/profile-sources';
import '../stages/settings/profile-sources';
import type { HudResumeDrop } from './hud-resume-drop';
import './hud-resume-drop';

const stub = (name: string) => JSON.parse(readFileSync(join(process.cwd(), '..', 'e2e/stubs/onboarding-sources', `${name}.json`), 'utf8'));
/** The contract's doc, without its http:// link (Save would stop on it before any request). */
const sourcesDoc = (): SourcesDoc => {
  const d = stub('sources-doc') as SourcesDoc;
  return { ...d, links: { ...d.links, other: [] } };
};
const importDoc = (id: string): ImportDoc => {
  const d = stub('import-doc') as ImportDoc;
  return { ...d, import: { ...d.import, id } };
};

const tid = <T extends HTMLElement = HTMLElement>(sel: string) => deep<T>(document, `[data-testid="${sel}"]`);
/** The element focus is on, through open shadow roots. */
function focused(): Element | null {
  let a: Element | null = document.activeElement;
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  return a;
}
const said = () => document.getElementById('sr-status')?.textContent ?? '';
const fail = (message: string) => new ApiError({ status: 500, kind: 'server', message });

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  resetSourcesDraft();
});
afterEach(() => {
  document.body.innerHTML = '';
});

async function mountSources(): Promise<HudProfileSources> {
  vi.spyOn(api.sources, 'get').mockResolvedValue(sourcesDoc());
  const el = document.createElement('hud-profile-sources') as HudProfileSources;
  el.active = true;
  document.body.append(el);
  await until(() => expect(tid('sources-save')).toBeTruthy());
  return el;
}

describe('W1 d10-1: Save links keeps keyboard focus', () => {
  it('stays focusable while saving (aria-disabled, not disabled); a failure moves focus to Retry', async () => {
    await mountSources();
    const call = deferred<SourcesSaved>();
    const save = vi.spyOn(api.sources, 'save').mockReturnValue(call.promise);
    const btn = tid<HTMLButtonElement>('sources-save')!;
    btn.focus();
    btn.click();
    await until(() => expect(btn.getAttribute('aria-disabled')).toBe('true'));
    expect(btn.disabled).toBe(false);
    expect(focused()).toBe(btn);
    btn.click(); // a second press while busy sends nothing
    expect(save).toHaveBeenCalledTimes(1);
    call.reject(fail('The disk is full'));
    await until(() => expect(focused()).toBe(tid('sources-retry')));
    expect(btn.getAttribute('aria-disabled')).toBe('false');
  });

  it('a Retry that fails again keeps focus on Retry and says why; one that works returns focus to Save links and says "Links saved"', async () => {
    await mountSources();
    vi.spyOn(api.sources, 'save').mockRejectedValueOnce(fail('The disk is full'));
    tid('sources-save')!.focus();
    tid('sources-save')!.click();
    await until(() => expect(focused()).toBe(tid('sources-retry')));
    // Retry: the banner stays while it runs, so focus is never dropped.
    const again = deferred<SourcesSaved>();
    vi.spyOn(api.sources, 'save').mockReturnValueOnce(again.promise);
    tid('sources-retry')!.click();
    await until(() => expect(tid('sources-save')!.getAttribute('aria-disabled')).toBe('true'));
    expect(tid('sources-retry')).toBeTruthy();
    again.reject(fail('Still full'));
    await until(() => expect(said()).toContain('Links not saved: Still full'));
    expect(focused()).toBe(tid('sources-retry'));
    const doc = sourcesDoc();
    vi.spyOn(api.sources, 'save').mockResolvedValueOnce({ ok: true, sources: doc, backup: null, can_undo: true });
    tid('sources-retry')!.click();
    await until(() => expect(focused()).toBe(tid('sources-save')));
    expect(tid('sources-error')).toBeNull();
    await until(() => expect(said()).toBe('Links saved'));
  });

  it('a save that works returns focus to Save links', async () => {
    await mountSources();
    vi.spyOn(api.sources, 'save').mockResolvedValue({ ok: true, sources: sourcesDoc(), backup: null, can_undo: true });
    tid('sources-save')!.focus();
    tid('sources-save')!.click();
    await until(() => expect(said()).toBe('Links saved'));
    await until(() => expect(focused()).toBe(tid('sources-save')));
  });

  it('a failed stored-resume Remove moves focus to its Retry (the row button is not disabled under focus)', async () => {
    await mountSources();
    const id = sourcesDoc().imports[0]!.id;
    vi.spyOn(api.sources, 'importDelete').mockRejectedValue(fail('Locked'));
    const confirm = tid(`sources-remove-${id}`)!;
    const inner = confirm.shadowRoot!.querySelector('button')!;
    inner.focus();
    inner.click();
    await (confirm as HTMLElement & { updateComplete: Promise<unknown> }).updateComplete;
    inner.click();
    await until(() => expect(focused()).toBe(tid('sources-remove-retry')));
  });
});

async function mountDrop(doc: ImportDoc | null = null): Promise<HudResumeDrop> {
  const el = document.createElement('hud-resume-drop') as HudResumeDrop;
  el.importDoc = doc;
  document.body.append(el);
  await el.updateComplete;
  return el;
}
const take = (el: HudResumeDrop, file: File) => (el as unknown as { take(f: File[]): void }).take([file]);
const pdf = (bytes: number, name = 'resume.pdf') => new File([new Uint8Array(bytes)], name, { type: 'application/pdf' });

describe('W1 d10-1: the drop zone keeps focus', () => {
  it('Remove stays focusable while removing; a failure moves focus to its Retry', async () => {
    const el = await mountDrop(importDoc('imp-a'));
    const call = deferred<{ ok: true }>();
    vi.spyOn(api.sources, 'importDelete').mockReturnValue(call.promise);
    const remove = tid<HTMLButtonElement>('resume-remove')!;
    remove.focus();
    remove.click();
    await el.updateComplete;
    expect(remove.disabled).toBe(false);
    expect(remove.getAttribute('aria-disabled')).toBe('true');
    expect(tid<HTMLButtonElement>('resume-replace')!.disabled).toBe(false);
    expect(tid('resume-replace')!.getAttribute('aria-disabled')).toBe('true');
    expect(focused()).toBe(remove);
    call.reject(fail('Locked'));
    await until(() => expect(focused()).toBe(deep(document, '[data-testid="resume-remove-error"] button.retry')));
  });
});

describe('W1 d10-4: the error phase has two ways out', () => {
  it('shows the banner and "Choose another file", not "Choose a file"; the banner text starts at the start', async () => {
    const el = await mountDrop();
    vi.spyOn(api.sources, 'upload').mockRejectedValue(fail("We couldn't find any text in this file."));
    take(el, pdf(2000));
    await until(() => expect(tid('resume-error')).toBeTruthy());
    await el.updateComplete;
    expect(tid('resume-choose')).toBeNull();
    expect(tid('resume-other')).toBeTruthy();
    // The start alignment is a sources.css rule, not inline style written from the component.
    expect(tid('resume-error')!.style.textAlign).toBe('');
    expect(tid('resume-error')!.style.justifySelf).toBe('');
    const rule = readFileSync(join(process.cwd(), 'src/sources/sources.css'), 'utf8').replace(/\s+/g, ' ').match(/\.rd-zone > hud-error \{([^}]*)\}/);
    expect(rule?.[1]).toContain('justify-self: stretch');
    expect(rule?.[1]).toContain('text-align: start');
  });

  it('idle still shows "Choose a file"', async () => {
    await mountDrop();
    expect(tid('resume-choose')).toBeTruthy();
    expect(tid('resume-other')).toBeNull();
  });
});

describe('W1 d10-5: upload progress in KB for small files', () => {
  it('reads "(1 KB of 3 KB)", not "0.0 of 0.0 MB"', async () => {
    const el = await mountDrop();
    vi.spyOn(api.sources, 'upload').mockImplementation((_f, o) => {
      o?.onProgress?.(40, 1200, 3000);
      return new Promise<ImportDoc>(() => {});
    });
    take(el, pdf(3000));
    await el.updateComplete;
    const text = el.querySelector('.rd-text')!.textContent!;
    expect(text).toContain('(1 KB of 3 KB)');
    expect(text).not.toContain('0.0');
  });
});

describe('W1 d10-6: Replace deletes the previous upload', () => {
  it('after the new upload is in, the old import id is deleted (the host is not told it was removed)', async () => {
    const el = await mountDrop(importDoc('imp-old'));
    vi.spyOn(api.sources, 'upload').mockResolvedValue(importDoc('imp-new'));
    const del = vi.spyOn(api.sources, 'importDelete').mockResolvedValue({ ok: true });
    const removed = vi.fn();
    el.addEventListener('hud-import-removed', removed);
    take(el, pdf(3000));
    await until(() => expect(del).toHaveBeenCalledWith('imp-old'));
    expect(del).toHaveBeenCalledTimes(1);
    expect(el.importDoc?.import.id).toBe('imp-new');
    expect(removed).not.toHaveBeenCalled();
  });

  it('a failed replacement keeps the old upload', async () => {
    const el = await mountDrop(importDoc('imp-old'));
    vi.spyOn(api.sources, 'upload').mockRejectedValue(fail('No text'));
    const del = vi.spyOn(api.sources, 'importDelete').mockResolvedValue({ ok: true });
    take(el, pdf(3000));
    await until(() => expect(tid('resume-error')).toBeTruthy());
    expect(del).not.toHaveBeenCalled();
  });
});
