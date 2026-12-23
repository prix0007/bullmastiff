import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listenToDesktop } from '../src/lib/desktop-events';
import { toasts } from '../src/lib/toast';
import { updateLine, type UpdateStatus } from '../src/stages/settings/desktop-model';

const status = (o: Partial<UpdateStatus> = {}): UpdateStatus => ({ state: 'ready', current: '0.1.0', version: '0.2.0', percent: null, auto: true, error: null, ...o });
const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json' } });
const send = (name: string, detail: unknown) => window.dispatchEvent(new CustomEvent(name, { detail }));
const messages = () => toasts.list().map((t) => t.message);

let calls: string[] = [];
let answer: (path: string) => Response = () => json({ error: 'only in the desktop app' }, 404);
let off: () => void = () => undefined;

beforeEach(() => {
  toasts.clear();
  calls = [];
  answer = () => json({ error: 'only in the desktop app' }, 404);
  vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url instanceof Request ? url.url : url);
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    return answer(path);
  });
});
afterEach(() => {
  off();
  toasts.clear();
  vi.unstubAllGlobals();
});

describe('downloads in the desktop app', () => {
  it('a finished download names the file and offers Show in Finder', async () => {
    off = listenToDesktop();
    answer = () => json({ ok: true });
    send('bullmastiff:download', { ok: true, file: 'Jordan-Demo-Resume.pdf' });
    expect(messages()).toEqual(['Saved Jordan-Demo-Resume.pdf to Downloads']);
    toasts.list()[0]!.action!.run();
    await vi.waitFor(() => expect(calls.some((c) => c.includes('POST') && c.includes('/api/desktop/reveal-download'))).toBe(true));
  });

  it('a failed download is an error, without the Finder action; each download has its own message', () => {
    off = listenToDesktop();
    send('bullmastiff:download', { ok: true, file: 'a.pdf' });
    send('bullmastiff:download', { ok: false, file: 'b.pdf' });
    expect(messages()).toEqual(['Saved a.pdf to Downloads', "Couldn't save b.pdf. Try again."]);
    expect(toasts.list()[1]).toMatchObject({ variant: 'error', action: null });
  });
});

describe('updates in the desktop app', () => {
  it('a ready update is offered once per version, also when it was ready before the page loaded', async () => {
    answer = () => json(status());
    off = listenToDesktop();
    await vi.waitFor(() => expect(messages()).toEqual(['Bullmastiff 0.2.0 is ready. Restart to update.']));
    toasts.clear();
    send('bullmastiff:update', status());
    expect(messages()).toEqual([]);
    send('bullmastiff:update', status({ version: '0.3.0' }));
    expect(messages()).toEqual(['Bullmastiff 0.3.0 is ready. Restart to update.']);
  });

  it('a refused restart says why', async () => {
    off = listenToDesktop();
    answer = (p) => (p.includes('install') ? json({ error: 'An application is being filled.' }, 409) : json(status()));
    send('bullmastiff:update', status());
    toasts.list()[0]!.action!.run();
    await vi.waitFor(() => expect(messages().join()).toContain('being filled'));
  });

  it('a browser build says nothing, and quiet states show no message', async () => {
    off = listenToDesktop();
    await Promise.resolve();
    for (const state of ['checking', 'downloading', 'up_to_date', 'failed'] as const) send('bullmastiff:update', status({ state }));
    expect(messages()).toEqual([]);
  });

  it('the Settings line covers every state', () => {
    expect(updateLine(status({ state: 'downloading', percent: 40 }))).toBe('Downloading Bullmastiff 0.2.0 (40%)…');
    expect(updateLine(status({ state: 'up_to_date' }))).toBe('Bullmastiff 0.1.0 is the newest version.');
    expect(updateLine(status({ state: 'failed', error: 'No network.' }))).toBe('No network.');
    expect(updateLine(status({ state: 'unavailable' }))).toContain("can't check for updates");
  });
});
