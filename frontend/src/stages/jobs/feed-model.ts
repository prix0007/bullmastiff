/**
 * The jobs feed (p4 T4a): pure logic, no DOM. The keyboard model (j and k), the render window
 * above 100 items, the one-line "why" under each item and the summary of what an inline
 * Preferences save changed. Unit-tested in frontend/test/feed-a.test.ts.
 *
 * Every word of the one-line why comes from the server's explanation (fixed feature labels,
 * profile skills, listing skills the profile lacks); nothing is generated in the browser.
 */
import type { JobListing } from './jobs-model';

/** Up to this many items render at once; above it the feed renders FEED_PAGE at a time. */
export const FEED_ALL_UNDER = 100;
export const FEED_PAGE = 50;

/** The item index j or k moves to, or null when the key is not a feed key or the feed is empty. */
export function feedMove(key: string, current: number, count: number): number | null {
  if (count <= 0 || (key !== 'j' && key !== 'k')) return null;
  if (current < 0) return 0;
  return key === 'j' ? Math.min(current + 1, count - 1) : Math.max(current - 1, 0);
}

/** How many of `total` items to render, given how many were asked for so far. */
export function feedLimit(total: number, requested: number): number {
  if (total <= FEED_ALL_UNDER) return total;
  return Math.min(total, Math.max(requested, FEED_PAGE));
}

const listOf = (items: readonly string[], max: number): string => {
  const shown = items.slice(0, max).join(', ');
  return items.length > max ? `${shown} +${items.length - max}` : shown;
};

/** Sentence case mid-sentence ("Skill coverage" -> "skill coverage"); acronyms ("ATS") stay. */
const lowerFirst = (s: string): string => (/^[A-Z][a-z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);

/** "skill coverage" and "must-have coverage" -> ["skill and must-have coverage"]: one shared noun (audit round 8, V9). */
function featureList(labels: readonly string[]): string[] {
  const l = labels.map(lowerFirst);
  const [a, b] = l;
  if (a && b) {
    const tail = (s: string) => s.slice(s.lastIndexOf(' ') + 1);
    if (a.includes(' ') && b.includes(' ') && tail(a) === tail(b)) return [`${a.slice(0, a.lastIndexOf(' '))} and ${b}`];
  }
  return l;
}

/** One line: the top features, the profile skills it names, and its gaps (never added to the resume). */
export function whyLine(l: JobListing): string {
  const e = l.explanation;
  const parts: string[] = [];
  if (e && Array.isArray(e.features) && e.features.length) {
    const top = featureList(e.features.slice(0, 2).map((f) => f.label));
    parts.push(e.ranking === 'learned' ? `Learned ranking leans on ${top.join(' and ')}` : `Mostly ${top.join(' and ')}`);
  }
  const matched = e?.matched?.length ? e.matched : (l.matched ?? []);
  if (matched.length) parts.push(`You match ${listOf(matched, 3)}`);
  const gaps = e?.gaps ?? [];
  if (gaps.length) parts.push(`${gaps.length === 1 ? 'Gap' : 'Gaps'}: ${listOf(gaps, 2)} (not added to your resume)`);
  return parts.join(' · ');
}

/** The ids shown and the ids hidden by preferences, before or after a save. */
export interface FeedSnapshot {
  results: readonly string[];
  hidden: readonly string[];
}

export interface FeedChange {
  hidden: number;
  back: number;
  up: number;
  down: number;
}

/**
 * What a Preferences save changed. "Moved" compares the order of the listings shown both times
 * among themselves, so a listing does not count as moved up only because one above it is hidden.
 */
export function changeOf(before: FeedSnapshot, after: FeedSnapshot): FeedChange {
  const afterHidden = new Set(after.hidden);
  const afterShown = new Set(after.results);
  const beforeShown = new Set(before.results);
  const hidden = before.results.filter((id) => afterHidden.has(id)).length;
  const back = before.hidden.filter((id) => afterShown.has(id)).length;
  const kept = before.results.filter((id) => afterShown.has(id));
  const keptSet = new Set(kept);
  const oldRank = new Map(kept.map((id, i) => [id, i]));
  const newOrder = after.results.filter((id) => keptSet.has(id) && beforeShown.has(id));
  let up = 0;
  let down = 0;
  newOrder.forEach((id, i) => {
    const was = oldRank.get(id) ?? i;
    if (i < was) up += 1;
    else if (i > was) down += 1;
  });
  return { hidden, back, up, down };
}

export function changeText(c: FeedChange): string {
  const parts = [
    c.hidden ? `${c.hidden} now hidden` : '',
    c.back ? `${c.back} back in the results` : '',
    c.up ? `${c.up} moved up` : '',
    c.down ? `${c.down} moved down` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : 'No change to these results';
}
