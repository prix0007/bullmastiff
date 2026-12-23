import type { StageDef } from '../types';

const stage: StageDef = {
  id: 'pipeline',
  label: 'Pipeline',
  icon: 'kanban',
  order: 25,
  summary: 'Every application on a board: generated, applied, interview, offer and rejected.',
  load: () => import('./hud-stage-pipeline'),
};

export default stage;
