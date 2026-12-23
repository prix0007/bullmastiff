import type { StageDef } from '../types';

const stage: StageDef = {
  id: 'settings',
  label: 'Settings',
  icon: 'gear',
  order: 90,
  summary: 'Account, profile, connections, job sources, preferences, saved searches and learning.',
  load: () => import('./hud-stage-settings'),
};

export default stage;
