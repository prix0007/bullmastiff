import type { Application, ApplyField, ApplySnapshot, ApplyState, FieldGroup, FieldSource, MissionApply, MissionsDoc } from '../../api';
import type { ChipTone } from '../../components/hud-chip';
import { browserName, browserWindow } from '../../lib/browser-name';

/**
 * Pure helpers behind auto-apply's Apply menu and review card (add-auto-apply, design D1, D11, D18,
 * D21, D32). No DOM, no requests: the card and the stage render what these return.
 */

/** The D11 chip labels. */
export const SOURCE_LABEL: Readonly<Record<FieldSource, string>> = {
  profile: 'Profile',
  resume: 'Resume',
  cover_letter: 'Approved cover letter',
  approved_answer: 'Approved answer',
  draft_answer: 'Draft answer: review it',
  preference: 'Preferences',
  you: 'You',
  browser: 'Changed in the browser',
  needs_you: 'Needs you',
  skipped: 'Skipped',
  declined: 'Declined to self-identify',
  claude_draft: 'Drafted by Claude: review',
};

/** The chip's text: a draft the user accepted reads "Draft answer: reviewed" (D13). */
export function chipLabel(f: ApplyField): string {
  if (f.source === 'draft_answer' && f.status === 'filled') return 'Draft answer: reviewed';
  if (f.source === 'claude_draft' && f.status === 'filled') return 'Drafted by Claude: reviewed';
  if (f.source === 'browser') return `Changed in ${browserName()}`;
  return SOURCE_LABEL[f.source] ?? f.source;
}

const TRUE_SOURCES = new Set<FieldSource>(['profile', 'resume', 'cover_letter', 'approved_answer', 'preference']);

/** D18.4: success for true sources, warning for drafts, what needs you and failed fills, neutral otherwise. */
export function chipTone(f: ApplyField): ChipTone {
  if (f.status === 'fill_failed' || f.status === 'site_error') return 'warn';
  if ((f.source === 'draft_answer' || f.source === 'claude_draft') && f.status !== 'filled') return 'warn';
  if (f.source === 'needs_you' && f.status !== 'skipped') return 'warn';
  if (TRUE_SOURCES.has(f.source)) return 'ok';
  return 'neutral';
}

/** apply-agent A8: a mark next to the source chip. Info marks are blue; neutral ones grey. */
export interface FieldMark {
  text: string;
  tone: 'info' | 'neutral';
  /** Longer detail for a `hud-info-tip` (short copy on the row, the rest on demand). */
  tip?: string;
}

/** The row's extra marks: matched by Claude, filled because of the setting, an earlier page. */
export function fieldMarks(f: ApplyField): FieldMark[] {
  const out: FieldMark[] = [];
  if (f.claude === 'mapped') out.push({ text: 'Matched by Claude', tone: 'neutral', tip: `Claude recognised this field. The value comes from: ${SOURCE_LABEL[f.source] ?? f.source}.` });
  if (f.claude === 'drafted' && f.source !== 'claude_draft') out.push({ text: 'Answered by Claude', tone: 'neutral', tip: 'Claude answered from a quote in your profile. Check it before you submit.' });
  if (f.by_setting) out.push({ text: 'Filled: your setting allows it', tone: 'info', tip: '"Let Claude fill every field" is on in Settings → Preferences. Change this value here if it isn\'t right.' });
  return out;
}

/** Whether a row can be edited in the card (files and unknown parts are done in the browser). */
export function isEditable(f: ApplyField): boolean {
  return f.control !== 'file' && f.control !== 'unknown' && !f.locked;
}

/** "Use this answer" applies to a draft (the generator's or Claude's) still waiting for review. */
export function canAcceptDraft(f: ApplyField): boolean {
  return (f.source === 'draft_answer' || f.source === 'claude_draft') && f.status === 'needs_review' && !!f.value;
}

/** The one-line Claude status over the field list (null when Claude wasn't asked). */
export function claudeStatus(s: Pick<ApplySnapshot, 'claude'>): { text: string; tip: string } | null {
  const c = s.claude;
  if (!c?.connected || (!c.asked && !c.failed)) return null;
  if (c.failed) return { text: "Claude couldn't help this time", tip: `Those fields keep what Bullmastiff found on its own. Fill the rest here or in ${browserName()}.` };
  return {
    text: `Claude read ${c.asked} field${c.asked === 1 ? '' : 's'}`,
    tip: 'Claude saw a masked summary of your profile and the field labels, never your email or phone. Values it matched come from your profile or answers; anything it drafted needs your review.',
  };
}

