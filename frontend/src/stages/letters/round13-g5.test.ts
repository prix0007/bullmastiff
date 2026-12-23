// Round 13, group 5 (b5-3): after Draft letter, focus goes to the letter's heading (it carries the
// status pill), the panel scrolls to its top and "Draft, not approved" is announced, like the
// generator's a5-3 fix. Focus no longer lands in the body textarea further down.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Letter, LettersOverview, OutreachOverview, Recommender } from '../../lib/outreach-api';
import { outreachStore } from '../../lib/outreach-store';
import { deep, fakeFetch, until } from '../../../test/fake-fetch';
import './hud-stage-letters';

const rec: Recommender = { id: 'r1', name: 'Alex Kim', title: 'Engineering Manager', org: 'Northwind Analytics', email: 'alex@northwind.example', relationship: 'manager', known_since: '2023', notes: 'mentored', evidence: ['exp/0/b/0'] };
const letter: Letter = {
  id: 'lor-1',
  recommender_id: 'r1',
  app_id: 'acme',
  addressee: 'Dear Acme Hiring Committee',
  body: 'I recommend Jordan.',
  status: 'draft',
  created_ms: 1,
  updated_ms: 2,
  sent_for_review_ms: null,
  approved_ms: null,
  polished: false,
  pdf: null,
};
const outreach: OutreachOverview = {
  contacts: [],
  emails: [],
  replies: [],
  due_follow_ups: [],
  sent_today: 0,
  unseen_replies: 0,
  settings: { email: 'jordan.sample@example.com', from_name: '', daily_cap: 20, follow_up_days: 5, configured: true, polish_available: false, last_check_ms: null, last_error: null },
};

function routes(get: () => LettersOverview, extra: Record<string, (b: unknown) => unknown> = {}) {
  return fakeFetch({
    'GET /api/letters': get,
    'GET /api/profile/bullets': () => [],
    'GET /api/applications': () => [{ id: 'acme', job: 'Acme Senior Frontend', status: 'applied' }],
    'GET /api/outreach': () => outreach,
    ...extra,
  });
}

const q = <T extends HTMLElement = HTMLElement>(el: Element, sel: string) => deep<T>(el.shadowRoot!, sel);
const focused = (el: Element) => el.shadowRoot!.activeElement as HTMLElement | null;

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  outreachStore.reset();
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('round 13 g5 (b5-3): Letters after Draft letter', () => {
  it('a new draft focuses the letter heading (tabindex -1), not the body, and says "Draft, not approved"', async () => {
    let made = false;
    routes(() => ({ recommenders: [rec], letters: made ? [letter] : [], candidate_name: 'Jordan' }), {
      'POST /api/letters/generate': () => {
        made = true;
        return letter;
      },
    });
    const el = document.createElement('hud-stage-letters');
    document.body.append(el);
    await until(() => expect(q<HTMLButtonElement>(el, '[data-testid="letter-generate"]')?.disabled).toBe(false));
    q(el, '[data-testid="letter-generate"]')!.click();
    await until(() => expect(q(el, '[data-testid="letter-body"]')).not.toBeNull());
    const h = q(el, '#h-letter')!;
    expect(h.getAttribute('tabindex')).toBe('-1');
    await until(() => expect(focused(el)).toBe(h));
    expect(h.textContent).toMatch(/draft/i);
    await until(() => expect(document.getElementById('sr-status')!.textContent).toMatch(/Draft, not approved/));
  });

  it('Open draft (an existing draft) also lands on the heading and says it is not approved', async () => {
    routes(() => ({ recommenders: [rec], letters: [letter], candidate_name: 'Jordan' }));
    const el = document.createElement('hud-stage-letters');
    document.body.append(el);
    await until(() => expect(q(el, '[data-testid="letter-generate"]')).not.toBeNull());
    const app = q<HTMLSelectElement>(el, '[data-testid="letter-app"]')!;
    app.value = 'acme';
    app.dispatchEvent(new Event('sl-change'));
    await until(() => expect(q(el, '[data-testid="letter-generate"]')!.textContent).toContain('Open draft'));
    q(el, '[data-testid="letter-generate"]')!.click();
    await until(() => expect(focused(el)).toBe(q(el, '#h-letter')));
    await until(() => expect(document.getElementById('sr-status')!.textContent).toMatch(/Draft, not approved/));
  });
});
