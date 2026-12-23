// add-assistant tasks 6.4 (D16): the assistant on Pipeline, Outreach and Inbox. Suggestions per
// context, read tool labels, an applied draft card that points to Outreach (never a send), the
// Outreach view refreshing after an accept, and a contact's company in Outreach.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deep, fakeFetch, until } from './fake-fetch';
import { acceptAnnouncement, blockedHint, cardDone, suggestionsFor, toolLabel } from '../src/components/assistant-model';
import { contactLine } from '../src/stages/outreach/logic';
import type { ActionCard } from '../src/lib/assistant-api';
import type { HudAssistant } from '../src/components/hud-assistant';
import '../src/components/hud-assistant';

const card = (over: Partial<ActionCard> = {}): ActionCard => ({
  id: 'a1',
  name: 'outreach.draft_email',
  area: 'outreach',
  title: 'Draft a follow-up to Sam Rivera',
  summary: "Saved as a draft in Outreach for Demo Labs Frontend. Review it there and click Send yourself: the assistant can't send.",
  before: null,
  after: 'Subject: Re: Frontend role\n\nHi Sam,\n\nFollowing up.',
  destructive: false,
  source: { kind: 'profile', url: null, label: 'From your profile' },
  reason: '',
  guard: { status: 'ok' },
  status: 'open',
  can_undo: false,
  ...over,
});

describe('suggestions on Pipeline, Outreach and Inbox', () => {
  it('asks what to follow up on in Pipeline', () => {
    const s = suggestionsFor({ stage: 'pipeline' });
    expect(s[0]).toEqual({ label: 'What should I follow up on?', prompt: 'What should I follow up on this week?' });
    expect(s.map((x) => x.label)).toContain('Draft a follow-up');
    expect(s.find((x) => x.label === 'Draft a follow-up')!.fill).toBe(true);
  });

  it('offers a note and next steps for a selected application', () => {
    const s = suggestionsFor({ stage: 'pipeline', item: { kind: 'application', id: 'demo-labs-frontend', label: 'Demo Labs Frontend' } });
    expect(s.map((x) => x.label)).toEqual(['What next?', 'Add a note', 'Draft a follow-up']);
    expect(s[1]).toEqual({ label: 'Add a note', prompt: 'Add a note to application demo-labs-frontend: ', fill: true });
  });

  it('drafts to and updates a selected contact in Outreach', () => {
    const s = suggestionsFor({ stage: 'outreach', item: { kind: 'contact', id: 'c-1', label: 'Sam Rivera' } });
    expect(s.map((x) => x.label)).toEqual(['Draft a follow-up', 'Update this contact', 'Send the follow-up to Sam Rivera']); // assistant-full-coverage C4: a user-gated send
    expect(s[0]!.prompt).toBe('Draft a follow-up to Sam Rivera');
    expect(s[1]!.fill).toBe(true);
    expect(suggestionsFor({ stage: 'outreach' }).map((x) => x.label)).toContain('What should I follow up on?');
  });

  it('explains and answers a selected reply in Inbox', () => {
    const s = suggestionsFor({ stage: 'inbox', item: { kind: 'reply', id: 'r-1', label: 'Riley Chen' } });
    expect(s.map((x) => x.label)).toEqual(['What does this reply mean?', 'Draft an answer']);
    expect(s[1]!.prompt).toBe('Draft a follow-up to Riley Chen answering their reply');
    expect(suggestionsFor({ stage: 'inbox' })[0]!.label).toBe('Which replies need me?');
  });

  it('labels the new read tools', () => {
    expect(toolLabel('pipeline.overview')).toBe('Read your pipeline');
    expect(toolLabel('contacts.get')).toBe('Read a contact');
    expect(toolLabel('outreach.list')).toBe('Read your outreach emails');
    expect(toolLabel('inbox.list')).toBe('Read your inbox');
    expect(toolLabel('inbox.get')).toBe('Read a reply');
  });
});

describe('an applied draft card', () => {
  it('says the draft is saved and links to it in Outreach, never anywhere else', () => {
    expect(cardDone(card())).toBeNull();
    expect(cardDone(card({ status: 'applied', done: 'Draft saved, open Outreach to review and send', link: '#/outreach/email/e-1' }))).toEqual({
      text: 'Draft saved, open Outreach to review and send',
      href: '#/outreach/email/e-1',
    });
    // Only an in-app Outreach link: anything else is dropped (the text stays).
    for (const link of ['https://evil.example.com', 'javascript:alert(1)', '#/settings', '//evil.example.com']) {
      expect(cardDone(card({ status: 'applied', done: 'Draft saved', link }))).toEqual({ text: 'Draft saved', href: null });
    }
  });
});

describe('a contact in Outreach', () => {
  it('shows the role and the company', () => {
    expect(contactLine({ role: 'Recruiter', company: 'Demo Labs' })).toBe('Recruiter · Demo Labs');
    expect(contactLine({ role: '', company: 'Demo Labs' })).toBe('Demo Labs');
    expect(contactLine({ role: 'Recruiter' })).toBe('Recruiter');
    expect(contactLine({ role: '' })).toBe('contact');
  });
});

