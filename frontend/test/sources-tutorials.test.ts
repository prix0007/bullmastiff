// add-onboarding-sources, task 2.5: the two sandboxed tutorials (D18), their demo data (D19) and the
// sandbox rows for the sources routes (D23).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, type ImportDoc, type SourcesDoc } from '../src/api';
import { HUD_EVENTS } from '../src/lib/events';
import { classify, sandbox } from '../src/tutorials/sandbox';
import { TUTORIALS, tutorialById, tutorialsFor } from '../src/tutorials/catalogue';
import * as demo from '../src/tutorials/demo-data';
import { contract } from './contract';

let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchSpy);
  vi.stubGlobal('XMLHttpRequest', vi.fn(() => {
    throw new Error('no XHR in a tutorial');
  }));
  sandbox.delayMs = 0;
});
afterEach(() => {
  sandbox.stop();
  vi.unstubAllGlobals();
});

describe('the catalogue (D18)', () => {
  it('has "Your links and resume" in Settings → Profile and "Replay first-run setup" in Getting started, both sandboxed', () => {
    const s = tutorialById('settings-profile-sources')!;
    expect(s).toMatchObject({ title: 'Your links and resume', area: 'settings-profile', sandbox: true, entry: { stage: 'settings', sub: 'profile' } });
    const f = tutorialById('first-run-setup')!;
    expect(f).toMatchObject({ title: 'Replay first-run setup', area: 'getting-started', sandbox: true });
    expect(TUTORIALS).toHaveLength(43); // add-resume-build-options: Settings → Resume defaults; assistant-full-coverage: Let the assistant act for you; missions-filter: Filter your missions // add-documents-library D15, improve-job-search D22, ask-claude-improve D17 (2), add-auto-apply D28
  });

  it('Learn this on Settings → Profile offers both Profile tutorials, the existing one first', () => {
    // remove-ask-claude-entry-points adds "Improve your profile with the assistant" after them (it
    // replaces ask-claude-improve D17's and add-assistant D15's Profile tutorials).
    expect(tutorialsFor('settings-profile').map((t) => t.title)).toEqual(['Settings → Profile', 'Your links and resume', 'Improve your profile with the assistant']);
  });

  it('the links tutorial walks: portfolio, Save links, Import, demo resume, excerpt, untick a role, Add to profile', () => {
    const steps = tutorialById('settings-profile-sources')!.steps.filter((s) => s.kind !== 'sandbox');
    expect(steps.map((s) => ('target' in s ? s.target : s.id))).toEqual(['sources-portfolio', 'sources-save', 'sources-import', 'resume-demo', 'import-excerpt', 'import-check-role', 'import-apply']);
    expect(tutorialById('settings-profile-sources')!.finish?.message).toBe('You added links and imported entries from a demo resume. Your own profile and files were not touched.');
  });

  it('the portfolio step waits for a valid link, not just any text', () => {
    const step = tutorialById('settings-profile-sources')!.steps.find((s) => s.kind === 'do' && s.target === 'sources-portfolio');
    const until = step && step.kind === 'do' ? step.until : null;
    expect(until?.kind).toBe('input');
    const test = until && until.kind === 'input' ? until.test! : () => true;
    expect(test('https://jordan')).toBe(false);
    expect(test('https://jordan.example.com')).toBe(true);
  });

  it('the replay opens the wizard through HUD_EVENTS.onboardingReplay, then waits for each step and the close', async () => {
    const t = tutorialById('first-run-setup')!;
    const open = t.steps.find((s) => s.kind === 'show-me')!;
    const seen = vi.fn();
    window.addEventListener(HUD_EVENTS.onboardingReplay, seen);
    // No HUD here, so the wizard never shows: Show me fails loudly (round 13 merge rule) after the
    // replay event went out.
    if (open.kind === 'show-me') await expect(open.run()).rejects.toThrow(/wizard-step-1/);
    window.removeEventListener(HUD_EVENTS.onboardingReplay, seen);
    expect(seen).toHaveBeenCalledOnce();
    const last = t.steps.at(-1)!;
    expect(last.kind === 'do' && last.until).toEqual({ kind: 'signal', name: 'onboarding:replay-closed' });
  }, 10_000);
});

describe('the sandbox rows (D23): every sources route is a mock', () => {
  it.each([
    ['GET', '/api/profile/sources'],
    ['PUT', '/api/profile/sources'],
    ['POST', '/api/profile/imports'],
    ['GET', '/api/profile/imports/imp-1765065600000-a1b2c3'],
    ['DELETE', '/api/profile/imports/imp-1765065600000-a1b2c3'],
    ['POST', '/api/profile/imports/imp-1765065600000-a1b2c3/apply'],
  ])('%s %s', (m, p) => {
    expect(classify(m as never, p)?.mode).toBe('mock');
  });
});