/** How the app got to the form, when the listing itself wasn't it: one line and the steps. */
export function trailText(s: Pick<ApplySnapshot, 'trail'>): { text: string; tip: string } | null {
  const t = s.trail ?? [];
  if (!t.length) return null;
  return {
    text: `Found the form in ${t.length} step${t.length === 1 ? '' : 's'}`,
    tip: t.map((x, i) => `${i + 1}. ${x.text}${x.why ? ` (Claude: ${x.why})` : ''}`).join(' · '),
  };
}

export const GROUP_LABEL: Readonly<Record<FieldGroup, string>> = {
  about: 'About you',
  links: 'Links',
  documents: 'Documents',
  questions: 'Questions',
  eligibility: 'Eligibility and pay',
  self_id: 'Voluntary self-identification',
  unrecognised: 'Not recognised',
};
export const GROUP_ORDER: readonly FieldGroup[] = ['about', 'links', 'documents', 'questions', 'eligibility', 'self_id', 'unrecognised'];

/** The field list's groups in D18 order; an empty group is left out. */
export function groupFields(fields: readonly ApplyField[]): Array<{ group: FieldGroup; label: string; fields: ApplyField[] }> {
  return GROUP_ORDER.map((group) => ({ group, label: GROUP_LABEL[group], fields: fields.filter((f) => f.group === group) })).filter((g) => g.fields.length);
}

/** "<f> filled · <b> need you · <s> skipped": `b` counts what blocks Submit. */
export function summaryText(s: Pick<ApplySnapshot, 'counts' | 'blocking'>): string {
  return `${s.counts.filled} filled · ${s.blocking.length} need you · ${s.counts.skipped} skipped`;
}

export function blockingText(n: number): string {
  return `${n} field(s) need you before you can submit.`;
}

