import type { ApplySnapshot, LatexStatus, Run } from '../api';
import { BrowserName, browserName } from '../lib/browser-name';

/** Activity (audit R4): active, done and failed are counted on their own. */
export interface QueueCounts {
  active: number;
  done: number;
  failed: number;
}

export const isActive = (r: Run): boolean => r.status === 'queued' || r.status === 'running';

export function queueCounts(runs: readonly Run[]): QueueCounts {
  const c: QueueCounts = { active: 0, done: 0, failed: 0 };
  for (const r of runs) {
    if (isActive(r)) c.active += 1;
    else if (r.status === 'failed') c.failed += 1;
    else if (r.status === 'done') c.done += 1;
  }
  return c;
}

export function queueSummary(c: QueueCounts): string {
  if (!c.active && !c.done && !c.failed) return 'idle';
  return `${c.active} active · ${c.done} done · ${c.failed} failed`;
}

/** The topbar status button's state word: "idle", "N building", "applying" or "N building · applying" (D23). */
export function statusText(runs: readonly Run[], applying = false): string {
  const n = runs.filter(isActive).length;
  const parts = [...(n ? [`${n} building`] : []), ...(applying ? ['applying'] : [])];
  return parts.length ? parts.join(' · ') : 'idle';
}

// ------------------------------------------------------------------ auto-apply (add-auto-apply D23)

export type ApplyBadgeVariant = 'primary' | 'warning' | 'success' | 'danger' | 'neutral';

/** The Activity row's badge: working (with a spinner), waiting for the user, sent, failed, stopped. */
export function applyBadge(s: ApplySnapshot): { variant: ApplyBadgeVariant; text: string; busy: boolean } {
  switch (s.state) {
    case 'detecting':
    case 'opening':
      return { variant: 'primary', text: 'Starting', busy: true };
    case 'filling':
      return { variant: 'primary', text: 'Filling', busy: true };
    case 'submitting':
      return { variant: 'primary', text: 'Sending', busy: true };
    case 'review':
      if (s.captcha_waiting) return { variant: 'warning', text: 'Needs you', busy: false };
      return { variant: 'primary', text: 'Ready to submit', busy: false };
    case 'needs_input':
      return { variant: 'warning', text: 'Needs you', busy: false };
    case 'handoff':
      return { variant: 'warning', text: 'Waiting for you', busy: false };
    case 'submitted':
      return s.result?.needs_mark_applied ? { variant: 'warning', text: `Sent in ${browserName()}`, busy: false } : { variant: 'success', text: 'Sent', busy: false };
    case 'failed':
      return { variant: 'danger', text: 'Failed', busy: false };
    default:
      return { variant: 'neutral', text: 'Cancelled', busy: false };
  }
}

/** The Activity row's step line. */
export function applyStepText(s: ApplySnapshot): string {
  if (s.state === 'failed' || s.state === 'cancelled') return s.error?.message ?? s.step;
  if (s.state === 'review' && s.captcha_waiting) return `Complete the CAPTCHA in ${browserName()}, then submit.`;
  if (s.state === 'review' || s.state === 'needs_input') return `${s.counts.filled} filled · ${s.blocking.length} need you · ${s.counts.skipped} skipped`;
  if (s.state === 'handoff') return `${BrowserName()} is waiting for you.`;
  if (s.state === 'submitted') return s.result?.needs_mark_applied ? 'Mark it as Applied?' : `Application sent to ${s.company}`;
  return s.step;
}

/** Runs started or seen running in this tab stay listed; anything still active always shows. */
export function visibleRuns(runs: readonly Run[], session: ReadonlySet<string>): Run[] {
  return runs.filter((r) => session.has(r.id) || isActive(r));
}

const ORDER: Record<string, number> = { running: 0, queued: 1, failed: 2, done: 3 };

export function sortRuns(runs: readonly Run[]): Run[] {
  return [...runs].sort((a, b) => (ORDER[a.status] ?? 4) - (ORDER[b.status] ?? 4) || (a.position ?? 0) - (b.position ?? 0) || b.started_ms - a.started_ms);
}

/** The latest step of a run's log, skipping indented detail lines ("  -> …"). */
export function stepOf(r: Run): string {
  return [...r.log].reverse().find((l) => !/^\s*->/.test(l)) ?? '';
}

export function runBadge(r: Run): string {
  if (r.status === 'queued') return `Queued #${r.position ?? 1}`;
  const s = String(r.status);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The selected run's state, shown as a labelled value in the log header. */
export function runStateLabel(r: Run): string {
  return r.status === 'queued' ? `queued #${r.position ?? 1}` : String(r.status);
}

/** When a run started its current phase (queued: since it was queued; running: since it started). */
export function runSince(r: Run): number {
  return r.status === 'queued' ? r.started_ms : r.running_ms ?? r.started_ms;
}

/** The queue row's status badge (polish p0-5): one sl-badge variant per state. */
export type RunBadgeVariant = 'primary' | 'neutral' | 'success' | 'danger';

export function runBadgeVariant(r: Run): RunBadgeVariant {
  if (r.status === 'running') return 'primary';
  if (r.status === 'done') return 'success';
  if (r.status === 'failed') return 'danger';
  return 'neutral';
}

/**
 * Whose log the dock shows (polish p0-4): the build the user picked, else the one running (the
 * first in queue order), else the next queued; null when nothing is going on.
 */
export function logRun(shown: readonly Run[], follow: string | null): Run | null {
  return shown.find((r) => r.id === follow) ?? shown.find((r) => r.status === 'running') ?? shown.find((r) => r.status === 'queued') ?? null;
}

/** The build step while a build waits for the PDF engine's first download (server: latex_warmup.rs). */
export const PDF_ENGINE_FIRST_TIME = 'Setting up the PDF engine (first time only)…';

/** A running build whose current step is the PDF engine's first download. */
export function waitsForPdfEngine(r: Run): boolean {
  return r.status === 'running' && r.log.at(-1) === PDF_ENGINE_FIRST_TIME;
}

/** The download's progress bar (0-99 until ready) and its text, or null when nothing downloads. */
export function latexProgress(s: Pick<LatexStatus, 'state' | 'files' | 'total' | 'bytes'> | null | undefined): { value: number; text: string } | null {
  if (!s || s.state !== 'downloading') return null;
  const total = Math.max(s.total, s.files, 1);
  return { value: Math.min(99, Math.round((s.files / total) * 100)), text: `${s.files} of about ${s.total} files` };
}
