import { ago, plural } from '../../lib/format';

/** GET /api/learning/status (the fields the panel reads). */
export interface LearningStatus {
  labelled?: number;
  min_events?: number;
  in_use?: string;
  use_learned?: boolean;
  decision?: { reason: string; used?: boolean; trained_ms: number } | null;
  [k: string]: unknown;
}

export interface LearningView {
  signals: string;
  count: string;
  valueNow: number;
  valueMax: number;
  pct: number;
  state: string;
  learned: boolean;
  decision: string;
}

export function learningView(st: LearningStatus, now = Date.now()): LearningView {
  const n = Number(st.labelled) || 0;
  const need = Number(st.min_events) || 30;
  const count = n < need ? `${n} of ${need} events` : `${n} events (${need} needed)`;
  const learned = st.in_use === 'learned';
  const state = learned ? 'Using your learned taste' : n < need ? 'Not enough events yet' : 'Using your weights';
  const d = st.decision;
  let decision: string;
  if (d) {
    const off = d.used && !st.use_learned ? ' Switched off below, so your weights rank.' : '';
    decision = `${d.reason}${off} Last retrain ${ago(d.trained_ms, now)}.`;
  } else {
    const more = need - n;
    decision = `Not retrained yet. ${more > 0 ? `${plural(more, 'more event')} needed before a learned model is tried.` : 'Retrain now to see whether a learned model beats your weights.'}`;
  }
  return {
    signals: `Learned from ${plural(n, 'event')}`,
    count,
    valueNow: Math.min(n, need),
    valueMax: need,
    pct: Math.min(100, (n / need) * 100),
    state,
    learned,
    decision,
  };
}

/** The hint under "Use learned ranking": it describes the switch as it is now (audit round 5, T5). */
export function switchHint(on: boolean, st: LearningStatus | null): string {
  if (!on) return 'Off: your weights always rank, whatever the model learns.';
  const lead = 'On: a learned model ranks only after it beats your weights by 0.03 AUC.';
  if (!st) return lead;
  if (st.in_use === 'learned') return `${lead} Now: the learned model.`;
  // How many more events are needed is in the panel above: said once (round 6 U3).
  return `${lead} Now: your weights.`;
}
