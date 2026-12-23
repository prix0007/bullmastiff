import { DEMO_LINK } from '../../demo-data/resumes';
import type { TutorialDef } from '../../types';
import { ACTIVITY_OPEN, showLog, BUILD_FINISHED, fillIfEmpty, onResumes, press, T, typeInto } from './steps';

/**
 * Build from a job link (T2b): paste a link, Launch, read the build log in Activity. The link is a
 * demo address and is never fetched: the sandbox answers the build (design D10).
 */
export const resumesLink: TutorialDef = {
  id: 'resumes-link',
  title: 'Build from a job link',
  area: 'resumes',
  summary: 'Paste a job link, launch it and follow the build log in Activity.',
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
      detail: 'A link to a job post (Greenhouse, Lever, Ashby or any careers page) is all a build needs. Here the link is a demo one and is not opened.',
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
      detail: 'Enter in the link field does the same. The job’s title and company name the mission.',
      setup: onResumes,
      until: { kind: 'signal', name: 'resumes:build-started' },
      showMe: async () => {
        await fillIfEmpty('resumes-link', DEMO_LINK);
        await press(T('resumes-launch'));
      },
    },
    {
      kind: 'do',
      id: 'log',
      target: 'resumes-inflight',
      instruction: 'Click the build to see its log',
      detail: 'The build’s log opens in Activity, at the bottom of the window: fetching the post, reading it, building.',
      until: ACTIVITY_OPEN,
      showMe: showLog,
    },
    {
      kind: 'do',
      id: 'watch',
      target: 'activity-log',
      instruction: 'Watch the build finish',
      detail: 'Each line is a step of the build. When it ends, the new mission opens in the preview.',
      until: BUILD_FINISHED,
      showMe: async () => {
        await press(T('activity-run'), 1000);
      },
    },
    {
      kind: 'do',
      id: 'close',
      target: 'activity-close',
      instruction: 'Close Activity',
      detail: 'Activity keeps this session’s builds, so you can come back to a log any time from the title bar.',
      until: { kind: 'click' },
      showMe: async () => {
        await press(T('activity-close'));
      },
    },
  ],
  finish: { message: 'You built a resume from a job link and read its log. Paste a real job link to build one for real: nothing from the tutorial was kept.' },
};
