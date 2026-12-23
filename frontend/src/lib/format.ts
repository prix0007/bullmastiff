/**
 * Wording helpers shared by the shell and every stage (p4 T2a; the one `ago()` since the T3 merge,
 * which replaced the copies in Jobs, Resumes and the mail stages).
 */

/** "just now", "5m ago", "3h ago", else the date; "—" for no time. */
export function ago(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return '—';
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(ms).toLocaleDateString();
}

/** "within a minute", "in 5 min (Sun 12:05)", "in 3 h 1 min (…)", "on Tue 09:00". */
export function until(ms: number, now = Date.now()): string {
  const d = ms - now;
  if (d <= 60_000) return 'within a minute';
  const m = Math.round(d / 60_000);
  const t = new Date(ms).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  if (m < 60) return `in ${m} min (${t})`;
  if (m < 2880) return `in ${Math.floor(m / 60)} h ${m % 60} min (${t})`;
  return `on ${t}`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function matchesText(n: number): string {
  return `${n} new match${n === 1 ? '' : 'es'}`;
}

/** A saved-search interval in words: hours, or whole days above a day. */
export function every(hours: number): string {
  return hours % 24 === 0 && hours > 24 ? `${hours / 24} days` : plural(hours, 'hour');
}

export interface TextPart {
  text: string;
  bold: boolean;
}

/** Profile text marks key results with **bold**: split it into parts, never into markup. */
export function boldParts(text: string): TextPart[] {
  return String(text || '')
    .split(/\*\*(.+?)\*\*/g)
    .map((t, i) => ({ text: t, bold: i % 2 === 1 }))
    .filter((p) => p.text !== '');
}
