/** Settings → Privacy & data (P6): the delete phrase and the audit log's words. */

/** What the server requires, typed exactly, before it deletes everything. */
export const DELETE_PHRASE = 'delete everything';

/** Exact match; spaces around it are forgiven (a pasted phrase), case is not. */
export function phraseMatches(typed: string): boolean {
  return typed.trim() === DELETE_PHRASE;
}

export const AUDIT_KINDS = [
  { id: 'send', label: 'Send' },
  { id: 'approval', label: 'Approval' },
  { id: 'profile_edit', label: 'Profile edit' },
  { id: 'import', label: 'Import' },
  { id: 'export', label: 'Export' },
  { id: 'delete', label: 'Delete' },
] as const;

export function auditKindLabel(kind: string): string {
  return AUDIT_KINDS.find((k) => k.id === kind)?.label ?? kind;
}

/** Entries per page. */
export const AUDIT_PAGE = 20;

/** "6 Dec 2026, 09:05" in the user's locale and time zone. */
export function auditTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/**
 * An audit entry's summary as shown: "for application <id>" names the job instead (audit round 8, V9).
 * The stored entry keeps the id (spec: the application id is in the entry); an id with no known job
 * stays as it is.
 */
export function auditSummary(summary: string, jobs: ReadonlyMap<string, string>): string {
  return summary.replace(/\bfor application ([a-z0-9][a-z0-9-]*)/g, (all, id: string) => {
    const job = jobs.get(id);
    return job ? `for ${job}` : all;
  });
}
