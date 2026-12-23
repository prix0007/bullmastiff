/**
 * The command palette's local match on titles (p4 T4b). Nothing leaves the page.
 *
 * Tiers: 3 = the title or one of its words starts with the query, 2 = the query is a substring,
 * 1 = the query's characters appear in order (a subsequence), null = no match. Case-insensitive.
 */
export type Tier = 1 | 2 | 3;

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

export function matchTier(query: string, text: string): Tier | null {
  const q = norm(query);
  const t = norm(text);
  if (!q) return 3;
  if (t.startsWith(q)) return 3;
  const at = t.indexOf(q);
  if (at > 0) {
    // A word start ("eng" in "software engineer") reads like a prefix.
    for (let i = at; i >= 0; i = t.indexOf(q, i + 1)) {
      if (!/[a-z0-9]/.test(t[i - 1] ?? ' ')) return 3;
    }
    return 2;
  }
  let j = 0;
  for (const ch of t) {
    if (ch === q[j]) j++;
    if (j === q.length) return 1;
  }
  return null;
}

/** Items that match, best tier first; inside a tier the input order is kept (a stable sort). */
export function rank<T>(items: readonly T[], query: string, key: (t: T) => string): T[] {
  if (!norm(query)) return [...items];
  return items
    .map((item, i) => ({ item, i, tier: matchTier(query, key(item)) }))
    .filter((x): x is { item: T; i: number; tier: Tier } => x.tier !== null)
    .sort((a, b) => b.tier - a.tier || a.i - b.i)
    .map((x) => x.item);
}