// ------------------------------------------------------------------ the panel

const STATUS = { available: true, provider: 'api', plan: null, can_connect: false, usage: { used: 1, cap: 60, day: '2026-12-08' }, web: { search: true, fetch: true } };
const q = <T extends HTMLElement = HTMLElement>(el: Element, testid: string) => deep<T>(el.shadowRoot!, `[data-testid="${testid}"]`);

function viewport(wide: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation((m: string) => ({ matches: wide && m.includes('min-width'), media: m, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList);
}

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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('hud-assistant with a draft card', () => {
  it('shows the draft in full, then "Draft saved" with an Open Outreach link after Accept, and refreshes Outreach', async () => {
    const f = fakeFetch({
      'GET /api/assistant/status': () => STATUS,
      'GET /api/assistant/threads': () => ({ threads: [{ id: 't-1', title: 'x', updated_ms: 1, count: 2 }] }),
      'GET /api/assistant/threads/t-1': () => ({ id: 't-1', title: 'x', messages: [{ role: 'user', content: 'draft' }, { role: 'assistant', content: 'Here.', session: 'as-1', actions: [card()], web: [], tools: [], notes: [] }] }),
      'POST /api/assistant/accept': () => ({
        applied: ['a1'],
        actions: [card({ status: 'applied', can_undo: true, done: 'Draft saved, open Outreach to review and send', link: '#/outreach/email/e-1' })],
        profile_can_undo: false,
      }),
      'GET /api/outreach': () => ({ contacts: [], emails: [], replies: [], due_follow_ups: [], sent_today: 0, unseen_replies: 0, settings: {} }),
      'GET /api/applications': () => [],
    });
    const el = await mount();
    await until(() => expect(q(el, 'assistant-accept')).not.toBeNull());
    const adds = deep(el.shadowRoot!, '.adds')!;
    expect(getComputedStyle(adds).whiteSpace).toBe('pre-wrap');
    expect(q(el, 'assistant-accept')!.getAttribute('aria-label')).toBe('Save the draft: Draft a follow-up to Sam Rivera');
    expect(q(el, 'assistant-accept')!.textContent).toContain('Save draft');
    q(el, 'assistant-accept')!.click();
    await until(() => expect(q(el, 'assistant-card-done')).not.toBeNull());
    expect(q(el, 'assistant-card-done')!.textContent).toContain('Draft saved, open Outreach to review and send');
    const open = q<HTMLAnchorElement>(el, 'assistant-card-open')!;
    expect(open.getAttribute('href')).toBe('#/outreach/email/e-1');
    expect(open.textContent!.trim()).toBe('Open the draft');
    expect(open.getAttribute('aria-label')).toBe('Open the draft in Outreach: Draft a follow-up to Sam Rivera');
    await until(() => expect(f.calls.some((c) => c.method === 'GET' && c.path === '/api/outreach')).toBe(true));
    expect(f.calls.filter((c) => c.path.startsWith('/api/') && c.path.includes('/send')).map((c) => c.path)).toEqual([]);
  });
});

describe('UX review round 1', () => {
  it('a blocked contact update says how to fix it in Outreach (there is no edit there)', () => {
    expect(blockedHint(card({ name: 'contact.update' }))).toBe('If it is true, delete the contact in Outreach and add it again with the new details.');
    expect(blockedHint(card({ name: 'profile.add' }))).toBe('You can still type it by hand if it is true.');
  });

  it('says a saved draft still needs sending', () => {
    // As the server returns them after the accept: applied, with Undo.
    const draft = card({ id: 'a1', status: 'applied', can_undo: true });
    const note = card({ id: 'a2', name: 'application.add_note', area: 'pipeline', status: 'applied', can_undo: true });
    expect(acceptAnnouncement([draft], ['a1'])).toBe('Draft saved. Review and send it in Outreach. Undo is on the card.');
    expect(acceptAnnouncement([note], ['a2'])).toBe('Applied. Undo is on the card.');
    expect(acceptAnnouncement([draft, note], ['a1', 'a2'])).toBe('Applied 2 changes, including 1 draft to send in Outreach. Undo is on each card.');
    // A mission rebuild has no Undo, and says the resume rebuilds (merged with add-assistant 7.1).
    const rebuild = card({ id: 'a3', name: 'mission.rebuild', area: 'missions', status: 'applied', can_undo: false });
    expect(acceptAnnouncement([rebuild], ['a3'], ['run-1'])).toBe('Applied. The resume rebuilds.');
  });

  it('names the sender only when they are a contact', () => {
    expect(suggestionsFor({ stage: 'inbox', item: { kind: 'reply', id: 'r-1', label: '' } }).map((x) => x.label)).toEqual(['What does this reply mean?', 'Draft an answer']);
    expect(suggestionsFor({ stage: 'inbox', item: { kind: 'reply', id: 'r-1', label: '' } })[0]!.prompt).toBe('What does this reply mean, and what should I do?');
  });
});
