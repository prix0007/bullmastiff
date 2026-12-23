import type { StageDef } from '../types';

const stage: StageDef = {
  id: 'jobs',
  label: 'Jobs',
  icon: 'briefcase',
  order: 10,
  summary: 'Find roles across job boards, ranked against your profile.',
  load: () => import('./hud-stage-jobs'),
};

export default stage;
