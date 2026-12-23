import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Letter, LettersOverview, OutreachOverview, Recommender } from '../../lib/outreach-api';
import { outreachStore } from '../../lib/outreach-store';
import { toasts } from '../../lib/toast';
import { deep, fakeFetch, until } from '../../../test/fake-fetch';
import './hud-stage-letters';

const rec: Recommender = { id: 'r1', name: 'Avery Demo', title: 'Engineering Manager', org: 'Example Labs', email: 'avery@example.com', relationship: 'manager', known_since: '2023', notes: '', evidence: [] };
const letter = (over: Partial<Letter> = {}): Letter => ({
  id: 'lor-1',
  recommender_id: 'r1',
  app_id: null,
  addressee: 'To the hiring team',
  body: 'To the hiring team,\n\nI recommend Jordan Sample.\n\nAvery Demo',
  status: 'draft',
  created_ms: 1,
  updated_ms: 2,
  sent_for_review_ms: null,
  approved_ms: null,
  polished: false,
  pdf: null,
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
type Stage = HTMLElement & { route: readonly string[]; updateComplete: Promise<boolean> };

function routes(letters: Letter[]) {
  const over: LettersOverview = { recommenders: [rec], letters, candidate_name: 'Jordan Sample' };
  return fakeFetch({
    'GET /api/letters': () => over,
    'GET /api/profile/bullets': () => [],
    'GET /api/applications': () => [],
    'GET /api/outreach': () => outreach,
  });
}
async function mount(route: string[] = []): Promise<Stage> {
  const el = document.createElement('hud-stage-letters') as Stage;
  el.route = route;
  document.body.append(el);
  await until(() => expect(q(el, 'letter-generate')).not.toBeNull());
  return el;
}
const q = <T extends HTMLElement = HTMLElement>(el: Element, testid: string) => deep<T>(el.shadowRoot!, `[data-testid="${testid}"]`);
const openFirst = async (el: Stage) => {
  deep<HTMLButtonElement>(el.shadowRoot!, '.letter-item')!.click();
  await until(() => expect(q(el, 'letter-copy')).not.toBeNull());
};

let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  outreachStore.reset();
  toasts.clear();
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true, writable: true });
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  history.replaceState(null, '', '#letters');
});
afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('Letters: Copy (design D14)', () => {
  it('sits in the editor action row before Open PDF, with the draft wording until approved', async () => {
    routes([letter()]);
    const el = await mount();
    await openFirst(el);
    const c = q(el, 'letter-copy')!;
    expect(c.getAttribute('item-title')).toBe('Recommendation from Avery Demo');
    expect(c.getAttribute('draft')).toBe('approval');
    expect(c.closest('.actions')?.querySelector('[data-testid="letter-render"]')).not.toBeNull();
  });

  it('copies the textarea value and adds " (unsaved changes included)" when the body is dirty; nothing is saved', async () => {
    const f = routes([letter()]);
    const el = await mount();
    await openFirst(el);
    const body = q<HTMLTextAreaElement>(el, 'letter-body')!;
    body.value = 'To the hiring team,\n\nI strongly recommend Jordan Sample.   \r\n';
    body.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    await (el as unknown as { updateComplete: Promise<boolean> }).updateComplete;
    const before = f.calls.length;
    expect(await (q(el, 'letter-copy') as unknown as { copy: () => Promise<boolean> }).copy()).toBe(true);
    expect(writeText).toHaveBeenCalledWith('To the hiring team,\n\nI strongly recommend Jordan Sample.');
    expect(toasts.list().at(-1)!.message).toBe('Copied draft (not approved yet): Recommendation from Avery Demo (unsaved changes included)');
    expect(f.calls.slice(before).filter((c) => c.method !== 'GET')).toEqual([]);
  });

  it('an approved letter says "Copied: Recommendation from Avery Demo"', async () => {
    routes([letter({ status: 'approved', approved_ms: 3 })]);
    const el = await mount();
    await openFirst(el);
    await (q(el, 'letter-copy') as unknown as { copy: () => Promise<boolean> }).copy();
    expect(toasts.list().at(-1)!.message).toBe('Copied: Recommendation from Avery Demo');
  });
});

describe('Letters: #/letters/letter/{id}[/approve] (design D8)', () => {
  it('opens the letter with focus on its heading, then the hash becomes #letters', async () => {
    routes([letter()]);
    history.replaceState(null, '', '#/letters/letter/lor-1');
    const el = await mount(['letter', 'lor-1']);
    await until(() => expect(q(el, 'letter-copy')).not.toBeNull());
    await until(() => expect(el.shadowRoot!.activeElement?.id).toBe('h-letter'));
    expect(location.hash).toBe('#letters');
  });

  it('/approve focuses Approve without arming its confirm', async () => {
    routes([letter({ status: 'sent_for_review', sent_for_review_ms: 2 })]);
    const el = await mount(['letter', 'lor-1', 'approve']);
    await until(() => expect(el.shadowRoot!.activeElement?.getAttribute('data-testid')).toBe('letter-approve'));
    expect(q(el, 'letter-approve-confirm')).toBeNull();
  });

  it('an unknown id: "That letter no longer exists"', async () => {
    routes([letter()]);
    await mount(['letter', 'lor-gone']);
    await until(() => expect(toasts.list().at(-1)?.message).toBe('That letter no longer exists'));
    expect(location.hash).toBe('#letters');
  });

  it('a later route change opens the linked letter', async () => {
    routes([letter()]);
    const el = await mount();
    el.route = ['letter', 'lor-1'];
    await until(() => expect(q(el, 'letter-copy')).not.toBeNull());
  });
});
