/**
 * Track applications from Gmail: the words and decisions the Settings panel, the Inbox list, the
 * bell and the mission cards share (pure, unit-tested in `frontend/test/tracking-model.test.ts`).
 */
import type { Application } from '../api';
import type { AppMailItem, CheckResult, MailKind, TrackingSettings } from './tracking-api';

/** "just now", "3 min ago", "2 h ago", "4 d ago". */
export function agoShort(ms: number, now = Date.now()): string {
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

const missions = (n: number) => `${n} ${n === 1 ? 'mission' : 'missions'}`;

/** "1 needs you", "2 need you". */
const needText = (n: number) => `${n} ${n === 1 ? 'needs' : 'need'} you`;

/** Settings' status line: "Last checked 3 min ago · 2 missions moved · 1 needs you". */
export function statusLine(s: TrackingSettings, now = Date.now(), needs = 0): string {
  if (!s.gmail_connected) return 'Connect Gmail to use this.';
  if (s.running) return 'Checking…';
  if (s.last_error) return `Last check failed: ${s.last_error}`;
  if (s.last_check_ms == null) return s.enabled ? 'Not checked yet.' : 'Off.';
  return `Last checked ${agoShort(s.last_check_ms, now)} · ${missions(s.last_moved)} moved${needs ? ` · ${needText(needs)}` : ''}`;
}

/** The toast after Check now. */
export function checkMessage(r: CheckResult): string {
  const parts: string[] = [];
  if (r.moved) parts.push(`${missions(r.moved)} moved`);
  if (r.needs_you) parts.push(needText(r.needs_you));
  if (r.waiting) parts.push(`${r.waiting} waiting`);
  if (parts.length) return `Gmail: ${parts.join(' · ')}`;
  return r.read ? `Gmail: ${r.read} ${r.read === 1 ? 'email' : 'emails'} read · nothing to move` : 'Gmail: no new emails';
}

/** The badge variant of a label: red for a rejection, green for an offer. */
export function kindVariant(kind: MailKind): 'danger' | 'success' | 'primary' | 'neutral' {
  if (kind === 'rejection') return 'danger';
  if (kind === 'offer') return 'success';
  if (kind === 'interview' || kind === 'assessment') return 'primary';
  return 'neutral';
}

export function kindText(kind: MailKind): string {
  return { ack: 'Acknowledged', interview: 'Interview', assessment: 'Next step', rejection: 'Rejection', offer: 'Offer', other: 'Other' }[kind] ?? 'Other';
}

const STATUS_WORD: Record<string, string> = { generated: 'Generated', applied: 'Applied', interview: 'Interview', offer: 'Offer', rejected: 'Rejected', archived: 'Archived' };
export const statusWord = (s: string | null | undefined): string => (s ? STATUS_WORD[s] ?? s : '');

/** "Move to rejected", "Move to offer". */
export function moveLabel(to: string | null): string {
  return `Move to ${(to ?? '').toLowerCase()}`;
}

/** A rejection move is red, everything else green (button intents). */
export function moveIntent(to: string | null): 'danger' | 'success' {
  return to === 'rejected' ? 'danger' : 'success';
}

/** What happened, in a few words. */
export function stateText(i: Pick<AppMailItem, 'state' | 'from_status' | 'to_status' | 'by_claude'>): string {
  switch (i.state) {
    case 'moved':
      return `Moved to ${statusWord(i.to_status)}`;
    case 'confirmed':
      return `Moved to ${statusWord(i.to_status)} by you`;
    case 'suggested':
      return i.by_claude ? `Claude suggests ${statusWord(i.to_status)}` : `Suggests ${statusWord(i.to_status)}`;
    case 'unmatched':
      return 'Unmatched';
    case 'undone':
      return 'Undone';
    case 'superseded':
      return 'Your change kept';
    case 'dismissed':
      return 'Dismissed';
    default:
      return 'No change';
  }
}

const pct = (c: number | null) => `${Math.round((c ?? 0) * 100)}%`;

/** "Agent 86%" on an item the agent moved or attached, else null. */
export function aiChip(i: Pick<AppMailItem, 'ai'> & Partial<Pick<AppMailItem, 'state'>>): string | null {
  return i.ai && (i.ai.state === 'attached' || i.state === 'moved') ? `Agent ${pct(i.ai.confidence)}` : null;
}

/** The agent chip's tip: how sure it was and why. */
export function aiTip(i: Pick<AppMailItem, 'ai'>): string {
  if (!i.ai) return '';
  if (i.ai.confidence == null) return i.ai.reason ? `Suggested by the earlier rules: ${i.ai.reason}` : 'Suggested by the earlier rules.';
  return `The agent is ${pct(i.ai.confidence)} sure: ${i.ai.reason}`;
}

/** Assign's choices: Claude's suggestion first ("Suggested (72%): …"), then the tied or open missions. */
export function assignChoices(i: Pick<AppMailItem, 'ai' | 'candidates'>, open: ReadonlyArray<{ id: string; job: string }>): Array<{ id: string; job: string }> {
  const base = i.candidates.length ? i.candidates.map((c) => ({ id: c.id, job: c.job ?? c.id })) : [...open];
  const s = i.ai?.state === 'suggested' ? i.ai : null;
  if (!s?.app_id) return base;
  const job = s.job ?? base.find((c) => c.id === s.app_id)?.job ?? s.app_id;
  // An old rule-made suggestion has no confidence: "Suggested", never "Suggested (0%)".
  const head = s.confidence == null ? 'Suggested' : `Suggested (${pct(s.confidence)})`;
  return [{ id: s.app_id, job: `${head}: ${job}` }, ...base.filter((c) => c.id !== s.app_id)];
}

/** Settings' Auto-attach field: a whole percentage, 50 to 99 ('' when fine). */
export function thresholdError(v: string): string {
  const n = Number(v);
  return v.trim() !== '' && Number.isInteger(n) && n >= 50 && n <= 99 ? '' : 'A whole percentage, 50 to 99.';
}

/** The evidence behind an item, for its info tip. */
export function evidence(i: Pick<AppMailItem, 'label' | 'from_domain' | 'received_ms' | 'cues' | 'snippet' | 'by_claude' | 'ai'> & Partial<Pick<AppMailItem, 'state'>>): string {
  const date = new Date(i.received_ms).toISOString().slice(0, 10);
  const cues = i.cues.length ? ` Cues: ${i.cues.join(', ')}.` : '';
  const who = aiChip(i) ? ` ${aiTip(i)}` : i.by_claude ? (i.state === 'moved' ? ' Labelled by Claude.' : ' Labelled by Claude (a suggestion only).') : '';
  const snip = i.snippet ? ` “${i.snippet}”` : '';
  return `${i.label} from ${i.from_domain || 'an unknown sender'} on ${date}.${cues}${who}${snip}`;
}

/** Items shown in Inbox → Application emails: everything but dismissed ones. */
export function listed(items: readonly AppMailItem[]): AppMailItem[] {
  return items.filter((i) => i.state !== 'dismissed');
}

/** Items that wait for the user (a suggestion or an unmatched email) come first. */
export function needsYou(i: Pick<AppMailItem, 'state'>): boolean {
  return i.state === 'suggested' || i.state === 'unmatched';
}

/** Unread notifications for the bell (an undone move stays, saying Undone, until read). */
export function bellItems(items: readonly AppMailItem[]): AppMailItem[] {
  return items.filter((i) => !i.read && (i.state === 'moved' || i.state === 'undone' || needsYou(i)));
}

/** The bell's line for a move: "Rejected · Quillfeather Labs" (or "Undone · …"). */
export function bellText(i: AppMailItem): string {
  const who = i.ai_company || i.job?.split(' · ').pop() || i.from_domain || 'Gmail';
  return `${i.state === 'undone' ? 'Undone' : statusWord(i.to_status)} · ${who}`;
}

/** The Open in Gmail link's accessible name (open-app-email-and-brand). */
export function openGmailLabel(i: Pick<AppMailItem, 'subject'>): string {
  return `Open in Gmail: ${i.subject || '(no subject)'} (opens in a new tab)`;
}

/** The bell's second line: the subject and when it came. */
export function notifGmailSub(i: Pick<AppMailItem, 'subject' | 'received_ms' | 'from_domain'>, now = Date.now()): string {
  return [i.subject, i.from_domain, agoShort(i.received_ms, now)].filter(Boolean).join(' · ');
}

/**
 * The "From Gmail" note of a mission: the evidence of its last status change when that change came
 * from Gmail (a `gmail` event at the same moment), or null. An undone move has no tag.
 */
export function gmailTag(a: Pick<Application, 'events'>): string | null {
  const events = a.events ?? [];
  const last = [...events].reverse().find((e) => e.kind === 'status');
  if (!last) return null;
  const g = events.find((e) => e.kind === 'gmail' && e.at_ms === last.at_ms);
  if (!g || g.detail.startsWith('undone')) return null;
  return `Moved from Gmail: ${g.detail}`;
}

// ------------------------------------------------------------------ gmail-ack-flow

/** Listed emails that wait for the user: suggestions and emails that need you. */
export function waitingCount(items: readonly AppMailItem[]): number {
  return listed(items).filter(needsYou).length;
}

/** The bell's grouped row: "1 email needs you", "2 emails need you". */
export function needsYouText(n: number): string {
  return n === 1 ? '1 email needs you' : `${n} emails need you`;
}

/** The bell's rows: unread emails that need you grouped into one count, the rest one row each. */
export function bellGroups(items: readonly AppMailItem[]): { needs: number; rest: AppMailItem[] } {
  const unread = bellItems(items);
  return { needs: unread.filter(needsYou).length, rest: unread.filter((i) => !needsYou(i)) };
}

/** What an email is, for Add to mission (the user's own label). */
export const KIND_CHOICES: ReadonlyArray<{ value: MailKind; label: string }> = [
  { value: 'ack', label: 'Confirmation' },
  { value: 'interview', label: 'Interview' },
  { value: 'rejection', label: 'Rejection' },
  { value: 'offer', label: 'Offer' },
  { value: 'other', label: 'Just info' },
];

/** New mission's prefilled job name ("Data Engineer · Globex"), or null when the email names no company and role. */
export function newMissionJob(i: Pick<AppMailItem, 'new_mission'>): string | null {
  return i.new_mission?.trim() || null;
}

/** Claude's reason or question for an email, '' when there is none. */
export function claudeReason(i: Pick<AppMailItem, 'ai' | 'ai_reason'>): string {
  return i.ai?.reason || i.ai_reason || '';
}
