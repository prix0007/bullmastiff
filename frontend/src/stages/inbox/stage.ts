import type { StageDef } from '../types';

const stage: StageDef = {
  id: 'inbox',
  label: 'Inbox',
  icon: 'inbox',
  order: 40,
  summary: 'Replies to your outreach, with sentiment.',
  load: () => import('./hud-stage-inbox'),
};

export default stage;
