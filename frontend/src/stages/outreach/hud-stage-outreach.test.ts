import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MailView, OutreachEmail, OutreachOverview } from '../../lib/outreach-api';
import { outreachStore } from '../../lib/outreach-store';
import { deep, deepAll, deepText, fakeFetch, until } from '../../../test/fake-fetch';
import './hud-stage-outreach';

const NOW = Date.now();
const settings = (configured: boolean): MailView => ({
  email: configured ? 'jordan.sample@example.com' : null,
  from_name: 'Jordan',
  daily_cap: 20,
  follow_up_days: 5,
  configured,
  polish_available: false,
  last_check_ms: null,
  last_error: null,
});
const draft: OutreachEmail = {
  id: 'e1',
  app_id: 'acme',
  contact_id: 'c1',
  kind: 'initial',
  subject: 'Acme Senior Frontend',
  body: 'Hi Jane,',
  attach_pdf: true,
  status: 'draft',
  created_ms: NOW,
  sent_ms: null,
  message_id: null,
  in_reply_to: null,
  error: null,
  polished: false,
};
function overview(configured: boolean, extra: Partial<OutreachOverview> = {}): OutreachOverview {
  return {
    contacts: [{ id: 'c1', app_id: 'acme', name: 'Jane Doe', email: 'jane@acme.example', role: 'Recruiter', added_ms: NOW }],
    emails: [draft],
    replies: [],
    due_follow_ups: [],
    sent_today: 0,
    unseen_replies: 0,
    settings: settings(configured),
    ...extra,
  };
}
const apps = [{ id: 'acme', job: 'Acme Senior Frontend', status: 'generated' }];

