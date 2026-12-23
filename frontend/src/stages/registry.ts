import * as defs from './index';
import type { StageDef } from './types';

export const STAGES: readonly StageDef[] = Object.values(defs).sort((a, b) => a.order - b.order);

export function stageById(id: string): StageDef | undefined {
  return STAGES.find((s) => s.id === id);
}
