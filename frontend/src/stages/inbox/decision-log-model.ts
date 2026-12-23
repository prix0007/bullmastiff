/**
 * gmail-agent-pipeline: the Inbox decision log's words and its API client (pure, unit-tested in
 * `frontend/test/gmail-agent-pipeline.test.ts`). It lives in the Inbox chunk, not in app.js.
 */
import { request, type CallOptions } from '../../api';
import type { AppMailItem, WaitCause } from '../../lib/tracking-api';
import { statusWord } from '../../lib/tracking-model';

export type Decision = 'moved' | 'no_change' | 'needs_you' | 'skipped' | 'waiting' | 'undone';
export type LogFilter = Decision | 'all';

/** One decision about one email (`GET /api/tracking/log`). */
export interface LogEntry {
  id: number;
  at_ms: number;
  decision: Decision;
  by: 'agent' | 'guard' | 'you' | 'system';
  label: string | null;
  sentiment: 'positive' | 'neutral' | 'negative' | null;
  confidence: number | null;
  app_id: string | null;
  mission: string | null;
  from_status: string | null;
  to_status: string | null;
  domain: string;
  subject: string;
  reason: string;
  evidence: string[];
  gmail_url: string | null;
  app_mail_id: number | null;
  /** A move whose email can still be undone (POST /api/tracking/gm-<app_mail_id>/undo). */
  undo: boolean;
  version: number | null;
  /** A needs-you entry that is still its email's decision: the email, for its controls. */
  item?: AppMailItem | null;
}

export interface LogPage {
  entries: LogEntry[];
  next_before: number | null;
  counts: Record<Decision, number>;
}

export const logApi = {
  list: (q: { decision?: Decision | null; before?: number | null; limit?: number } = {}, opts?: CallOptions) => {
    const p = new URLSearchParams();
    if (q.decision) p.set('decision', q.decision);
    if (q.before != null) p.set('before', String(q.before));
    p.set('limit', String(q.limit ?? 50));
    return request<LogPage>('GET', `/api/tracking/log?${p}`, undefined, opts);
  },
};

/** The filter chips' order (hud spec). */
export const DECISIONS: readonly Decision[] = ['moved', 'no_change', 'needs_you', 'skipped', 'waiting', 'undone'];

const WORDS: Record<Decision, string> = { moved: 'Moved', no_change: 'No change', needs_you: 'Needs you', skipped: 'Skipped', waiting: 'Waiting', undone: 'Undone' };

export const decisionText = (d: Decision): string => WORDS[d] ?? d;

/** A filter's link: `#inbox-log-skipped`, `#inbox-log-all`. */
export const logHash = (f: LogFilter): string => `#inbox-log-${f}`;

/** The filter a link opens, or null when the hash is not the log's (the old Needs you link still works). */
export function filterFromHash(hash: string): LogFilter | null {
  if (hash === '#inbox') return 'all';
  if (hash === '#inbox-needs-you') return 'needs_you';
  const m = /^#inbox-log-([a-z_]+)$/.exec(hash);
  if (!m) return null;
  const f = m[1] as LogFilter;
  return f === 'all' || DECISIONS.includes(f as Decision) ? f : null;
}

/** "Applied → Rejected", '' when nothing moved. */
export function moveText(e: Pick<LogEntry, 'from_status' | 'to_status'>): string {
  return e.from_status && e.to_status ? `${statusWord(e.from_status)} → ${statusWord(e.to_status)}` : '';
}

const LABELS: Record<string, string> = { ack: 'Acknowledgment', interview: 'Interview', assessment: 'Assessment', rejection: 'Rejection', offer: 'Offer', none: 'No stage' };
const pct = (c: number) => `${Math.round(c * 100)}%`;

/** "Rejection · negative · 93%", '' when the agent said nothing. */
export function labelText(e: Pick<LogEntry, 'label' | 'sentiment' | 'confidence'>): string {
  const label = e.label ? LABELS[e.label] ?? e.label[0]!.toUpperCase() + e.label.slice(1) : '';
  return [label, e.sentiment ?? '', e.confidence == null ? '' : pct(e.confidence)].filter(Boolean).join(' · ');
}

/** "Agent 93%" on a decision the agent made, else null. */
export function agentChip(e: Pick<LogEntry, 'by' | 'confidence'>): string | null {
  return e.by === 'agent' && e.confidence != null ? `Agent ${pct(e.confidence)}` : null;
}

const BY: Record<LogEntry['by'], string> = { agent: 'the agent', guard: 'the safety guard', you: 'you', system: 'the app' };

/** The reason tip: the full reason, who decided, and any phrase evidence. */
export function reasonTip(e: Pick<LogEntry, 'reason' | 'by' | 'evidence'>): string {
  const ev = e.evidence.length ? ` Phrases: ${e.evidence.map((x) => `“${x}”`).join(', ')}.` : '';
  return `${e.reason || 'No reason given.'} Decided by ${BY[e.by] ?? e.by}.${ev}`;
}

const CAUSES: Record<WaitCause, string> = {
  ai_off: 'AI is off',
  signed_out: 'Claude Code is not signed in',
  limit: 'The usage limit was reached',
  offline: 'The AI provider was offline',
  timeout: 'The AI provider timed out',
  budget: 'More than this check reads',
};

/** The banner: "3 emails waiting for the agent · AI is off". */
export function waitText(n: number, cause: WaitCause | null | undefined): string {
  const head = `${n} ${n === 1 ? 'email' : 'emails'} waiting for the agent`;
  return cause && CAUSES[cause] ? `${head} · ${CAUSES[cause]}` : head;
}

/** The next step: fix the AI settings, or just check again. */
export function waitAction(cause: WaitCause | null | undefined): 'settings' | 'check' {
  return cause === 'ai_off' || cause === 'signed_out' || cause === 'limit' ? 'settings' : 'check';
}
