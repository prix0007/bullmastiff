/**
 * Tutorial definitions are data (add-feature-tutorials, design D1). A tutorial is a list of steps;
 * the engine (engine.ts) walks them, the coach mark (hud-coachmark.ts) shows them, and the
 * catalogue (catalogue/) registers them. See README.md in this folder for the authoring guide.
 */

/**
 * Typed stage signals (design D2): a stage emits one with `tutorialSignal(name)` right after the
 * action took effect (the results rendered, not when the button was clicked). A closed union, so a
 * typo fails `tsc`; the catalogue lint checks every awaited signal is emitted somewhere.
 *
 * Each area's signals are declared here up front so the area teams (T2a/T2b/T2c) only add emits.
 */
export type Signal =
  // Jobs (T1: the jobs-search reference tutorial; T2a adds to this list)
  | 'jobs:results'
  | 'jobs:sorted'
  | 'jobs:why-opened'
  | 'jobs:saved'
  | 'jobs:dismissed'
  | 'jobs:undone'
  | 'jobs:prefs-opened'
  | 'jobs:reranked'
  | 'jobs:search-saved'
  // T2a: Jobs feedback, Preferences, rerank, portals, saved runs
  | 'jobs:dismissed-shown'
  | 'jobs:hidden-shown'
  | 'jobs:prefs-saved'
  | 'jobs:prefs-closed'
  | 'jobs:feed-moved'
  | 'jobs:rerank-started'
  | 'jobs:rerank-undone'
  | 'jobs:rerank-cancelled'
  | 'jobs:also-expanded'
  | 'jobs:run-shown'
  // improve-job-search (D17, D22): the ranking step, the filter bar and the eligibility chip
  | 'jobs:rank-step-started'
  | 'jobs:rank-step-done'
  | 'jobs:rank-step-fallback'
  | 'jobs:rank-step-cancelled'
  | 'jobs:filters-changed'
  | 'jobs:filter-chip-removed'
  | 'jobs:filters-cleared'
  | 'jobs:eligibility-opened'
  | 'bell:opened'
  | 'bell:read-one'
  | 'bell:read-all'
  | 'bell:updated'
  // Shell (T1 stubs; T2a emits them)
  | 'palette:opened'
  | 'palette:ran'
  | 'palette:closed'
  | 'activity:opened'
  // Resumes, generators, Pipeline (T2b stubs)
  | 'resumes:build-started'
  | 'resumes:build-done'
  | 'resumes:preview-opened'
  | 'resumes:edit-saved'
  | 'resumes:chat-replied'
  | 'resumes:generated'
  | 'resumes:approved'
  // T2b additions: the Resumes stage, the chat and the generator
  | 'resumes:scanned'
  | 'resumes:opened'
  | 'resumes:edit-opened'
  | 'resumes:edit-reset'
  | 'resumes:viewer-closed'
  | 'resumes:proposal-applied'
  | 'resumes:generator-opened'
  | 'resumes:gen-started'
  | 'resumes:gen-edited'
  | 'resumes:gen-replace-asked'
  | 'resumes:gen-cancelled'
  | 'resumes:generator-closed'
  // T3: Batch builds from a file, and From a job to a resume (Jobs)
  | 'resumes:batch-opened'
  | 'resumes:batch-parsed'
  | 'resumes:batch-queued'
  // missions-filter: the Missions filter bar.
  | 'resumes:filtered'
  | 'resumes:filters-cleared'
  | 'jobs:build-queued'
  | 'jobs:selected'
  | 'jobs:built-selected'
  | 'pipeline:moved'
  | 'pipeline:undone'
  | 'pipeline:picked'
  // Outreach, Inbox, Letters, Settings (T2c)
  | 'outreach:contact-added'
  | 'outreach:drafted'
  | 'outreach:polished'
  | 'outreach:sent'
  | 'inbox:checked'
  | 'inbox:seen'
  | 'letters:recommender-saved'
  | 'letters:generated'
  | 'letters:rendered'
  | 'letters:approved'
  | 'letters:sent'
  | 'settings:saved'
  | 'settings:account-saved'
  | 'settings:profile-saved'
  | 'settings:profile-undone'
  | 'settings:mail-saved'
  | 'settings:gmail-disconnected'
  | 'settings:portal-switched'
  | 'settings:watchlist-saved'
  | 'settings:pref-added'
  | 'settings:prefs-saved'
  | 'settings:prefs-discarded'
  | 'settings:saved-run-cancelled'
  | 'settings:saved-edited'
  | 'settings:saved-paused'
  | 'settings:saved-deleted'
  | 'settings:retrained'
  | 'settings:resume-defaults-changed'
  | 'settings:resume-defaults-saved'
  | 'settings:learning-switched'
  | 'settings:retrain-cancelled'
  | 'settings:exported'
  // add-onboarding-sources (D18): Your links and resume, and the replayed first-run setup
  | 'settings:sources-saved'
  | 'sources:import-ready'
  | 'sources:import-applied'
  | 'onboarding:step'
  | 'onboarding:replay-closed'
  // add-documents-library (D15): Resumes → Documents
  | 'documents:view-opened'
  | 'documents:searched'
  | 'documents:filtered'
  | 'documents:opened'
  | 'documents:copied'
  // add-assistant (D15): the global assistant
  | 'assistant:answered'
  /** A prompt was put in the composer (a suggestion chip that the user completes). */
  | 'assistant:prefilled'
  /** A profile item was focused or clicked: it is the assistant's context (remove-ask-claude-entry-points). */
  | 'profile:item-selected'
  | 'assistant:accepted'
  | 'assistant:undone'
  | 'assistant:auto-accept-on'
  /** A user-gated card's own confirm button ran (assistant-full-coverage: a demo send in the sandbox). */
  | 'assistant:gated'
  // add-auto-apply (D28): the Apply menu and the auto-apply card
  | 'resumes:apply-opened'
  | 'apply:review'
  | 'apply:field-set'
  | 'apply:draft-accepted'
  | 'apply:submitted'
  | 'apply:closed';