async function mountStage() {
  const el = document.createElement('hud-stage-outreach');
  document.body.append(el);
  await until(() => expect(deep(el.shadowRoot!, '[data-testid="contacts"]')?.textContent).toContain('jane@acme.example'));
  return el;
}
const q = <T extends HTMLElement = HTMLElement>(el: Element, testid: string) => deep<T>(el.shadowRoot!, `[data-testid="${testid}"]`);

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  outreachStore.reset();
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('hud-stage-outreach', () => {
  it('is the Outreach view (test id on the host) with one h1', async () => {
    fakeFetch({ 'GET /api/outreach': () => overview(true), 'GET /api/applications': () => apps });
    const el = await mountStage();
    expect(el.getAttribute('data-testid')).toBe('view-outreach');
    expect(el.shadowRoot!.querySelectorAll('h1')).toHaveLength(1);
    expect(el.shadowRoot!.querySelector('h1')!.textContent).toBe('Outreach');
  });

  it('R7: without Gmail, one "Gmail is not connected" notice and Send is disabled, described by it', async () => {
    const f = fakeFetch({ 'GET /api/outreach': () => overview(false), 'GET /api/applications': () => apps });
    const el = await mountStage();
    q(el, 'draft-btn')!.click(); // opens the existing draft: no second draft is created
    await until(() => expect(q<HTMLInputElement>(el, 'draft-subject')?.value).toBe('Acme Senior Frontend'));
    expect(f.calls.some((c) => c.method === 'POST' && c.path === '/api/emails/draft')).toBe(false);
    const send = q<HTMLButtonElement>(el, 'draft-send')!;
    expect(send.disabled).toBe(true);
    const noteId = send.getAttribute('aria-describedby')!;
    const note = el.shadowRoot!.getElementById(noteId)!;
    expect(note.textContent).toContain('Gmail is not connected');
    expect(deepText(document.body).split('Gmail is not connected').length - 1).toBe(1);
  });

  it('nothing is sent without the armed confirm; Cancel disarms; the confirm sits on its own row', async () => {
    const f = fakeFetch({
      'GET /api/outreach': () => overview(true),
      'GET /api/applications': () => apps,
      'PATCH /api/emails/e1': (b) => ({ ...draft, ...(b as object) }),
      'POST /api/emails/e1/send': () => ({ ...draft, status: 'sent', sent_ms: Date.now() }),
    });
    const el = await mountStage();
    q(el, 'draft-btn')!.click();
    await until(() => expect(q(el, 'draft-editor')?.hidden).toBe(false));
    q(el, 'draft-send')!.click();
    await until(() => expect(q(el, 'draft-send-confirm')?.textContent).toContain('Confirm: send to jane@acme.example with resume'));
    expect(f.calls.filter((c) => c.path === '/api/emails/e1/send')).toHaveLength(0);
    const row = q(el, 'draft-send-confirm')!.closest('.confirm-row')!;
    expect(row).not.toBeNull();
    expect([...row.querySelectorAll('button')].map((b) => b.textContent!.trim())).toEqual(['Cancel', expect.stringContaining('Confirm: send')]);
    q(el, 'draft-cancel')!.click();
    await until(() => expect(q(el, 'draft-send-confirm')).toBeNull());
    expect(q<HTMLButtonElement>(el, 'draft-send')?.hidden).toBe(false);

    q(el, 'draft-send')!.click();
    await until(() => expect(q(el, 'draft-send-confirm')).not.toBeNull());
    q(el, 'draft-send-confirm')!.click();
    await until(() => expect(f.calls.filter((c) => c.path === '/api/emails/e1/send')).toHaveLength(1));
    expect(f.calls.find((c) => c.path === '/api/emails/e1/send')!.body).toEqual({ confirm: true });
  });

  it('a failed send says it was not sent, offers no one-click Retry, and keeps the named confirm', async () => {
    fakeFetch({
      'GET /api/outreach': () => overview(true),
      'GET /api/applications': () => apps,
      'PATCH /api/emails/e1': () => draft,
      'POST /api/emails/e1/send': () => ({ status: 502, body: { error: 'SMTP refused' } }),
    });
    const el = await mountStage();
    q(el, 'draft-btn')!.click();
    await until(() => expect(q(el, 'draft-editor')?.hidden).toBe(false));
    q(el, 'draft-send')!.click();
    await until(() => expect(q(el, 'draft-send-confirm')).not.toBeNull());
    q(el, 'draft-send-confirm')!.click();
    await until(() => expect(q(el, 'draft-state')!.textContent).toContain('Not sent'));
    const row = q(el, 'draft-send-confirm')!.closest('.confirm-row')!;
    expect(row.querySelector('[role="alert"]')!.textContent).toContain('SMTP refused');
    expect(row.querySelector('button.retry')).toBeNull();
  });

  it('at most one primary is visible in the Draft panel, armed or not', async () => {
    fakeFetch({ 'GET /api/outreach': () => overview(true), 'GET /api/applications': () => apps, 'PATCH /api/emails/e1': () => draft });
    const el = await mountStage();
    q(el, 'draft-btn')!.click();
    await until(() => expect(q(el, 'draft-editor')?.hidden).toBe(false));
    const panel = q(el, 'draft-editor')!.closest('section')!;
    const primaries = () => [...panel.querySelectorAll<HTMLElement>('.btn.primary')].filter((b) => !b.hidden && !b.closest('[hidden]'));
    expect(primaries()).toHaveLength(1);
    q(el, 'draft-send')!.click();
    await until(() => expect(q(el, 'draft-send-confirm')).not.toBeNull());
    expect(primaries()).toHaveLength(1);
  });

  it('Add contact has the plus icon and acts once on a double click', async () => {
    let added = 0;
    const f = fakeFetch({
      'GET /api/outreach': () => overview(true),
      'GET /api/applications': () => apps,
      'POST /api/contacts': async () => {
        added++;
        await new Promise((r) => setTimeout(r, 20));
        return { id: 'c2', app_id: 'acme', name: 'Double Click', email: 'd@acme.com', role: '', added_ms: NOW };
      },
    });
    const el = await mountStage();
    const add = q<HTMLButtonElement>(el, 'contact-add')!;
    expect(add.querySelector('sl-icon')?.getAttribute('name')).toBe('plus-lg');
    q<HTMLInputElement>(el, 'contact-name')!.value = 'Double Click';
    q<HTMLInputElement>(el, 'contact-email')!.value = 'd@acme.com';
    add.click();
    add.click();
    await until(() => expect(f.calls.filter((c) => c.method === 'POST' && c.path === '/api/contacts')).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 40));
    expect(added).toBe(1);
  });

  it('an empty contact form says what is missing next to the field and sends nothing', async () => {
    const f = fakeFetch({ 'GET /api/outreach': () => overview(true), 'GET /api/applications': () => apps });
    const el = await mountStage();
    q(el, 'contact-add')!.click();
    await until(() => expect(q(el, 'contact-email')?.getAttribute('aria-invalid')).toBe('true'));
    const err = el.shadowRoot!.getElementById(q(el, 'contact-email')!.getAttribute('aria-describedby')!.split(' ')[0]!)!;
    expect(err.textContent).toMatch(/email/i);
    expect(f.calls.some((c) => c.path === '/api/contacts')).toBe(false);
  });

  it('the Draft empty state offers a next step', async () => {
    fakeFetch({ 'GET /api/outreach': () => overview(true, { emails: [] }), 'GET /api/applications': () => apps });
    const el = await mountStage();
    const empty = q(el, 'draft-empty')!;
    expect(empty.querySelector('button, a')?.textContent).toMatch(/Draft email to Jane Doe|Add a contact/);
  });

  it('a failed load shows an error with Retry, and Retry loads', async () => {
    let fail = true;
    fakeFetch({
      'GET /api/outreach': () => (fail ? { status: 500, body: { error: 'disk full' } } : overview(true)),
      'GET /api/applications': () => apps,
    });
    const el = document.createElement('hud-stage-outreach');
    document.body.append(el);
    await until(() => expect(deep(el.shadowRoot!, 'hud-error[variant="block"]')).not.toBeNull());
    fail = false;
    deep(el.shadowRoot!, 'hud-error[variant="block"]')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(q(el, 'contacts')?.textContent).toContain('jane@acme.example'));
  });

  it('the Gmail form lives in Settings: Connect Gmail and #outreach-mail open #settings-connections-gmail (p4 T3, D14)', async () => {
    fakeFetch({ 'GET /api/outreach': () => overview(false), 'GET /api/applications': () => apps });
    location.hash = '#outreach';
    const el = (await mountStage()) as HTMLElement & { route: readonly string[]; updateComplete: Promise<boolean> };
    expect(el.shadowRoot!.querySelector('hud-mail-settings')).toBeNull();
    const connect = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('[data-testid="outreach-gmail-note"] button')].find((b) => /Connect Gmail/.test(b.textContent ?? ''))!;
    connect.click();
    expect(location.hash).toBe('#settings-connections-gmail');
    location.hash = '#outreach';
    el.route = ['mail'];
    await until(() => expect(location.hash).toBe('#settings-connections-gmail'));
  });

  it('no application yet: says so and links to Resumes', async () => {
    fakeFetch({ 'GET /api/outreach': () => overview(true, { contacts: [], emails: [] }), 'GET /api/applications': () => [] });
    const el = document.createElement('hud-stage-outreach');
    document.body.append(el);
    await until(() => expect(deepAll<HTMLAnchorElement>(el.shadowRoot!, 'a[href="#resumes"]').length).toBeGreaterThan(0));
  });

  it('round 12 a6-6: the no-resume state says the Outreach tutorial works without a resume', async () => {
    fakeFetch({ 'GET /api/outreach': () => overview(true, { contacts: [], emails: [] }), 'GET /api/applications': () => [] });
    const el = document.createElement('hud-stage-outreach');
    document.body.append(el);
    await until(() => expect(deepAll<HTMLAnchorElement>(el.shadowRoot!, 'a[href="#resumes"]').length).toBeGreaterThan(0));
    // desktop-first-run D9: short visible copy; the tutorial note is in the info tip.
    expect(deep(el.shadowRoot!, '[data-testid="outreach-empty"] hud-info-tip')?.getAttribute('text')).toMatch(/Outreach tutorial[^.]*without a resume/i);
  });

  it('round 12 a6-1/a6-2: the Send log cells carry the stacked-layout hooks (when, status, subject)', async () => {
    const sent: OutreachEmail = { ...draft, id: 'e2', status: 'sent', sent_ms: NOW, subject: 'A long subject that must stay readable at 1024' };
    fakeFetch({ 'GET /api/outreach': () => overview(true, { emails: [draft, sent] }), 'GET /api/applications': () => apps });
    const el = await mountStage();
    const log = q(el, 'send-log')!;
    const row = log.querySelector('tbody tr')!;
    expect(row.querySelector('td.when')?.textContent).toBeTruthy();
    expect(row.querySelector('td.status sl-badge[data-status="sent"]')).not.toBeNull();
    expect(row.querySelector('td.subject')?.textContent).toContain('A long subject');
  });
});
