/**
 * User-gated cards (assistant-full-coverage C3): a send, submit, approval, mark-applied or delete
 * the assistant may only PROPOSE. The card's own confirm button runs it here, through the SAME
 * request the stage's button makes (its endpoint and its confirmation), with the version the card
 * showed, so an item that changed since is refused by the server:
 *
 * 1. `POST /api/assistant/gate` (the server prepares the card again: still as shown?),
 * 2. the UI's own request (`gatedRequest`), through `request()` so the tutorial sandbox answers it,
 * 3. `POST /api/assistant/gate-done` (the server sees the effect and marks the card done).
 *
 * The request is built here from a fixed table of kinds, never from a URL the server or the model
 * sent. Ids must look like the app's ids.
 */
import { request, type CallOptions } from '../api';

export interface Gate {
  kind: string;
  id: string;
  version: string | number | null;
  intent?: 'success' | 'danger';
  confirm?: string;
  button?: string;
  preview?: { fields: Array<{ label: string; value: string }>; body: string | null };
  sid?: string | null;
  date?: string | null;
  web_note?: string | null;
}

export interface GateRequest {
  method: 'POST' | 'DELETE';
  path: string;
  body?: Record<string, unknown>;
}

export const GATE_KINDS: readonly string[] = [
  'send_email',
  'send_letter',
  'approve_letter',
  'approve_document',
  'submit_application',
  'mark_applied',
  'delete_application',
  'delete_contact',
  'delete_recommender',
  'delete_letter',
  'delete_draft',
  'delete_saved_search',
  'confirm_move',
  'assign_email',
];

const ID = /^[a-z0-9][a-z0-9-]{0,119}$/;
const SAVED_ID = /^[1-9][0-9]{0,15}$/;
const enc = encodeURIComponent;
/** `?expect=<version>` for a delete, or nothing when the card has no version. */
const expect = (v: Gate['version']): string => (v === null || v === undefined || v === '' ? '' : `?expect=${enc(String(v))}`);

/** The UI's own request for a gate, or null for a kind or id it doesn't know. */
export function gatedRequest(g: Pick<Gate, 'kind' | 'id' | 'version' | 'sid' | 'date'>): GateRequest | null {
  const id = String(g.id ?? '');
  const okId = g.kind === 'delete_saved_search' ? SAVED_ID.test(id) : ID.test(id);
  if (!okId) return null;
  const sid = g.sid ? String(g.sid) : '';
  // A delete card always carries the version it showed (review round 1): none, no request.
  if (g.kind.startsWith('delete_') && (g.version === null || g.version === undefined || g.version === '')) return null;
  switch (g.kind) {
    case 'send_email':
      // Outreach's Send: `{confirm: true}`, plus the digest of the email the card showed.
      return { method: 'POST', path: `/api/emails/${enc(id)}/send`, body: { confirm: true, expect: g.version } };
    case 'send_letter':
      // Letters' Send for review, plus the digest of the text and recipient the card showed.
      return { method: 'POST', path: `/api/letters/${enc(id)}/send`, body: { confirm: true, date: g.date, expect: g.version } };
    case 'approve_letter':
      return { method: 'POST', path: `/api/letters/${enc(id)}/approve`, body: { confirm: true, version: g.version } };
    case 'approve_document':
      return { method: 'POST', path: `/api/documents/${enc(id)}/approve`, body: { confirm: true, version: g.version } };
    case 'submit_application':
      // The auto-apply card's named Submit: the reviewed revision and the confirmation.
      return sid && /^[A-Za-z0-9_-]{1,80}$/.test(sid) ? { method: 'POST', path: `/api/apply/sessions/${enc(sid)}/submit`, body: { review_rev: g.version, confirm: true } } : null;
    case 'mark_applied':
      return sid && /^[A-Za-z0-9_-]{1,80}$/.test(sid) ? { method: 'POST', path: `/api/apply/sessions/${enc(sid)}/mark-applied`, body: {} } : null;
    // final-lows 3: a delete names the version the card showed; the route refuses another (409).
    case 'delete_application':
      return { method: 'DELETE', path: `/api/applications/${enc(id)}${expect(g.version)}` };
    case 'delete_contact':
      return { method: 'DELETE', path: `/api/contacts/${enc(id)}${expect(g.version)}` };
    case 'delete_recommender':
      return { method: 'DELETE', path: `/api/recommenders/${enc(id)}${expect(g.version)}` };
    case 'delete_letter':
      return { method: 'DELETE', path: `/api/letters/${enc(id)}${expect(g.version)}` };
    case 'delete_draft':
      return { method: 'DELETE', path: `/api/emails/${enc(id)}${expect(g.version)}` };
    case 'delete_saved_search':
      return { method: 'DELETE', path: `/api/saved-searches/${enc(id)}${expect(g.version)}` };
    // track-applications-from-gmail: Inbox's Move to rejected / offer, with the item version the card showed.
    case 'confirm_move':
      return typeof g.version === 'number' ? { method: 'POST', path: `/api/tracking/${enc(id)}/confirm`, body: { expect: g.version } } : null;
    // gmail-ack-flow: Inbox's Add to mission for ONE email; the card carries the mission (sid) and its label (date).
    case 'assign_email':
      return typeof g.version === 'number' && sid && ID.test(sid) && g.date ? { method: 'POST', path: `/api/tracking/${enc(id)}/assign`, body: { app_id: sid, kind: g.date, expect: g.version } } : null;
    default:
      return null;
  }
}

/** What the button says while its request runs, and what an outcome is called. */
export function gateWords(kind: string): { busy: string; done: string; not: string; noun: string } {
  if (kind.startsWith('send')) return { busy: 'Sending…', done: 'Sent', not: 'Not sent', noun: kind === 'send_letter' ? 'Letters' : 'Outreach' };
  if (kind.startsWith('approve')) return { busy: 'Approving…', done: 'Approved', not: 'Not approved', noun: kind === 'approve_letter' ? 'Letters' : 'Resumes → Documents' };
  if (kind === 'submit_application') return { busy: 'Submitting…', done: 'Submitted', not: 'Not submitted', noun: 'the auto-apply card in Resumes' };
  if (kind === 'confirm_move') return { busy: 'Moving…', done: 'Moved', not: 'Not moved', noun: 'Inbox' };
  if (kind === 'assign_email') return { busy: 'Adding…', done: 'Added', not: 'Not added', noun: 'Inbox' };
  if (kind === 'mark_applied') return { busy: 'Marking…', done: 'Marked applied', not: 'Not marked', noun: 'Resumes' };
  return { busy: 'Deleting…', done: 'Deleted', not: 'Not deleted', noun: 'the page it was on' };
}

/** Run the UI's request for `g` (the user clicked the card's own button). */
export async function runGate(g: Gate, opts?: CallOptions): Promise<unknown> {
  const r = gatedRequest(g);
  if (!r) throw new Error("This card can't be run here.");
  return request(r.method, r.path, r.body, opts);
}
