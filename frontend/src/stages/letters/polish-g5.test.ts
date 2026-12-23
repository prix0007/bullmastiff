import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Letter, LettersOverview, OutreachEmail, OutreachOverview, Recommender } from '../../lib/outreach-api';
import { outreachStore } from '../../lib/outreach-store';
import { deep, deepAll, fakeFetch, until } from '../../../test/fake-fetch';
import { outreachStyles } from '../../components/outreach-styles';
import { letterNextStep, statusLabel } from './logic';
import { emailStatusBadge } from '../outreach/logic';
import './hud-stage-letters';
import '../outreach/hud-stage-outreach';
import '../../components/hud-confirm-delete';

/** Polish G5 (outreach and letters): the control standards and the p4 audit findings. */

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
  { id: 'exp/1/b/0', section: 'Engineer · Globex', text: 'Shipped the billing page' },
];
const apps = [{ id: 'acme', job: 'Acme Senior Frontend', status: 'applied' }];
const NOW = Date.now();
const mailSettings = (configured: boolean, polish = false) => ({ email: configured ? 'jordan.sample@example.com' : null, from_name: '', daily_cap: 20, follow_up_days: 5, configured, polish_available: polish, last_check_ms: null, last_error: null });
const draft: OutreachEmail = { id: 'e1', app_id: 'acme', contact_id: 'c1', kind: 'initial', subject: 'Acme', body: 'Hi Jane,', attach_pdf: true, status: 'draft', created_ms: NOW, sent_ms: null, message_id: null, in_reply_to: null, error: null, polished: false };
const outreach = (configured: boolean, extra: Partial<OutreachOverview> = {}): OutreachOverview => ({
  contacts: [{ id: 'c1', app_id: 'acme', name: 'Jane Doe', email: 'jane@acme.example', role: 'Recruiter', added_ms: NOW }],
  emails: [],
  replies: [],
  due_follow_ups: [],
  sent_today: 0,
  unseen_replies: 0,
  settings: mailSettings(configured),
  ...extra,
});
const q = <T extends HTMLElement = HTMLElement>(el: Element, testid: string) => deep<T>(el.shadowRoot!, `[data-testid="${testid}"]`);

function letterRoutes(over: LettersOverview) {
  return fakeFetch({
    'GET /api/letters': () => over,
    'GET /api/profile/bullets': () => bullets,
    'GET /api/applications': () => apps,
    'GET /api/outreach': () => outreach(true),
  });
}
async function mountLetters() {
  const el = document.createElement('hud-stage-letters');
  document.body.append(el);
  await until(() => expect(q(el, 'letter-generate')).not.toBeNull());
  return el;
}
async function mountOutreach() {
  const el = document.createElement('hud-stage-outreach');
  document.body.append(el);
  await until(() => expect(q(el, 'contacts')?.textContent).toContain('jane@acme.example'));
  return el;
}

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  outreachStore.reset();
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('polish G5 logic', () => {
  it('p4-5: the letter editor has one primary action, the next step', () => {
    expect(letterNextStep({ status: 'draft', previewed: false, canSend: true })).toBe('render');
    expect(letterNextStep({ status: 'draft', previewed: true, canSend: true })).toBe('send');
    expect(letterNextStep({ status: 'draft', previewed: true, canSend: false })).toBe('approve');
    expect(letterNextStep({ status: 'sent_for_review', previewed: false, canSend: true })).toBe('approve');
    expect(letterNextStep({ status: 'approved', previewed: false, canSend: true })).toBe('render');
    expect(letterNextStep({ status: 'approved', previewed: true, canSend: true })).toBe('download');
  });

  it('p4-8: statuses read in sentence case with one badge variant each', () => {
    expect(statusLabel('sent_for_review')).toBe('Sent for review');
    expect(statusLabel('approved')).toBe('Approved');
    expect(emailStatusBadge('sent')).toEqual({ label: 'Sent', variant: 'success' });
    expect(emailStatusBadge('failed')).toEqual({ label: 'Failed', variant: 'danger' });
    expect(emailStatusBadge('draft')).toEqual({ label: 'Draft', variant: 'primary' });
  });

  it('the local spinner and native-control duplicates are gone from outreachStyles', () => {
    const t = outreachStyles.cssText;
    expect(t).not.toMatch(/@keyframes\s+spin/);
    expect(t).not.toMatch(/\.check input/);
    expect(t).not.toMatch(/(^|[\s,}])select[\s,{]/);
    expect(t).not.toMatch(/--focus-ring\)/);
  });
});

