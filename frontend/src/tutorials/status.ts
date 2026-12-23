import { interactiveCount, stepNumber } from './engine';
import { progressStore } from './progress';
import type { TutorialDef } from './types';

/**
 * "In progress · step 3 of 7", "Done", "New" or "Status unavailable" (the progress could not be
 * loaded; round 12, a0-7: never a bare "Unknown").
 */
export function statusLabel(t: TutorialDef): string {
  const st = progressStore.statusOf(t.id);
  if (st === 'done') return 'Done';
  if (st === 'in_progress') {
    const e = progressStore.entry(t.id);
    return `In progress · step ${stepNumber(t, e?.step ?? 0)} of ${interactiveCount(t)}`;
  }
  return st === 'unknown' ? 'Status unavailable' : 'New';
}
