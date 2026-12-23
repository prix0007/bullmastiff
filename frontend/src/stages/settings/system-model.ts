/**
 * Settings → Privacy & data → System check (desktop-core-portable D7): the `GET /api/system`
 * report, the same one `resume doctor` prints. The server redacts it (no addresses, keys or tokens;
 * home paths as `~`), so it can be copied as is.
 */
import { request } from '../../api';

export type CheckStatus = 'ok' | 'warn' | 'fail';

export interface SystemCheck {
  id: string;
  group: string;
  label: string;
  status: CheckStatus;
  message: string;
  hint: string | null;
  path: string | null;
}

export interface SystemSummary {
  ok: number;
  warn: number;
  fail: number;
}

export interface SystemReport {
  version: string;
  os: string;
  arch: string;
  deep: boolean;
  summary: SystemSummary;
  checks: SystemCheck[];
}

/** A status in words (the icon beside it is decoration: never colour or shape alone). */
export function checkStatusText(s: CheckStatus): string {
  if (s === 'ok') return 'OK';
  if (s === 'warn') return 'Warning';
  return 'Problem';
}

/** The icon for a status (aria-hidden; the text names it). */
export function checkStatusIcon(s: CheckStatus): string {
  if (s === 'ok') return 'check-circle';
  if (s === 'warn') return 'exclamation-triangle';
  return 'x-circle';
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** "All 12 checks passed", or "1 problem, 2 warnings". */
export function summaryText(s: SystemSummary): string {
  if (!s.fail && !s.warn) return `All ${plural(s.ok, 'check')} passed`;
  if (!s.fail) return plural(s.warn, 'warning');
  if (!s.warn) return plural(s.fail, 'problem');
  return `${plural(s.fail, 'problem')}, ${plural(s.warn, 'warning')}`;
}

/** The report as plain text, for Copy report. */
export function reportText(r: SystemReport): string {
  const lines = [`Bullmastiff system check ${r.version} (${r.os} ${r.arch})${r.deep ? ', deep check' : ''}`, summaryText(r.summary), ''];
  for (const c of r.checks) {
    lines.push(`[${checkStatusText(c.status)}] ${c.label}: ${c.message}${c.path ? ` (${c.path})` : ''}`);
    if (c.hint) lines.push(`    Fix: ${c.hint}`);
  }
  return lines.join('\n');
}

export const systemApi = {
  report: (deep: boolean, signal?: AbortSignal) => request<SystemReport>('GET', deep ? '/api/system?deep=1' : '/api/system', undefined, { signal }),
};
