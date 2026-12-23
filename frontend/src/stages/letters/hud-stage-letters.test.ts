import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Letter, LettersOverview, OutreachOverview, Recommender } from '../../lib/outreach-api';
import { outreachStore } from '../../lib/outreach-store';
import { deep, deepAll, fakeFetch, until } from '../../../test/fake-fetch';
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
const bullets = [
  { id: 'exp/0/b/0', section: 'Senior Data Analyst · Northwind Analytics', text: 'Led the SSR migration' },
  { id: 'exp/0/b/1', section: 'Senior Data Analyst · Northwind Analytics', text: 'Built the design system' },
];
const apps = [{ id: 'acme', job: 'Acme Senior Frontend', status: 'applied' }];
const outreach = (configured: boolean): OutreachOverview => ({
  contacts: [],
  emails: [],
  replies: [],
  due_follow_ups: [],
  sent_today: 0,
  unseen_replies: 0,
  settings: { email: configured ? 'jordan.sample@example.com' : null, from_name: '', daily_cap: 20, follow_up_days: 5, configured, polish_available: false, last_check_ms: null, last_error: null },
});
const q = <T extends HTMLElement = HTMLElement>(el: Element, testid: string) => deep<T>(el.shadowRoot!, `[data-testid="${testid}"]`);

function routes(over: LettersOverview, extra: Record<string, (b: unknown) => unknown> = {}) {
  return fakeFetch({
    'GET /api/letters': () => over,
    'GET /api/profile/bullets': () => bullets,
    'GET /api/applications': () => apps,
    'GET /api/outreach': () => outreach(true),
    ...extra,
  });
}

async function mount() {
  const el = document.createElement('hud-stage-letters');
  document.body.append(el);
  await until(() => expect(q(el, 'letter-generate')).not.toBeNull());
  return el;
}

