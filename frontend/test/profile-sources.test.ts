// add-onboarding-sources, task 2.4: Settings → Profile → Your links and resume (D16), with a fake
// fetch, a fake XHR and the contract JSON.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApplyResponse, ImportDoc, SourcesDoc } from '../src/api';
import { HUD_EVENTS } from '../src/lib/events';
import { resetAnnouncements } from '../src/lib/announce';
import { toasts } from '../src/lib/toast';
import '../src/stages/settings/profile-sources';
import { resetSourcesDraft, type HudProfileSources } from '../src/stages/settings/profile-sources';
import { sandbox } from '../src/tutorials/sandbox';
import { contract } from './contract';
import { fakeFetch, until, type Handler } from './fake-fetch';
import { FakeXhr, installFakeXhr } from './fake-xhr';
import { ensureSrStatus } from './helpers';

const IMP = 'imp-1765065600000-a1b2c3';
const doc = () => contract<SourcesDoc>('sources-doc.json');

let el: HudProfileSources;
let net: ReturnType<typeof fakeFetch>;
const q = <T extends HTMLElement = HTMLElement>(id: string) => el.querySelector<T>(`[data-testid="${id}"]`);
const input = (id: string) => q<HTMLInputElement>(id)!;
const api = () => net.calls.filter((c) => c.path.startsWith('/api/'));

async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 6; j++) await Promise.resolve();
    await el.updateComplete;
  }
}

async function mountSources(extra: Record<string, Handler> = {}): Promise<void> {
  net = fakeFetch({
    'GET /api/profile/sources': () => doc(),
    'PUT /api/profile/sources': () => contract('sources-put-response.json'),
    [`GET /api/profile/imports/${IMP}`]: () => contract('import-doc.json'),
    [`DELETE /api/profile/imports/${IMP}`]: () => ({ ok: true }),
    'POST /api/profile/undo': () => ({ undone: true }),
    ...extra,
  });
  el = document.createElement('hud-profile-sources');
  el.active = true;
  document.body.append(el);
  await until(() => expect(q('src-portfolio')).toBeTruthy());
}

async function type(id: string, value: string): Promise<void> {
  const i = input(id);
  i.value = value;
  i.dispatchEvent(new Event('input', { bubbles: true }));
  await el.updateComplete;
}

beforeEach(() => {
  document.body.innerHTML = '';
  ensureSrStatus();
  resetAnnouncements();
  installFakeXhr();
  toasts.clear();
  resetSourcesDraft();
  sandbox.delayMs = 0;
});
afterEach(() => {
  sandbox.stop();
  vi.unstubAllGlobals();
});

describe('Your links and resume: the section (D16)', () => {
  it('is a labelled panel with the tutorial anchor, the link fields prefilled, and the stored files', async () => {
    await mountSources();
    const section = q('profile-sources')!;
    expect(section.tagName).toBe('SECTION');
    expect(section.dataset.tutorial).toBe('sources-section');
    expect(el.querySelector(`#${section.getAttribute('aria-labelledby')}`)?.textContent).toContain('Your links and resume');
    expect(input('src-portfolio').value).toBe('https://jordan.example.com');
    expect(input('src-portfolio').dataset.tutorial).toBe('sources-portfolio');
    expect(el.textContent).toContain('Needs https');
    expect(q('sources-files')?.textContent).toContain('demo-resume.pdf');
    expect(el.querySelectorAll('.btn.primary')).toHaveLength(1);
    expect(q('sources-save')?.classList.contains('primary')).toBe(true);
    expect(el.querySelector('a, img, iframe')).toBeNull();
  });

  it('with no stored resume, the list says so', async () => {
    await mountSources({ 'GET /api/profile/sources': () => ({ ...doc(), imports: [] }) });
    expect(q('sources-files')?.textContent).toContain('No resume stored. Import one to add roles, education and skills from it.');
  });

  it('a failed first load shows the error with Retry', async () => {
    net = fakeFetch({ 'GET /api/profile/sources': () => ({ status: 500, body: { error: 'Profile unreadable' } }) });
    el = document.createElement('hud-profile-sources');
    el.active = true;
    document.body.append(el);
    await until(() => expect(q('sources-load-error')).toBeTruthy());
    net.set('GET /api/profile/sources', () => doc());
    q('sources-load-error')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(q('src-portfolio')).toBeTruthy());
  });
});

