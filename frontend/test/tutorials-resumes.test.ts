import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/api';
import { classify, sandbox } from '../src/tutorials/sandbox';
import { PLANNED, TODO_AREAS, TUTORIALS, primaryFor, tutorialsFor } from '../src/tutorials/catalogue';
import { interactiveCount } from '../src/tutorials/engine';
import { BUILD_MS, DEMO_BRIEF, DEMO_JD, DEMO_LINK, GEN_MS, REBUILD_MS, REGEN_MS, resumesDemoClock } from '../src/tutorials/demo-data/resumes';
import '../src/stages/resumes/hud-stage-resumes';
import { settle } from './helpers';
import { HUD_EVENTS } from '../src/lib/events';
import { runs as runStore } from '../src/lib/runs';

/**
 * T2b: the Resumes & documents tutorials (add-feature-tutorials). The catalogue entries, the
 * sandbox answers for builds, missions, edits, the chat and the generators (design D7, D10, D37),
 * and the Resumes stage around the sandbox (demo missions only while it is on, real ones after).
 */

const RESUMES_IDS = ['first-resume', 'resumes-link', 'resumes-brief', 'resumes-result', 'resumes-ats', 'resumes-edit', 'resumes-pdf', 'resumes-assistant', 'resumes-generators'];

let clock = 1_000_000;
/** The real server, when the sandbox is off: no missions, no builds, empty stats. */
const REAL: Record<string, unknown> = { '/api/stats': { total: 0, by_status: {}, avg_match: 0, downloads: 0, top_gaps: [] }, '/api/account': { account: null, suggested: null }, '/api/chat/threads': {}, '/api/library': { items: [], total: 0, limit: 50, offset: 0, next_offset: null } };
const fetchSpy = vi.fn(async (url: string | URL | Request) => {
  const path = new URL(String(url), 'http://hud.test').pathname;
  return new Response(JSON.stringify(REAL[path] ?? []), { status: 200, headers: { 'Content-Type': 'application/json' } });
});