/** Whole seconds left in the Submit cooldown (0 when none). */
export function cooldownLeft(s: Pick<ApplySnapshot, 'cooldown_until_ms'>, now = Date.now()): number {
  const left = (s.cooldown_until_ms ?? 0) - now;
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

/** Submit sends nothing: outside review, with fields that need the user, or before the form's CAPTCHA is done. */
export function isBlocked(s: Pick<ApplySnapshot, 'state' | 'blocking' | 'captcha_waiting'>): boolean {
  return s.state !== 'review' || s.blocking.length > 0 || !!s.captcha_waiting;
}

/** The line under Submit (D18.5). */
export function submitReason(s: ApplySnapshot, now = Date.now()): string {
  if (s.blocking.length) return blockingText(s.blocking.length);
  if (s.captcha_waiting) return `Complete the CAPTCHA in ${browserWindow()} first.`;
  const left = cooldownLeft(s, now);
  if (left) return `You can submit again in ${left} s.`;
  return 'Nothing is sent until you press this.';
}

/** A hand-off that ends by itself once the check is done (never after the Submit click). */
export function carriesOn(s: Pick<ApplySnapshot, 'handoff'>): boolean {
  return !!s.handoff && !s.handoff.submit_clicked && (s.handoff.reason === 'captcha' || s.handoff.reason === 'bot_check');
}

/** How the session's state reads in "Show auto-apply (<state>)". */
export function stateLabel(state: ApplyState): string {
  switch (state) {
    case 'detecting':
      return 'starting';
    case 'opening':
      return 'opening the listing';
    case 'filling':
      return 'filling';
    case 'review':
      return 'ready to submit';
    case 'needs_input':
      return 'needs you';
    case 'handoff':
      return `waiting for you in ${browserName()}`;
    case 'submitting':
      return 'sending';
    case 'submitted':
      return 'sent';
    case 'failed':
      return 'failed';
    default:
      return 'cancelled';
  }
}

export interface StepView {
  name: string;
  state: 'done' | 'current' | 'pending';
}

/** D18.3: Starting <browser>, Opening the listing, Reading the form, Filling <n> fields, Submitting. */
export function progressSteps(s: Pick<ApplySnapshot, 'state' | 'progress'>): StepView[] {
  const total = s.progress?.total ?? 0;
  const names = [`Starting ${browserName()}`, 'Opening the listing', 'Reading the form', total ? `Filling ${total} fields` : 'Filling the fields', 'Submitting'];
  let at: number;
  if (s.state === 'detecting') at = 0;
  else if (s.state === 'opening') at = 1;
  else if (s.state === 'filling') at = s.progress ? 3 : 2;
  else if (s.state === 'submitting') at = 4;
  else at = 5;
  return names.map((name, i) => ({ name, state: i < at ? 'done' : i === at ? 'current' : 'pending' }));
}

/** "7 Dec 2026": dates in the HUD's own short form. */
export function shortDate(ms: number): string {
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** D32: the warning before a second application. */
export function reapplyText(company: string, atMs: number): string {
  return `You may have already applied to ${company} on ${shortDate(atMs)}.`;
}

const TERMINAL = new Set<ApplyState>(['submitted', 'failed', 'cancelled']);

/** A session that still holds the slot, or waits for the user's "Mark as Applied" (D20). */
export function sessionLive(s: ApplySnapshot | null | undefined): s is ApplySnapshot {
  return !!s && (!TERMINAL.has(s.state) || !!s.result?.needs_mark_applied);
}

export interface AutoItem {
  /** start: begin a session; reapply: show the D32 warning first; show: reopen the card. */
  mode: 'start' | 'reapply' | 'show' | 'disabled';
  enabled: boolean;
  text: string;
  /** A longer reason shown under the disabled item (D4: a board whose terms forbid automation). */
  note?: string;
}

/** desktop-security-hardening D4: why a job board's listing is never auto-applied. */
export const NO_AUTOMATION_NOTE = "This site's terms don't allow automated forms. Use Copy details instead.";

/**
 * The menu's first item (D1, D32). The reason a disabled item gives is in its own text (no tooltip).
 * `app` gives the status (an Applied mission sent by hand is "already sent").
 */
export function menuAuto(app: Pick<Application, 'id' | 'status'>, m: MissionApply | undefined, doc: MissionsDoc | null, session: ApplySnapshot | null, docFailed = false): AutoItem {
  if (session && session.app_id === app.id && sessionLive(session)) return { mode: 'show', enabled: true, text: `Show auto-apply (${stateLabel(session.state)})` };
  if ((!doc || !m) && docFailed) return { mode: 'disabled', enabled: false, text: "Auto-apply: couldn't check. Open the menu again to retry" };
  if (!doc || !m) return { mode: 'disabled', enabled: false, text: 'Auto-apply: checking…' };
  const off = (why: string): AutoItem => ({ mode: 'disabled', enabled: false, text: `Auto-apply: ${why}` });
  if (m.reason === 'no_listing_url') return off('needs a job link');
  if (m.reason === 'portal_forbids_automation') return { ...off('not allowed on this site'), note: NO_AUTOMATION_NOTE };
  if (!m.supported) return off('not available for this site');
  if (!doc.browser.available) return off('no supported browser found');
  const last = m.last_attempt;
  if (last?.state === 'submitted' && (m.maybe_applied?.by !== 'you_in_brave' || app.status !== 'generated')) return off(`already sent on ${shortDate(last.submitted_ms ?? last.started_ms)}`);
  const otherLive = sessionLive(session) && session!.app_id !== app.id;
  if (otherLive || (doc.active_session_id && doc.active_session_id !== session?.session_id)) return off('another application is in progress');
  // apply-agent A1: the generic adapter works on the listing's own site.
  const text = `Auto-apply on ${m.ats === 'generic' || !m.ats_label ? 'this site' : m.ats_label}`;
  return m.maybe_applied ? { mode: 'reapply', enabled: true, text } : { mode: 'start', enabled: true, text };
}

const FAILED_BECAUSE: Readonly<Record<string, string>> = {
  no_confirmation: 'No confirmation seen: check if it was sent',
  page_changed: 'Failed: the page kept changing',
  page_unreadable: "Failed: the page couldn't be read",
};

/** A failure that names the browser. */
function failedBecause(code: string): string | undefined {
  if (code === 'browser_not_responding') return `Failed: ${browserName()} stopped responding`;
  if (code === 'browser_error') return `Failed: ${browserName()} refused a step`;
  return FAILED_BECAUSE[code];
}

/** Text for a past attempt (the details panel's history). */
export function attemptStateText(state: ApplyState, by: 'app' | 'you_in_brave' | null, code: string | null): string {
  if (state === 'submitted') return by === 'you_in_brave' ? `Sent by you in ${browserName()}` : 'Sent';
  if (state === 'failed') return failedBecause(code ?? '') ?? 'Failed';
  if (state === 'cancelled') return code === 'expired' ? 'Stopped: it waited too long' : 'Cancelled';
  return stateLabel(state);
}

/** apply-agent-context: the multi-step line ("Page 2 of ~3: filled 7, 2 need you"), else "N pages read". */
export function pagesText(s: Pick<ApplySnapshot, 'pages_done' | 'page_line'>): string | null {
  if (s.page_line) return s.page_line;
  const n = s.pages_done ?? 0;
  return n ? `${n + 1} pages read` : null;
}