describe('polish G5 hud-confirm-delete', () => {
  it('p4-3: variant="outline" is the red outline at rest; armed is still the filled "Delete?"', async () => {
    const el = document.createElement('hud-confirm-delete');
    el.setAttribute('variant', 'outline');
    el.setAttribute('item', 'draft to Jane');
    document.body.append(el);
    await el.updateComplete;
    const btn = el.shadowRoot!.querySelector('button')!;
    expect(btn.classList.contains('danger')).toBe(true);
    expect(btn.classList.contains('rest')).toBe(false);
    btn.click();
    await el.updateComplete;
    expect(btn.classList.contains('armed')).toBe(true);
    // The app-wide confirm (p7-1): question, ghost Cancel, then the filled action last.
    expect(el.shadowRoot!.querySelector('.q')!.textContent).toBe('Delete?');
    const all = [...el.shadowRoot!.querySelectorAll('button')];
    expect(all[0]!.classList.contains('ghost')).toBe(true);
    expect(all.at(-1)).toBe(btn);
  });

  it('p4-3: icon-only has a tooltip (sl-tooltip with the name), not a title', async () => {
    const el = document.createElement('hud-confirm-delete');
    el.setAttribute('icon-only', '');
    el.setAttribute('item', 'contact Jane');
    document.body.append(el);
    await el.updateComplete;
    const btn = el.shadowRoot!.querySelector('button')!;
    expect(btn.hasAttribute('title')).toBe(false);
    expect(btn.getAttribute('aria-label')).toBe('Delete contact Jane');
    expect(btn.closest('sl-tooltip')?.getAttribute('content')).toBe('Delete contact Jane');
  });
});

describe('polish G5 Letters', () => {
  it('p4-1/p4-3: a recommender row puts its actions in .row-acts and its Delete is icon-only', async () => {
    letterRoutes({ recommenders: [rec], letters: [], candidate_name: 'P' });
    const el = await mountLetters();
    const item = deep(el.shadowRoot!, '[data-rec-id="r1"]')!;
    expect(item.classList.contains('split')).toBe(true);
    const acts = item.querySelector('.row-acts')!;
    expect(acts).not.toBeNull();
    expect(acts.querySelector('hud-confirm-delete')!.hasAttribute('icon-only')).toBe(true);
  });

  it('p4-4: Recommender and For are sl-selects (hoist) with the org as a suffix', async () => {
    letterRoutes({ recommenders: [rec], letters: [], candidate_name: 'P' });
    const el = await mountLetters();
    const r = q(el, 'letter-rec')!;
    expect(r.localName).toBe('sl-select');
    expect(r.hasAttribute('hoist')).toBe(true);
    const opt = r.querySelector('sl-option[value="r1"]')!;
    expect(opt.querySelector('[slot="suffix"]')!.textContent).toBe('Northwind Analytics');
    expect(q(el, 'letter-app')!.localName).toBe('sl-select');
    // The pick is made the Shoelace way (sl-change).
    const app = q(el, 'letter-app') as HTMLElement & { value: string };
    app.value = 'acme';
    app.dispatchEvent(new Event('sl-change'));
    await until(() => expect((el as unknown as { selApp: string }).selApp).toBe('acme'));
  });

  it('p4-7: evidence is grouped per role in .disclosure with a count; boxes are input.check without a title', async () => {
    letterRoutes({ recommenders: [], letters: [], candidate_name: 'P' });
    const el = await mountLetters();
    const groups = deepAll<HTMLDetailsElement>(el.shadowRoot!, '[data-testid="evidence"] details.disclosure');
    expect(groups).toHaveLength(2);
    expect(groups[0]!.open).toBe(true);
    expect(groups[0]!.querySelector('summary')!.textContent).toMatch(/Senior Data Analyst · Northwind Analytics[\s\S]*0 of 2/);
    const boxes = deepAll<HTMLInputElement>(el.shadowRoot!, '[data-testid="evidence"] input[type=checkbox]');
    expect(boxes).toHaveLength(3);
    for (const b of boxes) expect(b.classList.contains('check')).toBe(true);
    expect(deepAll(el.shadowRoot!, '[data-testid="evidence"] [title]')).toHaveLength(0);
    boxes[0]!.checked = true;
    boxes[0]!.dispatchEvent(new Event('change'));
    await until(() => expect(groups[0]!.querySelector('summary')!.textContent).toMatch(/1 of 2/));
  });

  it('p4-5/p4-8: the open letter shows one primary (Preview PDF first) and the status as an sl-badge', async () => {
    letterRoutes({ recommenders: [rec], letters: [letter], candidate_name: 'P' });
    const el = await mountLetters();
    deep(el.shadowRoot!, '[data-letter-id="lor-1"]')!.click();
    await until(() => expect(q(el, 'letter-body')).not.toBeNull());
    const panel = deep(el.shadowRoot!, '#letter-panel')!;
    const prim = [...panel.querySelectorAll<HTMLElement>('.btn.primary')].filter((b) => !b.hidden && !b.closest('[hidden]'));
    expect(prim.map((b) => b.dataset.testid)).toEqual(['letter-render']);
    const st = q(el, 'letter-status')!;
    expect(st.localName).toBe('sl-badge');
    expect(st.textContent!.trim()).toBe('Draft');
    expect(deep(el.shadowRoot!, '[data-letter-id="lor-1"] sl-badge')).not.toBeNull();
  });

  it('p4-3: the letter Delete in the editor is the outline variant', async () => {
    letterRoutes({ recommenders: [rec], letters: [letter], candidate_name: 'P' });
    const el = await mountLetters();
    deep(el.shadowRoot!, '[data-letter-id="lor-1"]')!.click();
    await until(() => expect(q(el, 'letter-delete')).not.toBeNull());
    expect(q(el, 'letter-delete')!.getAttribute('variant')).toBe('outline');
  });

  it('p4-9: one primary on the stage while the form and Draft letter are both shown', async () => {
    letterRoutes({ recommenders: [rec], letters: [], candidate_name: 'P' });
    const el = await mountLetters();
    expect(q(el, 'letter-generate')!.classList.contains('primary')).toBe(true);
    expect(q(el, 'rec-save')!.classList.contains('primary')).toBe(false);
  });
});

