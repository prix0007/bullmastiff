import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, TUTORIAL_HEADER } from '../src/api';
import { sandbox, classify } from '../src/tutorials/sandbox';
import { HUD_EVENTS } from '../src/lib/events';
import * as demo from '../src/tutorials/demo-data';

type Fn = (...args: unknown[]) => Promise<unknown>;

/** Every function of the API client, with its dotted name. */
function apiFunctions(obj: Record<string, unknown> = api as unknown as Record<string, unknown>, prefix = ''): Array<[string, Fn]> {
  return Object.entries(obj).flatMap(([k, v]) => {
    const name = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'function') return [[name, v as Fn]];
    if (v && typeof v === 'object') return apiFunctions(v as Record<string, unknown>, name);
    return [];
  });
}

const jsonOk = () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchSpy = vi.fn(async () => jsonOk());
  vi.stubGlobal('fetch', fetchSpy);
  sandbox.delayMs = 0;
});

afterEach(() => {
  sandbox.stop();
  vi.unstubAllGlobals();
});

describe('tutorial sandbox: the API interceptor', () => {
  it('is off by default: requests go out unmarked', async () => {
    await api.health();
    expect(fetchSpy).toHaveBeenCalledOnce();
    const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).has(TUTORIAL_HEADER)).toBe(false);
  });

  it('every API client function is classified as mock, server or block, and none is unclassified', async () => {
    sandbox.start();
    const fns = apiFunctions();
    expect(fns.length).toBeGreaterThan(80);
    const outcomes: Record<string, string> = {};
    for (const [name, fn] of fns) {
      // URL builders (api.apply.eventsUrl, screenshotUrl) send nothing: not a call to classify.
      if (/Url$/.test(name)) continue;
      fetchSpy.mockClear();
      const args = Array.from({ length: Math.max(fn.length, 1) }, (_, i) => (i === 0 ? 'demo-id' : {}));
      if (name === 'generate.start') args[0] = 'cover_letter';
      const r = await fn(...args).then(
        (v) => ({ ok: true as const, v }),
        (e: unknown) => ({ ok: false as const, e }),
      );
      const sent = fetchSpy.mock.calls.length;
      if (sent) {
        expect(sent, name).toBe(1);
        const init = fetchSpy.mock.calls[0]?.[1] as RequestInit;
        expect(new Headers(init.headers).get(TUTORIAL_HEADER), `${name} carries the tutorial marker`).toBe('1');
        outcomes[name] = 'server';
      } else if (r.ok || (r.e instanceof ApiError && r.e.kind === 'http' && (r.e.status === 400 || r.e.status === 404))) outcomes[name] = 'mock'; // a mock may refuse bad input (round 12, a5-2) or a missing item (library.get) as the server does
      else {
        expect(r.e instanceof ApiError && r.e.kind, name).toBe('tutorial');
        expect((r.e as Error).message).toBe('Not available in a tutorial');
        outcomes[name] = 'block';
      }
    }
    expect(sandbox.unclassified()).toEqual([]);
    // The risky ones never reach the server in a tutorial.
    for (const name of ['outreach.send', 'letters.approve', 'letters.send', 'documents.approve', 'privacy.deleteAll', 'privacy.exportAll', 'chat.send', 'chat.connect', 'runs.start', 'batch.start', 'jobs.rerank', 'learning.retrain', 'profile.op', 'edits.save', 'outreach.connectMail', 'outreach.polish', 'generate.start', 'feedback.record', 'jobs.search']) {
      expect(outcomes[name], name).not.toBe('server');
    }
    // Jobs search, feedback and the shortlist are mocked with demo data (the jobs-search tutorial).
    for (const name of ['jobs.search', 'jobs.rerank', 'feedback.record', 'feedback.undo', 'jobs.shortlist', 'jobs.shortlistAdd', 'jobs.shortlistRemove']) {
      expect(outcomes[name], name).toBe('mock');
    }
    // The Documents library (add-documents-library D15) is demo data: the real list never shows.
    for (const name of ['library.list', 'library.get']) expect(outcomes[name], name).toBe('mock');
    // Tutorial progress is saved for real (the one reviewed write) and reads of harmless state pass.
    for (const name of ['tutorials.progress', 'tutorials.saveProgress', 'health', 'account.get', 'portals.list']) {
      expect(outcomes[name], name).toBe('server');
    }
  });

  it('classify names a rule for a route, and nothing for an unknown one (blocked: fail closed)', () => {
    // T2c turned the Outreach send into a demo mock; Delete everything stays blocked.
    expect(classify('POST', '/api/emails/abc/send')?.mode).toBe('mock');
    expect(classify('POST', '/api/delete-all')?.mode).toBe('block');
    expect(classify('GET', '/api/health')?.mode).toBe('server');
    expect(classify('POST', '/api/jobs/search')?.mode).toBe('mock');
    expect(classify('POST', '/api/something-new')).toBeNull();
  });

  it('an unknown route is blocked on the client and recorded', async () => {
    sandbox.start();
    const { request } = await import('../src/api');
    await expect(request('POST', '/api/something-new', {})).rejects.toMatchObject({ kind: 'tutorial' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(sandbox.unclassified()).toEqual(['POST /api/something-new']);
  });

  it('the demo search returns only fictional demo listings, each marked as tutorial data', async () => {
    sandbox.start();
    const r = await api.jobs.search({ q: 'frontend engineer' });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(r.results.length).toBeGreaterThanOrEqual(3);
    for (const l of r.results) {
      expect(l.tutorial, l.id).toBe(true);
      expect(String(l.url)).toMatch(/^https:\/\/[a-z0-9.-]*example\.(com|test)\//);
    }
    expect(r.search_id).toMatch(/^tutorial-/);
  });

  it('a demo save shows on the demo shortlist and is gone after the sandbox stops', async () => {
    sandbox.start();
    const [first] = (await api.jobs.search({ q: 'x' })).results;
    expect(first).toBeTruthy();
    await api.jobs.shortlistAdd({ listing: first! });
    const fb = await api.feedback.record({ job_id: first!.id, kind: 'save' });
    expect(fb.id).toMatch(/^tutorial-/);
    expect((await api.jobs.shortlist()).items.map((l) => l.id)).toEqual([first!.id]);
    const events: boolean[] = [];
    const on = (e: Event) => events.push((e as CustomEvent<{ on: boolean }>).detail.on);
    window.addEventListener(HUD_EVENTS.sandbox, on);
    sandbox.stop();
    window.removeEventListener(HUD_EVENTS.sandbox, on);
    expect(events).toEqual([false]);
    expect(sandbox.active.get()).toBe(false);
    sandbox.start();
    expect((await api.jobs.shortlist()).items).toEqual([]);
  });

  it('a mocked call honours its abort signal', async () => {
    sandbox.start();
    sandbox.delayMs = 50;
    const c = new AbortController();
    const p = api.jobs.search({ q: 'x' }, { signal: c.signal });
    c.abort();
    await expect(p).rejects.toMatchObject({ kind: 'aborted' });
  });

  it("the server's 409 tutorial_sandbox reads as a tutorial error", async () => {
    sandbox.start();
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'tutorial_sandbox' }), { status: 409 }));
    await expect(api.health()).rejects.toMatchObject({ kind: 'tutorial', message: 'Not available in a tutorial' });
  });
});