/** Visible .btn.primary in the Letter panel (the audit probe: at most one). */
function primaries(el: Element): HTMLElement[] {
  const panel = deep(el.shadowRoot!, '#letter-panel')!;
  // The one call to action: a primary, or a solid intent (button-intents: Approve is solid green).
  return [...panel.querySelectorAll<HTMLElement>('.btn.primary, .btn.solid')].filter((b) => !b.hidden && !b.closest('[hidden]'));
}

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  outreachStore.reset();
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('hud-stage-letters', () => {
  it('is the Letters view: Draft letter is disabled and says why until a recommender exists', async () => {
    routes({ recommenders: [], letters: [], candidate_name: 'Jordan' });
    const el = await mount();
    expect(el.getAttribute('data-testid')).toBe('view-letters');
    const gen = q<HTMLButtonElement>(el, 'letter-generate')!;
    expect(gen.disabled).toBe(true);
    expect(gen.title).toMatch(/Add a recommender first/);
    expect(deepAll(el.shadowRoot!, '[data-testid="evidence"] input[type=checkbox]')).toHaveLength(2);
  });

  it('saving a recommender sends the evidence ticked and selects them for the next letter', async () => {
    let saved: Recommender | null = null;
    const f = routes(
      { recommenders: [], letters: [], candidate_name: 'Jordan' },
      {
        'POST /api/recommenders': (b) => {
          saved = { id: 'r9', ...(b as Omit<Recommender, 'id'>) };
          return saved;
        },
      },
    );
    f.set('GET /api/letters', () => ({ recommenders: saved ? [saved] : [], letters: [], candidate_name: 'Jordan' }));
    const el = await mount();
    const set = (id: string, v: string) => {
      const input = q<HTMLInputElement>(el, id)!;
      input.value = v;
      input.dispatchEvent(new Event('input'));
    };
    set('rec-name', 'Sam Lee');
    set('rec-email', 'sam@example.org');
    set('rec-title', 'CTO');
    set('rec-org', 'Example');
    set('rec-relationship', 'my manager');
    set('rec-since', '2022');
    const box = deepAll<HTMLInputElement>(el.shadowRoot!, '[data-testid="evidence"] input[type=checkbox]')[1]!;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    q(el, 'rec-save')!.click();
    await until(() => expect(q(el, 'recommenders')!.textContent).toContain('Sam Lee'));
    const body = f.calls.find((c) => c.method === 'POST' && c.path === '/api/recommenders')!.body as Recommender;
    expect(body.evidence).toEqual(['exp/0/b/1']);
    await until(() => expect(q<HTMLSelectElement>(el, 'letter-rec')!.value).toBe('r9'));
  });

  it('an existing draft for the same recommender and job is opened, never duplicated; one primary at most', async () => {
    const f = routes({ recommenders: [rec], letters: [letter], candidate_name: 'Jordan' });
    const el = await mount();
    q<HTMLSelectElement>(el, 'letter-app')!.value = 'acme';
    q<HTMLSelectElement>(el, 'letter-app')!.dispatchEvent(new Event('sl-change'));
    await until(() => expect(q(el, 'letter-generate')!.textContent).toContain('Open draft'));
    expect(q(el, 'letter-generate')!.classList.contains('primary')).toBe(false);
    q(el, 'letter-generate')!.click();
    await until(() => expect(q<HTMLTextAreaElement>(el, 'letter-body')?.value).toBe('I recommend Jordan.'));
    expect(f.calls.some((c) => c.path === '/api/letters/generate')).toBe(false);
    expect(primaries(el).length).toBeLessThanOrEqual(1);
  });

  it('approve is behind one armed confirm on its own row with Cancel; arming Send disarms Approve', async () => {
    const f = routes({ recommenders: [rec], letters: [letter], candidate_name: 'Jordan' }, { 'PATCH /api/letters/lor-1': () => letter });
    const el = await mount();
    deep(el.shadowRoot!, '[data-letter-id="lor-1"]')!.click();
    await until(() => expect(q(el, 'letter-approve')).not.toBeNull());
    q(el, 'letter-approve')!.click();
    await until(() => expect(q(el, 'letter-approve-confirm')).not.toBeNull());
    expect(q(el, 'letter-approve-confirm')!.textContent).toContain('Confirm: Alex Kim reviewed and approved this exact text');
    const row = q(el, 'letter-approve-confirm')!.closest('.confirm-row')!;
    expect([...row.querySelectorAll('button')].map((b) => b.dataset.testid)).toEqual(['letter-cancel', 'letter-approve-confirm']);
    expect(primaries(el)).toHaveLength(1);
    expect(f.calls.some((c) => c.path === '/api/letters/lor-1/approve')).toBe(false);

    q(el, 'letter-send')!.click();
    await until(() => expect(q(el, 'letter-send-confirm')).not.toBeNull());
    expect(q(el, 'letter-approve-confirm')).toBeNull();
    expect(q(el, 'letter-send-confirm')!.textContent).toContain('Confirm: email the draft to alex@northwind.example');
    q(el, 'letter-cancel')!.click();
    await until(() => expect(q(el, 'letter-send-confirm')).toBeNull());
    expect(f.calls.some((c) => c.path === '/api/letters/lor-1/send')).toBe(false);
  });

  it('confirming approval sends the version of the text shown, then renders the final PDF', async () => {
    let approved = false;
    const f = routes(
      { recommenders: [rec], letters: [letter], candidate_name: 'Jordan' },
      {
        'PATCH /api/letters/lor-1': () => letter,
        'POST /api/letters/lor-1/approve': () => {
          approved = true;
          return { ...letter, status: 'approved', approved_ms: 3 };
        },
        'POST /api/letters/lor-1/render': () => ({ letter: { ...letter, status: 'approved' }, watermarked: false }),
      },
    );
    f.set('GET /api/letters', () => ({ recommenders: [rec], letters: [approved ? { ...letter, status: 'approved', approved_ms: 3 } : letter], candidate_name: 'Jordan' }));
    const el = await mount();
    deep(el.shadowRoot!, '[data-letter-id="lor-1"]')!.click();
    await until(() => expect(q(el, 'letter-approve')).not.toBeNull());
    q(el, 'letter-approve')!.click();
    await until(() => expect(q(el, 'letter-approve-confirm')).not.toBeNull());
    q(el, 'letter-approve-confirm')!.click();
    await until(() => expect(q(el, 'letter-status')!.textContent!.trim()).toBe('Approved'));
    expect(f.calls.find((c) => c.path === '/api/letters/lor-1/approve')!.body).toEqual({ confirm: true, version: 2 });
    await until(() => expect(q(el, 'letter-state')!.textContent).toContain('final'));
    expect(q<HTMLIFrameElement>(el, 'letter-preview')!.getAttribute('src')).toMatch(/^\/letters\/lor-1\/pdf\?v=\d+/);
    const render = f.calls.find((c) => c.path === '/api/letters/lor-1/render')!;
    expect((render.body as { date: string }).date).toMatch(/\d{4}$/);
  });

  it('Send for review is disabled with the reason while Gmail is not connected', async () => {
    const f = routes({ recommenders: [rec], letters: [letter], candidate_name: 'Jordan' });
    f.set('GET /api/outreach', () => outreach(false));
    const el = await mount();
    deep(el.shadowRoot!, '[data-letter-id="lor-1"]')!.click();
    await until(() => expect(q<HTMLButtonElement>(el, 'letter-send')?.getAttribute('aria-disabled')).toBe('true'));
    expect(q(el, 'letter-send')!.title).toMatch(/Connect Gmail/);
  });

  it('a recommender with only name and email is refused on the client: an error on each missing field, no request, no Retry (audit a5-2)', async () => {
    const f = routes({ recommenders: [], letters: [], candidate_name: 'Jordan' });
    const el = await mount();
    for (const id of ['rec-name', 'rec-email', 'rec-title', 'rec-org', 'rec-relationship', 'rec-since']) {
      expect(q(el, id)!.getAttribute('aria-required')).toBe('true');
    }
    expect(q(el, 'rec-notes')!.getAttribute('aria-required')).not.toBe('true');
    const set = (id: string, v: string) => {
      const input = q<HTMLInputElement>(el, id)!;
      input.value = v;
      input.dispatchEvent(new Event('input'));
    };
    set('rec-name', 'Sam Lee');
    set('rec-email', 'sam@example.org');
    q(el, 'rec-save')!.click();
    await until(() => expect(q(el, 'rec-title')!.getAttribute('aria-invalid')).toBe('true'));
    for (const id of ['rec-org', 'rec-relationship', 'rec-since']) expect(q(el, id)!.getAttribute('aria-invalid')).toBe('true');
    expect(q(el, 'rec-name')!.getAttribute('aria-invalid')).toBe('false');
    const describedBy = q(el, 'rec-title')!.getAttribute('aria-describedby')!;
    expect(deep(el.shadowRoot!, `#${describedBy}`)!.textContent).toMatch(/title/i);
    expect(f.calls.some((c) => c.path === '/api/recommenders')).toBe(false);
    expect(deep(el.shadowRoot!, '.retry')).toBeNull();
    await until(() => expect((el.shadowRoot!.activeElement as HTMLElement | null)?.id).toBe('rec-title'));
  });

  it('a field the server still refuses lands on that field, without Retry', async () => {
    routes({ recommenders: [], letters: [], candidate_name: 'Jordan' }, { 'POST /api/recommenders': () => ({ status: 400, body: { error: 'organization is required' } }) });
    const el = await mount();
    const set = (id: string, v: string) => {
      const input = q<HTMLInputElement>(el, id)!;
      input.value = v;
      input.dispatchEvent(new Event('input'));
    };
    set('rec-name', 'Sam Lee');
    set('rec-email', 'sam@example.org');
    set('rec-title', 'CTO');
    set('rec-org', 'Example');
    set('rec-relationship', 'my manager');
    set('rec-since', '2022');
    q(el, 'rec-save')!.click();
    await until(() => expect(q(el, 'rec-org')!.getAttribute('aria-invalid')).toBe('true'));
    expect(deep(el.shadowRoot!, '.retry')).toBeNull();
  });

  it('empty recommender fields leave no dangling separators (audit a5-4)', async () => {
    const bare: Recommender = { ...rec, title: '', org: '', relationship: '', known_since: '' };
    routes({ recommenders: [bare], letters: [], candidate_name: 'Jordan' });
    const el = await mount();
    const item = deep(el.shadowRoot!, '[data-rec-id="r1"]')!;
    expect(item.textContent).not.toMatch(/·\s*,|,\s*$|·\s*since\s*$|since\s*$/m);
    expect(item.textContent).not.toContain('since');
    // The picker: the name, with no org suffix when the org is empty (polish G5 sl-select).
    const opt = q(el, 'letter-rec')!.querySelector('sl-option')!;
    expect(opt.textContent!.trim()).toBe('Alex Kim');
    expect(opt.querySelector('[slot="suffix"]')).toBeNull();
  });

  it('Send for review without Gmail says why in visible text, with a link to Connections (audit a5-7)', async () => {
    const f = routes({ recommenders: [rec], letters: [letter], candidate_name: 'Jordan' });
    f.set('GET /api/outreach', () => outreach(false));
    const el = await mount();
    deep(el.shadowRoot!, '[data-letter-id="lor-1"]')!.click();
    await until(() => expect(q(el, 'letter-send')?.getAttribute('aria-disabled')).toBe('true'));
    const send = q(el, 'letter-send')!;
    const help = deep(el.shadowRoot!, `#${send.getAttribute('aria-describedby')}`)!;
    expect(help.textContent).toMatch(/Connect Gmail/);
    const link = help.querySelector<HTMLAnchorElement>('a[href="#settings-connections-gmail"]');
    expect(link).not.toBeNull();
    send.click();
    expect(q(el, 'letter-send-confirm')).toBeNull();
  });

  it('a failed load offers Retry', async () => {
    let fail = true;
    routes({ recommenders: [], letters: [], candidate_name: 'Jordan' }, { 'GET /api/letters': () => (fail ? { status: 500, body: { error: 'db locked' } } : { recommenders: [], letters: [], candidate_name: 'P' }) });
    const el = document.createElement('hud-stage-letters');
    document.body.append(el);
    await until(() => expect(deep(el.shadowRoot!, 'hud-error[variant="block"]')).not.toBeNull());
    fail = false;
    deep(el.shadowRoot!, 'hud-error[variant="block"]')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(q(el, 'letter-generate')).not.toBeNull());
  });
});
