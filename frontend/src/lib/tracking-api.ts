/**
 * Track applications from Gmail (track-applications-from-gmail): the typed client for
 * `/api/tracking`. Every call goes through `request()`, so a tutorial's sandbox answers it.
 */
import { request, type CallOptions } from '../api';

export type MailKind = 'ack' | 'interview' | 'assessment' | 'rejection' | 'offer' | 'other';
export type MailState = 'moved' | 'suggested' | 'confirmed' | 'unmatched' | 'info' | 'undone' | 'superseded' | 'dismissed';

export interface TrackingSettings {
  /** On now (the user's choice, else on while Gmail is connected). */
  enabled: boolean;
  /** The user's own choice, null while it follows the Gmail connection. */
  chosen: boolean | null;
  interval_min: number;
  gmail_connected: boolean;
  last_check_ms: number | null;
  last_moved: number;
  last_error: string | null;
  next_check_ms: number | null;
  running: boolean;
  /** "Move at": the agent moves a mission at or above this confidence (0.50-0.99). */
  ai_match_threshold: number;
}

/** Why emails wait for the agent (gmail-agent-pipeline D6). */
export type WaitCause = 'ai_off' | 'signed_out' | 'limit' | 'offline' | 'timeout' | 'budget';

/** The AI match on an item (gmail-ai-match): an attached email, or an Unmatched email's pick. */
export interface AiMatch {
  state: 'attached' | 'suggested';
  app_id: string | null;
  job: string | null;
  /** null on an old rule-made suggestion (no AI was involved). */
  confidence: number | null;
  reason: string;
}

export interface AppMailItem {
  /** "gm-<n>". */
  id: string;
  from_domain: string;
  subject: string;
  received_ms: number;
  kind: MailKind;
  /** acknowledgment, interview, assessment, rejection, offer, other. */
  label: string;
  cues: string[];
  snippet: string;
  by_claude: boolean;
  app_id: string | null;
  job: string | null;
  status: string | null;
  candidates: Array<{ id: string; job: string | null }>;
  state: MailState;
  from_status: string | null;
  to_status: string | null;
  read: boolean;
  updated_ms: number;
  can_undo: boolean;
  /** The email in Gmail's web app (a Message-ID search), null when the account is not Gmail. */
  gmail_url?: string | null;
  ai?: AiMatch | null;
  /** A demo item from a tutorial's sandbox. */
  tutorial?: boolean;
  /** gmail-ack-flow: neither the rules nor Claude settled it; the user answers (Unmatched). */
  needs_you?: boolean;
  /** Claude's reason or question, also when it suggested nothing ('' when none). */
  ai_reason?: string;
  /** The company and role the email names (from Claude, found in the email), '' when none. */
  ai_company?: string;
  ai_title?: string;
  /** New mission's prefilled job name ("Data Engineer · Globex"), null unless both are named. */
  new_mission?: string | null;
  /** The user's Add to mission placed it (Undo puts it back to Needs you). */
  assigned?: boolean;
}

/** An email Claude (or the user) called not job-related (gmail-ack-flow). */
export interface SkippedItem {
  id: string;
  from_domain: string;
  subject: string;
  received_ms: number;
  /** Claude's reason, '' when the user marked it. */
  ai_reason: string;
  by_claude: boolean;
}

export interface TrackingOverview {
  settings: TrackingSettings;
  items: AppMailItem[];
  unread: number;
  /** At most 20 emails Claude or the user skipped, newest first (gmail-ack-flow). */
  skipped?: SkippedItem[];
  /** gmail-agent-pipeline: emails waiting for the agent, and why. */
  waiting?: number;
  wait_cause?: WaitCause | null;
  /** Emails that need the user. */
  needs_you?: number;
  /** The AI provider can run the agent now. */
  agent_ready?: boolean;
}

/** POST /api/tracking/check (gmail-agent-pipeline): what the check did with the emails it read. */
export interface CheckResult {
  read: number;
  moved: number;
  needs_you: number;
  skipped: number;
  no_change: number;
  waiting: number;
}

export interface ItemAnswer {
  item: AppMailItem;
  unread: number;
}

const enc = encodeURIComponent;

export const trackingApi = {
  overview: (opts?: CallOptions) => request<TrackingOverview>('GET', '/api/tracking', undefined, opts),
  saveSettings: (body: Partial<Pick<TrackingSettings, 'enabled' | 'interval_min' | 'ai_match_threshold'>>, opts?: CallOptions) =>
    request<{ settings: TrackingSettings }>('PATCH', '/api/tracking/settings', body, opts),
  check: (opts?: CallOptions) => request<CheckResult>('POST', '/api/tracking/check', undefined, opts),
  /** Undo a move; `expect` (the version seen) and `entry` (the log entry clicked) refuse a stale Undo with 409. */
  undo: (id: string, seen: { expect?: number | null; entry?: number } = {}, opts?: CallOptions) => {
    const body: { expect?: number; entry?: number } = {};
    if (seen.expect != null) body.expect = seen.expect;
    if (seen.entry != null) body.entry = seen.entry;
    return request<ItemAnswer>('POST', `/api/tracking/${enc(id)}/undo`, Object.keys(body).length ? body : undefined, opts);
  },
  confirm: (id: string, expect?: number, opts?: CallOptions) => request<ItemAnswer>('POST', `/api/tracking/${enc(id)}/confirm`, expect === undefined ? {} : { expect }, opts),
  /** Add to mission: the mission and, optionally, what the email is (gmail-ack-flow). */
  assign: (id: string, appId: string, kind?: MailKind, opts?: CallOptions) => request<ItemAnswer>('POST', `/api/tracking/${enc(id)}/assign`, kind ? { app_id: appId, kind } : { app_id: appId }, opts),
  /** Not a job email: skipped (gmail-ack-flow). */
  notJob: (id: string, opts?: CallOptions) => request<{ ok: boolean; unread: number }>('POST', `/api/tracking/${enc(id)}/not-job`, undefined, opts),
  dismiss: (id: string, opts?: CallOptions) => request<ItemAnswer>('POST', `/api/tracking/${enc(id)}/dismiss`, undefined, opts),
  read: (id: string, opts?: CallOptions) => request<{ ok: boolean; unread: number }>('POST', `/api/tracking/${enc(id)}/read`, undefined, opts),
  readAll: (opts?: CallOptions) => request<{ ok: boolean; unread: number }>('POST', '/api/tracking/read-all', undefined, opts),
};
