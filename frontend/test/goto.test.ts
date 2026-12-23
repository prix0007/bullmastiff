import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFetch, until } from './fake-fetch';
import { ensureSrStatus } from './helpers';
import { resetAnnouncements } from '../src/lib/announce';
import { toasts } from '../src/lib/toast';
import { GOTO_TIMEOUT_MS, gotoItem, pendingGoto, takeGoto, type GotoTarget } from '../src/lib/goto';
import { gotoView } from '../src/components/assistant-model';
import type { ActionCard } from '../src/lib/assistant-api';
import '../src/stages/settings/tab-profile';

// "Go to item doesn't work" (the user, 2026-12-08): Go to item on an assistant card opens the
// item's stage through the router and keeps the request pending until that stage has loaded,
// then the stage takes it (Settings → Profile: scroll, outline 2 s, focus Edit). A line is found
// by the text it reads once applied, so an earlier accept that moved ids does not mislead it.

const card = (over: Partial<ActionCard> & { goto?: unknown }): ActionCard =>
  ({ id: 'a1', name: 'profile.update', area: 'profile', title: 'Update summary 1', summary: '', before: 'Old.', after: 'New.', destructive: false, source: { kind: 'message', url: null, label: '' }, reason: '', guard: { status: 'ok' }, status: 'open', can_undo: false, ...over }) as ActionCard;

