import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFetch, until } from './fake-fetch';
import { ensureSrStatus, settle } from './helpers';
import { resetAnnouncements } from '../src/lib/announce';
import { toasts } from '../src/lib/toast';
import { lettersApi } from '../src/lib/outreach-api';
import { sandbox } from '../src/tutorials/sandbox';
import { TUTORIALS, tutorialById, tutorialsFor } from '../src/tutorials/catalogue';
import { assistantContext, setAssistantStage } from '../src/lib/assistant-context';
import { emptyHint, IMPROVE_LETTER_PROMPT, improveItemPrompt, REVIEW_PROFILE_PROMPT, suggestionsFor } from '../src/components/assistant-model';
import { TOUR_STEPS } from '../src/shell/tour-steps';
import { demoAssistantAccept, demoAssistantSend, demoAssistantUndo } from '../src/tutorials/demo-data/assistant';
import { resumesDemoClock } from '../src/tutorials/demo-data/resumes';
import '../src/stages/settings/tab-profile';
import '../src/stages/resumes/hud-stage-resumes';

// remove-ask-claude-entry-points: the global assistant is the one way to talk to Claude. No stage
// has an "Ask Claude", "Chat with Claude", "Review my whole profile" or "Suggest edits" button; the
// selected item still sets the assistant's context, the assistant's chips and empty state teach
// what it can do on each page, and the tutorials teach the assistant.

const SRC = join(process.cwd(), 'src');
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const files = walk(SRC).filter((f) => /\.(ts|css)$/.test(f) && !f.endsWith('.test.ts'));
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');

