import type { Stats } from '../api';

export type StatKey = 'total' | 'applied' | 'interview' | 'offer' | 'avg' | 'downloads';

export interface StatCell {
  key: StatKey;
  label: string;
  value: string;
  /** Zero (or no data): rendered muted, never in a status colour (audit R9). */
  zero: boolean;
  tone: 'neutral' | 'warn' | 'ok';
}

const CELLS: ReadonlyArray<{ key: StatKey; label: string; tone: StatCell['tone'] }> = [
  { key: 'total', label: 'Missions', tone: 'neutral' },
  { key: 'applied', label: 'Applied', tone: 'neutral' },
  { key: 'interview', label: 'Interviews', tone: 'warn' },
  { key: 'offer', label: 'Offers', tone: 'ok' },
  { key: 'avg', label: 'Avg ATS', tone: 'neutral' },
  { key: 'downloads', label: 'Downloads', tone: 'warn' },
];

function count(s: Stats, key: StatKey): number {
  if (key === 'total') return s.total;
  if (key === 'downloads') return s.downloads;
  return s.by_status[key] ?? 0;
}

/** The six topbar stats. Avg ATS is "—" until a resume exists. */
export function statCells(s: Stats | null): StatCell[] {
  return CELLS.map(({ key, label, tone }) => {
    if (!s) return { key, label, tone, value: '—', zero: true };
    if (key === 'avg') return s.total ? { key, label, tone, value: `${Number(s.avg_match).toFixed(1)}%`, zero: false } : { key, label, tone, value: '—', zero: true };
    const n = count(s, key);
    return { key, label, tone, value: String(n), zero: n === 0 };
  });
}
