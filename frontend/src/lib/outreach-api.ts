/**
 * Typed shapes for the Outreach, Inbox and Letters endpoints (p4 T2c), plus the two calls the T1
 * client does not cover with the right body: rendering a letter and sending it for review with the
 * viewer's local date (the server only knows UTC).
 *
 * Kept beside `api.ts` (which has the untyped `api.outreach` calls the shell's Settings use) rather
 * than folded into it at the p4 T3 merge: these shapes belong to the three mail stages (D14).
 */
import { api, request, type Application, type CallOptions, type Json } from '../api';

export type EmailKind = 'initial' | 'follow_up';
export type EmailStatus = 'draft' | 'sent' | 'failed';
export type SentimentLabel = 'interview' | 'positive' | 'neutral' | 'auto_reply' | 'rejection';
export type LetterStatus = 'draft' | 'sent_for_review' | 'approved';

export interface Contact {
  id: string;
  app_id: string;
  name: string;
  email: string;
  role: string;
  added_ms: number;
  /** Where they work (set through the assistant's `contact.update`); absent when unknown. */
  company?: string;
  /** A tutorial demo item (sandbox only): shown with the Tutorial chip, never stored. */
  tutorial?: boolean;
}

export interface OutreachEmail {
  id: string;
  app_id: string;
  contact_id: string;
  kind: EmailKind;
  subject: string;
  body: string;
  attach_pdf: boolean;
  status: EmailStatus;
  created_ms: number;
  sent_ms: number | null;
  message_id: string | null;
  in_reply_to: string | null;
  error: string | null;
  polished: boolean;
  /** A tutorial demo item: a "send" of it was a dry run. */
  tutorial?: boolean;
}

export interface Sentiment {
  label: SentimentLabel;
  score: number;
  cues: string[];
}

export interface Reply {
  id: string;
  app_id: string;
  contact_id: string;
  from: string;
  subject: string;
  snippet: string;
  message_id: string;
  received_ms: number;
  sentiment: Sentiment;
  seen: boolean;
  tutorial?: boolean;
}

/** `settings` in GET /api/outreach (the server's settings_view, not the stored MailSettings). */
export interface MailView {
  email: string | null;
  from_name: string;
  daily_cap: number;
  follow_up_days: number;
  configured: boolean;
  polish_available: boolean;
  last_check_ms: number | null;
  last_error: string | null;
}

export interface OutreachOverview {
  contacts: Contact[];
  emails: OutreachEmail[];
  replies: Reply[];
  due_follow_ups: string[];
  sent_today: number;
  unseen_replies: number;
  settings: MailView;
  /** Tutorial sandbox only: the demo applications to show instead of the real ones. */
  demo_apps?: Application[];
}

export interface PipelineSentiment {
  contacted: number;
  replied: number;
  response_rate: number;
  median_hours_to_reply: number | null;
  by_label: Record<string, number>;
  net_sentiment: number;
}

export interface AppSentiment {
  app_id: string;
  job: string;
  sent_ms: number;
  label: SentimentLabel | null;
  score: number | null;
  snippet: string | null;
  replies: number;
}

export interface SentimentView {
  summary: PipelineSentiment;
  apps: AppSentiment[];
}

export interface Recommender {
  id: string;
  name: string;
  title: string;
  org: string;
  email: string;
  relationship: string;
  known_since: string;
  notes: string;
  evidence: string[];
  tutorial?: boolean;
}

export type RecommenderInput = Omit<Recommender, 'id' | 'tutorial'>;

export interface Letter {
  id: string;
  recommender_id: string;
  app_id: string | null;
  addressee: string;
  body: string;
  status: LetterStatus;
  created_ms: number;
  updated_ms: number;
  sent_for_review_ms: number | null;
  approved_ms: number | null;
  polished: boolean;
  pdf: string | null;
  /** A tutorial demo letter: approving or sending it was a dry run, and no PDF is built. */
  tutorial?: boolean;
}

export interface LettersOverview {
  recommenders: Recommender[];
  letters: Letter[];
  candidate_name: string;
  /** Tutorial sandbox only: the demo applications to show instead of the real ones. */
  demo_apps?: Application[];
}

