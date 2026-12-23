import type { Application, AppStatus } from '../../api';
import { gmailTag } from '../../lib/tracking-model';
import type { TrackingSettings } from '../../lib/tracking-api';

/**
 * The Pipeline stage's pure model (p4 T4b): columns, cards, the optimistic move and the keyboard
 * state machine. No DOM, so Vitest covers it directly.
 */

export const COLUMNS = ['generated', 'applied', 'interview', 'offer', 'rejected'] as const;
export type Column = (typeof COLUMNS)[number];

export const COLUMN_LABEL: Readonly<Record<Column, string>> = {
  generated: 'Generated',
  applied: 'Applied',
  interview: 'Interview',
  offer: 'Offer',
  rejected: 'Rejected',
};

/** What an empty column says: what moves a card there. */
export const EMPTY_HINT: Readonly<Record<Column, string>> = {
  generated: 'Build a resume in Resumes and it lands here.',
  applied: 'Sending an email in Outreach moves a card here, or move one yourself.',
  interview: 'An interview reply in the Inbox moves a card here, or move one yourself.',
  offer: 'Move a card here when you get an offer.',
  rejected: 'Move a card here when a role says no.',
};

export const isColumn = (s: string): s is Column => (COLUMNS as readonly string[]).includes(s);

export interface Card {
  id: string;
  /** The full job name (the mission's name): the card's accessible name and tooltip. */
  title: string;
  /** The mission's own company, else the listing's; empty when unknown or only guessed (never invented). */
  company: string;
  /** The header's second line: the job name without a leading company (the whole name otherwise). */
  role: string;
  /** The resume's ATS match, 0-100. */
  ats: number;
  age: string;
  updatedMs: number;
  column: Column;
  /** A demo application from a tutorial's sandbox. */
  tutorial?: boolean;
  /** The evidence when the last status change came from Gmail (track-applications-from-gmail). */
  gmail?: string;
}

/**
 * The mission's company: its own (the user's correction, or what was read from the job), else the
 * listing's. A guess is never shown as a fact on the card; the dialog shows it marked.
 */
export function missionCompany(a: Pick<Application, 'company' | 'company_by' | 'report'>): string {
  const own = a.company_by === 'guess' ? '' : a.company?.trim();
  return own || (a.report?.source?.company?.trim() ?? '');
}

export function cardOf(a: Application, now = Date.now()): Card {
  const company = missionCompany(a);
  return {
    id: a.id,
    title: a.job,
    company,
    role: roleOf(a.job, company),
    ats: Math.round(a.report?.match_pct ?? 0),
    age: relAge(a.updated_ms, now),
    updatedMs: a.updated_ms,
    column: isColumn(a.status) ? a.status : 'generated',
    ...((a as { tutorial?: boolean }).tutorial ? { tutorial: true } : {}),
    ...withGmail(a),
  };
}

/**
 * The card's full name (no-hidden-text pipeline-3): the job name, plus " · company" when the job
 * name does not already hold the company, so the accessible name and the header's title name both.
 */
export function cardName(card: Pick<Card, 'title' | 'company'>): string {
  const { title, company } = card;
  if (!company || title.toLocaleLowerCase().includes(company.toLocaleLowerCase())) return title;
  return `${title} · ${company}`;
}

/**
 * The role line: the job name minus a leading company and the separator after it ("Acme - Platform
 * Engineer" → "Platform Engineer"). Only a whole-word prefix counts, and never the whole name.
 */
