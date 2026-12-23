import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Letter, LettersOverview, OutreachOverview, Recommender } from '../../lib/outreach-api';
import { toasts } from '../../lib/toast';
import { deep, fakeFetch, until } from '../../../test/fake-fetch';
import { assistantContext, setAssistantStage } from '../../lib/assistant-context';
import { unsavedItems } from '../../lib/assistant-unsaved';
import './hud-stage-letters';

// remove-ask-claude-entry-points: the Letters editor has no Ask Claude or Suggest edits; the open
// letter is the assistant's context, and an assistant rewrite (letter.update_draft) shows here.

const rec: Recommender = { id: 'rec-1', name: 'Alex Demo', title: 'Engineering lead', org: 'Demo Robotics', email: 'alex@demo.example.com', relationship: 'manager', known_since: '2023', notes: '', evidence: ['exp/0/b/0'] };
const BODY = 'Dear Demo Robotics Hiring Committee,\n\nI am writing to recommend Jordan Sample for the Frontend role at Demo Robotics.\n\nSincerely,\nAlex Demo';
const NEW_BODY = BODY.replace('I am writing to recommend', 'I recommend');
const letter = (over: Partial<Letter> = {}): Letter => ({
  id: 'lor-3',
  recommender_id: 'rec-1',
  app_id: 'app-12',
  addressee: 'Dear Demo Robotics Hiring Committee',
  body: BODY,
  status: 'approved',
  created_ms: 1,
  updated_ms: 1765100000000,
  sent_for_review_ms: null,
  approved_ms: 1765100000000,
  polished: false,
  pdf: 'letters/lor-3.pdf',
  ...over,
});
const outreach: OutreachOverview = {
  contacts: [],
  emails: [],
  replies: [],
  due_follow_ups: [],
  sent_today: 0,
  unseen_replies: 0,
  settings: { email: null, from_name: '', daily_cap: 20, follow_up_days: 5, configured: false, polish_available: false, last_check_ms: null, last_error: null },
};

function server() {
  const st = { letter: letter() };
  const f = fakeFetch({
    'GET /api/letters': (): LettersOverview => ({ recommenders: [rec], letters: [st.letter], candidate_name: 'Jordan Sample' }),
    'GET /api/profile/bullets': () => [{ id: 'exp/0/b/0', section: 'Frontend Engineer · Demo Robotics', text: 'Rebuilt the checkout flow' }],
    'GET /api/applications': () => [{ id: 'app-12', job: 'Frontend Engineer · Demo Robotics', status: 'applied' }],
    'GET /api/outreach': () => outreach,
    'PATCH /api/letters/lor-3': (b) => {
      st.letter = { ...st.letter, ...(b as Partial<Letter>), updated_ms: st.letter.updated_ms + 1 };
      return st.letter;
    },
  });
  return { f, st };
}

const q = <T extends HTMLElement = HTMLElement>(el: Element, testid: string) => deep<T>(el.shadowRoot!, `[data-testid="${testid}"]`);

async function openLetter() {
  setAssistantStage('letters');
  const el = document.createElement('hud-stage-letters');
  document.body.append(el);
  await until(() => expect(deep(el.shadowRoot!, '[data-letter-id="lor-3"]')).not.toBeNull());
  deep<HTMLButtonElement>(el.shadowRoot!, '[data-letter-id="lor-3"]')!.click();
  await until(() => expect(q(el, 'letter-body')).not.toBeNull());
  return el;
}

beforeEach(() => {
  toasts.clear();
  vi.spyOn(window, 'matchMedia').mockImplementation((m: string) => ({ matches: m.includes('min-width'), media: m, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList);
});

afterEach(() => {
  document.body.innerHTML = '';
  assistantContext.set({ stage: null, item: null });
});

describe('Letters: the assistant is the one way to ask Claude', () => {
  it('the letter actions have no Ask Claude or Suggest edits, and there is no improve panel', async () => {
    server();
    const el = await openLetter();
    expect(q(el, 'letter-ask-claude')).toBeNull();
    expect(q(el, 'letter-suggest-edits')).toBeNull();
    expect(deep(el.shadowRoot!, 'hud-improve-panel')).toBeNull();
    expect(el.shadowRoot!.textContent).not.toMatch(/Ask Claude|Suggest edits/);
  });

  it('opening a letter makes it the assistant context; closing it clears the item', async () => {
    server();
    const el = await openLetter();
    expect(assistantContext.get()).toMatchObject({ stage: 'letters', item: { kind: 'letter', id: 'lor-3', label: 'Alex Demo → Frontend Engineer · Demo Robotics' } });
    el.remove();
  });

  it('unsaved edits mark the letter, so the assistant holds its cards; a save clears the mark', async () => {
    server();
    const el = await openLetter();
    expect(unsavedItems.get().has('letter:lor-3')).toBe(false);
    const body = q<HTMLTextAreaElement>(el, 'letter-body')!;
    body.value = `${BODY}\nEdited.`;
    body.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    await until(() => expect(unsavedItems.get().has('letter:lor-3')).toBe(true));
    q(el, 'letter-save')!.click();
    await until(() => expect(unsavedItems.get().has('letter:lor-3')).toBe(false));
    el.remove();
    expect([...unsavedItems.get()].some((k) => k.startsWith('letter:'))).toBe(false);
  });

  it('an assistant rewrite shows in an unchanged editor as a draft, and never replaces unsaved edits', async () => {
    const { st } = server();
    const el = await openLetter();
    st.letter = letter({ body: NEW_BODY, status: 'draft', approved_ms: null, pdf: null, updated_ms: 1765100005000 });
    window.dispatchEvent(new CustomEvent('hud-assistant-changed', { detail: { areas: ['letters'] } }));
    await until(() => expect(q<HTMLTextAreaElement>(el, 'letter-body')!.value).toBe(NEW_BODY));
    await until(() => expect(q(el, 'letter-status')!.textContent).toContain('Draft'));
    const body = q<HTMLTextAreaElement>(el, 'letter-body')!;
    body.value = 'My own words.';
    body.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    st.letter = letter({ body: BODY, status: 'draft', updated_ms: 1765100009000 });
    window.dispatchEvent(new CustomEvent('hud-assistant-changed', { detail: { areas: ['letters'] } }));
    await new Promise((r) => setTimeout(r, 50));
    expect(q<HTMLTextAreaElement>(el, 'letter-body')!.value).toBe('My own words.');
  });
});