beforeEach(() => {
  ensureSrStatus();
  resetAnnouncements();
  toasts.clear();
  pendingGoto.set(null);
  location.hash = '#jobs';
  vi.spyOn(window, 'matchMedia').mockImplementation((m: string) => ({ matches: m.includes('min-width'), media: m, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList);
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
  pendingGoto.set(null);
});

describe('the goto queue (lib/goto)', () => {
  it('a profile line: navigates to Settings → Profile and stays pending until Profile takes it', () => {
    const t: GotoTarget = { kind: 'profile_item', section: 'summary', id: 'summary/0', text: 'New.' };
    gotoItem(t);
    expect(location.hash).toBe('#settings-profile');
    expect(pendingGoto.get()).toEqual(t);
    expect(takeGoto(['mission'])).toBeNull();
    expect(pendingGoto.get()).toEqual(t);
    expect(takeGoto(['profile_item'])).toEqual(t);
    expect(pendingGoto.get()).toBeNull();
  });

  it('each kind goes to its stage: missions to Resumes, applications to Pipeline, contacts to Outreach, jobs and preferences to Jobs, saved searches and the watchlist to their Settings tabs', () => {
    const where: Array<[GotoTarget, string]> = [
      [{ kind: 'mission', id: 'demo-labs', line: 'exp/0/b/1' }, '#resumes'],
      [{ kind: 'application', id: 'demo-labs' }, '#pipeline'],
      [{ kind: 'contact', id: 'c-1' }, '#outreach'],
      [{ kind: 'job', id: 'j-1' }, '#jobs'],
      [{ kind: 'preferences', id: 'preferences' }, '#jobs'],
      [{ kind: 'saved_search', id: 'saved' }, '#settings-saved'],
      [{ kind: 'watchlist', id: 'watchlist' }, '#settings-sources'],
      [{ kind: 'recommender', id: 'rec-1' }, '#letters'],
    ];
    for (const [t, hash] of where) {
      location.hash = '#settings-account';
      gotoItem(t);
      expect(location.hash, t.kind).toBe(hash);
    }
  });

  it('letters and documents use their deep links (their stages already open them)', () => {
    gotoItem({ kind: 'letter', id: 'lor-3' });
    expect(location.hash).toBe('#/letters/letter/lor-3');
    expect(pendingGoto.get()).toBeNull();
    gotoItem({ kind: 'document', id: 'doc-9' });
    expect(location.hash).toBe('#/resumes/generate/doc-9');
  });

  it("a request no stage takes in time says the item isn't there any more", () => {
    vi.useFakeTimers();
    gotoItem({ kind: 'mission', id: 'gone' });
    vi.advanceTimersByTime(GOTO_TIMEOUT_MS + 10);
    expect(pendingGoto.get()).toBeNull();
    expect(toasts.items.get().map((x) => x.message)).toContain("That item isn't there any more.");
  });

  it('a removed item goes nowhere', () => {
    gotoItem({ kind: 'profile_item', section: 'summary', text: 'Old.', removed: true });
    expect(location.hash).toBe('#jobs');
    expect(pendingGoto.get()).toBeNull();
  });
});

describe('the card says what Go to item does (assistant-model gotoView)', () => {
  it('Go to item on an update; nothing on an add until it is applied; Removed on an applied remove; nothing without a goto', () => {
    const g = { kind: 'profile_item', section: 'summary', id: 'summary/0', text: 'New.', removed: false };
    expect(gotoView(card({ goto: g } as never))).toBe('go');
    expect(gotoView(card({ name: 'profile.add', goto: { ...g, id: undefined } } as never))).toBeNull();
    expect(gotoView(card({ name: 'profile.add', status: 'applied', goto: { ...g, id: undefined } } as never))).toBe('go');
    expect(gotoView(card({ name: 'profile.remove', status: 'applied', goto: { ...g, removed: true } } as never))).toBe('removed');
    expect(gotoView(card({ name: 'profile.remove', goto: { ...g, removed: true } } as never))).toBe('go');
    expect(gotoView(card({}))).toBeNull();
    expect(gotoView(card({ name: 'mission.edit_line', goto: { kind: 'mission', id: 'demo', line: 'exp/0/b/0' } } as never))).toBe('go');
  });

  it('the panel renders it: a Go to item button, or a "Removed" note', async () => {
    const src = (await import('node:fs')).readFileSync(`${process.cwd()}/src/components/hud-assistant.ts`, 'utf8');
    expect(src).toMatch(/gotoView\(c\) === 'go'/);
    expect(src).toContain('data-testid="assistant-removed"');
    expect(src).toMatch(/gotoItem\(/);
  });
});

type Tab = HTMLElement & { active: boolean; updateComplete: Promise<boolean> };

describe('Settings → Profile takes a pending goto once its data is in', () => {
  const doc = () => ({
    headlines: [{ id: 'headline/0', text: 'Data Analyst' }],
    summaries: [
      { id: 'summary/0', text: 'First summary.' },
      { id: 'summary/1', text: 'New.' },
    ],
    skills: [{ id: 'skillgroup/0', text: 'SQL, Python', category: 'Languages' }],
    experience: [],
    projects: [],
    can_undo: true,
  });

  it('finds the line by its text when its id moved, outlines it and focuses its Edit', async () => {
    fakeFetch({ 'GET /api/profile/doc': doc, 'GET /api/profile/sources': () => ({ links: {}, resumes: [] }) });
    pendingGoto.set({ kind: 'profile_item', section: 'summary', id: 'summary/0', text: 'New.' });
    const el = document.createElement('hud-settings-profile') as Tab;
    el.active = true;
    document.body.append(el);
    await until(() => expect(document.activeElement).toBe(el.querySelector('.pitem[data-id="summary/1"] [data-testid="pitem-edit"]')));
    expect(el.querySelector('.pitem[data-id="summary/1"]')!.classList.contains('improve-target')).toBe(true);
    expect(pendingGoto.get()).toBeNull();
  });

  it("a line that is gone says the item isn't there any more", async () => {
    fakeFetch({ 'GET /api/profile/doc': doc, 'GET /api/profile/sources': () => ({ links: {}, resumes: [] }) });
    pendingGoto.set({ kind: 'profile_item', section: 'headline', id: 'headline/3', text: 'Not in the profile' });
    const el = document.createElement('hud-settings-profile') as Tab;
    el.active = true;
    document.body.append(el);
    await until(() => expect(toasts.items.get().map((x) => x.message)).toContain("That item isn't there any more."));
  });
});