beforeEach(() => {
  sandbox.delayMs = 0;
  clock = 1_000_000;
  resumesDemoClock.now = () => clock;
  fetchSpy.mockClear();
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  sandbox.stop();
  resumesDemoClock.now = () => Date.now();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('the Resumes & documents tutorials in the catalogue', () => {
  it('registers the nine tutorials, none of them still planned', () => {
    for (const id of RESUMES_IDS) {
      const t = TUTORIALS.find((x) => x.id === id);
      expect(t, id).toBeTruthy();
      expect(t?.area, id).toBe('resumes');
      expect(PLANNED.some((p) => p.id === id), `${id} left PLANNED`).toBe(false);
    }
  });

  it('Tailor your first resume is the Resumes primary, so Learn this and the nudge switch on', () => {
    expect(primaryFor('resumes')?.id).toBe('first-resume');
    expect(tutorialsFor('resumes')[0]?.id).toBe('first-resume');
    expect(TODO_AREAS).not.toContain('resumes');
  });

  it('each is a hands-on sandboxed flow of 3 to 8 steps with Show me on every hands-on step', () => {
    for (const id of RESUMES_IDS) {
      const t = TUTORIALS.find((x) => x.id === id)!;
      expect(t.sandbox, id).toBe(true);
      expect(t.steps[0]).toMatchObject({ kind: 'sandbox', on: true });
      const n = interactiveCount(t);
      expect(n, id).toBeGreaterThanOrEqual(3);
      expect(n, id).toBeLessThanOrEqual(8);
      const shown = t.steps.filter((s) => s.kind === 'do' || s.kind === 'point' || s.kind === 'show-me');
      expect(shown.filter((s) => s.kind === 'do').length, `${id} is hands-on`).toBeGreaterThanOrEqual(shown.length - 1);
      for (const s of t.steps) if (s.kind === 'do') expect(typeof s.showMe, `${id}/${s.id}`).toBe('function');
    }
  });

  it('the build tutorials say plainly that a build cannot be stopped, and the generator teaches Cancel', () => {
    const text = (id: string) => JSON.stringify(TUTORIALS.find((x) => x.id === id)!.steps.map((s) => ('detail' in s ? s.detail : '')));
    expect(text('resumes-result')).toMatch(/cannot be stopped/i);
    expect(TUTORIALS.find((x) => x.id === 'resumes-generators')!.steps.some((s) => 'target' in s && s.target === 'gen-cancel')).toBe(true);
  });

  it('the ATS tutorial teaches the honesty rule: gaps are never added', () => {
    const t = TUTORIALS.find((x) => x.id === 'resumes-ats')!;
    expect(JSON.stringify(t.steps.map((s) => ('detail' in s ? s.detail : '')))).toMatch(/never added/i);
  });
});

describe('the Resumes sandbox answers (nothing reaches the server)', () => {
  it('every build, batch, mission, edit, chat and generator route is a mock; the document PDF stays blocked', () => {
    const mocks: Array<[Parameters<typeof classify>[0], string]> = [
      ['POST', '/api/analyze'],
      ['POST', '/api/runs'],
      ['GET', '/api/runs'],
      ['GET', '/api/runs/run-1'],
      ['GET', '/api/applications'],
      ['GET', '/api/applications/a1'],
      ['PATCH', '/api/applications/a1'],
      ['DELETE', '/api/applications/a1'],
      ['POST', '/api/applications/a1/rebuild'],
      ['POST', '/api/edits'],
      ['GET', '/api/chat/status'],
      ['GET', '/api/chat/threads'],
      ['GET', '/api/chat/thread/a1'],
      ['PUT', '/api/chat/thread/a1'],
      ['DELETE', '/api/chat/thread/a1'],
      ['POST', '/api/chat'],
      ['POST', '/api/generate/cover-letter'],
      ['GET', '/api/generate/jobs/j1'],
      ['DELETE', '/api/generate/jobs/j1'],
      ['GET', '/api/documents'],
      ['GET', '/api/documents/d1'],
      ['PUT', '/api/documents/d1'],
      ['POST', '/api/documents/d1/approve'],
      ['POST', '/api/documents/d1/regenerate'],
    ];
    for (const [m, p] of mocks) expect(classify(m, p)?.mode, `${m} ${p}`).toBe('mock');
    // T3: the batch is mocked too ("Batch builds from a file"); the document PDF and connecting Claude stay blocked.
    for (const [m, p] of [['POST', '/api/batch'], ['POST', '/api/batch/parse']] as const) expect(classify(m, p)?.mode, `${m} ${p}`).toBe('mock');
    for (const [m, p] of [['GET', '/pdf/doc/d1'], ['POST', '/api/chat/connect']] as const) expect(classify(m, p)?.mode, `${m} ${p}`).toBe('block');
  });

  it('starts with two fictional demo missions, each marked as tutorial data', async () => {
    sandbox.start();
    const apps = await api.applications.list();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(apps.map((a) => a.id)).toEqual(['tutorial-app-1', 'tutorial-app-2']);
    for (const a of apps) {
      expect((a as unknown as { tutorial: boolean }).tutorial).toBe(true);
      expect(a.job).toMatch(/Demo/);
      const src = a.report.source?.url;
      if (src) expect(new URL(src).hostname).toMatch(/example\.(com|test)$/);
      expect(a.report.gaps.every((k) => k.surface.startsWith('Demo skill'))).toBe(true);
    }
  });

  it('a demo build goes queued, running, done and adds its mission; the log grows on the way', async () => {
    sandbox.start();
    const { run_id } = await api.runs.start({ url: DEMO_LINK, job: '' });
    expect((await api.runs.get(run_id)).status).toBe('queued');
    clock += BUILD_MS / 2;
    const mid = (await api.runs.list()).find((r) => r.id === run_id)!;
    expect(mid.status).toBe('running');
    expect(mid.log.join('\n')).toContain(`Fetching job link: ${DEMO_LINK}`);
    clock += BUILD_MS;
    const done = await api.runs.get(run_id);
    expect(done.status).toBe('done');
    expect(done.log.at(-1)).toBe('Mission complete.');
    const apps = await api.applications.list();
    expect(apps[0]?.id).toBe(done.app_id);
    expect(apps[0]?.report.source?.url).toBe(DEMO_LINK);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a brief build is tagged "from brief"; the demo scan finds the demo skills of a pasted text', async () => {
    sandbox.start();
    const scan = (await api.analyze({ jd: DEMO_JD })) as unknown as { matched: unknown[]; gaps: Array<{ surface: string }>; total_terms: number };
    expect(scan.total_terms).toBe(5);
    expect(scan.gaps.map((g) => g.surface)).toEqual(['Demo skill D']);
    const { run_id } = await api.runs.start({ brief: DEMO_BRIEF, job: 'Demo brief resume' });
    clock += BUILD_MS + 1;
    const done = await api.runs.get(run_id);
    const app = await api.applications.get(done.app_id!);
    expect(app.job).toBe('Demo brief resume');
    expect((app.report as unknown as { from_brief: boolean }).from_brief).toBe(true);
  });

  it('an edit for this resume rebuilds the demo mission, and Reset puts the profile text back (undo)', async () => {
    sandbox.start();
    const r = await api.edits.save({ app_id: 'tutorial-app-1', id: 'exp/0/0', text: 'A changed demo bullet.', scope: 'resume' });
    expect(r.run_id).toMatch(/^tutorial-run-/);
    let line = (await api.applications.get('tutorial-app-1')).report.document.find((l) => l.id === 'exp/0/0')!;
    expect(line).toMatchObject({ text: 'A changed demo bullet.', overridden: true });
    clock += REBUILD_MS + 1;
    expect((await api.runs.get(r.run_id!)).status).toBe('done');
    await api.edits.save({ app_id: 'tutorial-app-1', id: 'exp/0/0', reset: true, scope: 'resume' });
    line = (await api.applications.get('tutorial-app-1')).report.document.find((l) => l.id === 'exp/0/0')!;
    expect(line).toMatchObject({ text: 'Led the redesign of a demo checkout using Demo skill A.', overridden: false });
  });

  it('the demo chat is available without Claude, answers with one proposal to apply and one the fact guard refuses', async () => {
    sandbox.start();
    expect(await api.chat.status()).toMatchObject({ available: true });
    const r = await api.chat.send({ app_id: 'tutorial-app-1', messages: [{ role: 'user', content: 'Make my top bullet punchier.' }] as never });
    expect(r.reply).toMatch(/^Demo reply/);
    const [ok, refused] = r.proposals as Array<{ allowed: boolean; problem?: string; new_text: string }>;
    expect(ok?.allowed).toBe(true);
    expect(refused?.allowed).toBe(false);
    expect(refused?.problem).toMatch(/not in your profile/);
    await api.chat.saveThread('tutorial-app-1', { messages: [{ role: 'user', content: 'x' }] as never });
    expect(await api.chat.threads()).toEqual({ 'tutorial-app-1': 1 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a demo generator job runs, can be cancelled, and its draft can be edited, approved and regenerated', async () => {
    sandbox.start();
    const cancelled = await api.generate.start('cover_letter', { app_id: 'tutorial-app-1' });
    expect((await api.generate.job(cancelled.job_id)).state).toBe('running');
    expect((await api.generate.cancel(cancelled.job_id)).state).toBe('cancelled');
    clock += GEN_MS + 1;
    expect((await api.generate.job(cancelled.job_id)).state).toBe('cancelled');
    expect((await api.documents.list({ kind: 'cover_letter', app_id: 'tutorial-app-1' })).documents).toEqual([]);

    const { job_id } = await api.generate.start('cover_letter', { app_id: 'tutorial-app-1' });
    clock += GEN_MS + 1;
    const job = await api.generate.job(job_id);
    expect(job.state).toBe('done');
    const doc = job.document!;
    expect(doc).toMatchObject({ status: 'draft', watermarked: true, kind: 'cover_letter' });
    expect(doc.body).toMatch(/Demo cover letter/);
    const edited = await api.documents.edit(doc.id, { body: 'Edited demo text.', version: doc.version });
    expect(edited).toMatchObject({ edited: true, body: 'Edited demo text.', version: doc.version + 1, status: 'draft' });
    const approved = await api.documents.approve(doc.id, edited.version);
    expect(approved.status).toBe('approved');
    const again = await api.documents.regenerate(doc.id, { version: approved.version, confirm: true, polish: false });
    clock += GEN_MS + 1;
    expect((await api.generate.job(again.job_id)).state, 'a regenerate leaves time to Cancel').toBe('running');
    clock += REGEN_MS;
    const redone = (await api.generate.job(again.job_id)).document!;
    expect(redone.id).toBe(doc.id);
    expect(redone.status).toBe('draft');
    expect((await api.documents.list({ kind: 'cover_letter', app_id: 'tutorial-app-1' })).documents).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('turning the sandbox off drops every demo change: the next tutorial starts from the two demo missions', async () => {
    sandbox.start();
    await api.runs.start({ jd: DEMO_JD, job: 'Extra demo' });
    clock += BUILD_MS + 1;
    await api.runs.list();
    expect((await api.applications.list()).length).toBe(3);
    sandbox.stop();
    sandbox.start();
    expect((await api.applications.list()).map((a) => a.id)).toEqual(['tutorial-app-1', 'tutorial-app-2']);
    expect(await api.runs.list()).toEqual([]);
  });
});

type Stage = HTMLElement & { updateComplete: Promise<boolean> };

const missionIds = (el: HTMLElement) => [...(el.shadowRoot?.querySelectorAll<HTMLElement>('.mcard') ?? [])].map((m) => m.dataset.appId);

describe('the Resumes stage around a tutorial sandbox', () => {
  it('shows the demo missions with a Tutorial chip while the sandbox is on, and the real ones after; the typed link is kept aside', async () => {
    const el = document.createElement('hud-stage-resumes') as Stage;
    document.body.append(el);
    await settle(el as never);
    const url = el.shadowRoot!.querySelector<HTMLInputElement>('[data-testid="url-input"]')!;
    url.value = 'https://real.example.com/job';
    url.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    await settle(el as never);

    sandbox.start();
    for (let i = 0; i < 10 && !missionIds(el).length; i++) await settle(el as never);
    expect(missionIds(el)).toEqual(['tutorial-app-1', 'tutorial-app-2']);
    expect(el.shadowRoot!.querySelector('[data-testid="mission-tutorial-chip"]')?.textContent).toBe('Tutorial');
    expect(el.shadowRoot!.querySelector<HTMLInputElement>('[data-testid="url-input"]')!.value).toBe('');

    sandbox.stop();
    for (let i = 0; i < 10 && missionIds(el).length; i++) await settle(el as never);
    expect(missionIds(el)).toEqual([]);
    expect(el.shadowRoot!.querySelector('[data-testid="mission-tutorial-chip"]')).toBeNull();
    expect(el.shadowRoot!.querySelector<HTMLInputElement>('[data-testid="url-input"]')!.value).toBe('https://real.example.com/job');
  });

  it('a demo mission previews and downloads the served demo PDF, never a /pdf or /download route', async () => {
    sandbox.start();
    const el = document.createElement('hud-stage-resumes') as Stage;
    document.body.append(el);
    for (let i = 0; i < 10 && !missionIds(el).length; i++) await settle(el as never);
    el.shadowRoot!.querySelector<HTMLButtonElement>('[data-testid="open-btn"]')!.click();
    await settle(el as never);
    const frame = el.shadowRoot!.querySelector<HTMLIFrameElement>('[data-testid="pdf-preview"]')!;
    expect(frame.getAttribute('src')).toMatch(/^\/tutorial\/demo-resume\.pdf/);
    expect(el.shadowRoot!.querySelector('[data-testid="preview-download"]')?.getAttribute('href')).toBe('/tutorial/demo-resume.pdf');
    expect(el.shadowRoot!.querySelector('[data-testid="download-btn"]')?.getAttribute('href')).toBe('/tutorial/demo-resume.pdf');
  });
});

/** Wait (in macrotasks: the runs store polls through timers) until `done`, at most about a second. */
async function until(done: () => boolean, el: Stage): Promise<void> {
  for (let i = 0; i < 100 && !done(); i++) {
    await new Promise((r) => setTimeout(r, 10));
    await settle(el as never);
  }
}

describe('the build-started signal across tutorials (review T2b, finding 1)', () => {
  it('fires for the first demo build of every sandbox session, though demo run ids start over', async () => {
    const heard: string[] = [];
    const onSignal = (e: Event) => heard.push((e as CustomEvent<{ name: string }>).detail.name);
    window.addEventListener(HUD_EVENTS.tutorialSignal, onSignal);
    try {
      const el = document.createElement('hud-stage-resumes') as Stage;
      document.body.append(el);
      await settle(el as never);
      const builds = () => heard.filter((n) => n === 'resumes:build-started').length;

      for (const session of [1, 2]) {
        clock += 60_000; // a minute between the two tutorials
        sandbox.start();
        for (let i = 0; i < 10 && !missionIds(el).length; i++) await settle(el as never);
        // Let the store's poll from the sandbox switch end first (the store is shared by every test).
        await runStore.poll();
        await runStore.poll();
        const id = await runStore.enqueue({ url: DEMO_LINK, job: '' });
        expect(id).toBe('tutorial-run-1'); // the demo starts over in every session
        await until(() => builds() >= session, el);
        expect(builds()).toBe(session);
        sandbox.stop();
        for (let i = 0; i < 10 && missionIds(el).length; i++) await settle(el as never);
      }
    } finally {
      window.removeEventListener(HUD_EVENTS.tutorialSignal, onSignal);
    }
  });
});

describe('the generator panel during a tutorial (design D39)', () => {
  it('a modeless drawer never makes the page inert, so the coach card beside it stays usable', async () => {
    await import('../src/components/hud-drawer');
    const el = document.createElement('hud-drawer') as HTMLElement & { open: boolean; modeless: boolean; anchor: string; updateComplete: Promise<boolean> };
    el.modeless = true;
    el.anchor = 'gen';
    document.body.append(el);
    await el.updateComplete;
    const dialog = el.shadowRoot!.querySelector('dialog')!;
    const modal = vi.fn();
    dialog.showModal = modal;
    el.open = true;
    await el.updateComplete;
    expect(modal).not.toHaveBeenCalled();
    expect(el.shadowRoot!.querySelector('[data-tutorial="gen-close"]')).toBeTruthy();
    expect(el.shadowRoot!.querySelector('dialog[data-tutorial="gen-panel"]')).toBeTruthy();
    const closed = vi.fn();
    el.addEventListener('hud-drawer-close', closed);
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(closed).toHaveBeenCalledOnce();
  });
});
