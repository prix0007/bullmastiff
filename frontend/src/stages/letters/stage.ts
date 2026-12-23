import type { StageDef } from '../types';

const stage: StageDef = {
  id: 'letters',
  label: 'Letters',
  icon: 'award',
  order: 50,
  summary: 'Recommendation letters drafted from your evidence, approved by you.',
  load: () => import('./hud-stage-letters'),
};

export default stage;