/** One profile bullet a recommender can have witnessed (GET /api/profile/bullets). */
export interface CatalogBullet {
  id: string;
  section: string;
  text: string;
}

const enc = encodeURIComponent;
const as = <T>(p: Promise<unknown>) => p as Promise<T>;

/** "6 December 2026": the viewer's local date for the letter (the server only knows UTC). */
export function localLetterDate(d = new Date()): string {
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

export const outreachApi = {
  overview: (o?: CallOptions) => as<OutreachOverview>(api.outreach.overview(o)),
  applications: (o?: CallOptions): Promise<Application[]> => api.applications.list(o),
  connectMail: (body: { email: string; app_password: string; from_name?: string }, o?: CallOptions) => as<MailView>(api.outreach.connectMail(body, o)),
  disconnectMail: (o?: CallOptions) => api.outreach.disconnectMail(o),
  mailSettings: (body: { daily_cap?: number; follow_up_days?: number }, o?: CallOptions) => as<MailView>(api.outreach.mailSettings(body, o)),
  addContact: (body: { app_id: string; name: string; email: string; role?: string }, o?: CallOptions) => as<Contact>(api.outreach.addContact(body, o)),
  removeContact: (id: string, o?: CallOptions) => api.outreach.removeContact(id, o),
  draft: (body: { app_id: string; contact_id: string; kind: EmailKind }, o?: CallOptions) => as<OutreachEmail>(api.outreach.draft(body, o)),
  editEmail: (id: string, body: { subject: string; body: string; attach_pdf: boolean }, o?: CallOptions) => as<OutreachEmail>(api.outreach.editEmail(id, body, o)),
  deleteEmail: (id: string, o?: CallOptions) => api.outreach.deleteEmail(id, o),
  polish: (id: string, o?: CallOptions) => as<OutreachEmail>(api.outreach.polish(id, o)),
  /** Sends mail: only ever called from the armed confirm button. */
  send: (id: string, o?: CallOptions) => as<OutreachEmail>(api.outreach.send(id, { confirm: true }, o)),
  checkInbox: (o?: CallOptions) => api.outreach.checkInbox(o),
  markSeen: (id: string, o?: CallOptions) => api.outreach.markSeen(id, o),
  sentiment: (o?: CallOptions) => as<SentimentView>(api.outreach.sentiment(o)),
};

export const lettersApi = {
  overview: (o?: CallOptions) => as<LettersOverview>(api.letters.overview(o)),
  bullets: (o?: CallOptions) => as<CatalogBullet[]>(api.profile.bullets(o)),
  applications: (o?: CallOptions): Promise<Application[]> => api.applications.list(o),
  addRecommender: (body: RecommenderInput, o?: CallOptions) => as<Recommender>(api.letters.addRecommender(body as unknown as Json, o)),
  updateRecommender: (id: string, body: RecommenderInput, o?: CallOptions) => as<Recommender>(api.letters.updateRecommender(id, body as unknown as Json, o)),
  removeRecommender: (id: string, o?: CallOptions) => api.letters.removeRecommender(id, o),
  generate: (body: { recommender_id: string; app_id: string | null }, o?: CallOptions) => as<Letter>(api.letters.generate(body, o)),
  /** `version`: the letter's `updated_ms` when the editor opened it; a newer one is a 409 (harden-assistant H9). */
  edit: (id: string, body: { addressee: string; body: string; version?: number }, o?: CallOptions) => as<Letter>(api.letters.edit(id, body, o)),
  remove: (id: string, o?: CallOptions) => api.letters.remove(id, o),
  render: (id: string, date: string, o?: CallOptions) => request<{ letter: Letter; watermarked: boolean; tutorial?: boolean }>('POST', `/api/letters/${enc(id)}/render`, { date }, o),
  /** Approval needs the version (updated_ms) of the text the user saw; only from the armed confirm. */
  approve: (id: string, version: number, o?: CallOptions) => as<Letter>(api.letters.approve(id, { confirm: true, version }, o)),
  /** Emails a DRAFT copy to the recommender; only from the armed confirm. */
  sendForReview: (id: string, date: string, o?: CallOptions) => request<Letter>('POST', `/api/letters/${enc(id)}/send`, { confirm: true, date }, o),
};
