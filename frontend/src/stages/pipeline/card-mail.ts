/**
 * What belongs to a Pipeline card (pipeline-card-details): its emails, the dates they name and who
 * they are with. The typed client of `GET /api/pipeline/mail` and `GET /api/applications/{id}/related`,
 * and the pure rules the card and the details dialog share. Every call goes through `request()`, so a
 * tutorial's sandbox answers it.
 */
import { request, type Application, type CallOptions } from '../../api';
import { emailHref } from '../../lib/deep-links';
import { plural } from '../../lib/format';
import type { Contact, OutreachEmail, Reply } from '../../lib/outreach-api';
import type { AppMailItem } from '../../lib/tracking-api';

export interface MailDate {
  kind: 'interview' | 'proposed' | 'deadline';
  /** "2026-12-22". */
  day: string;
  /** "10:30", as the email wrote it (never converted). */
  time: string | null;
  zone: string | null;
  /** Counted from the email ("within 48 hours"): it may be a day off. */
  approx: boolean;
  quote: string;
}

export interface CardMail {
  emails: number;
  unread: number;
  dates: MailDate[];
}

export interface Related {
  gmail: Array<AppMailItem & { dates?: MailDate[] }>;
  emails: OutreachEmail[];
  replies: Reply[];
  contacts: Contact[];
  dates: MailDate[];
}

export const cardMailApi = {
  summary: (o?: CallOptions) => request<{ missions: Record<string, CardMail> }>('GET', '/api/pipeline/mail', undefined, o),
  related: (id: string, o?: CallOptions) => request<Related>('GET', `/api/applications/${encodeURIComponent(id)}/related`, undefined, o),
};

const pad = (n: number) => String(n).padStart(2, '0');
/** The user's own calendar day, for comparing with a date as written. */
export const localDay = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const KIND_TEXT: Readonly<Record<MailDate['kind'], string>> = { interview: 'Interview', proposed: 'Proposed time', deadline: 'Last date' };
export const dateKindText = (d: Pick<MailDate, 'kind'>): string => KIND_TEXT[d.kind];

/** "22 Dec", "today", "tomorrow"; `long` adds the weekday and the year. */
export function dayText(day: string, now = Date.now(), long = false): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const at = new Date(y, m - 1, d);
  if (long) return at.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  if (day === localDay(now)) return 'today';
  const t = new Date(now);
  if (day === localDay(new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1).getTime())) return 'tomorrow';
  return at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** The card's line: "Interview 22 Dec, 10:30", "Last date about 24 Dec". */
export function dateText(d: MailDate, now = Date.now()): string {
  return `${dateKindText(d)} ${d.approx ? 'about ' : ''}${dayText(d.day, now)}${d.time ? `, ${d.time}` : ''}`;
}

/** The whole date, with its time zone: "Interview Tue, 22 Dec 2026, 10:30 IST". */
export function dateFull(d: MailDate): string {
  return `${d.approx ? 'about ' : ''}${dayText(d.day, 0, true)}${d.time ? `, ${d.time}${d.zone ? ` ${d.zone}` : ''}` : ''}`;
}

export const isPast = (d: Pick<MailDate, 'day'>, now = Date.now()): boolean => d.day < localDay(now);
/** Today or tomorrow: the card marks it. */
export const isSoon = (d: Pick<MailDate, 'day'>, now = Date.now()): boolean => ['today', 'tomorrow'].includes(dayText(d.day, now));
/** The next date still ahead (the server sends them in order). */
export const nextDate = (dates: readonly MailDate[], now = Date.now()): MailDate | undefined => dates.find((d) => !isPast(d, now));

export const emailsText = (m: Pick<CardMail, 'emails'>): string => plural(m.emails, 'email');
export const emailsName = (m: Pick<CardMail, 'emails' | 'unread'>, job: string): string => `${emailsText(m)}${m.unread ? `, ${m.unread} unread` : ''}, for ${job}`;

/** The listing's address when it is a web link (never `javascript:` or a local path). */
export function listingUrl(a: Pick<Application, 'report'>): string | null {
  const url = a.report?.source?.url ?? '';
  return /^https?:\/\//i.test(url) ? url : null;
}

export interface MailEntry {
  key: string;
  way: 'in' | 'out';
  /** "From globex.example", "To Sam Rivera". */
  who: string;
  subject: string;
  at: number;
  tag: string;
  tone: 'success' | 'danger' | 'warning' | 'neutral';
  text: string;
  unread: boolean;
  links: Array<{ text: string; href: string; external?: boolean }>;
}

const sentence = (s: string) => {
  const t = s.replace(/_/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};
const tone = (label: string): MailEntry['tone'] => (['interview', 'offer', 'positive'].includes(label) ? 'success' : ['rejection', 'failed'].includes(label) ? 'danger' : label === 'draft' ? 'warning' : 'neutral');

/** Every email of one application, newest first: Gmail, sent or drafted in Outreach, and replies. */
export function mailEntries(r: Pick<Related, 'gmail' | 'emails' | 'replies' | 'contacts'>): MailEntry[] {
  const name = (id: string) => r.contacts.find((c) => c.id === id)?.name ?? 'a contact';
  const out: MailEntry[] = [
    ...r.gmail.map((m): MailEntry => ({
      key: m.id,
      way: 'in',
      who: `From ${m.from_domain || 'unknown sender'}`,
      subject: m.subject || '(no subject)',
      at: m.received_ms,
      tag: sentence(m.label),
      tone: tone(m.kind),
      text: m.snippet,
      unread: !m.read,
      links: [...(m.gmail_url ? [{ text: 'Open in Gmail', href: m.gmail_url, external: true }] : []), { text: 'Inbox', href: '#inbox' }],
    })),
    ...r.emails.map((m): MailEntry => ({
      key: m.id,
      way: 'out',
      who: `To ${name(m.contact_id)}`,
      subject: m.subject,
      at: m.sent_ms ?? m.created_ms,
      tag: sentence(m.status),
      tone: tone(m.status),
      text: m.body,
      unread: false,
      links: [{ text: 'Outreach', href: emailHref(m.id) }],
    })),
    ...r.replies.map((m): MailEntry => ({
      key: m.id,
      way: 'in',
      who: `From ${name(m.contact_id)}`,
      subject: m.subject || '(no subject)',
      at: m.received_ms,
      tag: sentence(m.sentiment?.label || 'reply'),
      tone: tone(m.sentiment?.label || ''),
      text: m.snippet,
      unread: !m.seen,
      links: [{ text: 'Inbox', href: '#inbox' }],
    })),
  ];
  return out.sort((a, b) => b.at - a.at);
}
