import { matchesText } from '../lib/format';

/** A new-match notification from a saved search (GET /api/notifications). */
export interface BellItem {
  id: string | number;
  read: boolean;
  count: number;
  query: string;
  created_ms: number;
  run_id: string | number | null;
  top?: { title?: string | null; company?: string | null; score?: number | null } | null;
  /** A demo notification from a tutorial's sandbox. */
  tutorial?: boolean;
  /** `new_matches` (a saved search) or `ai_limit` (the monthly AI limit, desktop-ai-provider D6). */
  kind?: string;
}

/** The monthly AI limit notice (desktop-ai-provider D6): its own text, opening Settings. */
const isAiLimit = (n: Pick<BellItem, 'kind'>): boolean => n.kind === 'ai_limit';

/** Where a notification opens, and the label and icon of that action. */
export function notifGo(n: Pick<BellItem, 'kind' | 'query' | 'run_id'>): { hash: string; label: string; icon: string } {
  if (isAiLimit(n)) return { hash: '#settings-connections', label: 'Open Settings', icon: 'gear' };
  // Jobs renders the run (T2b); a run no longer kept opens Jobs on the same words.
  const hash = n.run_id == null ? `#/jobs/query/${encodeURIComponent(n.query)}` : `#/jobs/run/${encodeURIComponent(String(n.run_id))}`;
  return { hash, label: 'Open in Jobs', icon: 'briefcase' };
}

export function notifText(n: Pick<BellItem, 'count' | 'query' | 'kind'>): string {
  if (isAiLimit(n)) return n.query;
  return `${matchesText(n.count)} for “${n.query}”`;
}

export function notifSub(n: BellItem, now = Date.now()): string {
  const top = n.top?.title && !isAiLimit(n) ? `Top: ${n.top.title} at ${n.top.company ?? ''} (${Math.round(Number(n.top.score ?? 0))})` : '';
  return [top, notifWhen(n.created_ms, now), n.read ? 'read' : 'unread'].filter(Boolean).join(' · ');
}

/** One format for every notification time (polish p0-12): relative, in days past a day (never a locale date). */
export function notifWhen(ms: number, now = Date.now()): string {
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export type DayLabel = 'Today' | 'Yesterday' | 'Earlier';

export interface DayGroup {
  label: DayLabel;
  items: BellItem[];
}

const dayStart = (ms: number): number => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

/** Notifications by the local calendar day (p4 T4a): Today, Yesterday, Earlier; order kept, empty groups left out. */
export function groupByDay(items: readonly BellItem[], now = Date.now()): DayGroup[] {
  const today = dayStart(now);
  const yesterday = dayStart(today - 1);
  const groups: DayGroup[] = [
    { label: 'Today', items: [] },
    { label: 'Yesterday', items: [] },
    { label: 'Earlier', items: [] },
  ];
  for (const n of items) {
    const t = Number(n.created_ms) || 0;
    const g = t >= today ? groups[0] : t >= yesterday ? groups[1] : groups[2];
    g?.items.push(n);
  }
  return groups.filter((g) => g.items.length);
}

/**
 * The drawer head's summary (round 12, a7-4): the unread count, "All read" only when there are
 * notifications to have read, and nothing at all next to the empty state.
 */
export function unreadSummary(unread: number, total: number): string {
  if (unread > 0) return `${unread} unread`;
  return total > 0 ? 'All read' : '';
}
