import type { TutorialDef } from '../../types';
import { T, onMissions, editTab, openFullScreen, openMission, press } from './steps';

/**
 * The PDF viewer (T2b, design D38): the preview, the text view and back, and full screen with its
 * keys. The full-screen viewer is a modal dialog, so it is one step: open it, look, close it.
 */
export const resumesPdf: TutorialDef = {
  id: 'resumes-pdf',
  title: 'The PDF viewer',
  area: 'resumes',
  summary: 'The preview, Rebuild, the text view, and full screen with ← → between missions.',
  minutes: 2,
  entry: { stage: 'resumes' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'open',
      target: 'resumes-open',
      instruction: 'Open the first demo mission',
      detail: 'The preview shows the mission’s PDF, exactly as it will be sent.',
      setup: onMissions,
      until: { kind: 'signal', name: 'resumes:opened' },
      showMe: async () => {
        await press(T('resumes-open'));
      },
    },
    {
      // add-resume-rebuild: on a narrow screen Rebuild is in the More menu (its trigger is pointed at).
      kind: 'point',
      id: 'rebuild',
      target: 'resumes-rebuild',
      instruction: 'Read what Rebuild does',
      detail: 'Changed your profile (a new role, a re-import)? Rebuild builds this resume again from it, and keeps your edits on it. On a narrow screen it is in More.',
      setup: openMission,
    },
    {
      kind: 'do',
      id: 'text',
      target: 'resumes-tab-edit',
      instruction: 'Switch to Edit text',
      detail: 'The same resume as text you can change.',
      setup: openMission,
      until: { kind: 'click' },
      showMe: async () => {
        await press(T('resumes-tab-edit'));
      },
    },
    {
      kind: 'do',
      id: 'pdf',
      target: 'resumes-tab-pdf',
      instruction: 'Switch back to the PDF',
      detail: 'Back to the PDF preview.',
      setup: editTab,
      until: { kind: 'signal', name: 'resumes:preview-opened' },
      showMe: async () => {
        await press(T('resumes-tab-pdf'));
      },
    },
    {
      kind: 'do',
      id: 'full',
      target: 'resumes-fullscreen',
      instruction: 'Open full screen, then close it',
      detail: 'F opens it too. In full screen, ← and → go to the previous and next mission; Esc or Close brings you back here for the next step.',
      setup: openMission,
      until: { kind: 'signal', name: 'resumes:viewer-closed' },
      showMe: async () => {
        await openFullScreen();
        await new Promise((r) => setTimeout(r, 1500));
        await press('[data-testid="viewer-close"]');
      },
    },
  ],
  finish: { message: 'You used the preview, the text view and full screen. Your own missions open the same way; nothing from the tutorial was kept.' },
};
