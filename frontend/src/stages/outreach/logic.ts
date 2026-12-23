/** Pure Outreach rules (p4 T2c), kept out of the element so they are unit-tested. */
import type { Application } from '../../api';
import type { Contact, EmailKind, EmailStatus, OutreachEmail, OutreachOverview } from '../../lib/outreach-api';
import { ago } from '../../lib/format';

/** Keep the chosen application while it exists, else the first one, else none. */
export function pickApp(apps: readonly Application[], current: string | null): string | null {
  if (current && apps.some((a) => a.id === current)) return current;
  return apps[0]?.id ?? null;
}

/** "Recruiter · Demo Labs": the contact's role (or "contact") and, when known, their company. */
export function contactLine(c: { role: string; company?: string }): string {
  if (!c.role) return c.company || 'contact';
  return c.company ? `${c.role} · ${c.company}` : c.role;
}

export function contactsFor(o: OutreachOverview, appId: string | null): Contact[] {
  return appId ? o.contacts.filter((c) => c.app_id === appId) : [];
}

export function emailsOf(o: OutreachOverview, contactId: string): OutreachEmail[] {
  return o.emails.filter((m) => m.contact_id === contactId);
}

/** The contact's unsent draft of that kind: "Draft email" opens it instead of making a duplicate. */
export function openDraftFor(o: OutreachOverview, contactId: string, kind: EmailKind): OutreachEmail | undefined {
  return emailsOf(o, contactId).find((m) => m.status !== 'sent' && m.kind === kind);
}

/** An email status as an sl-badge (polish G5, p4-8): sentence case, one variant per status. */
export function emailStatusBadge(s: EmailStatus): { label: string; variant: 'success' | 'danger' | 'primary' } {
  if (s === 'sent') return { label: 'Sent', variant: 'success' };
  if (s === 'failed') return { label: 'Failed', variant: 'danger' };
  return { label: 'Draft', variant: 'primary' };
}

export function draftState(m: OutreachEmail, now = Date.now()): string {
  if (m.status === 'sent') return `Sent ${ago(m.sent_ms, now)}`;
  if (m.status === 'failed') return `Send failed: ${m.error ?? ''}`.trim();
  return m.polished ? 'Polished by Claude · not sent' : 'Draft · not sent';
}

/** A named confirm in three parts, so the object (an address) keeps its case (audit round 5, T8). */
export interface ConfirmParts {
  lead: string;
  object: string;
  tail: string;
}

export const confirmText = (p: ConfirmParts): string => `${p.lead}${p.object}${p.tail}`;

export function sendConfirmParts(c: Contact | undefined, m: Pick<OutreachEmail, 'attach_pdf'>): ConfirmParts {
  return { lead: 'Confirm: send to ', object: c ? c.email : 'this contact', tail: m.attach_pdf ? ' with resume' : '' };
}

export function sendConfirmLabel(c: Contact | undefined, m: OutreachEmail): string {
  return confirmText(sendConfirmParts(c, m));
}

/** Sent and failed emails, newest first (drafts are in the editor, not the log). */
export function sendLog(o: OutreachOverview): OutreachEmail[] {
  return o.emails.filter((m) => m.status !== 'draft').sort((a, b) => (b.sent_ms ?? b.created_ms) - (a.sent_ms ?? a.created_ms));
}

export function dueFollowUps(o: OutreachOverview): OutreachEmail[] {
  return o.due_follow_ups.map((id) => o.emails.find((m) => m.id === id)).filter((m): m is OutreachEmail => !!m);
}

/** The single Gmail notice (audit R7): the page says it once. */
export function gmailNotice(o: OutreachOverview): { connected: boolean; text: string } {
  const s = o.settings;
  return s.configured
    ? { connected: true, text: `Sending from ${s.email} · ${o.sent_today}/${s.daily_cap} sent in 24h` }
    : { connected: false, text: 'Gmail is not connected, so nothing can be sent yet.' };
}

export function badgeCounts(o: OutreachOverview): { outreach: number; inbox: number } {
  return { outreach: o.due_follow_ups.length, inbox: o.unseen_replies };
}