export function roleOf(job: string, company: string): string {
  if (!company || job.length <= company.length) return job;
  if (job.slice(0, company.length).toLocaleLowerCase() !== company.toLocaleLowerCase()) return job;
  const rest = job.slice(company.length);
  if (!/^[\s,:|·–—-]/.test(rest)) return job;
  return rest.replace(/^[\s,:|·–—-]+/, '') || job;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** The last change, always relative: "just now", "40m ago", "5h ago", "3d ago", "2w ago", then a short date. */
export function relAge(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return '—';
  const d = Math.max(0, now - ms);
  if (d < MIN) return 'just now';
  if (d < HOUR) return `${Math.floor(d / MIN)}m ago`;
  if (d < DAY) return `${Math.floor(d / HOUR)}h ago`;
  if (d < 7 * DAY) return `${Math.floor(d / DAY)}d ago`;
  if (d < 8 * 7 * DAY) return `${Math.floor(d / (7 * DAY))}w ago`;
  const at = new Date(ms);
  const sameYear = at.getFullYear() === new Date(now).getFullYear();
  return at.toLocaleDateString(undefined, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', year: 'numeric' });
}

function withGmail(a: Application): { gmail?: string } {
  const g = gmailTag(a);
  return g ? { gmail: g } : {};
}

/** Each application in its column, the latest change first. Archived ones are not on the board. */
export function groupCards(apps: readonly Application[], now = Date.now()): Record<Column, Card[]> {
  const out = Object.fromEntries(COLUMNS.map((c) => [c, [] as Card[]])) as Record<Column, Card[]>;
  for (const a of apps) if (isColumn(a.status)) out[a.status].push(cardOf(a, now));
  for (const c of COLUMNS) out[c].sort((x, y) => y.updatedMs - x.updatedMs);
  return out;
}

/** The optimistic move (and its rollback): a new list with one status changed. */
export function applyStatus(apps: readonly Application[], id: string, status: AppStatus): Application[] {
  return apps.map((a) => (a.id === id ? { ...a, status, updated_ms: Date.now() } : a));
}

export const moveText = (title: string, to: Column) => `Moved ${title} to ${COLUMN_LABEL[to]}`;
export const backText = (title: string, to: Column) => `Moved ${title} back to ${COLUMN_LABEL[to]}`;
export const pickupText = (title: string, from: Column) =>
  `Picked up ${title} in ${COLUMN_LABEL[from]}. Use the left and right arrow keys to choose a column, Enter to drop, Escape to cancel.`;

/**
 * Arrow-key focus between cards: up/down in a column, left/right to the nearest row of the next
 * column that has cards (Rejected included). Undefined when there is nowhere to go.
 */
export function neighbour(groups: Record<Column, Card[]>, card: { id: string; column: Column }, dx: number, dy: number): Card | undefined {
  const list = groups[card.column];
  const row = list.findIndex((c) => c.id === card.id);
  if (dy) return list[row + dy];
  for (let i = COLUMNS.indexOf(card.column) + dx; i >= 0 && i < COLUMNS.length; i += dx) {
    const next = groups[COLUMNS[i] as Column];
    if (next.length) return next[Math.min(Math.max(row, 0), next.length - 1)];
  }
  return undefined;
}

// ------------------------------------------------------------------ keyboard state machine

export type KanbanState = { mode: 'idle' } | { mode: 'carrying'; id: string; from: Column; to: Column };

export type KanbanEffect =
  | { kind: 'none' }
  | { kind: 'pickup' }
  | { kind: 'hover'; to: Column }
  | { kind: 'drop'; id: string; from: Column; to: Column }
  | { kind: 'cancel' }
  | { kind: 'focus'; dx: number; dy: number };

const IDLE: KanbanState = { mode: 'idle' };
const none = (state: KanbanState) => ({ state, effect: { kind: 'none' } as KanbanEffect });

/**
 * One key on a focused card. Idle: Space picks it up; the arrows move focus. Carrying: Left and
 * Right choose a column (clamped), Enter or Space drop (on its own column that is a cancel), Esc
 * cancels. A key on another card while one is carried cancels the carry.
 */
export function kanbanKey(state: KanbanState, key: string, card: { id: string; column: Column }): { state: KanbanState; effect: KanbanEffect } {
  if (state.mode === 'idle') {
    switch (key) {
      case ' ':
        return { state: { mode: 'carrying', id: card.id, from: card.column, to: card.column }, effect: { kind: 'pickup' } };
      case 'ArrowDown':
        return { state, effect: { kind: 'focus', dx: 0, dy: 1 } };
      case 'ArrowUp':
        return { state, effect: { kind: 'focus', dx: 0, dy: -1 } };
      case 'ArrowRight':
        return { state, effect: { kind: 'focus', dx: 1, dy: 0 } };
      case 'ArrowLeft':
        return { state, effect: { kind: 'focus', dx: -1, dy: 0 } };
      default:
        return none(state);
    }
  }
  if (state.id !== card.id) return { state: IDLE, effect: { kind: 'cancel' } };
  switch (key) {
    case 'ArrowRight':
    case 'ArrowLeft': {
      const i = COLUMNS.indexOf(state.to) + (key === 'ArrowRight' ? 1 : -1);
      const to = COLUMNS[Math.min(COLUMNS.length - 1, Math.max(0, i))] ?? state.to;
      if (to === state.to) return none(state);
      return { state: { ...state, to }, effect: { kind: 'hover', to } };
    }
    case 'Enter':
    case ' ':
      if (state.to === state.from) return { state: IDLE, effect: { kind: 'cancel' } };
      return { state: IDLE, effect: { kind: 'drop', id: state.id, from: state.from, to: state.to } };
    case 'Escape':
      return { state: IDLE, effect: { kind: 'cancel' } };
    default:
      return none(state);
  }
}

/** Time until `ms`: "<1m", "~11m", "~2h". */
export function inCompact(ms: number, now = Date.now()): string {
  const m = Math.round((ms - now) / MIN);
  if (m < 1) return '<1m';
  return m < 60 ? `~${m}m` : `~${Math.round(m / 60)}h`;
}

export interface SyncLine {
  kind: 'hidden' | 'checking' | 'never' | 'off' | 'error' | 'ok';
  text: string;
  /** "next in ~11m", '' when no check is scheduled. */
  next: string;
  /** The last check, for the time element and its tooltip. */
  at: number | null;
  /** The last check's relative time ("4m ago") when `text` ends with it, '' otherwise. */
  rel: string;
  full: string;
  error: string;
}

/** The Pipeline's Gmail sync line (pipeline-gmail-sync-status); hidden without a connected Gmail. */
export function syncLine(s: TrackingSettings | null, now = Date.now()): SyncLine {
  const at = s?.last_check_ms ?? null;
  const rel = at == null ? '' : relAge(at, now);
  const base = { at, rel: '', full: at == null ? '' : `Last checked ${new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`, error: s?.last_error ?? '' };
  const next = s?.enabled && s.next_check_ms != null ? `next in ${inCompact(s.next_check_ms, now)}` : '';
  if (!s?.gmail_connected) return { ...base, kind: 'hidden', text: '', next: '' };
  if (s.running) return { ...base, kind: 'checking', text: 'Checking Gmail…', next: '' };
  if (!s.enabled) return { ...base, kind: 'off', text: 'Gmail tracking off', next: '' };
  if (s.last_error) return { ...base, rel, kind: 'error', text: `Gmail check failed${rel ? ` ${rel}` : ''}`, next };
  if (at == null) return { ...base, kind: 'never', text: 'Gmail not checked yet', next };
  return { ...base, rel, kind: 'ok', text: `Gmail synced ${rel}`, next };
}