describe('the demo answers (D19, D23): fictional, and nothing is sent', () => {
  it('GET sources: Jordan Sample, no links, no imports', async () => {
    sandbox.start();
    const d: SourcesDoc = await api.sources.get();
    expect(d.basics).toMatchObject({ name: 'Jordan Sample', email: 'jordan.sample@example.com' });
    expect(d.links).toEqual({ linkedin: null, github: null, x: null, portfolio: null, other: [] });
    expect(d.imports).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('PUT sources validates like the server and echoes the links, with backup "demo"', async () => {
    sandbox.start();
    const bad = await api.sources.save({ links: { linkedin: 'https://www.linkedin.com/company/example', github: null, x: null, portfolio: null, other: [] }, profile_rev: 'demo' }).catch((e: unknown) => e as ApiError);
    expect(bad).toBeInstanceOf(ApiError);
    expect((bad as ApiError).code).toBe('invalid_input');
    const ok = await api.sources.save({ links: { linkedin: null, github: null, x: null, portfolio: 'https://jordan.example.com', other: [] }, profile_rev: 'demo' });
    expect(ok.backup).toBe('demo');
    expect(ok.sources.links.portfolio).toEqual({ label: 'jordan.example.com', url: 'https://jordan.example.com', valid: true });
    // The saved demo links show on the next read, until the sandbox stops.
    expect((await api.sources.get()).links.portfolio?.url).toBe('https://jordan.example.com');
    sandbox.stop();
    sandbox.start();
    expect((await api.sources.get()).links.portfolio).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('upload: progress 0, 50, 100, then the 18 demo proposals of the contract, against the demo profile', async () => {
    sandbox.start();
    const seen: number[] = [];
    const doc: ImportDoc = await api.sources.upload(new File(['demo'], 'demo-resume.pdf'), { onProgress: (p) => seen.push(p) });
    expect(seen).toEqual([0, 50, 100]);
    const want = contract<ImportDoc>('import-doc.json').proposals;
    const pick = (p: ImportDoc['proposals'][number]) => ({ id: p.id, section: p.section, field: p.field, value: p.value, fields: p.fields, parent: p.parent, excerpt: p.excerpt, match: p.match });
    expect(doc.proposals.map(pick)).toEqual(want.map(pick));
    // Against the demo profile (Jordan Sample): the name and email are already there.
    expect(doc.proposals.find((p) => p.id === 'p1')?.status).toBe('same');
    expect(doc.proposals.find((p) => p.id === 'p2')?.status).toBe('same');
    // New roles and their bullets start ticked, as the server does (a user decision, 2026-12-09).
    expect(doc.proposals.filter((p) => p.field === 'role' || p.field === 'bullet').every((p) => p.default_checked)).toBe(true);
    expect((await api.sources.importGet(doc.import.id)).proposals).toHaveLength(18);
    expect(await api.sources.importDelete(doc.import.id)).toEqual({ ok: true });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('apply counts the accepted entries by section, with backup "demo"', async () => {
    sandbox.start();
    const doc = await api.sources.upload(new File(['demo'], 'demo-resume.pdf'));
    const r = await api.sources.apply(doc.import.id, { accepted: ['p3', 'p9', 'p10', 'p16'], profile_rev: doc.profile_rev, sources: { links: { linkedin: null, github: null, x: null, portfolio: 'https://jordan.example.com', other: [] } } });
    expect(r.applied).toMatchObject({ basics: 1, links: 1, roles: 1, bullets: 1, skills: 1, education: 0 });
    expect(r.backup).toBe('demo');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('a role with no bullet is refused as the server does', async () => {
    sandbox.start();
    const doc = await api.sources.upload(new File(['demo'], 'demo-resume.pdf'));
    const e = await api.sources.apply(doc.import.id, { accepted: ['p9'], profile_rev: doc.profile_rev }).catch((x: unknown) => x as ApiError);
    expect((e as ApiError).code).toBe('role_without_bullets');
  });

  it('the demo strings name only Jordan Sample and the fictional handles', () => {
    const strings: string[] = [];
    const collect = (v: unknown): void => {
      if (typeof v === 'string') strings.push(v);
      else if (Array.isArray(v)) v.forEach(collect);
      else if (v && typeof v === 'object') Object.values(v).forEach(collect);
    };
    collect(demo.demoImportDoc());
    collect(demo.DEMO_PERSON);
    const hosts = strings.flatMap((s) => s.match(/https?:\/\/[^\s"')|]+/g) ?? []).map((u) => new URL(u).hostname);
    expect(new Set(hosts)).toEqual(new Set(['linkedin.com', 'github.com', 'jordan.example.com', 'x.com']));
  });
});
