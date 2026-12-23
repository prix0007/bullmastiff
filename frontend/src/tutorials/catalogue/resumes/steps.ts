import { deepFind, goTo, press, typeInto, waitFor } from '../../../lib/bridge';
import { HUD_EVENTS, emit } from '../../../lib/events';
import { runs } from '../../../lib/runs';
import type { Until } from '../../types';

/**
 * Shared setup and Show me helpers for the Resumes & documents tutorials (T2b). Every setup is
 * idempotent (it runs again on Back and on Resume) and only presses the stage's own controls.
 */

/** `[data-tutorial="id"]`. */
export const T = (id: string) => `[data-tutorial="${id}"]`;

/** Open Resumes and wait for its command bar (the stage chunk loads lazily). */
export async function onResumes(): Promise<void> {
  goTo('resumes');
  await waitFor(T('resumes-link'), 5000);
}

/** Resumes with its missions listed (the demo missions load like real ones). */
export async function onMissions(): Promise<void> {
  await onResumes();
  await waitFor(T('resumes-open'), 5000);
}

/** A mission is open in the preview (the first demo mission when none is). */
export async function openMission(): Promise<void> {
  await onResumes();
  if (await waitFor(T('resumes-fullscreen'), 300)) return;
  await press(T('resumes-open'), 5000);
  await waitFor(T('resumes-fullscreen'), 3000);
}

/**
 * Show me for Full screen. At desktop the anchor is the Full screen button; on a phone (compact) it is
 * the More menu's trigger, so open the menu, then pick Full screen in it.
 */
export async function openFullScreen(): Promise<void> {
  const anchor = await waitFor(T('resumes-fullscreen'), 3000);
  await press(T('resumes-fullscreen'));
  if (anchor?.getAttribute('data-testid') === 'preview-more') await press('sl-menu-item[data-testid="fullscreen-btn"]', 3000);
}

/**
 * Show me for Regenerate. At desktop the anchor is the Regenerate button; below 600px the generator
 * folds it into its footer's More menu, so open the menu, then pick Regenerate in it (as Full screen).
 */
export async function pressRegenerate(): Promise<void> {
  const anchor = await waitFor(T('gen-regenerate'), 3000);
  await press(T('gen-regenerate'));
  if (anchor?.getAttribute('data-testid') === 'gen-foot-more') await press('sl-menu-item[data-testid="gen-regenerate"]', 3000);
}

/** The Paste JD or Describe resume panel is open. */
export async function openPanel(which: 'jd' | 'brief'): Promise<void> {
  await onResumes();
  // A click that ended the previous step may still be on its way to the stage: let it land first.
  await new Promise((r) => setTimeout(r, 50));
  const toggle = await waitFor(T(which === 'jd' ? 'resumes-paste-jd' : 'resumes-brief'), 3000);
  if (toggle?.getAttribute('aria-expanded') !== 'true') await press(T(which === 'jd' ? 'resumes-paste-jd' : 'resumes-brief'));
  await waitFor(T('resumes-text'), 3000);
}

/** The open mission shows its text (Edit text tab). */
export async function editTab(): Promise<void> {
  await openMission();
  const tab = await waitFor(T('resumes-tab-edit'), 3000);
  // An sl-radio-button (polish G3): the chosen view reflects `checked`.
  if (!tab?.hasAttribute('checked')) await press(T('resumes-tab-edit'));
  await waitFor(T('resumes-line'), 3000);
}

/** The first bullet's editor is open. */
export async function lineEditor(): Promise<void> {
  await editTab();
  if (await waitFor(T('resumes-line-text'), 200)) return;
  await press(T('resumes-line'));
  await waitFor(T('resumes-line-text'), 3000);
}

/** The assistant is open about the open mission (the title bar's Assistant button, add-assistant 7.1). */
export async function openChat(): Promise<void> {
  await openMission();
  if (await waitFor(T('assistant-input'), 200)) return;
  await press(T('assistant-toggle'), 3000);
  await waitFor(T('assistant-input'), 3000);
}

/** The cover letter generator is open for the open mission. */
export async function openGenerator(): Promise<void> {
  if (await waitFor('[data-tutorial="gen-start"], [data-testid="gen-doc"], [data-testid="gen-progress"]', 200)) return;
  await openMission();
  await press(T('resumes-generate'));
  await press(T('resumes-gen-cover-letter'), 3000);
  await waitFor('[data-tutorial="gen-start"], [data-testid="gen-doc"]', 5000);
}

/** Press a busy button: its anchor is on the inner button (the host takes no click). */
export async function pressBusy(id: string): Promise<void> {
  await press(T(id), 3000);
}

/** Type into a field only when it is still empty (Show me on a step whose field the learner filled). */
export async function fillIfEmpty(id: string, text: string): Promise<void> {
  const el = await waitFor<HTMLInputElement>(T(id), 3000);
  if (el && !el.value.trim()) await typeInto(T(id), text);
}

/**
 * The build the learner follows is over (T3). A state, not the one-time `resumes:build-done`
 * signal: a learner who reads the card for a few seconds would miss the signal and be stuck.
 */
export function buildFinished(): boolean {
  // Only the build the learner launched counts: an older run in the list (one from before the
  // tutorial) must not end the step before the new build is even listed.
  const followed = runs.get(runs.follow.get());
  if (followed?.status === 'failed') return true;
  // Round 12 (G10): done, and its mission listed. The stage refreshes after the run ends, so the
  // next step ("from brief" tag, Open) would otherwise point at nothing for a moment.
  return followed?.status === 'done' && (!followed.app_id || !!deepFind(`[data-app-id="${CSS.escape(followed.app_id)}"]`));
}

export const BUILD_FINISHED: Until = { kind: 'state', test: buildFinished };

/**
 * Round 13 (b4-1): the followed build is done (or failed), its mission listed or not. For a step
 * whose control is the in-flight row ("Watch the build"): the row goes when the build ends, so
 * waiting for the mission too left the card on "Waiting for this control…"; the next step's setup
 * (openMission) waits for the mission instead.
 */
export function buildDone(): boolean {
  const s = runs.get(runs.follow.get())?.status;
  return s === 'done' || s === 'failed';
}

export const BUILD_DONE: Until = { kind: 'state', test: buildDone };

/**
 * Wait (up to `ms`) until the followed build's mission is listed: the setup of the step after a
 * BUILD_DONE step (round 13, b4-1), so it opens that mission, not an older one listed first.
 */
export async function untilBuildFinished(ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!buildFinished() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
}

/** Wait (up to `ms`) until the followed build is over: Show me for a step that only watches it. */
export async function untilBuildDone(ms = 15000): Promise<void> {
  const end = Date.now() + ms;
  while (!buildDone() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
}

/** Close Activity when it is open (a step that reads what Activity would cover). */
export async function closeActivity(): Promise<void> {
  if (await waitFor(T('activity-close'), 0)) await press(T('activity-close'));
}

/** Activity is on screen (met at once when it is already open, unlike the one-time signal). */
export const ACTIVITY_OPEN: Until = { kind: 'appears', selector: '[data-testid="activity"]' };

/** Show me for "see its log": the in-flight mission opens it; once the build is over, open Activity. */
export async function showLog(): Promise<void> {
  if (await waitFor(T('resumes-inflight'), 300)) await press(T('resumes-inflight'), 300);
  else emit(HUD_EVENTS.activityOpen);
}

export { deepFind, press, typeInto, waitFor };
