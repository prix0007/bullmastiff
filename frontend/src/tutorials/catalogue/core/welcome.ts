import { TOUR_STEPS } from '../../../shell/tour-steps';
import type { PointStep, TutorialDef } from '../../types';

/**
 * The Welcome tour (the original 10-step overview) as a catalogue tutorial. It keeps its own modal
 * presentation and E2E contract (hud-tour: ← →, Esc, Skip, Show me), but its steps, step index and
 * progress now run on the tutorial engine, and its status in the hub follows `tour_done`.
 */
export const welcome: TutorialDef = {
  id: 'welcome',
  title: 'Welcome tour',
  area: 'getting-started',
  summary: 'A one-minute overview: where things are and how a tailored resume gets made.',
  minutes: 1,
  entry: { stage: 'resumes' },
  sandbox: false,
  presentation: 'tour',
  steps: TOUR_STEPS.map(
    (s, i): PointStep => ({
      kind: 'point',
      id: `tour-${i + 1}`,
      instruction: s.title,
      detail: s.body,
      // The tour spotlights its own (possibly grouped) targets; this is the first, for the lint.
      target: s.target?.[0] ?? '[data-testid="nav-resumes"]',
      stage: s.stage,
    }),
  ),
};
