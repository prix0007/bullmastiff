import type { JdView } from '../../api';

/** The tip listing what cleaning removed: a count, then the lines (at most `max`, each clipped). */
export function removedTip(v: Pick<JdView, 'removed'>, max = 12): string {
  const n = v.removed.length;
  if (!n) return '';
  const lines = v.removed.slice(0, max).map((r) => `${r.line.length > 60 ? `${r.line.slice(0, 59)}…` : r.line} (${r.why})`);
  const more = n > max ? `; +${n - max} more` : '';
  return `Removed ${n} line${n === 1 ? '' : 's'}: ${lines.join('; ')}${more}`;
}

/** The label of the original/cleaned toggle. */
export const toggleLabel = (showingOriginal: boolean): string => (showingOriginal ? 'Show cleaned' : 'Show original');
