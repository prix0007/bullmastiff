/** Pure Inbox rules (p4 T2c). */
import type { PipelineSentiment, SentimentLabel } from '../../lib/outreach-api';

export function labelText(label: SentimentLabel | string | null | undefined): string {
  return (label || 'neutral').replace(/_/g, ' ');
}

const clamp = (n: number) => Math.max(-1, Math.min(1, n || 0));

export function sentimentKpis(s: PipelineSentiment): Array<{ k: string; v: string }> {
  const net = clamp(s.net_sentiment);
  return [
    { k: 'Response', v: `${s.replied} of ${s.contacted} replied` },
    { k: 'Rate', v: `${Math.round(s.response_rate * 100)}%` },
    { k: 'Median reply', v: s.median_hours_to_reply == null ? '—' : s.median_hours_to_reply < 1 ? '< 1h' : `${s.median_hours_to_reply.toFixed(0)}h` },
    { k: 'Net sentiment', v: `${net >= 0 ? '+' : ''}${net.toFixed(2)}` },
  ];
}

export interface LabelRow {
  label: string;
  n: number;
  /** "1 interview". */
  text: string;
  /** Bar width in %, or null below 3 replies: a full bar for one reply says nothing (round 6 U6, as T11). */
  bar: number | null;
}

export function labelRows(byLabel: Record<string, number>, replied: number): LabelRow[] {
  const max = Math.max(1, replied);
  return Object.entries(byLabel).map(([label, n]) => ({ label, n, text: `${n} ${labelText(label)}`, bar: replied >= 3 ? Math.round((100 * n) / max) : null }));
}

/** -1..+1 -> 0..100 (the marker on the negative-to-positive bar). */
export function netPercent(net: number): number {
  return Math.round((clamp(net) + 1) * 50);
}

export function checkMessage(r: { new: number; checked: number }): string {
  if (!r.new) return 'No new replies';
  return `${r.new} new repl${r.new === 1 ? 'y' : 'ies'}`;
}

/** The label on a pill: sentence case ("Auto reply"), one case for every pill (polish G4, p3-16). */
export function pillText(label: SentimentLabel | string | null | undefined): string {
  const t = labelText(label);
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** The sl-badge tone of a sentiment label (polish merge: Inbox pills became sl-badges). */
export function labelVariant(label: SentimentLabel | string | null | undefined): 'success' | 'danger' | 'neutral' {
  if (label === 'interview' || label === 'positive') return 'success';
  if (label === 'rejection') return 'danger';
  return 'neutral';
}
