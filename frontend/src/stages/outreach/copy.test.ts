import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MailView, OutreachEmail, OutreachOverview } from '../../lib/outreach-api';
import { outreachStore } from '../../lib/outreach-store';
import { toasts } from '../../lib/toast';
import { deep, fakeFetch, until } from '../../../test/fake-fetch';
import './hud-stage-outreach';

const NOW = Date.now();
const settings: MailView = { email: 'you@example.com', from_name: 'Jordan', daily_cap: 20, follow_up_days: 5, configured: true, polish_available: false, last_check_ms: null, last_error: null };
const email = (over: Partial<OutreachEmail>): OutreachEmail => ({
  id: 'e1',
  app_id: 'app-1',
  contact_id: 'c1',
  kind: 'initial',
  subject: 'Following up on the Example Corp role',
  body: 'Hi Riley,\n\nA short note.\n\nBest,\nJordan',
  attach_pdf: false,
  status: 'draft',
  created_ms: NOW,
  sent_ms: null,
  message_id: null,
  in_reply_to: null,
  error: null,
  polished: false,
  ...over,
});
const overview = (emails: OutreachEmail[]): OutreachOverview => ({
  contacts: [{ id: 'c1', app_id: 'app-1', name: 'Riley Example', email: 'riley@example.com', role: 'Recruiter', added_ms: NOW }],
  emails,
  replies: [],
  due_follow_ups: [],
  sent_today: 0,
  unseen_replies: 0,
  settings,
});
type Stage = HTMLElement & { route: readonly string[]; updateComplete: Promise<boolean> };

function routes(emails: OutreachEmail[]) {
  return fakeFetch({ 'GET /api/outreach': () => overview(emails), 'GET /api/applications': () => [{ id: 'app-1', job: 'Demo Frontend Engineer', status: 'applied' }] });
}
async function mount(route: string[] = []): Promise<Stage> {
  const el = document.createElement('hud-stage-outreach') as Stage;
  el.route = route;
  document.body.append(el);
  await until(() => expect(deep(el.shadowRoot!, '[data-testid="contacts"]')?.textContent).toContain('riley@example.com'));
  return el;
}
const q = <T extends HTMLElement = HTMLElement>(el: Element, testid: string) => deep<T>(el.shadowRoot!, `[data-testid="${testid}"]`);
const copyOf = (el: Element, id: string) => q(el, id) as unknown as HTMLElement & { copy: () => Promise<boolean> };

let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  outreachStore.reset();
  toasts.clear();
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true, writable: true });
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  history.replaceState(null, '', '#outreach');
});
afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('Outreach: Copy (design D14)', () => {
  it('a draft: email-copy and email-copy-subject say "not sent yet", and copying calls no API', async () => {
    const f = routes([email({})]);
    const el = await mount(['email', 'e1']);
    await until(() => expect(q(el, 'email-copy')).not.toBeNull());
    expect(q(el, 'email-copy')!.getAttribute('draft')).toBe('send');
    expect(q(el, 'email-copy-subject')!.getAttribute('label')).toBe('Copy subject');
    const before = f.calls.length;
    expect(await copyOf(el, 'email-copy-subject').copy()).toBe(true);
    expect(writeText).toHaveBeenLastCalledWith('Following up on the Example Corp role');
    expect(toasts.list().at(-1)!.message).toBe('Copied draft (not sent yet): Following up on the Example Corp role');
    expect(await copyOf(el, 'email-copy').copy()).toBe(true);
    expect(writeText).toHaveBeenLastCalledWith('Hi Riley,\n\nA short note.\n\nBest,\nJordan');
    // The check icon's SVG may load; no API request is made.
    expect(f.calls.slice(before).filter((c) => c.path.startsWith('/api/'))).toEqual([]);
  });

  it('a draft copies the current edit', async () => {
    routes([email({})]);
    const el = await mount(['email', 'e1']);
    await until(() => expect(q(el, 'draft-body')).not.toBeNull());
    const body = q<HTMLTextAreaElement>(el, 'draft-body')!;
    body.value = 'Hi Riley, edited.';
    body.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    await el.updateComplete;
    await copyOf(el, 'email-copy').copy();
    expect(writeText).toHaveBeenLastCalledWith('Hi Riley, edited.');
  });

  it('a sent email shows both Copy buttons in the read-only view, with "Copied: {subject}"', async () => {
    routes([email({ status: 'sent', sent_ms: NOW })]);
    const el = await mount(['email', 'e1']);
    await until(() => expect(q(el, 'email-copy')).not.toBeNull());
    expect(q<HTMLTextAreaElement>(el, 'draft-body')!.disabled).toBe(true);
    expect(q(el, 'email-copy')!.getAttribute('draft')).toBe('');
    expect(q(el, 'email-copy-subject')).not.toBeNull();
    await copyOf(el, 'email-copy').copy();
    expect(toasts.list().at(-1)!.message).toBe('Copied: Following up on the Example Corp role');
  });
});

describe('Outreach: #/outreach/email/{id} (design D8)', () => {
  it('opens that email, then the hash becomes #outreach', async () => {
    routes([email({ id: 'e2', status: 'sent', sent_ms: NOW })]);
    history.replaceState(null, '', '#/outreach/email/e2');
    const el = await mount(['email', 'e2']);
    await until(() => expect(q<HTMLInputElement>(el, 'draft-subject')?.value).toBe('Following up on the Example Corp role'));
    expect(location.hash).toBe('#outreach');
  });

  it('a failed refresh does not claim the email is gone (review r1)', async () => {
    routes([email({})]);
    const el = await mount();
    fakeFetch({ 'GET /api/outreach': () => ({ status: 500, body: { error: 'database is locked', retryable: true } }), 'GET /api/applications': () => [] });
    el.route = ['email', 'e-new'];
    await new Promise((r) => setTimeout(r, 80));
    expect(toasts.list().some((t) => t.message === 'That email no longer exists')).toBe(false);
  });

  it('a deep link scrolls the editor into view before focusing it (review r1, UX M6)', async () => {
    const spy = vi.fn();
    const orig = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = spy;
    try {
      routes([email({ id: 'e2' })]);
      const el = await mount(['email', 'e2']);
      await until(() => expect(q(el, 'email-copy')).not.toBeNull());
      await until(() => expect(spy.mock.contexts.some((c) => (c as HTMLElement).dataset?.testid === 'draft-editor')).toBe(true));
    } finally {
      HTMLElement.prototype.scrollIntoView = orig;
    }
  });

  it('opening a draft from the send log does not scroll the editor (only a deep link does; E2E tutorial cover)', async () => {
    const spy = vi.fn();
    const orig = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = spy;
    try {
      routes([email({ id: 'e3', status: 'sent', sent_ms: NOW })]);
      const el = await mount();
      const link = await until(() => expect(deep(el.shadowRoot!, '.linkish')).not.toBeNull()).then(() => deep<HTMLButtonElement>(el.shadowRoot!, '.linkish')!);
      link.click();
      await until(() => expect(q(el, 'email-copy')).not.toBeNull());
      await new Promise((r) => setTimeout(r, 20));
      expect(spy.mock.contexts.some((c) => (c as HTMLElement).dataset?.testid === 'draft-editor')).toBe(false);
    } finally {
      HTMLElement.prototype.scrollIntoView = orig;
    }
  });

  it('an unknown id: "That email no longer exists"', async () => {
    routes([email({})]);
    await mount(['email', 'e-gone']);
    await until(() => expect(toasts.list().at(-1)?.message).toBe('That email no longer exists'));
    expect(location.hash).toBe('#outreach');
  });
});
