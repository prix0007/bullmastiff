/**
 * Window events between the shell and the stages (p4 T2a; lib/ since the T3 merge). Stages stay decoupled from the shell:
 * they dispatch or listen on `window`, so no stage imports another stage. Contract between the shell and the stages:
 *
 * - `hud-activity-open` { runId? }: open the Activity dock (and follow that run). The Resumes
 *   in-flight card dispatches it on click.
 * - `hud-run-started` { runId }: a build was queued from this tab; Activity lists it and polls.
 * - `hud-run-finished` { run }: the shell saw a run end (done or failed). Stages refresh.
 * - `hud-refresh`: something changed server-side (stats, missions); listeners reload.
 * - `hud-stats` { stats }: a stage loaded `GET /api/stats` (Resumes does on every refresh); the
 *   topbar shows them without a request of its own.
 * - `hud-tour-start`: start the guided tour (Settings → Account "Replay the tour").
 * - `hud-notifications-refresh`: reload the bell (a saved search just ran).
 * - `hud-preferences-saved`: Preferences were saved; Jobs may offer to search again.
 * - `hud-command` { action: 'paste-jd' | 'open-chat' }: the tour's "Show me". A stage that handles
 *   it calls `preventDefault()`; otherwise the tour falls back to clicking `[data-testid=jd-toggle]`.
 * - `hud-account` { account }: the account changed (name in the sidebar, Gmail defaults).
 * - `hud-applications-changed`: an application's status changed outside the Pipeline (a send, an
 *   inbox reply); the Pipeline and the topbar counts reload.
 * - `hud-tutorial-signal` { name }: a stage action took effect (tutorials/signals.ts); a running
 *   tutorial step may be waiting for it.
 * - `hud-tutorial-start` { id }: start (or resume) a tutorial by id (Learn this, deep links).
 * - `hud-tutorial-sandbox` { on }: the tutorial demo sandbox turned on or off. Stages that showed
 *   demo items drop them and reload their real data when it turns off.
 * - `hud-tutorials-open`: open the Tutorials hub (Help → Tutorials).
 * - `hud-shortcuts-open`: open the Keyboard shortcuts dialog (from the Tutorials hub).
 * - `hud-onboarding-replay`: open the first-run wizard in replay mode (the "Replay first-run setup"
 *   tutorial, add-onboarding-sources D21). It opens only while the tutorial sandbox is on.
 * - `hud-setup-again` { step? }: Settings → Account → Run setup again (or a checklist row's action):
 *   open the setup on real data at that step (desktop-first-run D1, `replay-real`).
 * - `hud-data-deleted`: Settings → Privacy & data deleted everything and the user chose to start
 *   over; the shell forgets the account and shows onboarding.
 */
export const HUD_EVENTS = {
  activityOpen: 'hud-activity-open',
  runStarted: 'hud-run-started',
  runFinished: 'hud-run-finished',
  refresh: 'hud-refresh',
  stats: 'hud-stats',
  tourStart: 'hud-tour-start',
  notificationsRefresh: 'hud-notifications-refresh',
  preferencesSaved: 'hud-preferences-saved',
  command: 'hud-command',
  dataDeleted: 'hud-data-deleted',
  appsChanged: 'hud-applications-changed',
  tutorialSignal: 'hud-tutorial-signal',
  tutorialStart: 'hud-tutorial-start',
  sandbox: 'hud-tutorial-sandbox',
  tutorialsOpen: 'hud-tutorials-open',
  shortcutsOpen: 'hud-shortcuts-open',
  onboardingReplay: 'hud-onboarding-replay',
  setupAgain: 'hud-setup-again',
  /** A resume line was saved in Resumes: the assistant reads its open line-edit cards again. */
  linesChanged: 'hud-lines-changed',
} as const;

export function emit<T>(name: string, detail?: T, cancelable = false): boolean {
  return window.dispatchEvent(new CustomEvent(name, { detail, cancelable }));
}