beforeEach(() => {
  ensureSrStatus();
  resetAnnouncements();
  toasts.clear();
  vi.spyOn(window, 'matchMedia').mockImplementation((q: string) => ({ matches: q.includes('min-width'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList);
});

afterEach(() => {
  sandbox.stop();
  document.body.innerHTML = '';
  assistantContext.set({ stage: null, item: null });
  vi.unstubAllGlobals();
});

describe('no per-item Claude entry points are left', () => {
  it('no source file says "Ask Claude", "Chat with Claude" or "Suggest edits"', () => {
    const hits = files.filter((f) => /Ask Claude|Chat with Claude|Suggest edits|Save and ask Claude/.test(readFileSync(f, 'utf8'))).map((f) => f.slice(SRC.length + 1));
    expect(hits).toEqual([]);
  });

  it('the removed buttons, the improve panel and its client are gone', () => {
    const all = files.map((f) => readFileSync(f, 'utf8')).join('\n');
    for (const id of ['pitem-ask-claude', 'profile-ask-claude', 'profile-chat-claude', 'profile-review-claude', 'letter-ask-claude', 'letters-ask-claude', 'letter-suggest-edits', 'letters-suggest-edits', 'preview-chat', 'resumes-ask', 'hud-improve-panel', 'kit-improve']) {
      expect(all.includes(id), id).toBe(false);
    }
    const rel = files.map((f) => f.slice(SRC.length + 1));
    for (const f of ['components/hud-improve-panel.ts', 'components/improve-model.ts', 'lib/improve-api.ts', 'tutorials/demo-data/improve.ts']) expect(rel, f).not.toContain(f);
    // Nothing calls the old /api/improve routes any more.
    expect(/['"`]\/api\/improve/.test(all)).toBe(false);
  });
});

type Tab = HTMLElement & { active: boolean; updateComplete: Promise<boolean> };

const profileDoc = () => ({
  headlines: [{ id: 'headline/0', text: 'Frontend engineer' }],
  summaries: [{ id: 'summary/0', text: 'Builds UIs.' }],
  skills: [{ id: 'skillgroup/0', text: 'TypeScript, Lit', category: 'Languages' }],
  experience: [{ index: 0, title: 'Engineer', company: 'Demo Robotics', dates: '2020 – now', max_bullets: 4, bullets: [{ id: 'exp/0/b/0', text: 'Worked on the wallet SDK', pin: false, boost: 0 }] }],
  projects: [{ index: 0, name: 'Wallet', stack: 'TS', bullets: [{ id: 'proj/0/b/0', text: 'A wallet' }] }],
  can_undo: false,
});

describe('Settings → Profile without Ask Claude', () => {
  async function mountProfile(): Promise<Tab> {
    fakeFetch({ 'GET /api/profile/doc': () => profileDoc(), 'GET /api/profile/sources': () => ({ links: {}, resumes: [] }) });
    const el = document.createElement('hud-settings-profile') as Tab;
    el.active = true;
    document.body.append(el);
    await until(() => expect(el.querySelector('.pitem[data-id="exp/0/b/0"] [data-testid="pitem-edit"]')).not.toBeNull());
    return el;
  }

  it('has no Ask Claude, Chat with Claude or Review my whole profile button', async () => {
    const el = await mountProfile();
    expect(el.querySelector('[data-testid="pitem-ask-claude"], [data-testid="profile-chat-claude"], [data-testid="profile-review-claude"]')).toBeNull();
    expect(el.textContent).not.toMatch(/Ask Claude|Chat with Claude|Review my whole profile/);
  });

  it('focusing an item sets it as the assistant context, and clicking its text selects it too', async () => {
    const el = await mountProfile();
    setAssistantStage('settings');
    el.querySelector<HTMLButtonElement>('.pitem[data-id="exp/0/b/0"] [data-testid="pitem-edit"]')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }));
    expect(assistantContext.get().item).toEqual({ kind: 'profile_item', id: 'exp/0/b/0', label: 'Bullet 1 of Engineer' });
    el.querySelector<HTMLElement>('.pitem[data-id="summary/0"] .ptext')!.click();
    expect(assistantContext.get().item).toEqual({ kind: 'profile_item', id: 'summary/0', label: 'Summary 1' });
    await el.updateComplete;
    expect(el.querySelector('.pitem[data-id="summary/0"]')!.classList.contains('selected')).toBe(true);
    expect(el.querySelector('[data-tutorial="profile-item"]')).not.toBeNull();
  });

  it('UX review: the selected line is aria-current, and its bar goes when the context is cleared', async () => {
    const el = await mountProfile();
    setAssistantStage('settings');
    el.querySelector<HTMLElement>('.pitem[data-id="summary/0"] .ptext')!.click();
    await el.updateComplete;
    expect(el.querySelector('.pitem[data-id="summary/0"]')!.getAttribute('aria-current')).toBe('true');
    expect(document.getElementById('sr-status')?.textContent ?? '').toBeDefined();
    assistantContext.set({ stage: null, item: null });
    await el.updateComplete;
    expect(el.querySelector('.pitem.selected')).toBeNull();
    // ui-concise-instructions: a short line, the full text in its info tip.
    const note = el.querySelector('[data-testid="profile-note"]')!;
    expect(note.textContent).toMatch(/Select a line, then open the Assistant/);
    expect(note.querySelector('hud-info-tip')!.getAttribute('text')).toMatch(/Click or tab to a line, then open the Assistant/);
  });
});

describe('Resumes without Ask Claude', () => {
  it('has no Ask Claude entry, and opening a mission sets the assistant context', async () => {
    let clock = 1_000_000;
    resumesDemoClock.now = () => clock++;
    sandbox.delayMs = 0;
    const REAL: Record<string, unknown> = { '/api/stats': { total: 0, by_status: {}, avg_match: 0, downloads: 0, top_gaps: [] }, '/api/account': { account: null, suggested: null }, '/api/chat/threads': {}, '/api/library': { items: [], total: 0, limit: 50, offset: 0, next_offset: null } };
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request) => new Response(JSON.stringify(REAL[new URL(String(url), 'http://hud.test').pathname] ?? []), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    sandbox.start();
    setAssistantStage('resumes');
    const el = document.createElement('hud-stage-resumes');
    document.body.append(el);
    const open = () => el.shadowRoot!.querySelector<HTMLButtonElement>('[data-app-id="tutorial-app-1"] [data-testid="open-btn"]');
    for (let i = 0; i < 20 && !open(); i++) await settle(el as never);
    open()!.click();
    await until(() => expect(assistantContext.get().item).toMatchObject({ kind: 'application', id: 'tutorial-app-1' }));
    await settle(el as never);
    expect(el.shadowRoot!.querySelector('[data-testid="preview-chat"]')).toBeNull();
    expect(el.shadowRoot!.textContent).not.toMatch(/Ask Claude/);
    resumesDemoClock.now = () => Date.now();
  });
});

describe('the assistant teaches what it can do on each page', () => {
  const labels = (ctx: Parameters<typeof suggestionsFor>[0]) => suggestionsFor(ctx).map((s) => s.label);

  it('Profile: Tighten my summary and Review my whole profile; a selected item: Improve this item', () => {
    const profile = labels({ stage: 'settings', item: { kind: 'settings_tab', id: 'profile', label: 'Profile' } });
    expect(profile).toContain('Tighten my summary');
    expect(profile).toContain('Review my whole profile');
    const review = suggestionsFor({ stage: 'settings', item: { kind: 'settings_tab', id: 'profile', label: 'Profile' } }).find((s) => s.label === 'Review my whole profile')!;
    expect(review.prompt).toBe(REVIEW_PROFILE_PROMPT);
    const item = suggestionsFor({ stage: 'settings', item: { kind: 'profile_item', id: 'exp/0/b/0', label: 'Bullet 1 of Engineer' } });
    expect(item[0]).toMatchObject({ label: 'Improve this item', prompt: improveItemPrompt('bullet 1 of Engineer'), tutorial: 'assistant-suggest-improve' });
    expect(item.map((s) => s.label)).toContain('Tighten my summary');
  });

  it('Letters: an open letter offers Improve this letter first', () => {
    const s = suggestionsFor({ stage: 'letters', item: { kind: 'letter', id: 'lor-3', label: 'Alex Demo → General' } });
    expect(s[0]).toMatchObject({ label: 'Improve this letter', prompt: IMPROVE_LETTER_PROMPT, tutorial: 'assistant-suggest-improve' });
    expect(s.every((x) => !x.fill || x.label !== 'Improve this letter')).toBe(true);
  });

  it('Resumes: the open resume offers Review against the JD with a tutorial anchor', () => {
    expect(suggestionsFor({ stage: 'resumes', item: { kind: 'application', id: 'x', label: 'X' } })[0]).toMatchObject({ label: 'Review against the JD', tutorial: 'assistant-suggest-review' });
  });

  it('Resumes with no resume open has its own chips (UX review)', () => {
    expect(suggestionsFor({ stage: 'resumes', item: null }).map((x) => x.label)).toEqual(['Which resume is strongest?', 'What skills do I lack?', 'Make a resume for this job', 'Show my interviews', 'Show applied this week']); // assistant-full-coverage C4; missions-filter
  });

  it('the empty state names what the assistant can do on this page', () => {
    expect(emptyHint({ stage: 'settings', item: { kind: 'settings_tab', id: 'profile', label: 'Profile' } })).toMatch(/summary/i);
    expect(emptyHint({ stage: 'settings', item: { kind: 'profile_item', id: 'exp/0/b/0', label: 'Bullet 1 of Engineer' } })).toMatch(/Bullet 1 of Engineer/);
    expect(emptyHint({ stage: 'letters', item: { kind: 'letter', id: 'l', label: 'Alex → General' } })).toMatch(/this letter/i);
    expect(emptyHint({ stage: 'letters', item: null })).toMatch(/open a letter/i);
    expect(emptyHint({ stage: 'resumes', item: { kind: 'application', id: 'a', label: 'Demo Labs Analyst' } })).toMatch(/Demo Labs Analyst/);
    expect(emptyHint({ stage: 'resumes', item: null })).toMatch(/open a resume/i);
    expect(emptyHint({ stage: 'jobs', item: null })).toMatch(/job/i);
    expect(emptyHint(null)).toBeTruthy();
    const panel = read('components/hud-assistant.ts');
    expect(panel).toContain('data-testid="assistant-empty-hint"');
    expect(panel).toContain('data-tutorial="assistant-context"');
    expect(panel).toMatch(/data-tutorial=\$\{s\.tutorial \?\? nothing\}/);
  });
});

describe('the header Assistant button is discoverable at every width', () => {
  it('its tooltip reads "Assistant (⌘J)" (Ctrl J off a Mac) and it is a tour target', () => {
    const app = read('shell/hud-app.ts');
    expect(app).toContain('content="Assistant (${ASSISTANT_SHORTCUT_LABEL})"');
    expect(app).toMatch(/data-testid="assistant-toggle"[\s\S]{0,400}data-tour="assistant"/);
  });

  it('its label shows from a 1488px inner top bar, a 1520px window (it hid below 1600px): no stat is lost for it, still hidden on the phone bar', () => {
    const css = read('shell/shell.css');
    expect(css).not.toMatch(/@container topbar \(max-width: 1599px\)/);
    expect(css).toMatch(/@container topbar \(max-width: 1487px\) \{\s*hud-app \.assistant-toggle \.assistant-label \{\s*display: none;/);
  });

  it('the tour points at the Assistant button', () => {
    const step = TOUR_STEPS.find((s) => s.target?.[0] === '[data-tour="assistant"]');
    expect(step?.title).toBe('Your assistant');
    expect(step?.body).toMatch(/⌘J|Ctrl J/);
    expect(TOUR_STEPS.some((s) => s.title === 'Ask Claude' || (s.target ?? []).includes('[data-tour="chat"]'))).toBe(false);
  });
});

describe('assistant tutorials replace the Ask Claude ones', () => {
  it('Meet your assistant, and one per area on Profile, Letters and Resumes', () => {
    for (const old of ['letters-improve', 'profile-improve', 'resumes-chat', 'settings-assistant']) expect(tutorialById(old), old).toBeUndefined();
    expect(tutorialById('assistant-intro')).toMatchObject({ title: 'Meet your assistant', area: 'getting-started', sandbox: true });
    expect(tutorialById('profile-assistant')).toMatchObject({ area: 'settings-profile', sandbox: true });
    expect(tutorialById('letters-assistant')).toMatchObject({ area: 'letters', sandbox: true });
    expect(tutorialById('resumes-assistant')).toMatchObject({ area: 'resumes', sandbox: true });
    expect(TUTORIALS).toHaveLength(43); // add-resume-build-options: Settings → Resume defaults; assistant-full-coverage: Let the assistant act for you; missions-filter: Filter your missions
    expect(tutorialsFor('getting-started').map((t) => t.id)).toContain('assistant-intro');
  });

  it('the core tutorial opens it with the shortcut, reads the context chip, asks, accepts and undoes', () => {
    const t = tutorialById('assistant-intro')!;
    const shown = t.steps.filter((s) => s.kind !== 'sandbox' && s.kind !== 'checkpoint');
    expect(shown.map((s) => ('target' in s ? s.target : ''))).toEqual(['assistant-toggle', 'assistant-context', 'assistant-send', 'assistant-accept', 'assistant-undo', 'assistant-auto-accept']);
    expect(shown[0] && 'instruction' in shown[0] ? shown[0].instruction : '').toMatch(/^Press (⌘J|Ctrl J)/);
  });

  it('each area tutorial opens the assistant on its page with the header button', () => {
    for (const id of ['profile-assistant', 'letters-assistant', 'resumes-assistant']) {
      const targets = tutorialById(id)!.steps.map((s) => ('target' in s ? s.target : ''));
      expect(targets, id).toContain('assistant-toggle');
      expect(targets, id).toContain('assistant-accept');
    }
    expect(tutorialById('profile-assistant')!.steps.map((s) => ('target' in s ? s.target : ''))).toContain('profile-item');
  });
});

describe('the demo assistant rewrites a demo letter (letter.update_draft)', () => {
  it('a letter in context gets one rewrite card; accept makes the letter a draft, undo puts the text back', async () => {
    sandbox.delayMs = 0;
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })));
    sandbox.start();
    const rec = await lettersApi.addRecommender({ name: 'Riley Demo', email: 'riley@demo.example.com', title: 'Demo lead', org: 'Demo Labs', relationship: 'my demo manager', known_since: '2021', notes: '', evidence: [] });
    let l = await lettersApi.generate({ recommender_id: rec.id, app_id: null });
    l = await lettersApi.approve(l.id, l.updated_ms);
    const before = l.body;
    const turn = demoAssistantSend({ message: IMPROVE_LETTER_PROMPT, context: { stage: 'letters', item: { kind: 'letter', id: l.id, label: 'Riley Demo → General' } } });
    const card = turn.message.actions![0]!;
    expect(card).toMatchObject({ name: 'letter.update_draft', area: 'letters', before, target: { kind: 'letter', id: l.id }, guard: { status: 'ok' } });
    expect(card.after).not.toBe(before);
    demoAssistantAccept({ session: turn.message.session, ids: [card.id] });
    const now = (await lettersApi.overview()).letters.find((x) => x.id === l.id)!;
    expect(now.status).toBe('draft');
    expect(now.body).toBe(card.after);
    demoAssistantUndo({ session: turn.message.session, id: card.id });
    const back = (await lettersApi.overview()).letters.find((x) => x.id === l.id)!;
    expect(back.body).toBe(before);
    expect(back.status).toBe('draft');
  });
});
