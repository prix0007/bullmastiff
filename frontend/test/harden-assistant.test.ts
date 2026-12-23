// harden-assistant: the panel's part of the fixes (H4a the Auto-accept confirmation with what is
// unsaved now, H5 Go to item, H9 unsaved edits across tabs and save conflicts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deep, fakeFetch, until } from './fake-fetch';
import type { HudAssistant } from '../src/components/hud-assistant';
import '../src/components/hud-assistant';
import { markOnly } from '../src/lib/assistant-unsaved';
import { heldByEdits, targetNoun } from '../src/components/assistant-model';
import type { ActionCard } from '../src/lib/assistant-api';

const STATUS = { available: true, provider: 'api', plan: null, can_connect: false, usage: { used: 1, cap: 60, day: '2026-12-08' }, web: { search: true, fetch: true }, auto_accept: true };
const card = (over: Partial<ActionCard> = {}): ActionCard => ({
  id: 'a1',
  name: 'letter.update_draft',
  area: 'letters',
  title: 'Rewrite the letter from Avery Example',
  summary: '',
  before: 'Old text.',
  after: 'New text.',
  destructive: false,
  source: { kind: 'message', url: null, label: 'From your message' },
  reason: '',
  guard: { status: 'ok' },
  status: 'open',
  can_undo: false,
  target: { kind: 'letter', id: 'lor-1' },
  ...over,
});

