/**
 * Pure helpers for Resumes → Documents (add-documents-library, design D5, D7, D9): the query from
 * the toolbar, the status badge, grouping by job, the result line, times, the .txt name and the
 * pane's banner. No DOM, no requests.
 */
import type { LibraryItem, LibraryKind, LibraryQuery, LibrarySort, LibraryStatus } from '../../../api';
import { ago } from '../../../lib/format';

export const PAGE_SIZE = 50;

export interface ToolbarState {
  q: string;
  kind: LibraryKind | '';
  status: LibraryStatus | '';
  sort: LibrarySort;
  group: boolean;
}

export const DEFAULT_TOOLBAR: ToolbarState = { q: '', kind: '', status: '', sort: 'updated_desc', group: false };

export const KIND_OPTIONS: ReadonlyArray<{ value: LibraryKind | ''; label: string }> = [
  { value: '', label: 'All types' },
  { value: 'cover_letter', label: 'Cover letter' },
  { value: 'answers', label: 'Application answers' },
  { value: 'interview_prep', label: 'Interview prep' },
  { value: 'recommendation_letter', label: 'Recommendation letter' },
  { value: 'outreach_email', label: 'Email' },
];

export const STATUS_OPTIONS: ReadonlyArray<{ value: LibraryStatus | ''; label: string }> = [
  { value: '', label: 'All' },
  { value: 'draft', label: 'Draft' },
  { value: 'in_review', label: 'In review' },
  { value: 'approved', label: 'Approved' },
  { value: 'sent', label: 'Sent' },
  { value: 'failed', label: 'Not sent' },
];

export const SORT_OPTIONS: ReadonlyArray<{ value: LibrarySort; label: string }> = [
  { value: 'updated_desc', label: 'Newest' },
  { value: 'updated_asc', label: 'Oldest' },
  { value: 'title', label: 'Title A–Z' },
  { value: 'job', label: 'Job' },
];

/** The list request for the toolbar's state. Grouping asks for sort=job, so a group arrives together. */
export function queryFor(s: ToolbarState, offset = 0, limit = PAGE_SIZE): LibraryQuery {
  const q: LibraryQuery = {};
  const text = s.q.trim();
  if (text) q.q = text;
  if (s.kind) q.kind = [s.kind];
  if (s.status) q.status = [s.status];
  q.sort = s.group ? 'job' : s.sort;
  q.limit = limit;
  q.offset = offset;
  return q;
}

/** Whether a filter (not the sort or grouping) narrows the list. */
export function filtersActive(s: ToolbarState): boolean {
  return !!s.q.trim() || !!s.kind || !!s.status;
}

export type BadgeVariant = 'primary' | 'success' | 'warning' | 'danger' | 'neutral';

const BADGE: Record<LibraryStatus, BadgeVariant> = { draft: 'warning', in_review: 'primary', approved: 'success', sent: 'neutral', failed: 'danger' };

/** The sl-badge variant for a status (contract/status-map.json). */
export function badgeVariant(status: LibraryStatus): BadgeVariant {
  return BADGE[status] ?? 'neutral';
}

export interface JobGroup {
  job: string | null;
  label: string;
  items: LibraryItem[];
}

/** One group per job in arrival order; items without a job last, under "No job". */
export function groupByJob(items: readonly LibraryItem[]): JobGroup[] {
  const groups = new Map<string, JobGroup>();
  let none: JobGroup | null = null;
  for (const it of items) {
    if (!it.job) {
      none ??= { job: null, label: 'No job', items: [] };
      none.items.push(it);
      continue;
    }
    const key = it.job.toLowerCase();
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { job: it.job, label: it.job, items: [] }));
    g.items.push(it);
  }
  return none ? [...groups.values(), none] : [...groups.values()];
}

/** "12 documents", "1 document", "3 of 12 shown". */
export function resultLine(shown: number, total: number): string {
  if (!total) return 'No documents';
  if (shown < total) return `${shown} of ${total} shown`;
  return `${total} ${total === 1 ? 'document' : 'documents'}`;
}

/** The relative time on a row, and the absolute time for its title. */
export function relativeTime(ms: number, now = Date.now()): { text: string; title: string } {
  return { text: ago(ms, now), title: new Date(ms).toLocaleString() };
}

/** A safe file name for "Save as .txt": a lowercase slug of the title. */
export function txtFilename(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  return `${slug || 'document'}.txt`;
}

/** Where the item is edited, approved or sent. */
export function sourceName(kind: LibraryKind): 'Generator' | 'Letters' | 'Outreach' {
  if (kind === 'recommendation_letter') return 'Letters';
  if (kind === 'outreach_email') return 'Outreach';
  return 'Generator';
}

/** The pane's banner, or null when the item is ready to use. */
export function bannerText(item: Pick<LibraryItem, 'kind' | 'status' | 'needs_approval'>): string | null {
  if (item.needs_approval) {
    return item.status === 'in_review' ? `In review: not approved yet. Approve it in ${sourceName(item.kind)} before you use it.` : 'Draft: not approved yet. Approve it in its source before you use it.';
  }
  if (item.kind === 'outreach_email' && item.status === 'draft') return 'Draft: not sent yet. Send it from Outreach.';
  return null;
}

/** "Demo Frontend Engineer · Example Corp", the company alone, or "No job". */
export function metaLine(item: Pick<LibraryItem, 'job' | 'company'>): string {
  const parts = [item.job, item.company].filter((p): p is string => !!p);
  return parts.length ? parts.join(' · ') : 'No job';
}
