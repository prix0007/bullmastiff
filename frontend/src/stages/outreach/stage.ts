import type { StageDef } from '../types';

const stage: StageDef = {
  id: 'outreach',
  label: 'Outreach',
  icon: 'send',
  order: 30,
  summary: 'Find contacts and draft emails that go out only after you confirm.',
  load: () => import('./hud-stage-outreach'),
};

export default stage;