describe('polish G5 Outreach', () => {
  it('p4-4: the Application picker is an sl-select (hoist) with the status as a suffix', async () => {
    fakeFetch({ 'GET /api/outreach': () => outreach(true), 'GET /api/applications': () => apps });
    const el = await mountOutreach();
    const s = q(el, 'outreach-app')!;
    expect(s.localName).toBe('sl-select');
    expect(s.hasAttribute('hoist')).toBe(true);
    expect(s.querySelector('sl-option[value="acme"] [slot="suffix"]')!.textContent).toMatch(/applied/i);
  });

  it('p4-2/p4-8: a contact row keeps its actions in a side column and its status as an sl-badge', async () => {
    fakeFetch({ 'GET /api/outreach': () => outreach(true, { emails: [{ ...draft, status: 'sent', sent_ms: NOW }] }), 'GET /api/applications': () => apps });
    const el = await mountOutreach();
    const item = deep(el.shadowRoot!, '[data-contact-id="c1"]')!;
    expect(item.classList.contains('split')).toBe(true);
    expect(item.querySelector(':scope > .row-acts [data-testid="draft-btn"]')).not.toBeNull();
    const badge = item.querySelector('sl-badge')!;
    expect(badge.getAttribute('variant')).toBe('success');
    expect(badge.textContent!.trim()).toBe('Sent');
    expect(q(el, 'send-log')!.querySelector('td.status sl-badge')).not.toBeNull();
  });

  it('p4-10 + attach: Polish unavailable is aria-disabled with visible help; Attach is an input.check', async () => {
    fakeFetch({ 'GET /api/outreach': () => outreach(true, { emails: [draft] }), 'GET /api/applications': () => apps });
    const el = await mountOutreach();
    q(el, 'draft-btn')!.click();
    await until(() => expect(q(el, 'draft-editor')).not.toBeNull());
    const polish = q<HTMLButtonElement>(el, 'draft-polish')!;
    expect(polish.disabled).toBe(false);
    expect(polish.getAttribute('aria-disabled')).toBe('true');
    // desktop-ai-provider 7.2: the shared needs-AI pattern, no developer instruction.
    const help = (polish.getRootNode() as ShadowRoot).getElementById(polish.getAttribute('aria-describedby')!)!;
    expect(help.textContent?.replace(/\s+/g, ' ').trim()).toBe('Needs AI · Turn on in Settings');
    expect(help.querySelector('a')!.getAttribute('href')).toBe('#settings-connections');
    polish.click();
    expect(q(el, 'draft-state')!.textContent).not.toMatch(/Polishing/);
    const attach = q<HTMLInputElement>(el, 'draft-attach')!;
    expect(attach.classList.contains('check')).toBe(true);
    expect(attach.closest('label')!.classList.contains('check-row')).toBe(true);
    expect(q(el, 'draft-delete')!.getAttribute('variant')).toBe('outline');
  });

  it('p4-9: the empty Draft panel uses the in-panel empty style and its CTA is the only primary', async () => {
    fakeFetch({ 'GET /api/outreach': () => outreach(true), 'GET /api/applications': () => apps });
    const el = await mountOutreach();
    const empty = q(el, 'draft-empty')!;
    expect(empty.classList.contains('empty')).toBe(true);
    const prim = deepAll<HTMLElement>(el.shadowRoot!, '.btn.primary').filter((b) => !b.hidden);
    expect(prim).toHaveLength(1);
    expect(prim[0]!.textContent).toMatch(/Draft email to Jane Doe/);
  });
});