function viewport(wide: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation((q: string) => ({ matches: wide && q.includes('min-width'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList);
}

const q = <T extends HTMLElement = HTMLElement>(el: Element, testid: string) => deep<T>(el.shadowRoot!, `[data-testid="${testid}"]`);

async function mount(): Promise<HudAssistant> {
  const el = document.createElement('hud-assistant');
  document.body.append(el);
  el.open = true;
  await el.updateComplete;
  return el;
}

beforeEach(() => viewport(true));
afterEach(() => {
  document.body.innerHTML = '';
  markOnly('letter', null);
  markOnly('application', null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('H4a: Auto-accept asks the panel what is unsaved now', () => {
  it('confirms the deferred cards with the unsaved items at that moment, not those at send time', async () => {
    const changed = vi.fn();
    window.addEventListener('hud-assistant-changed', changed);
    const f = fakeFetch({
      'GET /api/assistant/status': () => STATUS,
      'GET /api/assistant/threads': () => ({ threads: [] }),
      'POST /api/assistant': () => {
        // The user opened the letter editor and typed while Claude was answering.
        markOnly('letter', 'lor-1');
        return { thread: 't-1', title: 'x', message: { role: 'assistant', content: 'Done.', session: 'as-1', actions: [card({ auto_deferred: true })], auto: { applied: [], runs: [], deferred: ['a1'] } }, usage: STATUS.usage };
      },
      'POST /api/assistant/auto-confirm': () => ({ applied: [], actions: [card({ needs_ok: 'you have unsaved edits to this letter', needs_ok_kind: 'held' })], runs: [], profile_can_undo: false }),
    });
    const el = await mount();
    await until(() => expect(el.dataset.ready).toBe('true'));
    await (el as unknown as { send: (t: string) => Promise<void> }).send('rewrite the letter');
    const turn = f.calls.find((c) => c.method === 'POST' && c.path === '/api/assistant')!.body as { unsaved: string[] };
    expect(turn.unsaved).toEqual([]);
    await until(() => expect(f.calls.some((c) => c.path === '/api/assistant/auto-confirm')).toBe(true));
    expect(f.calls.find((c) => c.path === '/api/assistant/auto-confirm')!.body).toEqual({ session: 'as-1', unsaved: ['letter:lor-1'] });
    await until(() => expect(q(el, 'assistant-card-held')).not.toBeNull());
    expect(changed).not.toHaveBeenCalled();
    window.removeEventListener('hud-assistant-changed', changed);
  });

  it('reloads the stages for what the confirmation applied', async () => {
    const changed = vi.fn();
    window.addEventListener('hud-assistant-changed', changed);
    fakeFetch({
      'GET /api/assistant/status': () => STATUS,
      'GET /api/assistant/threads': () => ({ threads: [] }),
      'POST /api/assistant': () => ({ thread: 't-1', title: 'x', message: { role: 'assistant', content: 'Done.', session: 'as-1', actions: [card({ auto_deferred: true })], auto: { applied: [], runs: [], deferred: ['a1'] } }, usage: STATUS.usage }),
      'POST /api/assistant/auto-confirm': () => ({ applied: ['a1'], actions: [card({ status: 'applied', auto: true, can_undo: true })], runs: [], profile_can_undo: false }),
    });
    const el = await mount();
    await until(() => expect(el.dataset.ready).toBe('true'));
    await (el as unknown as { send: (t: string) => Promise<void> }).send('rewrite the letter');
    await until(() => expect(q(el, 'assistant-auto-summary')?.textContent).toContain('Applied 1 change'));
    await until(() => expect(changed).toHaveBeenCalled());
    expect((changed.mock.calls[0]![0] as CustomEvent).detail.areas).toEqual(['letters']);
    window.removeEventListener('hud-assistant-changed', changed);
  });

  it('holds application notes cards for an open notes editor', () => {
    const c = card({ name: 'application.add_note', area: 'pipeline', target: { kind: 'application', id: 'demo-labs-1' } });
    expect(heldByEdits(c, new Set(['application:demo-labs-1']))).toBe(true);
    expect(targetNoun('application')).toBe("this application's notes");
    expect(targetNoun('profile_item')).toBe('this profile line');
  });
});

// ------------------------------------------------------------------ H5 Go to item

import { pendingGoto, gotoItem } from '../src/lib/goto';
import { toasts } from '../src/lib/toast';
import '../src/stages/settings/tab-profile';
import '../src/stages/settings/tab-saved';
import '../src/stages/settings/tab-sources';
import '../src/stages/jobs/hud-stage-jobs';

describe('H5: Go to item', () => {
  afterEach(() => pendingGoto.set(null));

  it('a profile line resolved on the server is found by its id, never by its text', async () => {
    const doc = {
      headlines: [],
      summaries: [
        { id: 'summary/0', text: 'Same words.' },
        { id: 'summary/1', text: 'Same words.' },
      ],
      skills: [],
      experience: [],
      projects: [],
      can_undo: true,
    };
    fakeFetch({ 'GET /api/profile/doc': () => doc, 'GET /api/profile/sources': () => ({ links: {}, resumes: [] }) });
    pendingGoto.set({ kind: 'profile_item', section: 'summary', id: 'summary/1', text: 'Same words.', resolved: true });
    const el = document.createElement('hud-settings-profile') as HTMLElement & { active: boolean };
    el.active = true;
    document.body.append(el);
    await until(() => expect(document.activeElement).toBe(el.querySelector('.pitem[data-id="summary/1"] [data-testid="pitem-edit"]')));
  });

  it('a listing that is not in the current results is loaded by id and shown', async () => {
    const listing = { id: 'j-far', title: 'Frontend Engineer', company: 'Demo Labs', location: 'Remote', remote: true, url: 'https://example.test/j-far', source: 'remoteok', fit: 61 };
    const f = fakeFetch({
      'GET /api/preferences': () => ({ preferences: { work_regions: [], posted_within: 'any' }, saved: true }),
      'GET /api/jobs/filter-options': () => ({ regions: [], posted_within: ['any'], work_modes: [], employment_types: [], sources: [], currencies: ['USD'], levels: [] }),
      'GET /api/jobs/shortlist': () => ({ items: [] }),
      'GET /api/portals': () => ({ portals: [] }),
      'GET /api/jobs/listing/j-far': () => ({ listing }),
    });
    const el = document.createElement('hud-stage-jobs') as HTMLElement & { updateComplete: Promise<boolean> };
    document.body.append(el);
    await el.updateComplete;
    gotoItem({ kind: 'job', id: 'j-far' });
    await until(() => expect(f.calls.some((c) => c.path === '/api/jobs/listing/j-far')).toBe(true));
    await until(() => expect(el.shadowRoot!.querySelector('[data-testid="jobs-goto-listing"] .job-row[data-job-id="j-far"]')).not.toBeNull());
    expect(el.shadowRoot!.querySelector('[data-testid="jobs-goto-listing"]')!.textContent).toContain('Frontend Engineer');
    expect(toasts.items.get().map((x) => x.message)).not.toContain("That item isn't there any more.");
  });

  it('a saved-search card focuses its own row', async () => {
    const item = (id: number, q: string) => ({ id, query: { q }, interval_hours: 24, min_score: 60, enabled: true, last_run_ms: null, next_run_ms: null, failures: 0 });
    fakeFetch({ 'GET /api/saved-searches': () => ({ items: [item(1, 'data analyst'), item(2, 'frontend')], scheduler: { background: false }, limit: 20 }) });
    pendingGoto.set({ kind: 'saved_search', id: '2' });
    const el = document.createElement('hud-settings-saved') as HTMLElement & { active: boolean };
    el.active = true;
    document.body.append(el);
    await until(() => expect(document.activeElement?.closest('[data-testid="saved-row"]')?.getAttribute('data-id')).toBe('2'));
    expect(pendingGoto.get()).toBeNull();
  });

  it('a watchlist card selects its line in the watchlist', async () => {
    fakeFetch({
      'GET /api/portals': () => ({ portals: [], categories: [], enabled_count: 0 }),
      'GET /api/jobs/watchlist': () => ({ text: 'lever:sample\ngreenhouse:demo-labs\n', boards: [{}, {}], invalid: [] }),
    });
    pendingGoto.set({ kind: 'watchlist', id: 'greenhouse:demo-labs' });
    const el = document.createElement('hud-settings-sources') as HTMLElement & { active: boolean };
    el.active = true;
    document.body.append(el);
    await until(() => expect(document.activeElement?.id).toBe('jobs-watchlist'));
    const ta = el.querySelector<HTMLTextAreaElement>('#jobs-watchlist')!;
    expect(ta.value.slice(ta.selectionStart, ta.selectionEnd)).toBe('greenhouse:demo-labs');
  });
});

// ------------------------------------------------------------------ H9 unsaved edits across tabs

import { unsavedItems } from '../src/lib/assistant-unsaved';

describe('H9: unsaved edits are shared across tabs', () => {
  it('another tab\'s unsaved items hold cards here, and this tab\'s are announced to the others', async () => {
    const other = new BroadcastChannel('hud-unsaved');
    const heard: unknown[] = [];
    other.onmessage = (e) => heard.push(e.data);
    other.postMessage({ type: 'state', tab: 'tab-elsewhere', keys: ['document:doc-9'] });
    await until(() => expect(unsavedItems.get().has('document:doc-9')).toBe(true));
    markOnly('letter', 'lor-7');
    await until(() => expect(heard.some((m) => (m as { keys?: string[] }).keys?.includes('letter:lor-7'))).toBe(true));
    // The other tab closed (or saved): its items go.
    other.postMessage({ type: 'state', tab: 'tab-elsewhere', keys: [] });
    await until(() => expect(unsavedItems.get().has('document:doc-9')).toBe(false));
    expect(unsavedItems.get().has('letter:lor-7')).toBe(true);
    other.close();
  });
});

// ------------------------------------------------------------------ H9 save conflicts

import '../src/stages/letters/hud-stage-letters';
import { setAssistantStage, assistantContext } from '../src/lib/assistant-context';

describe('H9: a letter save that conflicts says so and offers reload or overwrite', () => {
  const BODY = 'Dear Demo Robotics Hiring Committee,\n\nI recommend Jordan Sample.\n\nSincerely,\nAlex Demo';
  const rec = { id: 'rec-1', name: 'Alex Demo', title: 'Engineering lead', org: 'Demo Robotics', email: 'alex@demo.example.com', relationship: 'manager', known_since: '2023', notes: '', evidence: [] };
  const letter = (over: Record<string, unknown> = {}) => ({ id: 'lor-3', recommender_id: 'rec-1', app_id: null, addressee: 'Dear Demo Robotics Hiring Committee', body: BODY, status: 'draft', created_ms: 1, updated_ms: 100, sent_for_review_ms: null, approved_ms: null, polished: false, pdf: null, ...over });
  afterEach(() => assistantContext.set({ stage: null, item: null }));

  it('sends the version it opened, and on a conflict keeps the text and offers both ways on', async () => {
    const st = { letter: letter() };
    const f = fakeFetch({
      'GET /api/letters': () => ({ recommenders: [rec], letters: [st.letter], candidate_name: 'Jordan Sample' }),
      'GET /api/profile/bullets': () => [],
      'GET /api/applications': () => [],
      'GET /api/outreach': () => ({ contacts: [], emails: [], replies: [], due_follow_ups: [], sent_today: 0, unseen_replies: 0, settings: {} }),
      'PATCH /api/letters/lor-3': (b) => {
        const body = b as { version?: number; body: string };
        if (body.version !== st.letter.updated_ms) return { status: 409, body: { error: 'This letter changed since you opened it (in another tab or with the assistant).', code: 'stale', current_version: st.letter.updated_ms } };
        st.letter = { ...st.letter, body: body.body, updated_ms: st.letter.updated_ms + 1 };
        return st.letter;
      },
    });
    setAssistantStage('letters');
    const el = document.createElement('hud-stage-letters');
    document.body.append(el);
    await until(() => expect(deep(el.shadowRoot!, '[data-letter-id="lor-3"]')).not.toBeNull());
    deep<HTMLButtonElement>(el.shadowRoot!, '[data-letter-id="lor-3"]')!.click();
    await until(() => expect(q(el, 'letter-body')).not.toBeNull());
    // Another tab saves while this one types.
    st.letter = { ...st.letter, body: `${BODY}\nFrom the other tab.`, updated_ms: 200 };
    const ta = q<HTMLTextAreaElement>(el, 'letter-body')!;
    ta.value = `${BODY}\nMine.`;
    ta.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    q(el, 'letter-save')!.click();
    await until(() => expect(q(el, 'letter-conflict')).not.toBeNull());
    expect(f.calls.find((c) => c.method === 'PATCH')!.body).toMatchObject({ version: 100 });
    expect(q(el, 'letter-conflict')!.textContent).toContain('changed since you opened it');
    expect(q<HTMLTextAreaElement>(el, 'letter-body')!.value).toContain('Mine.');
    // Overwrite: saved again with the version the letter has now.
    q(el, 'letter-conflict-overwrite')!.click();
    await until(() => expect(st.letter.body).toContain('Mine.'));
    expect(f.calls.filter((c) => c.method === 'PATCH').at(-1)!.body).toMatchObject({ version: 200 });
    await until(() => expect(q(el, 'letter-conflict')).toBeNull());
  });
});

import '../src/stages/resumes/hud-generator';
import type { Application, GeneratedDoc } from '../src/api';

describe('H9: a document save that conflicts says so and offers reload or overwrite', () => {
  const doc = (over: Partial<GeneratedDoc> = {}): GeneratedDoc =>
    ({ id: 'doc-a', kind: 'cover_letter', label: 'Cover letter', app_id: 'a', job: 'Job a', company: null, role: null, questions: [], status: 'draft', watermarked: true, body: 'Dear team,', word_count: 2, covered: [], missing: [], notes: [], items: [], guard: { ok: true, polish_requested: false, polish_applied: false }, polished: false, version: 3, created_ms: 1, updated_ms: 1, approved_ms: null, edited: false, pdf_url: '/pdf/doc/doc-a', ...over }) as GeneratedDoc;

  it('Discard my edits and reload shows the saved text', async () => {
    let saved = doc();
    fakeFetch({
      'GET /api/documents': () => ({ documents: [saved] }),
      'GET /api/documents/doc-a': () => saved,
      'PUT /api/documents/doc-a': () => ({ status: 409, body: { error: 'the document changed since you opened it; reload it, then edit again' } }),
    });
    const el = document.createElement('hud-generator') as HTMLElement & { show: (a: Application, k: 'cover_letter') => void; updateComplete: Promise<boolean> };
    document.body.append(el);
    await el.updateComplete;
    el.show({ id: 'a', job: 'Job a', slug: 'a', status: 'draft', notes: '', created_ms: 0 } as unknown as Application, 'cover_letter');
    await until(() => expect(q(el, 'gen-edit')).not.toBeNull());
    q(el, 'gen-edit')!.click();
    await until(() => expect(q(el, 'gen-edit-text')).not.toBeNull());
    saved = doc({ body: 'Dear team, from the other tab.', version: 4 });
    const ta = q<HTMLTextAreaElement>(el, 'gen-edit-text')!;
    ta.value = 'Dear team, mine.';
    ta.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    await el.updateComplete;
    const save = q(el, 'gen-edit-save') as HTMLElement & { run?: () => void };
    (save.shadowRoot?.querySelector('button') ?? save).click();
    await until(() => expect(q(el, 'gen-edit-conflict')).not.toBeNull());
    expect(q(el, 'gen-edit-error')!.textContent).toContain('changed since you opened it');
    q(el, 'gen-edit-reload')!.click();
    await until(() => expect(q<HTMLTextAreaElement>(el, 'gen-edit-text')!.value).toBe('Dear team, from the other tab.'));
    expect(q(el, 'gen-edit-conflict')).toBeNull();
  });
});

// ------------------------------------------------------------------ H11 Accept all part-way

describe('H11: Accept all that fails part-way says what applied', () => {
  it('names what applied and what did not, and shows the applied card with Undo', async () => {
    const cards = [card({ id: 'a1', name: 'application.add_note', area: 'pipeline', target: null, title: 'Add a note to Demo Labs Analyst' }), card({ id: 'a2', name: 'preferences.set', area: 'jobs', target: null, title: 'Change job preferences: Locations' })];
    const changed = vi.fn();
    window.addEventListener('hud-assistant-changed', changed);
    fakeFetch({
      'GET /api/assistant/status': () => ({ ...STATUS, auto_accept: false }),
      'GET /api/assistant/threads': () => ({ threads: [{ id: 't-1', title: 'x', updated_ms: 1, count: 2 }] }),
      'GET /api/assistant/threads/t-1': () => ({ id: 't-1', title: 'x', messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: 'Done.', session: 'as-1', actions: cards }] }),
      'POST /api/assistant/accept': () => ({
        status: 409,
        body: { error: 'Your preferences changed since. Ask again.', code: 'stale', ids: ['a2'], applied: ['a1'], actions: [{ ...cards[0], status: 'applied', can_undo: true }, cards[1]], profile_can_undo: false, runs: [] },
      }),
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-accept-all')).not.toBeNull());
    q(el, 'assistant-accept-all')!.click();
    await until(() => expect(q(el, 'assistant-inline-error')).not.toBeNull());
    const msg = q(el, 'assistant-inline-error')!.textContent!;
    expect(msg).toContain('Applied 1 of 2');
    expect(msg).toContain('Change job preferences: Locations');
    expect(msg).toContain('Your preferences changed since');
    expect(q(el, 'assistant-undo')).not.toBeNull();
    expect((changed.mock.calls[0]![0] as CustomEvent).detail.areas).toEqual(['pipeline']);
    window.removeEventListener('hud-assistant-changed', changed);
  });
});
