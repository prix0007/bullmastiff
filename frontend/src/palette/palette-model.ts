import { rank } from './fuzzy';

/**
 * The command palette's model (p4 T4b): groups, ordering (recent first), the keyboard model and
 * the shortcut. Pure apart from the in-memory recents (never stored, never sent).
 */

export const GROUPS = ['Go to', 'Actions', 'Tutorials', 'Resumes', 'Jobs', 'Saved searches', 'Settings'] as const;
export type Group = (typeof GROUPS)[number];
/** A 16px leading icon per kind of result (polish p0-11). */
export const GROUP_ICONS: Readonly<Record<Group, string>> = {
  'Go to': 'arrow-right',
  Actions: 'stars',
  Tutorials: 'mortarboard',
  Resumes: 'file-earmark-text',
  Jobs: 'briefcase',
  'Saved searches': 'bookmark',
  Settings: 'gear',
};
/** The tie-break order while searching: the same, with Tutorials last. */
const QUERY_GROUPS: readonly Group[] = [...GROUPS.filter((g) => g !== 'Tutorials'), 'Tutorials'];

export interface PaletteItem {
  id: string;
  group: Group;
  title: string;
  /** A short second line (company, where it goes). */
  hint?: string;
  /** Set by `arrange` on items picked recently. */
  recent?: boolean;
  /** The search text, on the "Search jobs for" item. */
  query?: string;
  run: () => void | Promise<void>;
}

/** With no query, the long groups show their first few; typing searches all of them. */
export const IDLE_GROUP_CAP = 5;
const CAPPED: ReadonlySet<Group> = new Set(['Resumes', 'Jobs', 'Saved searches']);
/** The Jobs field's maxlength. */
export const MAX_QUERY = 200;
const RECENT_MAX = 5;

let recents: string[] = [];

export function pushRecent(id: string): void {
  recents = [id, ...recents.filter((r) => r !== id)].slice(0, RECENT_MAX);
}

export function recentIds(): readonly string[] {
  return recents;
}

export function resetRecent(): void {
  recents = [];
}

export function searchJobsItem(query: string, onSearch: (q: string) => void | Promise<void>): PaletteItem {
  const q = query.trim().slice(0, MAX_QUERY);
  return { id: 'search-jobs', group: 'Jobs', title: `Search jobs for '${q}'`, hint: 'Runs a Jobs search', query: q, run: () => onSearch(q) };
}

/**
 * What the list shows. No query: recent items first (most recent first), then every group in
 * order (long groups capped). A query: the fuzzy tiers, ties broken by recency then group order
 * (Tutorials last), and "Search jobs for '<query>'" always last.
 */
export function arrange(items: readonly PaletteItem[], query: string, onSearch: (q: string) => void | Promise<void> = () => undefined): PaletteItem[] {
  const recentRank = (id: string) => {
    const i = recents.indexOf(id);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  const searching = !!query.trim();
  // Searching, a tutorial comes after any destination that matches as well (round 12, a9-2):
  // "profile" finds the Profile tab before "Tutorial: Profile". With no query the groups keep D13's order.
  const groupRank = (g: Group) => (searching ? QUERY_GROUPS : GROUPS).indexOf(g);
  const ordered = items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => recentRank(a.item.id) - recentRank(b.item.id) || groupRank(a.item.group) - groupRank(b.item.group) || a.i - b.i)
    .map(({ item }) => (recents.includes(item.id) ? { ...item, recent: true } : item));
  if (!searching) {
    const seen = new Map<Group, number>();
    return ordered.filter((it) => {
      if (it.recent || !CAPPED.has(it.group)) return true;
      const n = (seen.get(it.group) ?? 0) + 1;
      seen.set(it.group, n);
      return n <= IDLE_GROUP_CAP;
    });
  }
  return [...rank(ordered, query, (it) => it.title), searchJobsItem(query, onSearch)];
}

// ------------------------------------------------------------------ keyboard

export type NavKey = 'ArrowDown' | 'ArrowUp' | 'Home' | 'End';

/** The next active option: the arrows wrap, Home and End jump; -1 when the list is empty. */
export function moveActive(active: number, count: number, key: NavKey): number {
  if (count <= 0) return -1;
  switch (key) {
    case 'ArrowDown':
      return (active + 1) % count;
    case 'ArrowUp':
      return (active - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
  }
}

export type PaletteEffect = { kind: 'none' } | { kind: 'move'; active: number } | { kind: 'run'; index: number } | { kind: 'close' };

export function paletteKey(key: string, active: number, count: number): PaletteEffect {
  switch (key) {
    case 'ArrowDown':
    case 'ArrowUp':
    case 'Home':
    case 'End':
      return count ? { kind: 'move', active: moveActive(active, count, key) } : { kind: 'none' };
    case 'Enter':
      return active >= 0 && active < count ? { kind: 'run', index: active } : { kind: 'none' };
    case 'Escape':
      return { kind: 'close' };
    default:
      return { kind: 'none' };
  }
}

/** ⌘K (macOS) or Ctrl+K (elsewhere), with no Shift or Alt. */
export function isPaletteShortcut(e: KeyboardEvent): boolean {
  return (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k';
}

export function resultsText(n: number): string {
  if (!n) return 'No results';
  return n === 1 ? '1 result' : `${n} results`;
}