describe('Your links and resume: Save links (profile-sources spec)', () => {
  it('saves the links with the revision read, is busy meanwhile, toasts, signals and asks the profile to reload', async () => {
    await mountSources();
    const signals: string[] = [];
    window.addEventListener(HUD_EVENTS.tutorialSignal, (e) => signals.push((e as CustomEvent<{ name: string }>).detail.name));
    const changed = vi.fn();
    el.addEventListener('hud-profile-changed', changed);
    await type('src-github', 'https://github.com/demo-jordan-sample');
    await type('src-other-url-0', 'https://blog.example.com');
    const btn = q<HTMLButtonElement>('sources-save')!;
    btn.click();
    await el.updateComplete;
    expect(btn.getAttribute('aria-busy')).toBe('true');
    await until(() => expect(toasts.list().some((t) => t.message === 'Links saved')).toBe(true));
    const put = api().find((c) => c.method === 'PUT');
    expect(put?.body).toEqual({
      links: { linkedin: null, github: 'https://github.com/demo-jordan-sample', x: null, portfolio: 'https://jordan.example.com', other: [{ label: 'blog.example.com', url: 'https://blog.example.com' }] },
      profile_rev: '3f9a1c0d5e7b2a64',
    });
    await until(() => expect(signals).toContain('settings:sources-saved'));
    expect(changed).toHaveBeenCalled();
  });

  it('an invalid link is caught before any request, with focus on it', async () => {
    await mountSources();
    await type('src-x', 'https://example.com/demo_jsample');
    q('sources-save')!.click();
    await settle();
    expect(api().filter((c) => c.method === 'PUT')).toEqual([]);
    expect(input('src-x').getAttribute('aria-invalid')).toBe('true');
    // The stored http:// link is not valid either: it is listed first in the other links, after x.
    expect(document.activeElement).toBe(input('src-x'));
  });

  it('a server error shows a banner with Retry and keeps the typed links; Retry saves', async () => {
    await mountSources({ 'PUT /api/profile/sources': () => ({ status: 500, body: { error: 'Disk full' } }) });
    await type('src-other-url-0', 'https://blog.example.com');
    await type('src-github', 'https://github.com/demo-jordan-sample');
    q('sources-save')!.click();
    await until(() => expect(q('sources-error')).toBeTruthy());
    expect(q('sources-error')!.getAttribute('heading')).toContain('Links not saved');
    expect(input('src-github').value).toBe('https://github.com/demo-jordan-sample');
    net.set('PUT /api/profile/sources', () => contract('sources-put-response.json'));
    q('sources-error')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(q('sources-error')).toBeNull());
    expect(toasts.list().some((t) => t.message === 'Links saved')).toBe(true);
  });

  it('the server field errors land on their fields', async () => {
    await mountSources({ 'PUT /api/profile/sources': () => ({ status: 400, body: contract('error-invalid-input.json') }) });
    await type('src-other-url-0', 'https://blog.example.com');
    q('sources-save')!.click();
    await until(() => expect(input('src-linkedin').getAttribute('aria-invalid')).toBe('true'));
  });
});