/** Where a step's target lives (a stage id, with an optional sub-route like a Settings tab). */
export interface StageRef {
  stage: string;
  sub?: string;
}

/** What makes a `do` step advance: the outcome of the learner's real action. */
export type Until =
  /** A click (or Enter/Space on a button) whose composed path contains the step's target. */
  | { kind: 'click' }
  /** An `input` event on the target whose value passes `test` (default: not empty). */
  | { kind: 'input'; test?: (value: string) => boolean }
  /** A `change` event on the target whose value passes `test` (selects, checkboxes). */
  | { kind: 'change'; test?: (value: string) => boolean }
  /** An element appears (polled; through shadow roots). */
  | { kind: 'appears'; selector: string }
  /** The route reaches a stage. */
  | { kind: 'route'; stage: string }
  /** A typed stage signal (preferred: it fires after the action took effect). */
  | { kind: 'signal'; name: Signal }
  /** Any app state (polled). */
  | { kind: 'state'; test: () => boolean };

interface Shown {
  /** Stable within the tutorial (progress is saved by step index; ids name steps in tests and checkpoints). */
  id: string;
  /** An imperative of at most 40 characters, starting with a verb ("Click Search"). */
  instruction: string;
  /** One or two sentences: why, and what happens. */
  detail?: string;
  /**
   * The control to spotlight: a `data-tutorial` id ("jobs-search" is `[data-tutorial="jobs-search"]`)
   * or a full attribute selector ("[data-testid=\"nav-jobs\"]"). Found through open shadow roots.
   */
  target?: string;
  /** Parts the coach mark must also keep clear of (the target's toast or panel): targets or selectors. */
  clear?: readonly string[];
  /** The stage the target is on, when it differs from the tutorial's entry (for "Take me there"). */
  stage?: string;
  /**
   * Where focus goes when the step shows: the coach mark's heading (default), or left on the
   * control the stage just focused (an Undo button that closes when it loses focus).
   */
  focus?: 'coach' | 'target';
  /** Run before the step shows, and again on Back and Resume. Must be idempotent. */
  setup?: () => void | Promise<void>;
}

/** Spotlight a control and explain it; advances on Next ("read" step: at most one per tutorial, never last). */
export interface PointStep extends Shown {
  kind: 'point';
  target: string;
}

/** The learner does the real thing; advances when `until` is met. `showMe` does it for them. */
export interface DoStep extends Shown {
  kind: 'do';
  target: string;
  until: Until;
  /** Performs the step through the stage's own control (bridge helpers), so its handler runs. */
  showMe?: () => void | Promise<void>;
}

/** The tutorial performs the step itself (a demonstration), then advances (after `until`, if given). */
export interface ShowMeStep extends Shown {
  kind: 'show-me';
  run: () => void | Promise<void>;
  until?: Until;
}

/** Turns the demo sandbox on or off (no card). A tutorial with a risky step starts with `on: true`. */
export interface SandboxStep {
  kind: 'sandbox';
  id: string;
  on: boolean;
}

/** Branches on the app state (no card): jumps to `whenTrue` / `whenFalse` (a step id), else the next step. */
export interface CheckpointStep {
  kind: 'checkpoint';
  id: string;
  test: () => boolean | Promise<boolean>;
  whenTrue?: string;
  whenFalse?: string;
}

export type Step = PointStep | DoStep | ShowMeStep | SandboxStep | CheckpointStep;
/** The steps the learner sees (they get a coach mark and a number). */
export type ShownStep = PointStep | DoStep | ShowMeStep;

export const isShown = (s: Step): s is ShownStep => s.kind === 'point' || s.kind === 'do' || s.kind === 'show-me';

/** Catalogue areas: the shell, each stage, and each Settings tab (`settings-<tab>`). */
export type Area = string;

export interface TutorialDef {
  /** Stable kebab-case id (progress is keyed by it). */
  id: string;
  title: string;
  area: Area;
  /** One line for the hub. */
  summary: string;
  /** Estimated minutes (the lint keeps it near steps / 3). */
  minutes: number;
  /** Where it starts. */
  entry: StageRef;
  /** Runs in the demo sandbox (must match a `sandbox` step that turns it on). */
  sandbox: boolean;
  /** 'tour' is the Welcome tour's own modal presentation (hud-tour); default: the coach mark. */
  presentation?: 'coach' | 'tour';
  steps: readonly Step[];
  /** What the last card offers. */
  finish?: { message: string };
}

export type TutorialStatus = 'new' | 'in_progress' | 'done' | 'unknown';

export interface ProgressEntry {
  status: 'in_progress' | 'done';
  /** The raw step index (sandbox and checkpoint steps count). */
  step: number;
  updated_ms?: number;
}

export interface ProgressDoc {
  v: 1;
  progress: Record<string, ProgressEntry>;
  /** Areas whose "New here?" nudge was dismissed (or used). */
  nudges: string[];
}
