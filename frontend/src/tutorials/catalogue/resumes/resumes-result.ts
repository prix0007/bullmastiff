import { DEMO_LINK } from '../../demo-data/resumes';
import type { TutorialDef } from '../../types';
import { ACTIVITY_OPEN, BUILD_FINISHED, fillIfEmpty, onResumes, press, T, typeInto } from './steps';

/**
 * Missions, Activity and the result (T2b): follow a build in the queue and its log, then open the
 * finished mission. A build cannot be stopped once it starts (there is no Cancel in the app), and the
 * tutorial says so instead of showing a control that does not exist.
 */
export const resumesResult: TutorialDef = {
  id: 'resumes-result',
  title: 'Missions, Activity and the result',
  area: 'resumes',
  summary: 'Follow a build in the Activity queue and its log, then open the finished mission.',
  minutes: 2,
  entry: { stage: 'resumes' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'link',
      target: 'resumes-link',
      instruction: 'Paste the demo job link',
      detail: 'Any build will do: this one uses a demo link that is never opened.',
      setup: onResumes,
      until: { kind: 'input', test: (v) => /^https?:\/\/\S+/.test(v.trim()) },
      showMe: async () => {
        await typeInto(T('resumes-link'), DEMO_LINK);
      },
    },
    {
      kind: 'do',
      id: 'launch',
      target: 'resumes-launch',
      instruction: 'Click Launch',
      detail: 'Two builds run at once; more wait in a queue.',
      setup: onResumes,
      until: { kind: 'signal', name: 'resumes:build-started' },
      showMe: async () => {
        await fillIfEmpty('resumes-link', DEMO_LINK);
        await press(T('resumes-launch'));
      },
    },
    {
      kind: 'do',
      id: 'activity',
      target: '[data-testid="activity-toggle"]',
      instruction: 'Open Activity',
      detail: 'Activity, in the title bar, lists the builds of this session: queued, running, done or failed.',
      until: ACTIVITY_OPEN,
      showMe: async () => {
        await press('[data-testid="activity-toggle"]');
      },
    },
    {
      kind: 'do',
      id: 'pick',
      target: 'activity-run',
      instruction: 'Pick the build in the queue',
      detail: 'Picking a build shows its log on the right.',
      until: { kind: 'click' },
      showMe: async () => {
        await press(T('activity-run'), 1000);
      },
    },
    {
      kind: 'do',
      id: 'watch',
      target: 'activity-log',
      instruction: 'Watch the build finish',
      detail: 'A build cannot be stopped once it starts. If you launched the wrong one, delete its mission when it is done (the delete button on its card).',
      until: BUILD_FINISHED,
      showMe: async () => {
        await press(T('activity-run'), 1000);
      },
    },
    {
      kind: 'do',
      id: 'open',
      target: 'resumes-open',
      instruction: 'Open the new mission',
      detail: 'The newest mission is first. Its card has the status, the ATS match, downloads, notes and Delete.',
      until: { kind: 'signal', name: 'resumes:opened' },
      showMe: async () => {
        await press(T('resumes-open'));
      },
    },
  ],
  finish: { message: 'You followed a build from the queue to the finished mission. Your own builds show here the same way; nothing from the tutorial was kept.' },
};