describe('demo data is fictional', () => {
  const strings: string[] = [];
  const collect = (v: unknown): void => {
    if (typeof v === 'string') strings.push(v);
    else if (Array.isArray(v)) v.forEach(collect);
    else if (v && typeof v === 'object') Object.values(v).forEach(collect);
  };
  collect(demo);

  it('has content to check', () => {
    expect(strings.length).toBeGreaterThan(20);
  });

  it('every address and link uses a reserved example domain', () => {
    const urls = strings.flatMap((s) => s.match(/https?:\/\/[^\s"')]+/g) ?? []);
    const mails = strings.flatMap((s) => s.match(/[\w.+-]+@[\w.-]+/g) ?? []);
    expect(urls.length + mails.length).toBeGreaterThan(0);
    // add-onboarding-sources D19: the demo resume's LinkedIn, GitHub and X links use the real hosts,
    // but only with the fictional handles below. They are never fetched (D17). Nothing else changes.
    const D19 = (u: URL) => ['linkedin.com', 'www.linkedin.com', 'github.com', 'x.com'].includes(u.hostname) && ['/in/demo-jordan-sample', '/demo-jordan-sample', '/demo_jsample'].includes(u.pathname);
    for (const u of urls) if (!D19(new URL(u))) expect(new URL(u).hostname, u).toMatch(/(^|\.)example\.(com|test)$|\.example$/);
    for (const m of mails) expect(m.split('@')[1], m).toMatch(/(^|\.)example\.(com|test)$|\.example$/);
  });

  it('no demo string uses an employer or phone from the fixture profile', () => {
    const profile = readFileSync(join(process.cwd(), '..', 'tests/fixtures/profile.toml'), 'utf8');
    // The fixture and the demo share one FICTIONAL persona (Jordan Sample, jordan.sample@example.com),
    // so only the fixture's own employers and phone must stay out of the demo. Real personal data
    // is kept out of every tracked file by scripts/check-personal-data.py.
    const facts = [...profile.matchAll(/^(company|phone)\s*=\s*"([^"]+)"/gm)].map((m) => m[2]!.toLowerCase());
    expect(facts.length).toBeGreaterThan(4);
    const words = facts.flatMap((f) => [f, ...f.split(/[\s,]+/)]).filter((w) => w.length >= 4);
    const GENERIC = new Set(['labs', 'studio']);
    for (const s of strings) {
      const low = s.toLowerCase();
      for (const w of words) if (!GENERIC.has(w)) expect(low.includes(w), `"${s}" contains "${w}"`).toBe(false);
    }
  });

  it('only demo-data modules hold demo content (tutorials never read data/)', () => {
    const dir = join(process.cwd(), 'src/tutorials');
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
    for (const f of walk(dir).filter((p) => p.endsWith('.ts'))) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/['"`]\/?data\//);
    }
  });
});