describe('Your links and resume: Import from resume', () => {
  async function openImport(): Promise<HTMLDialogElement> {
    q('sources-import')!.click();
    await settle();
    return q<HTMLDialogElement>('import-dialog')!;
  }

  it('opens the dialog; Esc cancels any upload and returns focus to Import from resume', async () => {
    await mountSources();
    const d = await openImport();
    expect(d.open).toBe(true);
    const fi = input('resume-file');
    Object.defineProperty(fi, 'files', { value: [new File(['x'], 'a.txt')], configurable: true });
    fi.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    const xhr = FakeXhr.last!;
    const ev = new Event('cancel', { cancelable: true });
    d.dispatchEvent(ev);
    await settle();
    expect(xhr.aborted).toBe(true);
    expect(q('import-dialog')).toBeNull();
    expect(document.activeElement).toBe(q('sources-import'));
  });

  it('upload → review → Add to profile with one skills group: ids only, toast with Undo, focus back, reload', async () => {
    let body: unknown;
    const res: ApplyResponse = { ...contract<ApplyResponse>('apply-response.json'), applied: { basics: 0, links: 0, roles: 0, bullets: 0, education: 0, skills: 1, headlines: 0 } };
    await mountSources({ [`POST /api/profile/imports/${IMP}/apply`]: (b) => ((body = b), res) });
    const signals: string[] = [];
    window.addEventListener(HUD_EVENTS.tutorialSignal, (e) => signals.push((e as CustomEvent<{ name: string }>).detail.name));
    const changed = vi.fn();
    el.addEventListener('hud-profile-changed', changed);
    await openImport();
    const fi = input('resume-file');
    Object.defineProperty(fi, 'files', { value: [new File(['%PDF'], 'demo-resume.pdf')], configurable: true });
    fi.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    FakeXhr.last!.respond(201, contract<ImportDoc>('import-doc.json'));
    await until(() => expect(q('import-check-p16')).toBeTruthy());
    expect(signals).toContain('sources:import-ready');
    // Untick all but one skills group (unticking a role unticks its bullets too).
    for (const id of ['p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p12', 'p15', 'p17', 'p18']) input(`import-check-${id}`).click();
    await settle();
    q('import-apply')!.click();
    await until(() => expect(q('import-dialog')).toBeNull());
    expect(body).toEqual({ accepted: ['p16'], profile_rev: '3f9a1c0d5e7b2a64' });
    const t = toasts.list().find((x) => x.message.startsWith('Added'));
    expect(t?.message).toBe('Added 1 entry to your profile');
    expect(t?.action?.label).toBe('Undo');
    expect(document.activeElement).toBe(q('sources-import'));
    expect(changed).toHaveBeenCalled();
    await until(() => expect(signals).toContain('sources:import-applied'));
  });

  it('Add to profile with nothing ticked sends nothing and says why', async () => {
    await mountSources();
    q('sources-review-' + IMP)!.click();
    await until(() => expect(q('import-check-p16')).toBeTruthy());
    for (const id of ['p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p12', 'p15', 'p16', 'p17', 'p18']) input(`import-check-${id}`).click();
    await settle();
    q('import-apply')!.click();
    await settle();
    expect(api().filter((c) => c.method === 'POST')).toEqual([]);
    expect(q('import-apply-note')?.textContent).toContain('Tick at least one entry');
  });

  it('Review again opens the dialog at the review, from the stored import', async () => {
    await mountSources();
    q('sources-review-' + IMP)!.click();
    await until(() => expect(q('import-check-p9')).toBeTruthy());
    expect(api().some((c) => c.method === 'GET' && c.path === `/api/profile/imports/${IMP}`)).toBe(true);
  });

  it('Remove (two steps) deletes the stored file and lists the rest', async () => {
    await mountSources();
    let second = false;
    net.set('GET /api/profile/sources', () => (second ? { ...doc(), imports: [] } : doc()));
    second = true;
    q('sources-remove-' + IMP)!.dispatchEvent(new CustomEvent('hud-confirm', { bubbles: true, composed: true }));
    await until(() => expect(q('sources-files')?.textContent).toContain('No resume stored.'));
    expect(api().some((c) => c.method === 'DELETE' && c.path === `/api/profile/imports/${IMP}`)).toBe(true);
  });
});

describe('Your links and resume: the tutorial sandbox (D28)', () => {
  it('keeps a typed draft aside while the sandbox is on, and puts it back after', async () => {
    await mountSources();
    await type('src-github', 'https://github.com/demo-jordan-sample');
    sandbox.start();
    await settle();
    await until(() => expect(q('src-github') ? input('src-github').value : '').toBe(''));
    sandbox.stop();
    await until(() => expect(q('src-github') && input('src-github').value).toBe('https://github.com/demo-jordan-sample'));
  });
});

describe('review round 1 (code and UX review findings)', () => {
  it('MEDIUM: a late Review again answer for another file is ignored', async () => {
    let release: (v: unknown) => void = () => undefined;
    await mountSources({ [`GET /api/profile/imports/${IMP}`]: () => new Promise((r) => (release = r)) });
    q('sources-review-' + IMP)!.click();
    await settle();
    q('import-close')!.click();
    await settle();
    release(contract('import-doc.json'));
    await settle();
    expect(q('import-dialog')).toBeNull();
    expect(q('import-check-p9')).toBeNull();
  });

  it('HIGH: Use another file puts focus in the drop zone', async () => {
    await mountSources();
    q('sources-review-' + IMP)!.click();
    await until(() => expect(q('import-another')).toBeTruthy());
    q('import-another')!.click();
    await until(() => expect(document.activeElement).toBe(q('resume-choose')));
  });

  it('MEDIUM: a failed Remove offers Retry', async () => {
    await mountSources({ [`DELETE /api/profile/imports/${IMP}`]: () => ({ status: 500, body: { error: 'Disk busy' } }) });
    q('sources-remove-' + IMP)!.dispatchEvent(new CustomEvent('hud-confirm', { bubbles: true, composed: true }));
    await until(() => expect(q('sources-remove-error')).toBeTruthy());
    expect(q('sources-remove-error')!.hasAttribute('no-retry')).toBe(false);
  });
});
