import type { StageDef } from '../types';

const stage: StageDef = {
  id: 'resumes',
  label: 'Resumes',
  icon: 'file-earmark-text',
  order: 20,
  summary: 'Tailor a resume to a job link or description and track each mission.',
  load: () => import('./hud-stage-resumes'),
};

export default stage;
