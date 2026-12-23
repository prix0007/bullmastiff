import { describe, expect, it } from 'vitest';
import type { Application } from '../../api';
import type { Contact, OutreachEmail, OutreachOverview } from '../../lib/outreach-api';
import { badgeCounts, contactsFor, draftState, dueFollowUps, gmailNotice, openDraftFor, pickApp, sendConfirmLabel, sendLog } from './logic';

const NOW = 1_800_000_000_000;
const contact = (id: string, app_id: string, extra: Partial<Contact> = {}): Contact => ({ id, app_id, name: 'Jane Doe', email: 'jane@acme.example', role: 'Recruiter', added_ms: NOW, ...extra });
const email = (id: string, extra: Partial<OutreachEmail> = {}): OutreachEmail => ({
  id,
  app_id: 'acme',
  contact_id: 'c1',
  kind: 'initial',
  subject: 'Hello',
  body: 'Hi Jane,',
  attach_pdf: true,
  status: 'draft',
  created_ms: NOW - 1000,
  sent_ms: null,
  message_id: null,
  in_reply_to: null,
  error: null,
  polished: false,
  ...extra,
});
const overview = (extra: Partial<OutreachOverview> = {}): OutreachOverview => ({
  contacts: [],
  emails: [],
  replies: [],
  due_follow_ups: [],
  sent_today: 0,
  unseen_replies: 0,
  settings: { email: null, from_name: '', daily_cap: 20, follow_up_days: 5, configured: false, polish_available: false, last_check_ms: null, last_error: null },
  ...extra,
});
const app = (id: string): Application => ({ id, job: id.toUpperCase(), status: 'generated' }) as Application;

describe('outreach logic', () => {
  it('pickApp keeps the chosen application, else the first, else none', () => {
    expect(pickApp([app('a'), app('b')], 'b')).toBe('b');
    expect(pickApp([app('a'), app('b')], 'gone')).toBe('a');
    expect(pickApp([], null)).toBeNull();
  });

  it('contactsFor lists only the contacts of that application', () => {
    const o = overview({ contacts: [contact('c1', 'acme'), contact('c2', 'other')] });
    expect(contactsFor(o, 'acme').map((c) => c.id)).toEqual(['c1']);
    expect(contactsFor(o, null)).toEqual([]);
  });

  it('openDraftFor returns the unsent draft of that kind, so Draft email never duplicates one', () => {
    const o = overview({ emails: [email('e-sent', { status: 'sent' }), email('e-open'), email('e-fu', { kind: 'follow_up' })] });
    expect(openDraftFor(o, 'c1', 'initial')?.id).toBe('e-open');
    expect(openDraftFor(o, 'c1', 'follow_up')?.id).toBe('e-fu');
    expect(openDraftFor(o, 'c2', 'initial')).toBeUndefined();
  });

  it('draftState says plainly whether anything was sent', () => {
    expect(draftState(email('e'), NOW)).toBe('Draft · not sent');
    expect(draftState(email('e', { polished: true }), NOW)).toBe('Polished by Claude · not sent');
    expect(draftState(email('e', { status: 'failed', error: 'SMTP down' }), NOW)).toBe('Send failed: SMTP down');
    expect(draftState(email('e', { status: 'sent', sent_ms: NOW - 120_000 }), NOW)).toBe('Sent 2m ago');
  });

  it('the send confirm names the recipient and the attachment', () => {
    expect(sendConfirmLabel(contact('c1', 'acme'), email('e'))).toBe('Confirm: send to jane@acme.example with resume');
    expect(sendConfirmLabel(contact('c1', 'acme'), email('e', { attach_pdf: false }))).toBe('Confirm: send to jane@acme.example');
  });

  it('sendLog lists sent and failed emails, newest first, never drafts', () => {
    const o = overview({ emails: [email('d'), email('s1', { status: 'sent', sent_ms: NOW - 10 }), email('s2', { status: 'sent', sent_ms: NOW }), email('f', { status: 'failed', created_ms: NOW - 5 })] });
    expect(sendLog(o).map((m) => m.id)).toEqual(['s2', 'f', 's1']);
  });

  it('dueFollowUps resolves the due ids to their emails', () => {
    const o = overview({ emails: [email('s1', { status: 'sent' })], due_follow_ups: ['s1', 'missing'] });
    expect(dueFollowUps(o).map((m) => m.id)).toEqual(['s1']);
  });

  it('the Gmail notice is one sentence: not connected, or who sends and the 24h count', () => {
    expect(gmailNotice(overview())).toEqual({ connected: false, text: 'Gmail is not connected, so nothing can be sent yet.' });
    const on = overview({ sent_today: 2, settings: { ...overview().settings, email: 'jordan.sample@example.com', configured: true } });
    expect(gmailNotice(on)).toEqual({ connected: true, text: 'Sending from jordan.sample@example.com · 2/20 sent in 24h' });
  });

  it('badges: follow-ups due on Outreach, unseen replies on Inbox', () => {
    expect(badgeCounts(overview({ due_follow_ups: ['a', 'b'], unseen_replies: 1 }))).toEqual({ outreach: 2, inbox: 1 });
  });
});
