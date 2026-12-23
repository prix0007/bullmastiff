import { css, html, nothing, type PropertyValues, type TemplateResult } from 'lit';
import { serveGoto } from '../../lib/goto';
import { demoChip } from '../../lib/tutorial-chip';
import { customElement, query, state } from 'lit/decorators.js';
import { api, ApiError, isAbort, type ActiveFilter, type DidYouMean, type FilterOptions, type JobPreferences, type JobSearchQuery, type ParsedQuery, type RankStep, type RefilterResult, type RerankResult, type SearchFilters, type SearchMoreResult } from '../../api';
import { dialogStyles } from '../../components/styles';
import { announce } from '../../lib/announce';
import { ago, every } from '../../lib/format';
import { toasts } from '../../lib/toast';
import { HUD_EVENTS } from '../../lib/events';
import { assistantContext, setAssistantItem } from '../../lib/assistant-context';
import { ASSISTANT_CHANGED } from '../../components/hud-assistant';
import { tutorialSignal } from '../../tutorials/signals';
import { sandbox } from '../../tutorials/sandbox';
import '../../tutorials/hud-learn-this';
import { controlStyles, formStyles, panelStyles } from '../../components/stage-styles';
import { runs as runStore } from '../../lib/runs';
import { isHttpUrl as isHttp } from '../../lib/href';
import { StageElement } from '../stage-element';
import {
  applyRerank,
  buildBody,
  countsText,
  emptyResults,
  emptySearchText,
  FILTER_LABELS,
  fitTone,
  fmtPosted,
  jobName,
  putBack,
  searchOutage,
  searchStatusText,
  sortResults,
  SEARCH_SLOW_MS,
  SEARCH_TIMEOUT_MS,
  sourceLabel,
  takeOut,
  type AlsoLink,
  type FeedbackIds,
  type FilteredListing,
  type JobListing,
  type RerankAnswer,
  type RerankInfo,
  type SourceError,
  type ResultsState,
  type SearchAnswer,
  type SortKey,
} from './jobs-model';
import { renderWhy } from './why-ranks';
import { allHiddenText, countsLine, Debouncer, filterField, hiddenText, REFILTER_DEBOUNCE_MS, zeroResultRows, type ZeroResultRow } from './filter-model';
import { afterSkip, clientGuardMs, outcomeOf, rankMoreLabel, skippedOutcome, stepHeadline, timeoutNotice, unrankedText, type RankAction, type RankOutcome } from './rank-step-model';
import { alsoOnLinks, appendPage, didYouMeanLabel, eligibilityText, matchScoreOrder, queryHints, regionsNotice, regionsUnknown } from './feed-extras';
import type { RegionsInUse } from '../settings/prefs-model';
import { BusyController, busyButton } from '../../components/busy-controller';
import './jobs-filters';
import type { FiltersChange } from './jobs-filters';
import './jobs-rank-step';
import './jobs-offer';
import { changeOf, changeText, feedLimit, feedMove, FEED_PAGE, whyLine, type FeedSnapshot } from './feed-model';
import '../../components/hud-chip';
import '../../components/hud-drawer';
import './jobs-prefs';
import type { HudJobsPrefs } from './jobs-prefs';
import type { PrefsDraft } from '../settings/tab-preferences';
import '../../components/hud-error';
import '../../tutorials/hud-coach-inline';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import stage from './stage';
import '../../components/hud-info-tip';
import '../../components/hud-ai-needed';
import { aiOn, aiStatus, ensureAiStatus } from '../../lib/ai-state';
import { SignalController } from '../../lib/signal-controller';
import { AI_SETTINGS_HREF, TURN_ON_IN_SETTINGS } from '../../lib/ai-copy';
import { BUILD_TIP, type HudIndexStatus } from './index-status';
import { EMPTY } from '../../lib/empty-states';
import '../../components/hud-state';
import '../../components/hud-busy-button';
import { AGGREGATOR_ATTRIBUTION, newChipLabel } from './index-model';

/** The intro's short line; INTRO is its info tip (ui-concise-instructions). */
const INTRO_SHORT = 'Searches your switched-on job portals and watchlist, scored 0–100 by match.';
const INTRO =
  'Searches the job portal feeds you switched on (Remote OK, We Work Remotely, Himalayas, Remotive, Hacker News "Who is hiring?" and more) and your company watchlist, in Settings → Job sources. Score = 0–100 match on skills, must-haves, level, title, location, recency, watchlist and source, weighted by your preferences. Open “Why this ranks” on a result for details.';

/** The Undo toast stays at least this long, and never closes while focused or hovered. */
const UNDO_MS = 10_000;

type RerankView =
  | { kind: 'hidden' }
  | { kind: 'busy'; n: number; started: number }
  /** improve-job-search D16: "Ranking with Claude…" before any row (the results area shows the step). */
  | { kind: 'step'; plan: RankStep; started: number; found: number }
  | { kind: 'done'; message: string; usage: string }
  /** The match-score order on screen; `claude` is the Claude order to go back to. */
  | { kind: 'stage3'; claude: JobListing[]; message: string; usage: string }
  /** `fallback`: a D19 notice (the match-score order is shown because Claude's could not be). */
  | { kind: 'note'; message: string; retry: boolean; status?: string | undefined; fallback?: boolean; action?: RankAction }
  /** "Show without Claude" was pressed: the match-score order, and "Rank with Claude". */
  | { kind: 'skipped' }
  /** A filter change brought listings without a Claude judgment into the top N (no automatic call). */
  | { kind: 'unranked'; n: number }
  | { kind: 'offline' };

interface FbError {
  message: string;
  retry: () => void;
}

interface UndoToast {
  message: string;
  /** The listing the toast is about: restoring it another way closes the toast (round 12 a2-1). */
  id: string;
  undo: () => void;
  away: () => void;
}

/** What the inline Preferences drawer shows after Save (p4 T4a). */
type PrefsChange =
  | { kind: 'none' }
  | { kind: 'busy'; started: number }
  | { kind: 'done'; text: string }
  | { kind: 'error'; text: string };

interface SearchQuery {
  q: string;
  location: string | null;
  remote_only: boolean;
}

interface SavedRunAnswer extends Omit<SearchAnswer, 'results'> {
  results: JobListing[];
  new?: string[];
  run?: { query?: { q?: string; location?: string | null; remote_only?: boolean }; started_ms?: number };
}

const domId = (id: string) => `why-${id.replace(/[^a-z0-9-]/gi, '')}`;

/**
 * Jobs: search the portals and watchlist, ranked results with "Why this ranks", hidden-by-
 * preferences with reasons, Save / Dismiss / Undo / Show dismissed (feedback events), the optional
 * Claude rerank, "Also search on…", Saved, Build and Build selected, and "Save this search".
 */
@customElement('hud-stage-jobs')
export class HudStageJobs extends StageElement {
  static override styles = [
    StageElement.styles,
    panelStyles,
    controlStyles,
    dialogStyles,
    formStyles,
    css`
      /* One focus treatment (polish D5): the token outline, not the legacy box-shadow ring. */
      a:focus-visible,
      summary:focus-visible,
      .job-row:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
        box-shadow: none;
      }
      .job-row:focus:not(:focus-visible),
      #jobs-results:focus {
        outline: none;
      }
      /* A button that reads as an inline link (opens the Preferences drawer in place). */
      .link-btn {
        display: inline;
        padding: 0;
        border: 0;
        background: none;
        color: var(--accent);
        font: inherit;
        text-decoration: underline;
        text-underline-offset: 2px;
        cursor: pointer;
      }
      .link-btn:hover {
        color: var(--text);
      }
      .link-btn:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
        border-radius: var(--radius-sm);
      }
      /* ------------------------------------------------------------ the search bar */
      .bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .bar .q {
        flex: 3 1 280px;
        width: auto;
      }
      .bar .loc {
        flex: 1 1 160px;
        width: auto;
      }
      /* Remote only, Search and Save this search wrap as one group, never Save alone (round 12 a2-6). */
      .bar-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .bar-actions sl-switch {
        margin-inline-end: var(--sp-2);
      }
      /* p1-17: on a phone the switch has its own line, then Search and Save this search share one. */
      @media (max-width: 599px) {
        .bar-actions {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          width: 100%;
        }
        .bar-actions sl-switch {
          grid-column: 1 / -1;
          margin: 0;
        }
        .bar-actions .btn {
          width: 100%;
          min-width: 0;
        }
        .bar-actions [data-testid='jobs-cancel'] {
          grid-column: 1 / -1;
        }
      }
      .status {
        margin: var(--sp-3) 0;
        max-width: 110ch;
      }
      /* ------------------------------------------------------------ Also search on (p1-14) */
      nav.also {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-3);
        margin-bottom: var(--sp-4);
        font-size: var(--fs-sm);
      }
      nav.also .label {
        color: var(--muted);
      }
      nav.also a {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        min-height: var(--target-min);
      }
      nav.also details {
        width: 100%;
      }
      nav.also details > summary {
        font-weight: var(--fw-regular);
      }
      .also-more {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-1) var(--sp-3);
        padding-inline-start: var(--sp-5);
      }
      .grid {
        display: grid;
        grid-template-columns: minmax(0, 2fr) minmax(280px, 1fr);
        gap: var(--sp-4);
        align-items: start;
      }
      @media (max-width: 1279px) {
        .grid {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      /* ------------------------------------------------------------ the results toolbar (p1-6: one height) */
      .tools {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-bottom: var(--sp-3);
      }
      /* job-index phase E: Adzuna asks for its attribution at least 116 × 23 px. */
      a.attribution {
        display: inline-block;
        min-width: 116px;
        min-height: 23px;
        line-height: 23px;
        font-weight: 600;
      }
      .index-fresh {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin: 0 0 var(--sp-2);
        font-size: var(--fs-sm);
      }
      /* job-index D13: the New since your last visit chip and Mark all seen. */
      .new-chip {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      /* Layout only: the Sort label sits inline before its segmented buttons, as a toolbar label. */
      sl-radio-group.sort::part(form-control) {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-2);
      }
      sl-radio-group.sort::part(form-control-label) {
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-xs);
        font-weight: var(--fw-regular);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
      }
      .ranking {
        padding: 0 var(--sp-2);
        border-radius: var(--radius-sm);
        background: var(--panel-2);
        color: var(--muted);
        font-size: var(--fs-xs);
        font-weight: var(--fw-regular);
        letter-spacing: var(--track-tight);
        text-transform: none;
      }
      .ranking.learned {
        color: var(--accent);
      }
      .weights {
        margin: 0 0 var(--sp-3);
      }
      /* ------------------------------------------------------------ the rerank bar (p1-13): message, then the action on the right */
      .note-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2) var(--sp-3);
        margin-bottom: var(--sp-3);
        padding: var(--sp-2) var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
        font-size: var(--fs-sm);
      }
      .note-bar.warn {
        border-color: rgb(var(--warn-rgb) / 0.5);
      }
      .note-bar .msg {
        flex: 1 1 24ch;
        min-width: 0;
      }
      .note-bar .elapsed {
        color: var(--muted);
        font-variant-numeric: tabular-nums;
      }
      .note-bar .end {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-inline-start: auto;
      }
      .note-bar .hint {
        flex-basis: 100%;
        margin: 0;
      }
      /* ------------------------------------------------------------ rows (p1-4, p1-5, p1-15, p1-16) */
      .goto-listing {
        margin-bottom: var(--sp-3);
        padding: var(--sp-2);
        border: 1px solid rgb(var(--ai-rgb) / 0.5);
        border-radius: var(--radius);
      }
      .goto-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: var(--sp-2);
      }
      .goto-head h3 {
        margin: 0;
        font-size: var(--fs-sm);
      }
      .job-row {
        display: grid;
        grid-template-columns: var(--target-min) minmax(0, 1fr) auto;
        gap: var(--sp-2) var(--sp-3);
        padding: var(--sp-3) var(--sp-2);
        border-top: var(--border);
        border-radius: var(--radius);
        transition: background var(--dur-fast) var(--ease);
      }
      .job-row:hover {
        background: rgb(var(--text-rgb) / 0.03);
      }
      .job-row:first-child {
        border-top-color: transparent;
      }
      /* Actions, why, notes, description and skills line up with the title (grid column 2). */
      .job-row > .full {
        grid-column: 2 / -1;
      }
      /* Rows with nothing to select (hidden, Saved) have no checkbox gutter. */
      .job-row.no-select {
        grid-template-columns: minmax(0, 1fr) auto;
      }
      .job-row.no-select > .full {
        grid-column: 1 / -1;
      }
      .job-row > label.sel {
        align-self: start;
        justify-content: center;
        margin: 0;
      }
      .job-row.done .jt,
      .job-row.done .jt-link {
        color: var(--muted);
      }
      .jt {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        min-height: var(--target-min);
        min-width: 0;
        font-weight: var(--fw-strong);
        overflow-wrap: anywhere;
      }
      /* The title is the link to the listing (audit round 4, S8/S14): a 24px target. */
      .jt-link {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        min-height: var(--target-min);
        min-width: 0;
        max-width: 100%;
        color: var(--text);
        text-decoration: none;
      }
      /* no-hidden-text (jobs-4, D3): a word that cannot break (a compound, a pasted URL) breaks
         inside the title column instead of running under the match score. */
      .jt-text {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .jt-link:hover span:first-child {
        text-decoration: underline;
        text-underline-offset: 3px;
      }
      .jt-link sl-icon {
        color: var(--muted);
      }
      /* Saved is a narrow column: a three-line clamp per title (no-hidden-text jobs-3). The full title
         shows in a tooltip on hover, in place while the link has keyboard focus (the tooltip stays
         hover-only, G9), and always on touch screens and phone widths. */
      .no-select .jt-text {
        display: -webkit-box;
        overflow: hidden;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 3;
      }
      .no-select .jt-link:focus .jt-text {
        display: inline;
        overflow: visible;
        -webkit-line-clamp: unset;
      }
      @media (max-width: 599px), (hover: none) {
        .no-select .jt-text {
          display: inline;
          overflow: visible;
          -webkit-line-clamp: unset;
        }
      }
      .no-select .jt sl-tooltip {
        min-width: 0;
        max-width: 100%;
      }
      .jm {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .fit {
        min-width: var(--ctl-lg);
        font-size: var(--fs-xl);
        font-weight: var(--fw-strong);
        line-height: var(--lh-tight);
        text-align: right;
        font-variant-numeric: tabular-nums;
      }
      .fit.ok {
        color: var(--ok);
      }
      .fit.bad {
        color: var(--muted);
      }
      .skills {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-1);
        min-width: 0;
      }
      .acts {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      /* Save and Dismiss: one joined pair (a button group), Restore an outline button. */
      .fb-group {
        display: inline-flex;
      }
      /* One shared divider: the second button draws its left edge as an inset line in its own state colour. */
      /* Each button sits in its own sl-tooltip (display: contents), so the pair is matched on those. */
      .fb-group > sl-tooltip + sl-tooltip > .btn {
        border-inline-start-width: 0;
        box-shadow: inset 1px 0 0 var(--line-2);
      }
      .fb-group > sl-tooltip + sl-tooltip > .btn:hover,
      .fb-group > sl-tooltip + sl-tooltip > .btn[aria-pressed='true'] {
        box-shadow: inset 1px 0 0 var(--accent);
      }
      .fb-group > sl-tooltip:first-child > .btn {
        border-start-end-radius: 0;
        border-end-end-radius: 0;
      }
      .fb-group > sl-tooltip + sl-tooltip > .btn {
        border-start-start-radius: 0;
        border-end-start-radius: 0;
      }
      .fb-group .btn:focus-visible {
        position: relative;
      }
      /* p1-16: the Reranked note sits on its own line under the why line. */
      .rr {
        display: flex;
        width: fit-content;
        align-items: center;
        gap: var(--sp-1);
        margin-top: var(--sp-1);
        color: var(--accent);
        font-size: var(--fs-xs);
      }
      /* q1-3: a ghost button alone on its row draws no border at rest, so its icon (not its box) lines
         up with the text column above it. */
      .acts > .btn.ghost.sm:only-child,
      .empty .actions > .btn.ghost.sm:only-child {
        margin-inline-start: calc(var(--sp-2) * -1);
      }
      .acts > .btn.ghost:not(.sm):only-child,
      .empty .actions > .btn.ghost:not(.sm):only-child {
        margin-inline-start: calc(var(--sp-3) * -1);
      }
      /* The empty state's action row: the primary and its secondary wrap together. */
      .start-actions {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .fb-err {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        color: var(--bad);
        font-size: var(--fs-sm);
      }
      .reasons {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-1);
        min-width: 0;
      }
      /* no-hidden-text (jobs-1, jobs-2, D3): a long chip (a hidden reason, a skill, a penalty) wraps
         inside its row, its lines centred like a one-line chip, instead of running off the row. */
      .why hud-chip,
      .skills hud-chip,
      .reasons hud-chip {
        min-width: 0;
        max-width: 100%;
      }
      .why hud-chip::part(chip),
      .skills hud-chip::part(chip),
      .reasons hud-chip::part(chip) {
        padding-block: var(--sp-1);
        line-height: var(--lh-tight);
        white-space: normal;
        overflow-wrap: anywhere;
      }
      .jnotes {
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      details.desc > summary {
        color: var(--muted);
        font-size: var(--fs-sm);
        font-weight: var(--fw-regular);
      }
      details.desc > div {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        font-size: var(--fs-sm);
        max-height: 240px;
        overflow: auto;
      }
      /* ------------------------------------------------------------ hidden and dismissed (p1-1, p1-7) */
      .filtered {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-bottom: var(--sp-3);
        font-size: var(--fs-sm);
      }
      .filtered .filtered-counts {
        color: var(--muted);
      }
      .filtered .btn sl-badge {
        margin-inline-start: calc(var(--sp-1) * -1);
      }
      .hidden-box {
        margin: 0 0 var(--sp-3);
        padding: 0 var(--sp-3) var(--sp-2);
        border: 1px dashed var(--line);
        border-radius: var(--radius);
      }
      /* ------------------------------------------------------------ Why this ranks (p1-2, p1-3) */
      /* One shrinkable track (no-hidden-text jobs-2): a long chip wraps instead of widening the panel. */
      .why {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: var(--sp-2);
        padding: var(--sp-3);
        border-radius: var(--radius);
        background: var(--panel-2);
        font-size: var(--fs-sm);
      }
      .why > * {
        min-width: 0;
      }
      .why-sum {
        margin: 0;
      }
      .why-features {
        display: grid;
        gap: var(--sp-1);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      /* Fixed tracks, so every bar starts and ends at the same x. */
      .why-features li {
        display: grid;
        grid-template-columns: 22ch minmax(4ch, 1fr) 5ch 10ch;
        align-items: center;
        gap: var(--sp-2);
      }
      .why-label {
        overflow-wrap: anywhere;
      }
      @media (max-width: 599px) {
        .why-features li {
          grid-template-columns: minmax(0, 1fr) 5ch 10ch;
          row-gap: var(--sp-1);
        }
        .why-features .why-bar {
          grid-column: 1 / -1;
          grid-row: 2;
        }
      }
      .why-bar {
        height: var(--sp-1);
        border-radius: var(--radius-pill);
        background: var(--line);
        overflow: hidden;
      }
      .why-bar span {
        display: block;
        height: 100%;
        background: var(--accent);
      }
      .why-val,
      .why-pts {
        color: var(--muted);
        font-variant-numeric: tabular-nums;
        text-align: right;
        white-space: nowrap;
      }
      .why-group {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-2);
      }
      .why-h {
        color: var(--muted);
        font-size: var(--fs-xs);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
      }
      .why-none {
        color: var(--muted);
      }
      .why-also {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        flex-basis: 100%;
        min-width: 0;
        gap: var(--sp-1) var(--sp-2);
      }
      .why-also-h {
        flex-basis: 100%;
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      .why-also hud-chip::part(chip) {
        border: 1px solid var(--line-2);
      }
      /* ------------------------------------------------------------ the Undo toast */
      .undo-toast {
        position: fixed;
        right: var(--sp-4);
        bottom: calc(var(--dock-offset, 0px) + var(--sp-4));
        z-index: var(--z-toast);
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        max-width: min(420px, calc(100vw - var(--sp-8)));
        padding: var(--sp-2) var(--sp-2) var(--sp-2) var(--sp-3);
        border: var(--border);
        border-left: 3px solid var(--accent);
        border-radius: var(--radius);
        background: var(--panel-3);
        box-shadow: var(--elev-3);
        font-size: var(--fs-sm);
      }
      .undo-toast .msg {
        flex: 1;
        overflow-wrap: anywhere;
      }
      /* ------------------------------------------------------------ Save this search (dialog.dlg) */
      .dlg .q {
        margin: 0 0 var(--sp-2);
        font-weight: var(--fw-strong);
      }
      .dlg .hint {
        margin: 0 0 var(--sp-3);
      }
      .dlg .field-error {
        margin-top: var(--sp-3);
      }
      /* ------------------------------------------------------------ the feed (p4 T4a) */
      .why-line {
        margin-top: var(--sp-1);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .learned-tag {
        padding: 0 var(--sp-1);
        border: 1px solid rgb(var(--accent-rgb) / 0.5);
        border-radius: var(--radius-sm);
        color: var(--accent);
        font-size: var(--fs-xs);
        font-weight: var(--fw-regular);
      }
      /* Build is each item's main action; the one .primary in the panel stays Search (D15). */
      .btn.cta {
        border-color: var(--accent);
        color: var(--accent);
      }
      .btn.cta:hover {
        background: rgb(var(--accent-rgb) / 0.12);
      }
      /* Results from before a failed search are dimmed and say so (audit round 4, S4). */
      #jobs-results[data-stale='true'] .job-row,
      #jobs-results[aria-busy='true'] .job-row {
        opacity: 0.6;
      }
      .stale-note {
        margin: 0 0 var(--sp-2);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .searching {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-3) 0;
      }
      .searching-head {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .searching .slow {
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .searching-head .elapsed {
        font-variant-numeric: tabular-nums;
      }
      .skel {
        display: grid;
        gap: var(--sp-1);
        padding: var(--sp-2) 0;
        border-top: var(--border);
      }
      .skel span {
        height: var(--sp-3);
        border-radius: var(--radius-sm);
        background: var(--panel-3);
      }
      .skel span:first-child {
        width: 60%;
      }
      .skel span:last-child {
        width: 40%;
      }
      .feed-more {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        padding: var(--sp-3) 0;
        border-top: var(--border);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      /* The opener's marker when the drawer was closed with unsaved edits (same accent as Settings' "Unsaved changes"). */
      .prefs-unsaved {
        color: var(--accent);
        font-weight: var(--fw-strong);
      }
      .prefs-change {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-bottom: var(--sp-3);
        padding: var(--sp-2) var(--sp-3);
        border: var(--border);
        border-left: 3px solid var(--accent);
        border-radius: var(--radius);
        background: var(--panel-2);
        font-size: var(--fs-sm);
      }
      .prefs-change.err {
        border-left-color: var(--bad);
      }
      .prefs-change .elapsed {
        color: var(--muted);
        font-variant-numeric: tabular-nums;
      }
      /* The Preferences drawer footer (hud-drawer slot="footer"): the state, then Discard, Save last. */
      /* q1-2: one row, clean or dirty. The state truncates (its full text is its title: the drawer is
         modal, so no sl-tooltip); the buttons never wrap or shrink. */
      .prefs-foot {
        display: flex;
        flex: 1 1 100%;
        flex-wrap: nowrap;
        align-items: center;
        justify-content: flex-end;
        gap: var(--sp-2);
        min-width: 0;
      }
      .prefs-foot .prefs-state {
        flex: 1 1 auto;
        min-width: 0;
        margin-inline-end: auto;
        overflow-wrap: anywhere;
        line-height: var(--lh-tight);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .prefs-foot .btn {
        flex: none;
      }
      .prefs-foot .prefs-state.dirty {
        color: var(--accent);
        font-weight: var(--fw-strong);
      }
      @media (max-width: 599px) {
        .prefs-foot .bar-long {
          display: none;
        }
      }
      @media (min-width: 600px) {
        .prefs-foot .bar-short {
          display: none;
        }
      }
      /* ------------------------------------------------------------ improve-job-search (Track C) */
      /* The query tip and "This search reads as" (jobs-tip): in flow under the whole search bar, at
         the search field's left edge, small muted text after an info icon; sp-2 below the bar. */
      .qhints {
        display: flex;
        align-items: flex-start;
        gap: var(--sp-1);
        max-width: 110ch;
        margin: var(--sp-2) 0 0;
        color: var(--muted);
        font-size: var(--fs-xs);
        line-height: var(--lh);
      }
      .qhints sl-icon {
        flex: none;
        /* One text line tall, so the icon sits on the first line when the tip wraps. */
        height: calc(var(--fs-xs) * var(--lh));
      }
      /* The filter bar follows the search bar (or the tip) one sp-3 step down. */
      hud-jobs-filters {
        margin-top: var(--sp-3);
      }
      .also-on {
        margin-top: var(--sp-1);
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      .also-on a {
        color: var(--accent);
      }
      .also-on a:focus-visible,
      .elig-chip:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .elig-chip {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        min-height: var(--target-min);
        padding: 0 var(--sp-2);
        border: 1px solid rgb(var(--warn-rgb) / 0.5);
        border-radius: var(--radius-sm);
        background: rgb(var(--warn-rgb) / 0.1);
        color: var(--text);
        font: inherit;
        font-size: var(--fs-xs);
        cursor: pointer;
      }
      .elig-chip[aria-expanded='true'] .chev {
        transform: rotate(180deg);
      }
      .elig-details {
        margin-top: var(--sp-1);
        padding: var(--sp-2) var(--sp-3);
        border-radius: var(--radius);
        background: var(--panel-2);
        font-size: var(--fs-sm);
      }
      .elig-details p {
        margin: 0;
      }
      .dym {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-top: var(--sp-2);
      }
      .all-hidden .ah-h {
        margin: 0;
        color: var(--text);
      }
      .ah-list {
        display: grid;
        gap: var(--sp-2);
        margin: var(--sp-2) 0 0;
        padding: 0;
        list-style: none;
      }
      .ah-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-3);
      }
      .ah-name {
        color: var(--text);
      }
      .ah-alone {
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      .ah-row .btn {
        margin-inline-start: auto;
      }
      #jobs-hidden .sub:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
      }
      .dym-h {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .regions-hint {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-2);
        margin: 0 0 var(--sp-3);
      }
      .refilter-err {
        margin-bottom: var(--sp-3);
      }
      .load-more {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2) var(--sp-3);
        padding: var(--sp-3) 0 0;
        border-top: var(--border);
      }
      .load-more .counts {
        color: var(--muted);
        font-size: var(--fs-sm);
        font-variant-numeric: tabular-nums;
      }
      .load-more .busy {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .load-more .error {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-2);
        color: var(--bad);
        font-size: var(--fs-sm);
      }
      .load-more .elapsed {
        color: var(--muted);
        font-size: var(--fs-sm);
        font-variant-numeric: tabular-nums;
      }
      #h-results:focus {
        outline: none;
      }
      #h-results:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      @media (prefers-reduced-motion: reduce) {
        .job-row {
          transition: none;
        }
      }
    `,
  ];

  // ---------------------------------------------------------------- state
  @state() private q = '';
  @state() private location = '';
  @state() private remoteOnly = false;
  @state() private searching = false;
  @state() private searchStarted = 0;
  @state() private status = INTRO;
  @state() private searched = false;
  /** The last search failed (audit round 4, S4): the alert above the results, with Retry. */
  @state() private searchError: { message: string; query: SearchQuery } | null = null;
  /** The sources the last answer could not search: the zero-matches state says so, with Retry (round 13 b2-3). */
  @state() private sourceErrors: SourceError[] = [];
  @state() private also: AlsoLink[] = [];
  @state() private ranking: string | null = null;
  @state() private rs: ResultsState = emptyResults();
  /** The job index is known to be empty (desktop-first-run D9): the merged empty state offers Build index. */
  @state() private indexEmpty = false;
  @state() private filtered: FilteredListing[] = [];
  @state() private filteredCounts: Record<string, number> = {};
  @state() private showHidden = false;
  @state() private fb: Record<string, FeedbackIds> = {};
  @state() private showDismissed = false;
  @state() private fbErr = new Map<string, FbError>();
  @state() private fbBusy = new Set<string>();
  @state() private selected = new Set<string>();
  @state() private built = new Set<string>();
  @state() private queued = new Set<string>();
  @state() private newIds = new Set<string>();
  /** What New means: new since the shown saved-search run, or since the previous visit to Jobs (job-index D13). */
  @state() private newKind: 'run' | 'visit' = 'run';
  /** The "New since your last visit" chip is on: only new listings show. */
  @state() private newOnly = false;
  /** A refresh ended after the shown search: "Show new results" (job-index D8). */
  @state() private indexFresh = false;
  @state() private seenBusy = false;
  @state() private whyOpen = new Set<string>();
  @state() private sort: SortKey = 'fit';
  @state() private rerank: RerankView = { kind: 'hidden' };
  @state() private shortlist: JobListing[] | null = null;
  @state() private shortlistError = '';
  @state() private undo: UndoToast | null = null;
  @state() private now = Date.now();
  // Save this search
  @state() private ssQuery: { q: string; location: string | null; remote_only: boolean } | null = null;
  @state() private ssBusy = false;
  @state() private ssError: { message: string; retry: boolean } | null = null;
  // The feed (p4 T4a): how many items were asked for above 100, and the inline Preferences drawer.
  @state() private feedRequested = 0;
  @state() private prefsOpen = false;
  /**
   * The drawer's unsaved draft, taken when it closes and handed back when it opens (the form is
   * not kept mounted: Settings has the same one). Non-null marks the opener "unsaved changes".
   */
  @state() private prefsDraft: PrefsDraft | null = null;
  @state() private prefsChange: PrefsChange = { kind: 'none' };
  /** The drawer form's state, from its `prefs-state` event: drives the footer's Save, Discard and state line. */
  @state() private prefsBar: { dirty: boolean; saving: boolean; stateText: string } = { dirty: false, saving: false, stateText: '' };
  /** Saved in this drawer since it opened: the change line above the form is then the one save status. */
  @state() private prefsSavedHere = false;
  // improve-job-search (Track C): quick filters, chips, re-filtering, Load more, the offer.
  /** This search's quick filters (never saved; "Save as my preferences" saves them). */
  @state() private quick: SearchFilters = {};
  @state() private active: ActiveFilter[] = [];
  @state() private refiltering = false;
  @state() private refilterError: { message: string; stale: boolean } | null = null;
  /** A 400 that names a quick filter: shown at that control in the filter bar. */
  @state() private filterError: { field: string; message: string } | null = null;
  @state() private didYouMean: DidYouMean[] = [];
  /** The filter "Turn off for this search" is turning off (its button shows progress). */
  @state() private turningOff: string | null = null;
  @state() private parsed: ParsedQuery | null = null;
  @state() private hasMore = false;
  @state() private offerShow = false;
  @state() private eligOpen = new Set<string>();
  /** The saved preferences and the regions inferred from them (the filter bar, the regions hint). */
  @state() private savedPrefs: JobPreferences | null = null;
  @state() private inferred: string[] = [];
  /** Where the regions in use come from (the server's answer; a profile place when nothing is saved). */
  @state() private regionsInUse: RegionsInUse | null = null;
  @state() private filterOptions: FilterOptions | null = null;
  /** Load more's busy line ("Ranking 10 new listings with Claude…") while the new page is ranked. */
  @state() private moreLead = '';
  /** The "Did you mean" suggestion pressed (its button shows the progress). */
  @state() private dymPressed: DidYouMean | null = null;

  @query('#jobs-query') private queryInput!: HTMLInputElement;
  @query('dialog') private dialog!: HTMLDialogElement;

  private names = new Map<string, string>();
  private searchCtrl: AbortController | null = null;
  private rerankCtrl: AbortController | null = null;
  /** The rerank the user cancelled (a new search also aborts one, silently). */
  private rerankCancelled: AbortController | null = null;
  private searchId: string | null = null;
  private rerankInfo: RerankInfo | null = null;
  /** The "Preferences saved: …" lead on the status line; a rerank starting drops it (round 12 a3-3). */
  private prefsLead: string | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private undoTimer: ReturnType<typeof setTimeout> | null = null;
  private undoHover = false;
  private shownRun: string | null = null;
  /** The query of the results on screen, so a Preferences save searches the same again. */
  private lastQuery: SearchQuery | null = null;
  /** #/jobs/save-search (the bell's "Save a search"): run once the stage has its focus. */
  private pendingSave = false;
  /** The real feed as it was when a tutorial's sandbox turned on; put back when it turns off. */
  private beforeTutorial: Record<string, unknown> | null = null;
  /** The real unsaved Preferences draft held when a tutorial's sandbox turned on; handed back when it turns off. */
  private realPrefsDraft: PrefsDraft | null = null;
  private readonly onSandbox = (e: Event) => void this.sandboxChanged((e as CustomEvent<{ on: boolean }>).detail?.on === true);
  private readonly onPrefsSaved = () => void this.loadPrefs();
  /** Rank with Claude follows Settings → Connections → AI live (desktop-ai-provider D7). */
  private readonly ai = new SignalController(this, aiStatus);
  /** The assistant saved, dismissed or changed something for Jobs (tasks 6.3): the results on screen follow. */
  private readonly onAssistantChanged = (e: Event) => {
    const areas = (e as CustomEvent<{ areas?: string[] }>).detail?.areas ?? [];
    if (areas.includes('jobs') && this.searchId && this.searched && !this.searching) void this.refilter(true);
  };
  private readonly refilterDebounce = new Debouncer(REFILTER_DEBOUNCE_MS);
  private refilterCtrl: AbortController | null = null;
  /** What the last filter change was, for the announcement after the refilter answers. */
  private lastChange: FiltersChange | null = null;
  private readonly more = new BusyController(this, 'Load more results');
  /** A Load more page fetched but not shown yet (Cancel during its ranking still shows it). */
  private pendingPage: SearchMoreResult | null = null;
  private offerAnswered = false;
  /** The user chose the match-score order for this search (Show without Claude, Use match-score order). */
  private scoreOrder = false;
  /** Load more's Cancel was the user's (a new search, a filter change or the sandbox cancels silently). */
  private moreUserCancel = false;
  /** Load more answered 409: the search is no longer the latest, so no Retry. */
  @state() private moreStale = false;
  /** Bumped on every preferences load and sandbox change: an older answer never lands. */
  private prefsGen = 0;
  /** The quick filters the search on screen was asked with (a change while it ran re-filters). */
  private sentFilters = '{}';
  /** The quick filters the results on screen went through (search or refilter). */
  private appliedQuick: SearchFilters = {};

  /** The shell hides a stage it leaves (it stays mounted): a modal left open would keep the page inert. */
  private readonly hiddenWatch = new MutationObserver(() => {
    if (this.hidden) this.onLeave();
    // job-index D13: showing Jobs again is a visit (the server starts a new one after 30 minutes).
    else if (!sandbox.active.get()) void api.jobsIndex.visit().catch(() => undefined);
  });

  private offGoto: (() => void) | null = null;
  /** A listing Go to item named that the results don't hold, loaded by id (harden-assistant H5). */
  @state() private gotoListing: JobListing | null = null;

  /** Load a listing the results don't hold and show it above them; false when it is gone. */
  private async showGotoListing(id: string): Promise<boolean> {
    let l: JobListing;
    try {
      l = (await api.jobs.listing(id)).listing as unknown as JobListing;
    } catch {
      return false;
    }
    this.gotoListing = l;
    await this.updateComplete;
    const box = this.renderRoot.querySelector<HTMLElement>('[data-testid="jobs-goto-listing"]');
    box?.scrollIntoView?.({ block: 'center' });
    box?.querySelector<HTMLElement>('h3, .job-row')?.focus({ preventScroll: true });
    announce(`Showing ${l.title} at ${l.company}: it isn't in the current results.`);
    return true;
  }

  private renderGotoListing() {
    const l = this.gotoListing;
    if (!l) return nothing;
    return html`<section class="goto-listing" data-testid="jobs-goto-listing" aria-labelledby="jobs-goto-h">
      <div class="goto-head">
        <h3 id="jobs-goto-h" tabindex="-1">From the assistant: not in the current results</h3>
        <button type="button" class="btn sm ghost" data-testid="jobs-goto-close" aria-label="Close the listing from the assistant" @click=${() => {
          this.gotoListing = null;
          void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('#jobs-results')?.focus());
        }}><sl-icon name="x-lg" aria-hidden="true"></sl-icon>Close</button>
      </div>
      ${this.renderRow(l, { shortlist: true })}
    </section>`;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    void ensureAiStatus();
    this.hiddenWatch.observe(this, { attributes: true, attributeFilter: ['hidden'] });
    window.addEventListener(HUD_EVENTS.sandbox, this.onSandbox);
    window.addEventListener(HUD_EVENTS.preferencesSaved, this.onPrefsSaved);
    window.addEventListener(ASSISTANT_CHANGED, this.onAssistantChanged);
    // Go to item (lib/goto): a listing card scrolls to the listing and opens its "Why this ranks";
    // a preferences card opens the Preferences drawer.
    this.offGoto = serveGoto(this, ['job', 'preferences', 'jobs_run'], () => true, async (t) => {
      await this.updateComplete;
      // assistant-full-coverage C2: an accepted stage action runs this stage's own code.
      if (t.kind === 'jobs_run') return this.runFromAssistant(t);
      if (t.kind === 'preferences') {
        const btn = this.renderRoot.querySelector<HTMLElement>('[data-testid="jobs-prefs-open"], [data-testid="jobs-filtered-edit"]');
        await this.openPrefs(new CustomEvent('goto', { composed: true }) as unknown as Event);
        btn?.blur();
        return true;
      }
      if (!t.id) return false;
      const row = this.renderRoot.querySelector<HTMLElement>(`.job-row[data-job-id="${CSS.escape(t.id)}"]`);
      if (!row) return this.showGotoListing(t.id);
      if (!this.whyOpen.has(t.id)) this.toggleWhy(t.id);
      row.scrollIntoView?.({ block: 'center' });
      row.focus({ preventScroll: true });
      return true;
    });
    void this.loadPrefs();
    // job-index D13: opening Jobs starts a visit (the server shifts it after 30 minutes away).
    if (!sandbox.active.get()) void api.jobsIndex.visit().catch(() => undefined);
    // First shown during a tutorial (its sandbox already on): the real feed is the empty one.
    if (sandbox.active.get()) void this.sandboxChanged(true);
    this.ticker = setInterval(() => {
      if (this.searching || this.rerank.kind === 'busy' || this.prefsChange.kind === 'busy') this.now = Date.now();
    }, 500);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.hiddenWatch.disconnect();
    window.removeEventListener(HUD_EVENTS.sandbox, this.onSandbox);
    window.removeEventListener(HUD_EVENTS.preferencesSaved, this.onPrefsSaved);
    window.removeEventListener(ASSISTANT_CHANGED, this.onAssistantChanged);
    this.offGoto?.();
    this.refilterDebounce.cancel();
    this.refilterCtrl?.abort();
    if (this.ticker) clearInterval(this.ticker);
    if (this.undoTimer) clearTimeout(this.undoTimer);
    this.searchCtrl?.abort();
    this.rerankCtrl?.abort();
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has('route')) {
      // Every visit reloads Saved (it may have changed elsewhere); #/jobs/run/<id> opens a saved run.
      void this.loadShortlist();
      const [kind, id] = this.route;
      if (kind === 'run' && id && id !== this.shownRun) void this.showSavedRun(id);
      if (kind === 'save-search') {
        // After the shell's focusHeading(), which this stage takes over below.
        this.pendingSave = true;
        setTimeout(() => this.runPendingSave(), 0);
      }
    }
  }

  override focusHeading(): void {
    if (this.pendingSave) this.runPendingSave();
    else super.focusHeading();
  }

  private runPendingSave(): void {
    if (!this.pendingSave) return;
    this.pendingSave = false;
    history.replaceState(null, '', '#jobs');
    this.openSaveSearch();
  }

  // ---------------------------------------------------------------- tutorial sandbox
  private static readonly FEED_KEYS = ['q', 'location', 'remoteOnly', 'status', 'searched', 'searchError', 'sourceErrors', 'also', 'ranking', 'rs', 'filtered', 'filteredCounts', 'showHidden', 'fb', 'showDismissed', 'fbErr', 'selected', 'newIds', 'newKind', 'newOnly', 'whyOpen', 'sort', 'rerank', 'feedRequested', 'searchId', 'rerankInfo', 'lastQuery', 'shownRun', 'quick', 'active', 'refilterError', 'filterError', 'didYouMean', 'parsed', 'hasMore', 'offerShow', 'eligOpen', 'scoreOrder', 'sentFilters', 'appliedQuick'] as const;

  /**
   * A tutorial's demo sandbox turned on: keep the real feed aside. Off: drop every demo listing
   * and put the real feed back exactly as it was, then reload Saved from the server.
   */
  private async sandboxChanged(on: boolean): Promise<void> {
    const self = this as unknown as Record<string, unknown>;
    if (on) {
      if (this.beforeTutorial) return;
      this.searchCtrl?.abort();
      // A real unsaved Preferences draft is kept aside with the feed (taken first if the drawer is open).
      if (this.prefsOpen) {
        const taken = this.renderRoot.querySelector<HudJobsPrefs>('hud-jobs-prefs')?.takeDraft();
        if (taken !== undefined) this.prefsDraft = taken;
      }
      // The feed is kept as it is now, the ranking bar included (a running ranking is stopped after).
      this.beforeTutorial = Object.fromEntries(HudStageJobs.FEED_KEYS.map((k) => [k, self[k]]));
      this.stopRerank();
      this.realPrefsDraft = this.prefsDraft;
      this.dropModals();
      this.stopRefilter();
      this.cancelMore();
      this.more.clear();
      this.resetPrefs();
      void this.loadPrefs();
      return;
    }
    const saved = this.beforeTutorial;
    this.beforeTutorial = null;
    if (!saved) return;
    // Leaving the sandbox (Exit, even from inside the drawer): never keep a demo form open or a demo
    // draft, or its Save would write demo values to the real preferences (T2a review).
    this.dropModals();
    this.prefsDraft = this.realPrefsDraft;
    this.realPrefsDraft = null;
    this.searchCtrl?.abort();
    this.stopRerank();
    if (this.undo) this.closeUndo(false);
    this.stopRefilter();
    this.cancelMore();
    this.more.clear();
    for (const k of HudStageJobs.FEED_KEYS) self[k] = saved[k];
    // The bar comes back as it was; a ranking the tutorial interrupted can be asked again.
    const before = saved.rerank as RerankView;
    this.rerank =
      before.kind === 'busy' || before.kind === 'step'
        ? { kind: 'note', message: 'The ranking was stopped when the tutorial started; showing the match-score order.', retry: true, fallback: true, action: 'retry' }
        : before;
    if (before.kind === 'step') this.rs = { ...this.rs, results: [...this.rs.stage3] };
    // A filter change the tutorial interrupted is applied now.
    if (this.searchId && this.searched && JSON.stringify(this.quick) !== JSON.stringify(this.appliedQuick)) void this.refilter();
    this.resetPrefs();
    void this.loadPrefs();
    await this.loadShortlist();
  }

  /**
   * Close the Preferences drawer and the Save this search dialog without keeping what they hold:
   * across the sandbox boundary it belongs to the other side. Focus inside one goes to its opener.
   */
  private dropModals(): void {
    const active = this.shadowRoot?.activeElement ?? null;
    const drawer = this.renderRoot.querySelector('hud-drawer');
    const inDrawer = this.prefsOpen && !!active && !!drawer?.contains(active);
    const inDialog = !!this.dialog?.open && !!active && this.dialog.contains(active);
    this.prefsOpen = false;
    this.prefsDraft = null;
    this.prefsChange = { kind: 'none' };
    if (this.dialog?.open) this.dialog.close();
    this.ssQuery = null;
    this.ssError = null;
    this.ssBusy = false;
    const back = inDrawer ? (this.prefsOpener ?? '[data-testid="jobs-prefs-open"]') : inDialog ? '[data-testid="jobs-save-search"]' : null;
    if (!back) return;
    void this.updateComplete.then(() => (typeof back === 'string' ? this.renderRoot.querySelector<HTMLElement>(back) : back)?.focus());
  }

  // ---------------------------------------------------------------- helpers
  private async focusIn(id: string, testid: string): Promise<void> {
    await this.updateComplete;
    const row = this.renderRoot.querySelector(`#jobs-results .job-row[data-job-id="${CSS.escape(id)}"]`) ?? this.renderRoot.querySelector(`#jobs-dismissed .job-row[data-job-id="${CSS.escape(id)}"]`);
    row?.querySelector<HTMLElement>(`[data-testid="${testid}"]`)?.focus();
  }

  private async focusSel(sel: string): Promise<void> {
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>(sel)?.focus();
  }

  private fbOf(id: string): FeedbackIds {
    return this.fb[id] ?? {};
  }

  private setFb(id: string, next: FeedbackIds): void {
    this.fb = { ...this.fb, [id]: next };
  }

  private setErr(id: string, e: FbError | null): void {
    const m = new Map(this.fbErr);
    if (e) m.set(id, e);
    else m.delete(id);
    this.fbErr = m;
  }

  private setBusy(key: string, on: boolean): void {
    const s = new Set(this.fbBusy);
    if (on) s.add(key);
    else s.delete(key);
    this.fbBusy = s;
  }

  private async loadNames(): Promise<void> {
    if (this.names.size) return;
    try {
      const v = await api.portals.list();
      this.names = new Map(v.portals.map((p) => [p.id, p.name]));
    } catch {
      /* the raw source id is shown instead */
    }
  }

  /** An accepted assistant stage action (assistant-full-coverage C2): the same code as the buttons. */
  private async runFromAssistant(t: { op?: string; q?: string; location?: string | null; remote_only?: boolean }): Promise<boolean> {
    switch (t.op) {
      case 'search': {
        if (!t.q?.trim()) return false;
        this.q = t.q.trim();
        this.location = t.location?.trim() ?? '';
        this.remoteOnly = !!t.remote_only;
        await this.updateComplete;
        await this.search();
        return true;
      }
      case 'refilter':
        if (!this.searchId) {
          announce('Search first: there are no results to filter.');
          return true;
        }
        await this.refilter();
        return true;
      case 'more':
        if (!this.searchId || !this.hasMore) {
          announce('There are no more results to load for this search.');
          return true;
        }
        await this.loadMore();
        return true;
      case 'rerank':
        if (!this.searchId || !this.rerankInfo) {
          announce('Search first: there are no results to rank.');
          return true;
        }
        await this.runRerank();
        return true;
      default:
        return false;
    }
  }

  // ---------------------------------------------------------------- search
  /** Search; `again` repeats the query of the results on screen (after a Preferences save). Resolves true on an answer. */
  private async search(e?: Event, again?: SearchQuery): Promise<boolean> {
    e?.preventDefault();
    const q = again?.q ?? this.q.trim();
    if (!q) {
      this.status = 'Type what you are looking for first.';
      announce(this.status);
      this.queryInput.focus();
      return false;
    }
    const query: SearchQuery = again ?? { q, location: this.location.trim() || null, remote_only: this.remoteOnly };
    this.stopRerank();
    this.stopRefilter();
    this.cancelMore();
    this.more.clear();
    this.scoreOrder = false;
    this.searchCtrl?.abort();
    const ctrl = new AbortController();
    this.searchCtrl = ctrl;
    this.searching = true;
    this.searchError = null;
    this.searchStarted = Date.now();
    this.now = Date.now();
    // A search always ends (round 13 b2-3): one that has not answered in time is stopped and says so.
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, SEARCH_TIMEOUT_MS);
    try {
      const sent = { ...this.quick };
      const body: JobSearchQuery = { ...query, ...(Object.keys(sent).length ? { filters: sent } : {}) };
      const raw = await api.jobs.search(body, { signal: ctrl.signal });
      const r = raw as unknown as SearchAnswer;
      await this.loadNames();
      if (this.searchCtrl !== ctrl) return false;
      // No source answered (no network, portals down): an error with Retry, not "no listings matched".
      const outage = searchOutage(r, this.names);
      if (outage) {
        this.searchError = { message: outage, query };
        this.status = '';
        return false;
      }
      this.shownRun = null;
      this.lastQuery = query;
      this.apply(r, new Set(r.new_ids ?? []));
      this.newKind = 'visit';
      this.indexFresh = false;
      this.status = searchStatusText(r, this.names);
      this.searchId = r.search_id ?? null;
      this.rerankInfo = r.rerank ?? null;
      this.sentFilters = JSON.stringify(sent);
      this.appliedQuick = sent;
      const plan = (raw as { rank_step?: RankStep }).rank_step;
      // A filter changed while this search ran: its answer used the old filters, so re-filter now
      // (no ranking step for a list about to change: the refilter offers "Rank N more" instead).
      const stale = JSON.stringify(this.quick) !== this.sentFilters;
      if (stale) {
        this.rerank = { kind: 'hidden' };
        this.refiltering = true;
        this.refilterDebounce.schedule(() => void this.refilter());
      } else if (plan?.will_run && this.rs.stage3.length >= 2) void this.runStep(plan, this.rs.results.length);
      else if (plan) this.showPlan(plan);
      else this.maybeRerank();
      await this.updateComplete;
      tutorialSignal('jobs:results');
      return true;
    } catch (err) {
      if (this.searchCtrl !== ctrl) return false;
      if (isAbort(err) && timedOut) {
        this.searchError = {
          message: `The search took too long (over ${SEARCH_TIMEOUT_MS / 1000} s) and was stopped. The job sites may be slow or unreachable: check your connection, then retry.`,
          query,
        };
        this.status = '';
      } else if (isAbort(err)) {
        this.status = 'Search cancelled.';
        announce(this.status);
      } else if (err instanceof ApiError && err.status === 400 && filterField(err.field)) {
        // A quick filter the server refused: shown at that filter, not as a failed search.
        this.filterError = { field: err.field ?? '', message: err.message };
        this.status = '';
      } else {
        // The alert (role=alert) says it, once: the status line is cleared (audit round 5, T4).
        this.searchError = { message: err instanceof Error ? err.message : String(err), query };
        this.status = '';
      }
      return false;
    } finally {
      clearTimeout(timer);
      if (this.searchCtrl === ctrl) {
        this.searchCtrl = null;
        this.searching = false;
      }
    }
  }

  private cancelSearch(): void {
    this.searchCtrl?.abort();
  }

  private apply(r: SearchAnswer | SavedRunAnswer, newIds: Set<string>): void {
    const results = r.results ?? [];
    const x = r as SearchAnswer & { active_filters?: ActiveFilter[]; did_you_mean?: DidYouMean[]; query?: ParsedQuery; has_more?: boolean; rerank_offer?: { show: boolean }; regions_in_use?: RegionsInUse };
    this.searched = true;
    this.searchError = null;
    this.sourceErrors = r.errors ?? [];
    this.also = r.also ?? [];
    this.ranking = r.ranking ?? 'hand';
    // Results in Claude's order (saved judgments applied by the server) keep the match-score order behind them.
    this.rs = { results, stage3: matchScoreOrder(results), dismissed: r.dismissed ?? [], places: new Map() };
    this.active = x.active_filters ?? [];
    if (x.regions_in_use) this.regionsInUse = x.regions_in_use;
    this.didYouMean = x.did_you_mean ?? [];
    this.parsed = x.query ?? null;
    this.hasMore = !!x.has_more;
    this.offerShow = !!x.rerank_offer?.show && !this.offerAnswered;
    this.refilterError = null;
    this.filterError = null;
    this.eligOpen = new Set();
    this.filtered = r.filtered ?? [];
    this.filteredCounts = r.filtered_counts ?? {};
    this.showHidden = false;
    this.fb = r.feedback ?? {};
    this.showDismissed = false;
    this.fbErr = new Map();
    this.selected = new Set();
    this.newIds = newIds;
    this.newOnly = false;
    this.whyOpen = new Set();
    this.feedRequested = 0;
  }

  /** A saved search's run (from a notification): its ranked listings, the new ones marked. */
  private async showSavedRun(runId: string): Promise<void> {
    this.shownRun = runId;
    this.stopRerank();
    // A refilter or Load more of the search on screen must not land over the run's listings.
    this.stopRefilter();
    this.cancelMore();
    this.more.clear();
    this.scoreOrder = false;
    this.status = 'Loading the results of that run…';
    try {
      const r = (await api.savedSearches.runResults(runId)) as unknown as SavedRunAnswer;
      await this.loadNames();
      const q = r.run?.query ?? {};
      this.apply(r, new Set(r.new ?? []));
      this.newKind = 'run';
      this.searchId = null;
      this.rerankInfo = null;
      this.q = q.q ?? '';
      this.location = q.location ?? '';
      this.remoteOnly = !!q.remote_only;
      this.lastQuery = q.q ? { q: q.q, location: q.location ?? null, remote_only: !!q.remote_only } : null;
      const nNew = this.newIds.size;
      const n = this.rs.results.length;
      this.status = `Saved search “${q.q ?? ''}”, run ${ago(r.run?.started_ms)}: ${nNew} new match${nNew === 1 ? '' : 'es'} of ${n} listing${n === 1 ? '' : 's'}. Search again for the latest.`;
      await this.focusSel('#jobs-results');
      tutorialSignal('jobs:run-shown');
    } catch (e) {
      // Cancelled (the tutorial ended under a demo answer): nothing failed, so no error toast.
      if (isAbort(e)) {
        this.status = '';
        return;
      }
      this.status = `Couldn't load that run: ${e instanceof Error ? e.message : String(e)}`;
      toasts.show({ message: this.status, variant: 'error', key: 'jobs-run', action: { label: 'Retry', run: () => void this.showSavedRun(runId) } });
    }
  }

  // ---------------------------------------------------------------- rerank (stage 4)
  private stopRerank(): void {
    const c = this.rerankCtrl;
    this.rerankCtrl = null;
    c?.abort();
    this.rerank = { kind: 'hidden' };
  }

  /** Legacy plan (a saved run, an older answer without `rank_step`): rerank after the rows show. */
  private maybeRerank(): void {
    const info = this.rerankInfo;
    if (!info || !info.enabled || this.rs.stage3.length < 2) {
      this.rerank = { kind: 'hidden' };
      return;
    }
    if (!info.connected) {
      this.rerank = { kind: 'offline' };
      return;
    }
    void this.runRerank();
  }

  /** A plan with no call to make (D16): saved judgments already applied, the cap, or nothing. */
  private showPlan(plan: RankStep): void {
    if (plan.applied === 'cached' && this.rs.results.some((l) => l.rerank)) {
      const message = `Reranked by Claude from saved rankings (no new request). Reasons are in “Why this ranks”.`;
      this.rerank = { kind: 'done', message, usage: `${plan.usage.used} of ${plan.usage.cap} today` };
      return;
    }
    const cap = skippedOutcome(plan);
    if (cap && cap.kind === 'fallback') {
      void this.fallback(cap);
      return;
    }
    this.rerank = plan.skipped === 'not_connected' && this.rerankInfo?.enabled ? { kind: 'offline' } : { kind: 'hidden' };
  }

  /**
   * Claude ranking before results (D16-D19): the step shows instead of rows, then Claude's order,
   * or the match-score order at once with the notice that says why. A client guard gives up a
   * little after the server's own limit, in case the server never answers.
   */
  private async runStep(plan: RankStep, found: number): Promise<void> {
    const id = this.searchId;
    if (!id) return;
    this.rerankCtrl?.abort();
    const ctrl = new AbortController();
    this.rerankCtrl = ctrl;
    this.dropPrefsLead();
    this.rerank = { kind: 'step', plan, started: Date.now(), found };
    let guardHit = false;
    const guard = setTimeout(() => {
      guardHit = true;
      ctrl.abort();
    }, clientGuardMs(plan));
    // Announced once (the step's own text does not change while it runs; its seconds are not read out).
    announce(`Ranking with Claude… ${stepHeadline(plan, found)}`);
    await this.updateComplete;
    tutorialSignal('jobs:rank-step-started');
    try {
      const r = (await api.jobs.rerank({ search_id: id, mode: 'before_show' }, { signal: ctrl.signal })) as unknown as RerankResult;
      if (ctrl !== this.rerankCtrl) return;
      const out = outcomeOf(r);
      const hadFocus = this.stepHasFocus();
      if (out.kind === 'applied' && this.useRerank(r as unknown as RerankAnswer)) {
        await this.updateComplete;
        // Focus was in the step, which is gone now: it goes to the first result (not <body>).
        if (hadFocus) this.feedRows()[0]?.focus();
        tutorialSignal('jobs:rank-step-done');
        return;
      }
      await this.fallback(out.kind === 'fallback' ? out : { kind: 'fallback', notice: 'Claude’s ranking couldn’t be used; showing the match-score order.', action: 'retry', status: 'invalid' });
    } catch (e) {
      if (guardHit && ctrl === this.rerankCtrl) {
        await this.fallback({ kind: 'fallback', notice: timeoutNotice(plan.timeout_ms), action: 'retry', status: 'timed_out' });
        return;
      }
      // Show without Claude (handled there) or a new search (silent).
      if (ctrl.signal.aborted || isAbort(e) || ctrl !== this.rerankCtrl) return;
      const msg = e instanceof Error ? e.message : String(e);
      const stale = e instanceof ApiError && e.status === 409;
      await this.fallback({ kind: 'fallback', notice: `Claude’s ranking couldn’t be used (${msg}); showing the match-score order.`, action: stale ? null : 'retry', status: 'failed' });
    } finally {
      clearTimeout(guard);
      if (this.rerankCtrl === ctrl) this.rerankCtrl = null;
    }
  }

  /** The match-score order at once, with the D19 notice and its one action. */
  private async fallback(out: Extract<RankOutcome, { kind: 'fallback' }>): Promise<void> {
    const hadFocus = this.stepHasFocus();
    this.rs = { ...this.rs, results: [...this.rs.stage3] };
    this.rerank = { kind: 'note', message: out.notice, retry: out.action === 'retry', status: out.status, fallback: true, action: out.action };
    announce(out.notice);
    await this.updateComplete;
    // Focus was in the step: it goes to the notice's action (Retry, Raise the limit, Connect).
    if (hadFocus) (this.renderRoot.querySelector<HTMLElement>('#jobs-rerank button, #jobs-rerank a') ?? this.feedRows()[0])?.focus();
    tutorialSignal('jobs:rank-step-fallback');
  }

  private stepHasFocus(): boolean {
    const step = this.renderRoot.querySelector('hud-rank-step');
    return !!step && (step === this.shadowRoot?.activeElement || !!step.shadowRoot?.activeElement);
  }

  /** "Show without Claude" (D18): abort, the match-score order now, focus on the first result. */
  private async skipStep(): Promise<void> {
    const c = this.rerankCtrl;
    this.rerankCtrl = null;
    this.rerankCancelled = c;
    c?.abort();
    this.scoreOrder = true;
    this.rs = { ...this.rs, results: [...this.rs.stage3] };
    this.rerank = { kind: 'skipped' };
    announce(afterSkip().note);
    await this.updateComplete;
    this.feedRows()[0]?.focus();
    tutorialSignal('jobs:rank-step-cancelled');
  }

  /** Keep keyboard focus in the bar when its button is replaced (Cancel -> Retry, undo -> redo). */
  private async setRerank(v: RerankView): Promise<void> {
    const box = this.renderRoot.querySelector('#jobs-rerank');
    const had = !!box && box.contains(this.shadowRoot?.activeElement ?? null);
    this.rerank = v;
    if (!had) return;
    await this.updateComplete;
    const bar = this.renderRoot.querySelector<HTMLElement>('#jobs-rerank');
    (bar?.querySelector<HTMLElement>('button, a') ?? bar)?.focus();
  }

  /** On demand (Rank with Claude, Retry, Rank N more): the rows stay while Claude ranks. */
  private async runRerank(): Promise<void> {
    if (!this.searchId || !this.rerankInfo) return;
    this.scoreOrder = false;
    this.rerankCtrl?.abort();
    const ctrl = new AbortController();
    this.rerankCtrl = ctrl;
    const n = Math.min(this.rerankInfo.top_n ?? 20, this.rs.stage3.length);
    this.dropPrefsLead();
    this.now = Date.now();
    await this.setRerank({ kind: 'busy', n, started: Date.now() });
    await this.updateComplete;
    tutorialSignal('jobs:rerank-started');
    try {
      const r = (await api.jobs.rerank({ search_id: this.searchId, mode: 'on_demand' }, { signal: ctrl.signal })) as RerankAnswer;
      if (ctrl !== this.rerankCtrl) return;
      if (r.status === 'applied' || r.status === 'cached') {
        if (!this.useRerank(r)) await this.note('Rerank not applied; showing the match-score order.', false);
      } else if (r.status === 'off' || r.status === 'too_few') this.rerank = { kind: 'hidden' };
      else {
        const out = outcomeOf(r as unknown as RerankResult);
        if (out.kind === 'fallback') await this.setRerank({ kind: 'note', message: out.notice, retry: out.action === 'retry', status: out.status, fallback: true, action: out.action }).then(() => announce(out.notice));
      }
    } catch (e) {
      if (ctrl.signal.aborted || isAbort(e)) {
        if (this.rerankCancelled === ctrl) {
          await this.note('Rerank cancelled; showing the match-score order.', true);
          await this.updateComplete;
          tutorialSignal('jobs:rerank-cancelled');
        }
        return;
      }
      if (ctrl !== this.rerankCtrl) return;
      const msg = e instanceof Error ? e.message : String(e);
      await this.note(`Rerank failed: ${msg}. Showing the match-score order.`, !(e instanceof ApiError && e.status === 409));
    } finally {
      if (this.rerankCtrl === ctrl) this.rerankCtrl = null;
    }
  }

  private cancelRerank(): void {
    const c = this.rerankCtrl;
    this.rerankCtrl = null;
    this.rerankCancelled = c;
    c?.abort();
  }

  private async note(message: string, retry: boolean, status?: string): Promise<void> {
    await this.setRerank({ kind: 'note', message, retry, status });
    announce(message);
  }

  private useRerank(r: RerankAnswer): boolean {
    const order = applyRerank(this.rs.stage3, this.rs.dismissed, r);
    if (!order) return false;
    this.rs = { ...this.rs, results: order };
    const usage = r.usage ? `${r.usage.used} of ${r.usage.cap} today` : '';
    const message = `Reranked by Claude: top ${(r.order ?? []).length} ranked${r.status === 'cached' ? ' (saved answer, no new request)' : ''}. Reasons are in “Why this ranks”.`;
    void this.setRerank({ kind: 'done', message, usage }).then(() => this.updateComplete).then(() => tutorialSignal('jobs:reranked'));
    announce(message);
    return true;
  }

  private undoRerank(v: Extract<RerankView, { kind: 'done' }>): void {
    this.scoreOrder = true;
    const claude = this.rs.results;
    this.rs = { ...this.rs, results: [...this.rs.stage3] };
    void this.setRerank({ kind: 'stage3', claude, message: v.message, usage: v.usage }).then(() => this.updateComplete).then(() => tutorialSignal('jobs:rerank-undone'));
    announce('Showing the match-score order');
  }

  /** Back to Claude's order without a new request (a listing dismissed since stays out). */
  private redoRerank(v: Extract<RerankView, { kind: 'stage3' }>): void {
    this.scoreOrder = false;
    const shown = new Set(this.rs.stage3.map((l) => l.id));
    const claude = v.claude.filter((l) => shown.has(l.id));
    const missing = this.rs.stage3.filter((l) => !claude.some((c) => c.id === l.id));
    this.rs = { ...this.rs, results: [...claude, ...missing] };
    void this.setRerank({ kind: 'done', message: v.message, usage: v.usage });
    announce('Showing Claude’s order');
  }

  // ---------------------------------------------------------------- filters and re-filtering (D8)
  /** The saved preferences, the regions inferred from them, and the filter options (once). */
  /** Forget the saved preferences (across the sandbox boundary they belong to the other side). */
  private resetPrefs(): void {
    this.prefsGen++;
    this.savedPrefs = null;
    this.inferred = [];
    this.regionsInUse = null;
  }

  private async loadPrefs(): Promise<void> {
    const gen = ++this.prefsGen;
    try {
      const r = (await api.preferences.get()) as unknown as { preferences: JobPreferences; work_regions_inferred?: string[]; regions_in_use?: RegionsInUse };
      if (gen !== this.prefsGen) return;
      this.savedPrefs = r.preferences;
      this.inferred = r.work_regions_inferred ?? [];
      this.regionsInUse = r.regions_in_use ?? null;
    } catch {
      /* the bar shows the quick filters only; a search still works */
    }
    if (this.filterOptions) return;
    try {
      this.filterOptions = await api.jobs.filterOptions();
    } catch {
      /* the bar falls back to its built-in option lists */
    }
  }

  private regionLabel = (code: string): string => this.filterOptions?.regions.find((r) => r.code === code)?.label ?? code;

  private stopRefilter(): void {
    this.refilterDebounce.cancel();
    this.refilterCtrl?.abort();
    this.refilterCtrl = null;
    this.refiltering = false;
  }

  /** A filter changed: busy at once, then one refilter after the debounce (no portal is asked). */
  private onFilters(d: FiltersChange): void {
    this.quick = d.filters;
    this.lastChange = d;
    this.filterError = null;
    this.refilterError = null;
    // A page on its way was fetched with the old filters: the refilter covers every page anyway.
    this.cancelMore();
    if (!this.searchId || !this.searched || this.searching) {
      if (!this.searching) announce('The filters apply to your next search');
      void this.updateComplete.then(() => this.filtersSignal(d));
      return;
    }
    this.refiltering = true;
    this.refilterDebounce.schedule(() => void this.refilter());
  }

  private filtersSignal(d: FiltersChange): void {
    if (d.cause === 'remove') tutorialSignal('jobs:filter-chip-removed');
    else if (d.cause === 'clear') tutorialSignal('jobs:filters-cleared');
    else tutorialSignal('jobs:filters-changed');
  }

  /** Re-filter the search on screen; resolves true when its answer was applied. `quiet`: no announcement. */
  private async refilter(quiet = false): Promise<boolean> {
    const id = this.searchId;
    if (!id) return false;
    this.refilterCtrl?.abort();
    const ctrl = new AbortController();
    this.refilterCtrl = ctrl;
    this.refiltering = true;
    this.refilterError = null;
    const asked = { ...this.quick };
    try {
      const r = await api.jobs.refilter({ search_id: id, filters: asked }, { signal: ctrl.signal });
      if (ctrl !== this.refilterCtrl || this.searchId !== id) return false;
      this.appliedQuick = asked;
      this.applyRefilter(r);
      const d = this.lastChange;
      const hit = d?.kind ? r.active_filters.find((a) => a.kind === d.kind) : undefined;
      const shown = `${this.rs.results.length} shown`;
      if (!quiet) announce(hit && d?.cause === 'set' ? `${hiddenText(hit.kind, hit.hidden)} · ${shown}` : `${shown} · ${this.filtered.length} hidden by your filters`);
      await this.updateComplete;
      if (d) this.filtersSignal(d);
      return true;
    } catch (e) {
      if (ctrl !== this.refilterCtrl || isAbort(e)) return false;
      if (e instanceof ApiError && e.status === 409) {
        this.refilterError = { message: 'These results are no longer the latest search: search again to filter them.', stale: true };
        await this.focusSel('[data-testid="jobs-search"]');
      } else if (e instanceof ApiError && e.status === 400 && e.field) {
        this.filterError = { field: e.field, message: e.message };
      } else {
        this.refilterError = { message: `Couldn't apply the filters: ${e instanceof Error ? e.message : String(e)}. The results below are from before the change.`, stale: false };
      }
      return false;
    } finally {
      if (ctrl === this.refilterCtrl) {
        this.refilterCtrl = null;
        this.refiltering = false;
      }
    }
  }

  /** A refilter's answer: every page's listings again, through the new filters (D8). */
  private applyRefilter(r: RefilterResult): void {
    const answered = r.results as unknown as JobListing[];
    const stage3 = matchScoreOrder(answered);
    // The user chose the match-score order for this search: saved judgments do not override it.
    const results = this.scoreOrder ? stage3 : answered;
    this.rs = { results, stage3, dismissed: (r.dismissed ?? []) as unknown as JobListing[], places: new Map() };
    this.filtered = r.filtered as unknown as FilteredListing[];
    this.filteredCounts = r.filtered_counts ?? {};
    this.active = r.active_filters ?? [];
    if (r.regions_in_use) this.regionsInUse = r.regions_in_use;
    this.didYouMean = r.did_you_mean ?? [];
    this.fb = { ...this.fb, ...((r.feedback ?? {}) as Record<string, FeedbackIds>) };
    this.selected = new Set([...this.selected].filter((id) => results.some((l) => l.id === id)));
    this.feedRequested = 0;
    if (this.rerank.kind === 'busy' || this.rerank.kind === 'step') this.stopRerank();
    if (this.scoreOrder) {
      if (this.rerank.kind !== 'skipped' && this.rerank.kind !== 'stage3') this.rerank = { kind: 'skipped' };
      return;
    }
    // D20: saved judgments came back with the listings; the ones without do not trigger a call.
    if (this.rerankInfo?.enabled && r.unjudged_top > 0 && this.rs.results.length >= 2) this.rerank = { kind: 'unranked', n: r.unjudged_top };
    else if (results.some((l) => l.rerank)) this.rerank = { kind: 'done', message: 'Reranked by Claude from saved rankings (no new request). Reasons are in “Why this ranks”.', usage: '' };
    else if (this.rerank.kind === 'done' || this.rerank.kind === 'stage3' || this.rerank.kind === 'unranked') this.rerank = { kind: 'hidden' };
  }

  /** "Save as my preferences" in the bar: the quick filters are the saved ones now. */
  private onFiltersSaved(_p: JobPreferences): void {
    // The saved preferences come from a fresh load (its generation guard covers the sandbox).
    this.quick = {};
    void this.loadPrefs();
    // Same filters, now saved: the chips say "your preferences" after a refilter.
    if (this.searchId && this.searched && !this.searching) void this.refilter(true);
  }

  /** A "Did you mean" suggestion: a new search, or a filter cleared for this search. */
  private async useSuggestion(d: DidYouMean): Promise<void> {
    this.dymPressed = d;
    let ok = false;
    if (d.filters_patch) {
      this.onFilters({ filters: { ...this.quick, ...d.filters_patch }, cause: 'set' });
      this.refilterDebounce.cancel();
      ok = await this.refilter();
    } else if (d.q) {
      this.q = d.q;
      ok = await this.search();
    }
    this.dymPressed = null;
    // The suggestions are gone with the new results: focus goes to the results heading. On a
    // failure focus stays where the error put it (Search for a stale search, the filter for a 400).
    if (ok) await this.focusSel('#h-results');
  }

  // ---------------------------------------------------------------- Load more (D25)
  /**
   * The next page of every source that is not exhausted: the busy-button standard (progress,
   * Cancel, an error with Retry). With Claude ranking on, the new page is ranked before it is
   * appended (only the new listings are sent). Focus moves to the first new row.
   */
  /** Cancel a Load more without showing its page (a new search, a filter change, the sandbox). */
  private cancelMore(): void {
    this.moreUserCancel = false;
    this.pendingPage = null;
    this.more.cancel(true);
  }

  /** Load more's own Cancel: a page already fetched is still shown, in match-score order. */
  private userCancelMore(): void {
    this.moreUserCancel = true;
    this.more.cancel();
    void this.focusLoadMore();
  }

  /** Load more's Cancel or Retry was pressed and is gone: focus the Load more button (else the counts). */
  private async focusLoadMore(): Promise<void> {
    await this.updateComplete;
    (this.renderRoot.querySelector<HTMLElement>('[data-testid="jobs-load-more"]:not([disabled])') ?? this.renderRoot.querySelector<HTMLElement>('[data-testid="jobs-totals"]'))?.focus();
  }

  private async loadMore(): Promise<void> {
    const id = this.searchId;
    if (!id || this.more.busy || this.refiltering) return;
    this.filterError = null;
    this.pendingPage = null;
    this.moreUserCancel = false;
    this.moreStale = false;
    this.moreLead = '';
    let notice = '';
    const sandboxed = !!this.beforeTutorial;
    const out = await this.more.attempt(async (signal) => {
      const page = await api.jobs.searchMore({ search_id: id }, { signal });
      this.pendingPage = page;
      let results = page.results as unknown as JobListing[];
      const plan = page.rank_step;
      if (plan?.will_run && results.length >= 2 && !this.scoreOrder) {
        this.moreLead = `Ranking ${results.length} new listing${results.length === 1 ? '' : 's'} with Claude…`;
        const guard = new AbortController();
        const timer = setTimeout(() => guard.abort(), clientGuardMs(plan));
        const both = AbortSignal.any ? AbortSignal.any([signal, guard.signal]) : signal;
        try {
          const r = (await api.jobs.rerank({ search_id: id, mode: 'before_show' }, { signal: both })) as unknown as RerankResult;
          const o = outcomeOf(r);
          if (o.kind === 'applied') results = applyRerank(results, [], r as unknown as RerankAnswer) ?? results;
          else notice = o.notice;
        } catch (e) {
          if (signal.aborted) throw e;
          notice = guard.signal.aborted ? timeoutNotice(plan.timeout_ms) : `Claude’s ranking couldn’t be used (${e instanceof Error ? e.message : String(e)}); showing the match-score order.`;
        } finally {
          clearTimeout(timer);
        }
      }
      return { page, results };
    });
    this.moreLead = '';
    if (!out) return;
    // Another search, or the other side of the tutorial sandbox, by now: the page is not this feed's.
    if (this.searchId !== id || !!this.beforeTutorial !== sandboxed) return;
    if (!out.ok) {
      // The user's Cancel while the new page was being ranked: it was fetched, so it is shown unranked.
      if (out.aborted) {
        // (Set inside the action, which TypeScript's narrowing above does not see.)
        const pending = this.pendingPage as SearchMoreResult | null;
        if (pending && this.moreUserCancel) await this.appendMore(pending, pending.results as unknown as JobListing[], '');
        this.pendingPage = null;
        return;
      }
      const e = out.error;
      if (e instanceof ApiError && e.status === 400 && filterField(e.field)) {
        this.filterError = { field: e.field ?? '', message: e.message };
        return;
      }
      this.moreStale = e instanceof ApiError && e.status === 409;
      this.more.error = this.moreStale ? 'These results are no longer the latest search: search again to load more.' : `Couldn't load more results: ${e.message}`;
      this.requestUpdate();
      return;
    }
    this.pendingPage = null;
    await this.appendMore(out.value.page, out.value.results, notice);
  }

  private async appendMore(page: SearchMoreResult, results: JobListing[], notice: string): Promise<void> {
    const before = new Set(this.rs.results.map((l) => l.id));
    const next = appendPage(this.rs, this.filtered, { results, filtered: page.filtered as unknown as FilteredListing[] });
    this.rs = { ...next.rs, dismissed: [...next.rs.dismissed, ...((page.dismissed ?? []) as unknown as JobListing[]).filter((l) => !next.rs.dismissed.some((d) => d.id === l.id))] };
    this.filtered = next.filtered;
    this.filteredCounts = page.filtered_counts ?? this.filteredCounts;
    this.active = page.active_filters ?? this.active;
    this.hasMore = !!page.has_more;
    this.fb = { ...this.fb, ...((page.feedback ?? {}) as Record<string, FeedbackIds>) };
    const moreNew = (page as { new_ids?: string[] }).new_ids ?? [];
    if (moreNew.length && this.newKind === 'visit') this.newIds = new Set([...this.newIds, ...moreNew]);
    const added = next.added.length;
    const msg = added ? `Loaded ${added} more listing${added === 1 ? '' : 's'}. ${countsLine({ shown: this.rs.results.length, hidden: this.filtered.length })}.` : 'No new listings on the next page.';
    announce(notice ? `${msg} ${notice}` : msg);
    // The notice replaces only a settled bar (never a running ranking or the order toggle).
    if (notice && (this.rerank.kind === 'hidden' || this.rerank.kind === 'done' || this.rerank.kind === 'skipped' || this.rerank.kind === 'note')) this.rerank = { kind: 'note', message: notice, retry: false, fallback: true, action: null };
    const first = next.added[0];
    if (!first) {
      // Nothing new: the button may be gone (no more pages), so focus does not drop to the page.
      await this.focusLoadMore();
      return;
    }
    const i = this.visible().findIndex((l) => l.id === first.id && !before.has(l.id));
    if (i >= 0) this.feedRequested = Math.max(this.feedRequested, i + FEED_PAGE);
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>(`#jobs-results .job-row[data-job-id="${CSS.escape(first.id)}"]`)?.focus();
  }

  // ---------------------------------------------------------------- feedback: Save and Dismiss
  /**
   * Record (on) or undo (off) a Save or Dismiss. Resolves to the kinds the server replaced: Save
   * and Dismiss exclude each other on one job. A Dismiss that took the listing off Saved counts as
   * replacing a Save, even one saved before Save events existed (`unsaved`).
   */
  private async sendFeedback(l: JobListing, kind: 'save' | 'dismiss', on: boolean): Promise<string[]> {
    if (on) {
      const r = await api.feedback.record({ job_id: l.id, kind });
      const removed = (r.removed ?? []).map((x) => String(x.kind));
      if (r.unsaved && !removed.includes('save')) removed.push('save');
      const next: FeedbackIds = { ...this.fbOf(l.id), [kind]: r.id };
      for (const k of removed) delete next[k as keyof FeedbackIds];
      this.setFb(l.id, next);
      return removed;
    }
    const id = this.fbOf(l.id)[kind];
    if (id) {
      try {
        await api.feedback.undo(id);
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 404)) throw e; // already undone: the state we wanted
      }
      const next = { ...this.fbOf(l.id) };
      delete next[kind];
      this.setFb(l.id, next);
    }
    return [];
  }

  private async failed(l: JobListing, kind: 'save' | 'dismiss', on: boolean, e: unknown, focusTestid: string, retry?: () => void): Promise<void> {
    const what = kind === 'save' ? (on ? 'Save' : 'Unsave') : on ? 'Dismiss' : 'Restore';
    const message = `${what} failed: ${e instanceof Error ? e.message : String(e)}`;
    this.setErr(l.id, { message, retry: retry ?? (() => void (kind === 'save' ? this.toggleSave(l) : on ? this.dismiss(l) : this.restore(l))) });
    if (this.rs.dismissed.some((x) => x.id === l.id)) this.showDismissed = true;
    await this.focusIn(l.id, focusTestid);
    announce(message);
  }

  private async toggleSave(l: JobListing, focusTestid = 'job-shortlist'): Promise<void> {
    const key = `${l.id}:save`;
    if (this.fbBusy.has(key)) return;
    const on = !this.fbOf(l.id).save;
    this.setBusy(key, true);
    this.setErr(l.id, null);
    try {
      const removed = await this.sendFeedback(l, 'save', on);
      if (removed.includes('dismiss')) {
        // Saving a dismissed listing brings it back to the results.
        this.rs = putBack(this.rs, l);
        if (!this.rs.dismissed.length) this.showDismissed = false;
      }
      this.setBusy(key, false);
      await this.focusIn(l.id, focusTestid);
      announce(on ? `Saved ${l.title}` : `Removed ${l.title} from Saved`);
      if (on) tutorialSignal('jobs:saved');
      void this.loadShortlist();
    } catch (e) {
      this.setBusy(key, false);
      await this.failed(l, 'save', on, e, focusTestid);
    }
  }

  /** Dismiss ("less like this": the ranking learns from it); focus comes back to Dismiss. */
  private async dismiss(l: JobListing, via = 'job-dismiss'): Promise<void> {
    const key = `${l.id}:dismiss`;
    if (this.fbBusy.has(key)) return;
    this.setBusy(key, true);
    this.setErr(l.id, null);
    // Where focus goes if the toast closes: the next result's Dismiss, else the list.
    const shown = this.visible();
    const i = shown.findIndex((x) => x.id === l.id);
    const nextId = (shown[i + 1] ?? shown[i - 1])?.id ?? null;
    const pending = this.sendFeedback(l, 'dismiss', true);
    this.rs = takeOut(this.rs, l);
    this.selected = new Set([...this.selected].filter((x) => x !== l.id));
    this.openUndo({
      message: `Dismissed: ${l.title}`,
      id: l.id,
      undo: async () => {
        // Undo waits for the dismiss to land, then takes it back (and the Save it replaced).
        let removed: string[];
        try {
          removed = await pending;
        } catch {
          return;
        }
        await this.restore(l, via, { resave: removed.includes('save'), failFocus: 'job-feedback-retry' });
      },
      away: () => (nextId ? void this.focusIn(nextId, via) : void this.focusSel('#jobs-results')),
    });
    try {
      const removed = await pending;
      if (removed.includes('save')) void this.loadShortlist();
      tutorialSignal('jobs:dismissed');
    } catch (e) {
      this.closeUndo(false);
      this.rs = putBack(this.rs, l);
      await this.failed(l, 'dismiss', true, e, via);
    } finally {
      this.setBusy(key, false);
    }
  }

  /** Bring a dismissed listing back; `resave` saves it again (Undo of a Dismiss that replaced a Save). */
  private async restore(l: JobListing, focusTestid = 'job-dismiss', opts: { resave?: boolean; failFocus?: string } = {}): Promise<void> {
    const { resave = false, failFocus = focusTestid } = opts;
    const key = `${l.id}:dismiss`;
    if (this.fbBusy.has(key)) return;
    this.setBusy(key, true);
    this.setErr(l.id, null);
    let step: 'dismiss' | 'save' = 'dismiss';
    try {
      await this.sendFeedback(l, 'dismiss', false);
      this.rs = putBack(this.rs, l);
      if (!this.rs.dismissed.length) this.showDismissed = false;
      // The "Dismissed: …" toast no longer describes anything (restored through Show dismissed).
      if (this.undo?.id === l.id) this.closeUndo(false);
      if (resave) {
        step = 'save';
        await this.sendFeedback(l, 'save', true);
        void this.loadShortlist();
      }
      this.setBusy(key, false);
      await this.focusIn(l.id, focusTestid);
      announce(`${l.title} is back in the results${resave ? ' and in Saved' : ''}`);
      tutorialSignal('jobs:undone');
    } catch (e) {
      this.setBusy(key, false);
      if (step === 'save') await this.failed(l, 'save', true, e, 'job-feedback-retry');
      else await this.failed(l, 'dismiss', false, e, failFocus, resave ? () => void this.restore(l, 'job-dismiss', { resave }) : undefined);
    }
  }

  // ---------------------------------------------------------------- the Undo toast
  private openUndo(t: UndoToast): void {
    this.undo = t;
    this.armUndo();
    void this.focusSel('[data-testid="feedback-undo"]');
    announce(`${t.message}. Undo is focused.`);
  }

  private armUndo(): void {
    if (this.undoTimer) clearTimeout(this.undoTimer);
    this.undoTimer = setTimeout(() => {
      const box = this.renderRoot.querySelector('.undo-toast');
      if (this.undoHover || (box && box.contains(this.shadowRoot?.activeElement ?? null))) this.armUndo();
      else this.closeUndo(true);
    }, UNDO_MS);
  }

  private closeUndo(moveFocus: boolean): void {
    if (this.undoTimer) clearTimeout(this.undoTimer);
    this.undoTimer = null;
    const t = this.undo;
    if (!t) return;
    const box = this.renderRoot.querySelector('.undo-toast');
    const had = !!box && box.contains(this.shadowRoot?.activeElement ?? null);
    this.undo = null;
    this.undoHover = false;
    if (had && moveFocus) t.away();
  }

  // ---------------------------------------------------------------- build
  private async build(l: JobListing, quiet = false): Promise<boolean> {
    try {
      await runStore.enqueue(buildBody(l), { quiet });
      this.built = new Set(this.built).add(l.id);
      this.queued = new Set(this.queued).add(l.id);
      if (!quiet) {
        toasts.show({ message: `Building ${jobName(l)}`, variant: 'info', key: `build-${l.id}`, action: { label: 'Open Resumes', run: () => (location.hash = '#resumes') } });
        void this.updateComplete.then(() => tutorialSignal('jobs:build-queued'));
      }
      return true;
    } catch (e) {
      toasts.show({ message: `${jobName(l)}: ${e instanceof Error ? e.message : String(e)}`, variant: 'error', key: `build-${l.id}` });
      return false;
    }
  }

  private async buildSelected(): Promise<void> {
    const ids = [...this.selected];
    const list = this.rs.results.filter((l) => ids.includes(l.id));
    let ok = 0;
    for (const l of list) if (await this.build(l, true)) ok += 1;
    this.selected = new Set();
    if (ok) {
      const msg = `Queued ${ok} build${ok === 1 ? '' : 's'} (2 run in parallel)`;
      toasts.show({ message: msg, variant: 'ok', key: 'build-selected', action: { label: 'Open Resumes', run: () => (location.hash = '#resumes') } });
      announce(msg);
      void this.updateComplete.then(() => tutorialSignal('jobs:built-selected'));
    }
  }

  // ---------------------------------------------------------------- Saved (shortlist)
  private async loadShortlist(): Promise<void> {
    try {
      const r = await api.jobs.shortlist();
      this.shortlist = (r.items ?? []) as unknown as JobListing[];
      this.shortlistError = '';
    } catch (e) {
      if (isAbort(e)) return;
      if (this.shortlist === null) this.shortlistError = e instanceof Error ? e.message : String(e);
    }
  }

  private async unshortlist(l: JobListing, btn: HTMLButtonElement): Promise<void> {
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    try {
      await api.jobs.shortlistRemove(l.id);
      // Removing it from Saved takes back its Save.
      const f = { ...this.fbOf(l.id) };
      delete f.save;
      this.setFb(l.id, f);
      await this.loadShortlist();
      announce(`Removed ${l.title} from Saved`);
    } catch (e) {
      toasts.show({ message: `Not removed: ${e instanceof Error ? e.message : String(e)}`, variant: 'error', key: `unsave-${l.id}`, action: { label: 'Retry', run: () => void this.unshortlist(l, btn) } });
    } finally {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
    }
  }

  // ---------------------------------------------------------------- Save this search
  private openSaveSearch(): void {
    const q = this.q.trim();
    if (!q) {
      this.status = 'Type what you are looking for first, then save the search.';
      announce(this.status);
      this.queryInput.focus();
      return;
    }
    const loc = this.location.trim();
    this.ssQuery = { q, location: loc || null, remote_only: this.remoteOnly };
    this.ssError = null;
    if (!this.dialog.open) this.dialog.showModal();
    void this.focusSel('[data-testid="ss-interval"]');
  }

  private closeSaveSearch(): void {
    if (this.ssBusy) return;
    if (this.dialog.open) this.dialog.close();
    void this.focusSel('[data-testid="jobs-save-search"]');
  }

  private onDialogKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      // Esc on the open interval list closes the list only (the select handles it).
      if (this.dialog.querySelector<HTMLElement & { open?: boolean }>('sl-select')?.open) return;
      e.preventDefault();
      e.stopPropagation();
      this.closeSaveSearch();
      return;
    }
    if (e.key !== 'Tab') return;
    // hud-info-tip's "More info" is focusable inside its own shadow root: count its host as a stop.
    const f = [...this.dialog.querySelectorAll<HTMLElement>('sl-select, input, button, hud-info-tip')].filter((x) => !(x as HTMLButtonElement).disabled && !x.closest('[hidden]'));
    if (!f.length) return;
    const active = this.shadowRoot?.activeElement as HTMLElement | null;
    const i = active ? f.indexOf(active) : -1;
    const first = f[0];
    const last = f[f.length - 1];
    if (e.shiftKey && i <= 0 && last) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && i === f.length - 1 && first) {
      e.preventDefault();
      first.focus();
    }
  }

  private async saveSearch(e?: Event): Promise<void> {
    e?.preventDefault();
    if (this.ssBusy || !this.ssQuery) return;
    const minInput = this.renderRoot.querySelector<HTMLInputElement>('[data-testid="ss-min"]');
    const intervalSel = this.renderRoot.querySelector<HTMLElement & { value: string }>('[data-testid="ss-interval"]');
    const min = Number(minInput?.value);
    if (!Number.isInteger(min) || min < 0 || min > 100) {
      this.ssError = { message: 'The minimum score is a whole number from 0 to 100.', retry: false };
      minInput?.focus();
      return;
    }
    const hours = Number(intervalSel?.value ?? 24);
    this.ssBusy = true;
    this.ssError = null;
    let failed: unknown = null;
    try {
      await api.savedSearches.create({ ...this.ssQuery, interval_hours: hours, min_score: min });
    } catch (err) {
      failed = err;
    } finally {
      this.ssBusy = false;
    }
    if (failed) {
      if (failed instanceof ApiError && failed.status === 409) this.ssError = { message: `“${this.ssQuery.q}” is already saved. Change it in Settings → Saved searches.`, retry: false };
      else this.ssError = { message: `Couldn't save the search: ${failed instanceof Error ? failed.message : String(failed)}`, retry: true };
      await this.focusSel(this.ssError.retry ? '[data-testid="ss-retry"]' : '[data-testid="ss-cancel"]');
      return;
    }
    this.closeSaveSearch();
    const msg = `Saved “${this.ssQuery.q}”: it runs every ${every(hours)} and the bell tells you about new matches scoring ${min}+.`;
    toasts.show({ message: msg, variant: 'ok', key: 'save-search', action: { label: 'View', run: () => (location.hash = '#settings-saved') } });
    announce(msg);
    tutorialSignal('jobs:search-saved');
  }

  // ---------------------------------------------------------------- the feed (p4 T4a)
  private toggleWhy(id: string): void {
    const s = new Set(this.whyOpen);
    const opening = !s.has(id);
    if (opening) s.add(id);
    else s.delete(id);
    this.whyOpen = s;
    // The listing whose "Why this ranks" is open is the assistant's context ("Why am I seeing this?").
    const l = this.rs.results.find((x) => x.id === id) ?? this.rs.dismissed.find((x) => x.id === id);
    if (opening && l) setAssistantItem({ kind: 'job', id: l.id, label: `${l.title} at ${l.company}` });
    else if (!opening && assistantContext.get().item?.kind === 'job' && assistantContext.get().item?.id === id) setAssistantItem(null);
    if (opening) void this.updateComplete.then(() => tutorialSignal('jobs:why-opened'));
  }

  private feedRows(): HTMLElement[] {
    return [...this.renderRoot.querySelectorAll<HTMLElement>('#jobs-results .job-row')];
  }

  /** j and k move between items, Enter on an item opens "Why this ranks"; text fields keep their keys. */
  private async onFeedKey(e: KeyboardEvent): Promise<void> {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.composedPath()[0];
    if (!(t instanceof HTMLElement)) return;
    if (t.matches('textarea, select, [contenteditable], input:not([type="checkbox"]):not([type="radio"])')) return;
    if (e.key === 'Enter' && t.classList.contains('job-row')) {
      e.preventDefault();
      const id = t.dataset.jobId;
      if (id) this.toggleWhy(id);
      return;
    }
    if (e.key !== 'j' && e.key !== 'k') return;
    e.preventDefault();
    let rows = this.feedRows();
    const cur = rows.findIndex((r) => r.contains(t));
    const total = this.visible().length;
    if (e.key === 'j' && cur === rows.length - 1 && rows.length < total) {
      // Past the last rendered item: render the next page, then move into it.
      this.feedRequested = rows.length + FEED_PAGE;
      await this.updateComplete;
      rows = this.feedRows();
    }
    const next = feedMove(e.key, cur, rows.length);
    if (next === null) return;
    const row = rows[next];
    row?.focus();
    row?.scrollIntoView({ block: 'nearest' });
    if (row) tutorialSignal('jobs:feed-moved');
  }

  private async showMore(): Promise<void> {
    const from = this.feedRows().length;
    this.feedRequested = from + FEED_PAGE;
    await this.updateComplete;
    // The button may be gone (everything shown): focus the first new item.
    this.feedRows()[from]?.focus();
    announce(`Showing ${this.feedRows().length} of ${this.visible().length} listings`);
  }

  // ---------------------------------------------------------------- inline Preferences (p4 T4a)
  private prefsOpener: HTMLElement | null = null;

  private async openPrefs(e: Event, focus?: 'regions' | 'rerank'): Promise<void> {
    // The control pressed, also inside a child's shadow root (the filter bar's Edit preferences).
    const t = e.composedPath()[0];
    this.prefsOpener = (t instanceof HTMLElement ? t.closest<HTMLElement>('button, a') : null) ?? (e.currentTarget as HTMLElement);
    this.prefsChange = { kind: 'none' };
    this.prefsSavedHere = false;
    this.prefsBar = { dirty: false, saving: false, stateText: '' };
    this.prefsOpen = true;
    await this.updateComplete;
    await this.renderRoot.querySelector('hud-drawer')?.updateComplete;
    const form = this.renderRoot.querySelector<HudJobsPrefs>('hud-jobs-prefs');
    if (focus) await form?.focusField(focus);
    else await form?.focusFirst();
    tutorialSignal('jobs:prefs-opened');
  }

  /**
   * Jobs stopped being the visible stage (Back, a nav link, ⌘K): close its modals through their
   * usual paths, so the next stage is not left inert and the drawer's draft is kept (T4a review).
   * Focus is not moved: the shell gives it to the new stage.
   */
  private onLeave(): void {
    // A failed search describes a moment; on a later visit it would read as a new failure (round 6 U1).
    this.searchError = null;
    this.closePrefs(true);
    if (this.dialog?.open) this.dialog.close();
  }

  private closePrefs(leaving = false): void {
    if (!this.prefsOpen) return;
    // Keep the unsaved draft (the form unmounts) and say so rather than drop it silently.
    const taken = this.renderRoot.querySelector<HudJobsPrefs>('hud-jobs-prefs')?.takeDraft();
    if (taken !== undefined) this.prefsDraft = taken;
    this.prefsOpen = false;
    // Leaving: the marker on the opener says it when the user comes back; focus goes to the new stage.
    if (leaving) return;
    if (this.prefsDraft) announce('Preferences closed with unsaved changes. They are kept: open Preferences to save or discard them.');
    const opener = this.prefsOpener;
    void this.updateComplete.then(() => {
      // The opener may be gone (the ranking step's link): its replacement, else Preferences.
      const back = opener?.isConnected ? opener : this.renderRoot.querySelector<HTMLElement>('[data-testid="jobs-rank-with-claude"]');
      (back ?? this.renderRoot.querySelector<HTMLElement>('[data-testid="jobs-prefs-open"]'))?.focus();
      tutorialSignal('jobs:prefs-closed');
    });
  }

  private snapshot(): FeedSnapshot {
    return { results: this.rs.stage3.map((l) => l.id), hidden: this.filtered.map((f) => f.listing.id) };
  }

  /** Saved in the drawer: search the same again and say what changed ("3 now hidden, 2 moved up"). */
  private async prefsSaved(): Promise<void> {
    const again = this.lastQuery;
    if (!again || !this.searched) {
      this.prefsChange = { kind: 'done', text: 'Saved. Search to see listings ranked with these preferences.' };
      await this.updateComplete;
      tutorialSignal('jobs:prefs-saved');
      return;
    }
    const before = this.snapshot();
    this.prefsChange = { kind: 'busy', started: Date.now() };
    this.now = Date.now();
    const ok = await this.search(undefined, again);
    if (!ok) {
      this.prefsChange = { kind: 'error', text: `Saved, but the search did not run again: ${this.status}` };
      announce(this.prefsChange.text);
      await this.focusPrefs('[data-testid="jobs-prefs-retry"]');
      return;
    }
    const text = changeText(changeOf(before, this.snapshot()));
    this.prefsChange = { kind: 'done', text };
    // The search may already have started a rerank (its progress line says what happens now).
    if (!this.rerankCtrl) {
      this.prefsLead = `Preferences saved: ${text}. `;
      this.status = `${this.prefsLead}${this.status}`;
    }
    announce(`Preferences saved: ${text}`);
    await this.focusPrefs('[data-testid="jobs-prefs-results"]');
    tutorialSignal('jobs:prefs-saved');
  }

  /** Take the stale "Preferences saved: …" lead off the status line (a rerank is the news now). */
  private dropPrefsLead(): void {
    const lead = this.prefsLead;
    this.prefsLead = null;
    if (lead && this.status.startsWith(lead)) this.status = this.status.slice(lead.length);
  }

  private async focusPrefs(sel: string): Promise<void> {
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>(sel)?.focus();
  }

  /** The offer was answered (D15): never shown again; Not now moves focus to the results heading. */
  private async offerAnsweredBy(answer: string): Promise<void> {
    this.offerAnswered = true;
    if (answer === 'on') {
      if (this.rerankInfo) this.rerankInfo = { ...this.rerankInfo, enabled: true };
      void this.loadPrefs();
      return;
    }
    this.offerShow = false;
    await this.focusSel('#h-results');
  }

  private renderPrefsChange() {
    const c = this.prefsChange;
    if (c.kind === 'none') return html`<div class="prefs-change" data-testid="jobs-prefs-change" role="status" hidden></div>`;
    if (c.kind === 'busy') {
      const s = Math.floor((this.now - c.started) / 1000);
      return html`<div class="prefs-change" data-testid="jobs-prefs-change" role="status" aria-busy="true">
        <span class="spin" aria-hidden="true"></span><span>Updating the results with your new preferences… </span><span class="elapsed">${s}s</span>
        <button type="button" class="btn sm" data-testid="jobs-prefs-cancel" @click=${() => this.cancelSearch()}>Cancel</button>
      </div>`;
    }
    if (c.kind === 'error') {
      return html`<div class="prefs-change err" data-testid="jobs-prefs-change" role="status">
        <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon><span>${c.text}</span>
        <button type="button" class="btn sm" data-testid="jobs-prefs-retry" @click=${() => void this.prefsSaved()}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button>
      </div>`;
    }
    return html`<div class="prefs-change" data-testid="jobs-prefs-change" role="status">
      <sl-icon name="check2" aria-hidden="true"></sl-icon><span>${c.text}</span>
      ${this.searched
        ? html`<button type="button" class="btn sm" data-testid="jobs-prefs-results" data-tutorial="jobs-prefs-results" @click=${() => this.closePrefs()}>Show results</button>`
        : nothing}
    </div>`;
  }

  private prefsForm(): HudJobsPrefs | null {
    return this.renderRoot.querySelector<HudJobsPrefs>('hud-jobs-prefs');
  }

  /**
   * Save, Discard and the state in the drawer's sticky footer (polish merge; the form runs with
   * external-bar). One save status (round 12 a2-3): while saving the button says "Saving…", and after
   * a save in this drawer the change line above the form says what happens, so the state line only
   * shows unsaved edits then.
   */
  private renderPrefsFoot() {
    const b = this.prefsBar;
    const quiet = b.saving || (this.prefsSavedHere && !b.dirty);
    return html`<div slot="footer" class="prefs-foot" data-testid="jobs-prefs-foot">
      <span class="prefs-state ${b.dirty ? 'dirty' : ''}" data-testid="prefs-state" role="status" ?hidden=${quiet}>${b.stateText}</span>
      <button type="button" class="btn ghost" data-testid="prefs-discard" data-tutorial="prefs-discard" ?disabled=${!b.dirty || b.saving} @click=${() => this.prefsForm()?.discard()}>
        <span class="bar-long">Discard changes</span><span class="bar-short">Discard</span>
      </button>
      <button type="button" class="btn primary" data-testid="prefs-save" data-tutorial="prefs-save" aria-busy=${b.saving ? 'true' : 'false'} ?disabled=${!b.dirty || b.saving} @click=${() => void this.prefsForm()?.save()}>
        ${b.saving ? html`<span class="spin" aria-hidden="true"></span>Saving…` : html`<span class="bar-long">Save preferences</span><span class="bar-short">Save</span>`}
      </button>
    </div>`;
  }

  private renderPrefsDrawer() {
    return html`<hud-drawer label="Preferences" .anchor=${'jobs-prefs'} .open=${this.prefsOpen} @hud-drawer-close=${(e: CustomEvent<{ reason?: string }>) => this.closePrefs(e.detail?.reason === 'hidden')}>
      <div data-testid="jobs-prefs-drawer">
        <hud-coach-inline></hud-coach-inline>
        <p class="hint">
          Hard filters and ranking weights for every search.<hud-info-tip
            in-modal
            label="About Preferences"
            text="Hard filters and ranking weights for every search. Save applies them to these results at once; Settings → Preferences has the same form, plus Learning."
          ></hud-info-tip>
        </p>
        ${this.renderPrefsChange()}
        ${this.prefsOpen
          ? html`<hud-jobs-prefs
              .restore=${this.prefsDraft}
              @prefs-state=${(e: CustomEvent<{ dirty: boolean; saving: boolean; stateText: string }>) => (this.prefsBar = e.detail)}
              @hud-prefs-saved=${() => {
                this.prefsSavedHere = true;
                void this.prefsSaved();
              }}
            ></hud-jobs-prefs>`
          : nothing}
      </div>
      ${this.prefsOpen ? this.renderPrefsFoot() : nothing}
    </hud-drawer>`;
  }

  /** Show or hide the listings your preferences hid. */
  private toggleHidden(): void {
    this.showHidden = !this.showHidden;
    if (this.showHidden) void this.updateComplete.then(() => tutorialSignal('jobs:hidden-shown'));
  }

  /** Show or hide the dismissed listings (press Restore on one to bring it back). */
  private toggleDismissed(): void {
    this.showDismissed = !this.showDismissed;
    if (this.showDismissed) void this.updateComplete.then(() => tutorialSignal('jobs:dismissed-shown'));
  }

  /** A demo "Also search on" link from a tutorial: shown, never followed. */
  private demoLink(e: Event, l: AlsoLink): void {
    e.preventDefault();
    const msg = `${l.name} is a demo link from the tutorial, so it is not opened. With your own search, it opens that portal's search in a new tab.`;
    toasts.show({ message: msg, variant: 'info', key: 'jobs-demo-link' });
    announce(msg);
  }

  // ---------------------------------------------------------------- render
  private visible(): JobListing[] {
    const all = sortResults(this.rs.results, this.sort);
    return this.newOnly && this.newKind === 'visit' ? all.filter((l) => this.newIds.has(l.id)) : all;
  }

  /** New listings among the results (since the previous visit). */
  private newCount(): number {
    return this.newKind === 'visit' ? this.rs.results.filter((l) => this.newIds.has(l.id)).length : 0;
  }

  /** "Mark all seen": nothing is New any more (job-index D13). */
  private async markAllSeen(): Promise<void> {
    if (this.seenBusy) return;
    this.seenBusy = true;
    try {
      await api.jobsIndex.visitSeen();
      this.newIds = new Set();
      this.newOnly = false;
      announce('All listings marked as seen.');
    } catch (e) {
      toasts.show({ message: `Couldn't mark them seen: ${e instanceof Error ? e.message : String(e)}`, variant: 'error', key: 'jobs-seen', action: { label: 'Retry', run: () => void this.markAllSeen() } });
    } finally {
      this.seenBusy = false;
    }
  }

  private renderNewChip() {
    const n = this.newCount();
    if (!n) return nothing;
    return html`<span class="new-chip">
      <button type="button" class="btn sm ${this.newOnly ? 'info solid' : 'info'}" data-testid="jobs-new-only" aria-pressed=${this.newOnly ? 'true' : 'false'} @click=${() => (this.newOnly = !this.newOnly)}>${newChipLabel(n)}</button>
      <button type="button" class="link-btn" data-testid="jobs-mark-seen" ?disabled=${this.seenBusy} aria-busy=${this.seenBusy ? 'true' : 'false'} @click=${() => void this.markAllSeen()}>${this.seenBusy ? 'Marking…' : 'Mark all seen'}</button>
    </span>`;
  }

  /**
   * The provider's attribution on an aggregator's card (job-index phase E): Adzuna's terms ask for
   * "Adzuna" linked to its local site on each advert, at least 116 × 23 px.
   */
  private renderAttribution(l: JobListing) {
    const a = AGGREGATOR_ATTRIBUTION[l.source ?? ''];
    if (!a) return nothing;
    return html` · <a class="attribution" data-testid="job-attribution" href=${a.url} target="_blank" rel="noopener noreferrer">${a.text}</a>`;
  }

  /** A refresh ended while results are shown: offer them again over the fresh index (D8), never replace them unasked. */
  private onIndexRefreshed(): void {
    if (this.lastQuery && !this.shownRun && !sandbox.active.get()) this.indexFresh = true;
  }

  private renderIndexFresh() {
    if (!this.indexFresh || !this.lastQuery || this.searching) return nothing;
    return html`<p class="index-fresh" data-testid="jobs-index-fresh" role="status">
      The job index was refreshed.
      <button type="button" class="btn sm info" data-testid="jobs-index-fresh-show" @click=${() => {
        this.indexFresh = false;
        if (this.lastQuery) void this.search(undefined, this.lastQuery);
      }}><sl-icon name="arrow-repeat" aria-hidden="true"></sl-icon>Show new results</button>
    </p>`;
  }

  private renderRow(l: JobListing, opts: { shortlist?: boolean } = {}): TemplateResult {
    const fit = Math.round(l.fit ?? 0);
    const shortlist = !!opts.shortlist;
    const why = shortlist ? null : renderWhy(l, this.whyOpen.has(l.id), domId(l.id), () => this.toggleWhy(l.id));
    const line = shortlist ? '' : whyLine(l);
    const learned = !shortlist && l.explanation?.ranking === 'learned';
    const meta = [l.company, l.location || (l.remote ? 'Remote' : ''), sourceLabel(l.source, this.names), fmtPosted(l.posted)].filter(Boolean).join(' · ');
    const fb = this.fbOf(l.id);
    const err = shortlist ? undefined : this.fbErr.get(l.id);
    const saveBusy = this.fbBusy.has(`${l.id}:save`);
    const dismissed = !!fb.dismiss;
    const built = this.built.has(l.id);
    const signals = l.signals ?? 0;
    const tid = `jt-${domId(l.id)}${shortlist ? '-s' : ''}`;
    const titleText = html`<span id=${tid} class="jt-text">${l.title}</span>`;
    const saveHint = fb.save
      ? 'Saved (more like this): records a Save. Press again to take it back and remove it from Saved'
      : 'Save (more like this): records a Save, so the ranking learns you want listings like this one, and keeps it in Saved';
    const dismissHint = dismissed
      ? 'Dismissed (less like this): records a Dismiss. Press to show it in the results again'
      : 'Dismiss (less like this): records a Dismiss, so the ranking learns to rank listings like this lower, and hides it (Undo right after)';
    const titleLink = isHttp(l.url)
      ? html`<a
          class="jt-link"
          data-testid="job-title-link"
          href=${l.url ?? ''}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="${l.title}, opens the listing in a new tab"
          >${titleText}<sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon
        ></a>`
      : titleText;
    return html`<article class="job-row ${built ? 'done' : ''} ${shortlist ? 'no-select' : ''}" data-job-id=${l.id} tabindex=${shortlist ? nothing : '-1'} aria-labelledby=${tid}>
      ${shortlist
        ? nothing
        : html`<label class="check-row sel"><input
            type="checkbox"
            class="check"
            aria-label="Select ${l.title}"
            data-tutorial="job-select"
            .checked=${this.selected.has(l.id)}
            @change=${(e: Event) => {
              const s = new Set(this.selected);
              const on = (e.target as HTMLInputElement).checked;
              if (on) s.add(l.id);
              else s.delete(l.id);
              this.selected = s;
              if (on) void this.updateComplete.then(() => tutorialSignal('jobs:selected'));
            }}
          /></label>`}
      <div>
        <div class="jt">${shortlist ? html`<sl-tooltip trigger="hover" content=${l.title} hoist>${titleLink}</sl-tooltip>` : titleLink}${l.tutorial ? html`${demoChip('Demo listing from the tutorial: not a real job', 'job-tutorial-chip')}` : nothing}${!shortlist && this.newIds.has(l.id) ? html`<sl-badge variant="primary" pill data-testid="job-new" title=${this.newKind === 'visit' ? 'New since your last visit' : 'New since the last run of this saved search'}>New</sl-badge>` : nothing}${learned
            ? html`<sl-tooltip trigger="hover" content="Ranked by the model learned from your feedback (Save, Dismiss and status changes)" hoist><span class="learned-tag" data-testid="job-learned">Learned taste</span></sl-tooltip>`
            : nothing}</div>
        <div class="jm">${meta}${this.renderAttribution(l)}</div>
        ${shortlist ? nothing : this.renderAlsoOn(l)}
        ${line ? html`<div class="why-line" data-testid="job-why-line">${line}</div>` : nothing}
        ${l.rerank && !shortlist
          ? html`<sl-tooltip trigger="hover" content=${l.rerank.reason} hoist
              ><span class="rr" data-testid="job-reranked" data-tutorial="job-reranked"
                ><sl-icon name="stars" aria-hidden="true"></sl-icon>${l.rerank.from === l.rerank.to ? 'Reranked by Claude' : `Reranked by Claude · was #${l.rerank.from}`}<span class="sr">: ${l.rerank.reason}</span></span
              ></sl-tooltip
            >`
          : nothing}
      </div>
      <sl-tooltip
        trigger="hover"
        hoist
        content="Match score ${fit} out of 100: skills, must-haves, level, title, location, recency, watchlist and source, weighted by your preferences (it names ${signals} known skill${signals === 1 ? '' : 's'})"
        ><div
          class="fit ${fitTone(fit)}"
          data-tutorial=${shortlist ? nothing : 'job-fit'}
          data-testid="job-fit"
          aria-label="Match score ${fit} out of 100"
        >${fit}</div></sl-tooltip
      >
      ${(l.matched ?? []).length
        ? html`<div class="skills full" data-testid="job-skills" aria-label="Skills you match">${(l.matched ?? []).slice(0, 6).map((m) => html`<hud-chip tone="ok" class="chip">${m}</hud-chip>`)}</div>`
        : nothing}
      <div class="acts full">
        <button
          type="button"
          class="btn sm cta"
          data-testid="job-build"
          data-tutorial=${shortlist ? nothing : 'job-build'}
          ?disabled=${this.queued.has(l.id)}
          @click=${() => void this.build(l)}
        >
          <sl-icon name="hammer" aria-hidden="true"></sl-icon>${this.queued.has(l.id) ? 'Queued' : built ? 'Build again' : 'Build resume'}
        </button>
        ${shortlist
          ? html`<button type="button" class="btn sm ghost danger" data-testid="job-unshortlist" @click=${(e: Event) => void this.unshortlist(l, e.currentTarget as HTMLButtonElement)}>
              <sl-icon name="x-lg" aria-hidden="true"></sl-icon>Remove
            </button>`
          : html`<span class="fb-group" role="group" aria-label="Feedback on ${l.title}"
                ><sl-tooltip trigger="hover" content=${saveHint} hoist
                  ><button
                    type="button"
                    class="btn sm"
                    data-testid="job-shortlist"
                    data-tutorial="job-save"
                    aria-pressed=${fb.save ? 'true' : 'false'}
                    aria-busy=${saveBusy ? 'true' : 'false'}
                    aria-disabled=${saveBusy ? 'true' : 'false'}
                    aria-describedby="${tid}-save-d"
                    @click=${() => {
                      if (!saveBusy) void this.toggleSave(l);
                    }}
                  ><sl-icon name=${fb.save ? 'star-fill' : 'star'} aria-hidden="true"></sl-icon>Save</button></sl-tooltip
                ><sl-tooltip trigger="hover" content=${dismissHint} hoist
                  ><button
                    type="button"
                    class="btn sm dismiss"
                    data-testid="job-dismiss"
                    data-tutorial=${dismissed ? 'job-restore' : 'job-dismiss'}
                    aria-pressed=${dismissed ? 'true' : 'false'}
                    aria-describedby="${tid}-dismiss-d"
                    @click=${() => void (dismissed ? this.restore(l) : this.dismiss(l))}
                  ><sl-icon name=${dismissed ? 'arrow-counterclockwise' : 'hand-thumbs-down'} aria-hidden="true"></sl-icon>${dismissed ? 'Restore' : 'Dismiss'}</button></sl-tooltip
                ><span hidden id="${tid}-save-d">${saveHint}</span><span hidden id="${tid}-dismiss-d">${dismissHint}</span></span
              >${why ? why.toggle : nothing}`}
      </div>
      ${err
        ? html`<div class="fb-err full" role="alert" data-testid="job-feedback-error">
            <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon><span>${err.message}</span>
            <button
              type="button"
              class="btn sm"
              data-testid="job-feedback-retry"
              @click=${() => {
                this.setErr(l.id, null);
                err.retry();
              }}
            ><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button>
          </div>`
        : nothing}
      ${why ? html`<div class="full">${why.panel}</div>` : nothing}
      ${shortlist ? nothing : this.renderEligibility(l)}
      ${(l.notes ?? []).length
        ? html`<div class="jnotes full" data-testid="job-notes" title="Your preferences could not check these, so the listing is shown">Not checked: ${(l.notes ?? []).join(' · ')}</div>`
        : nothing}
      ${l.description ? html`<details class="desc disclosure full"><summary>Description</summary><div>${l.description}</div></details>` : nothing}
    </article>`;
  }

  /** "Also on: Remote OK, We Work Remotely" (D12): the same role on other portals, http(s) links only. */
  private renderAlsoOn(l: JobListing) {
    const links = alsoOnLinks(l.also_on, this.names);
    if (!links.length) return nothing;
    return html`<div class="also-on" data-testid="job-also-on">Also on: ${links.map(
      (x, i) => html`${i ? ', ' : ''}${x.url
        ? html`<a href=${x.url} target="_blank" rel="noopener noreferrer">${x.label}<span class="sr"> (opens in a new tab)</span></a>`
        : html`<span>${x.label}</span>`}`,
    )}</div>`;
  }

  /** "Check eligibility" (D3): an unclear place restriction; the chip reveals the listing's own words. */
  private renderEligibility(l: JobListing) {
    const e = l.eligibility;
    if (!e || e.verdict !== 'check') return nothing;
    const open = this.eligOpen.has(l.id);
    const id = `elig-${domId(l.id)}`;
    const t = eligibilityText(e);
    return html`<div class="elig full">
      <button
        type="button"
        class="elig-chip"
        data-testid="job-eligibility-chip"
        data-tutorial="job-eligibility-chip"
        aria-expanded=${open ? 'true' : 'false'}
        aria-controls=${id}
        @click=${() => {
          const s = new Set(this.eligOpen);
          if (open) s.delete(l.id);
          else s.add(l.id);
          this.eligOpen = s;
          if (!open) void this.updateComplete.then(() => tutorialSignal('jobs:eligibility-opened'));
        }}
      ><sl-icon name="geo-alt" aria-hidden="true"></sl-icon>Check eligibility<sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon></button>
      <div class="elig-details" id=${id} data-testid="job-eligibility-details" ?hidden=${!open}>
        <p>${t.quote}</p>
        <p class="hint">${t.note}</p>
      </div>
    </div>`;
  }

  private renderHiddenRow(f: FilteredListing): TemplateResult {
    const l = f.listing;
    const meta = [l.company, l.location || (l.remote ? 'Remote' : ''), sourceLabel(l.source, this.names), fmtPosted(l.posted)].filter(Boolean).join(' · ');
    return html`<div class="job-row no-select" data-job-id=${l.id}>
      <div class="full"><div class="jt">${l.title}</div><div class="jm">${meta}</div></div>
      <div class="reasons full" data-testid="job-hidden-reason" data-tutorial="job-hidden-reason">
        <span class="sr">Hidden because: </span>${(f.reasons ?? []).map((r) => html`<hud-chip tone="warn" title="Filter: ${FILTER_LABELS[r.filter] ?? r.filter}">${r.message}</hud-chip>`)}
      </div>
      ${isHttp(l.url)
        ? html`<div class="acts full"><a class="btn sm ghost info" href=${l.url ?? ''} target="_blank" rel="noopener noreferrer"><sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>Open listing<span class="sr"> (opens in a new tab)</span></a></div>`
        : nothing}
    </div>`;
  }

  /**
   * p1-7: one row of sm toggles with a badge count, each opening its list right below this bar
   * (aria-controls), the counts in words beside them and Edit preferences opening the drawer (p1-8).
   */
  private renderFilteredBar() {
    const n = this.filtered.length;
    const d = this.rs.dismissed.length;
    if (!n && !d) return html`<div class="filtered" data-testid="jobs-filtered" hidden></div>`;
    return html`<div class="filtered" data-testid="jobs-filtered">
      ${n
        ? html`<button
              type="button"
              class="btn sm"
              data-testid="jobs-show-hidden"
              data-tutorial="jobs-show-hidden"
              aria-controls="jobs-hidden"
              aria-expanded=${this.showHidden ? 'true' : 'false'}
              @click=${() => this.toggleHidden()}
            >Hidden <sl-badge variant="neutral" pill>${n}</sl-badge><sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon></button>`
        : nothing}
      ${d
        ? html`<button
              type="button"
              class="btn sm"
              data-testid="jobs-show-dismissed"
              data-tutorial="jobs-show-dismissed"
              aria-controls="jobs-dismissed"
              aria-expanded=${this.showDismissed ? 'true' : 'false'}
              @click=${() => this.toggleDismissed()}
            >${this.showDismissed ? 'Hide dismissed' : 'Show dismissed'}<sl-badge variant="neutral" pill>${d}</sl-badge><sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon></button>`
        : nothing}
      ${n
        ? html`<button type="button" class="btn sm ghost" data-testid="jobs-filtered-edit" aria-haspopup="dialog" @click=${(e: Event) => void this.openPrefs(e)}>
              <sl-icon name="sliders" aria-hidden="true"></sl-icon>Edit preferences
            </button>
            <span class="filtered-counts">${n} hidden by your preferences (${countsText(this.filteredCounts)})</span>`
        : nothing}
    </div>`;
  }

  /** The rows on screen are from an earlier search: one that failed since, or one being replaced (T4). */
  private isStale(): boolean {
    return (!!this.searchError || this.searching) && !!this.lastQuery && this.rs.results.length > 0;
  }

  /**
   * While a search runs: what is happening, in the results themselves (audit round 4, S4), with the
   * elapsed time on the same line (round 10, round-9 W4: one visible searching line, not two). The
   * time is not read out each second; the status line says once, to screen readers, that it started.
   */
  private renderSearching() {
    const elapsed = Math.max(0, Math.floor((this.now - this.searchStarted) / 1000));
    return html`<div class="searching" data-testid="jobs-searching">
      <div class="searching-head"><span class="spin" aria-hidden="true"></span>Searching your job portals and watchlist…<span class="elapsed" data-testid="jobs-searching-elapsed">${elapsed}s</span></div>
      ${elapsed * 1000 >= SEARCH_SLOW_MS
        ? html`<p class="slow" data-testid="jobs-slow">
            Some job sites are slow; the search stops after ${SEARCH_TIMEOUT_MS / 1000} s.<hud-info-tip
              label="About slow searches"
              text="Some job sites are slow to answer. The search stops on its own after ${SEARCH_TIMEOUT_MS / 1000} s; Cancel stops it now."
            ></hud-info-tip>
          </p>`
        : nothing}
      ${[0, 1, 2].map(() => html`<div class="skel" aria-hidden="true"><span></span><span></span></div>`)}
    </div>`;
  }

  private renderSearchError() {
    const e = this.searchError;
    if (!e) return nothing;
    return html`<hud-error
      variant="banner"
      data-testid="jobs-error"
      heading="Couldn't search for “${e.query.q}”"
      message=${e.message}
      @hud-retry=${() => void this.search(undefined, e.query)}
      @hud-dismiss=${() => (this.searchError = null)}
    ></hud-error>`;
  }

  private renderResults() {
    const list = this.visible();
    if (this.rerank.kind === 'step' && !this.searching) return this.renderStep(this.rerank);
    if (this.searching && !list.length) return this.renderSearching();
    if (!this.searched) return this.indexEmpty && !sandbox.active.get() ? this.renderStart() : html`<div class="empty">Search to see listings ranked by match score.</div>`;
    if (!list.length && this.filtered.length) return this.renderAllHidden();
    if (!list.length && this.rs.dismissed.length) return html`<div class="empty">You dismissed every listing from this search. Show dismissed above to bring one back, or search for something else.</div>`;
    if (!list.length) return this.renderNoMatches();
    const rows = list.slice(0, feedLimit(list.length, this.feedRequested)).map((l) => this.renderRow(l));
    const stale = this.isStale()
      ? html`<p class="stale-note" data-testid="jobs-stale">Showing the results of the previous search (“${this.lastQuery?.q ?? ""}”).</p>`
      : nothing;
    return html`${this.searching ? this.renderSearching() : nothing}${stale}${rows}`;
  }

  /**
   * A new install (desktop-first-run D9): nothing searched and an empty job index. One empty state;
   * Search (the form's) stays the only primary, Build index is secondary, busy and cancellable.
   */
  private renderStart() {
    const idx = () => this.renderRoot.querySelector<HudIndexStatus>('hud-index-status');
    return html`<hud-state data-testid="jobs-empty-start" heading=${EMPTY.jobs.heading} message=${EMPTY.jobs.message}>
      <span slot="action" class="start-actions">
        <hud-busy-button
          data-testid="index-build"
          variant="secondary"
          icon="database-add"
          cancellable
          label=${EMPTY.jobs.build}
          busy-label="Starting…"
          .action=${(signal: AbortSignal) => idx()?.build(signal) ?? Promise.resolve()}
        ></hud-busy-button>
        <span class="hint">About 5 minutes</span><hud-info-tip label="About the job index" text=${BUILD_TIP}></hud-info-tip>
      </span>
    </hud-state>`;
  }

  /**
   * Every listing hidden (fix-job-search-visa D5): never a dead end. Each filter with its count and
   * what turning it off alone shows, "Turn off for this search" (the chip's quick override: a
   * refilter, no portal), "Show hidden listings" and Edit preferences. The why is in the info tip.
   */
  private renderAllHidden() {
    const rows = zeroResultRows(this.filtered, this.filteredCounts);
    const busy = this.searching || this.refiltering;
    return html`<div class="empty all-hidden" data-testid="jobs-all-hidden">
      <p class="ah-h">
        <strong>${allHiddenText(Math.max(this.filtered.length, ...rows.map((r) => r.hidden)))}</strong><hud-info-tip
          label="About hidden listings"
          text="Your filters hid every listing this search found. Turn one off for this search only (your saved preferences stay as they are), show the hidden listings with the reason each was hidden, or change your preferences for good."
        ></hud-info-tip>
      </p>
      <ul class="ah-list" aria-label="Filters that hid listings">
        ${rows.map(
          (r) => html`<li class="ah-row" data-testid="jobs-all-hidden-${r.kind}" data-kind=${r.kind}>
            <span class="ah-name">${r.label} · ${r.hidden} hidden</span>
            ${r.alone ? html`<span class="ah-alone">${r.alone} shown if turned off</span>` : nothing}
            ${r.off
              ? html`<button
                  type="button"
                  class="btn sm"
                  aria-label="Turn off ${r.label} for this search"
                  aria-disabled=${busy ? 'true' : 'false'}
                  aria-busy=${busy && this.turningOff === r.kind ? 'true' : 'false'}
                  @click=${() => {
                    if (!busy) void this.turnOff(r);
                  }}
                >
                  ${busy && this.turningOff === r.kind ? html`<span class="spin" aria-hidden="true"></span>` : html`<sl-icon name="funnel" aria-hidden="true"></sl-icon>`}Turn off for this search
                </button>`
              : nothing}
          </li>`,
        )}
      </ul>
      ${this.renderDidYouMean(true)}
      <div class="actions">
        <button type="button" class="btn sm" data-testid="jobs-all-hidden-show" aria-controls="jobs-hidden" @click=${() => void this.showAllHidden()}>
          <sl-icon name="eye" aria-hidden="true"></sl-icon>Show hidden listings
        </button>
        <button type="button" class="btn sm ghost" data-testid="jobs-all-hidden-edit" aria-haspopup="dialog" @click=${(e: Event) => void this.openPrefs(e)}>
          <sl-icon name="sliders" aria-hidden="true"></sl-icon>Edit preferences
        </button>
      </div>
    </div>`;
  }

  /** "Turn off for this search": the filter's quick override, re-filtered at once (no portal is asked). */
  private async turnOff(r: ZeroResultRow): Promise<void> {
    if (!r.off) return;
    this.turningOff = r.kind;
    this.onFilters({ filters: { ...this.quick, ...r.off }, cause: 'set', kind: r.kind });
    this.refilterDebounce.cancel();
    let ok = false;
    try {
      ok = await this.refilter();
    } finally {
      this.turningOff = null;
    }
    // On a failure the refilter error (or Search, for a stale search) already holds focus.
    if (ok) await this.focusSel('#h-results');
  }

  /** "Show hidden listings": open the hidden list and move focus to it. */
  private async showAllHidden(): Promise<void> {
    if (!this.showHidden) this.toggleHidden();
    await this.updateComplete;
    const box = this.renderRoot.querySelector<HTMLElement>('#jobs-hidden .sub');
    box?.focus();
    box?.scrollIntoView({ block: 'nearest' });
  }

  /** Zero matches (round 13 b2-3): a way on from here, and Retry when some sources could not be searched. */
  private renderNoMatches() {
    const again = this.lastQuery;
    return html`<div class="empty" data-testid="jobs-empty">
      <div>${emptySearchText(this.sourceErrors, this.names)}</div>
      ${this.renderDidYouMean()}
      <div class="actions">
        ${this.sourceErrors.length && again
          ? html`<button type="button" class="btn sm" data-testid="jobs-empty-retry" @click=${() => void this.search(undefined, again)}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button>`
          : nothing}
        <button type="button" class="btn sm" data-testid="jobs-empty-edit" @click=${() => {
          this.queryInput.focus();
          this.queryInput.select();
        }}><sl-icon name="pencil" aria-hidden="true"></sl-icon>Edit search</button>
      </div>
    </div>`;
  }

  /** Above 100 items the feed renders a page at a time (j past the last item, or this button, adds one). */
  private renderFeedMore() {
    const total = this.visible().length;
    const shown = feedLimit(total, this.feedRequested);
    if (shown >= total) return html`<div class="feed-more" data-testid="jobs-feed-more" hidden></div>`;
    const next = Math.min(FEED_PAGE, total - shown);
    return html`<div class="feed-more" data-testid="jobs-feed-more">
      <span role="status">Showing ${shown} of ${total}</span>
      <button type="button" class="btn sm" @click=${() => void this.showMore()}><sl-icon name="chevron-down" aria-hidden="true"></sl-icon>Show ${next} more</button>
    </div>`;
  }

  private renderRerank() {
    const v = this.rerank;
    const hidden = v.kind === 'hidden' || v.kind === 'step';
    let body: unknown = nothing;
    let warn = false;
    if (v.kind === 'busy') {
      const s = Math.floor((this.now - v.started) / 1000);
      body = html`<span class="spin" aria-hidden="true"></span><span class="msg">Ranking the top ${v.n} with Claude… <span class="elapsed" aria-hidden="true">${s}s</span></span
        ><span class="end"><button type="button" class="btn sm" data-testid="jobs-rerank-cancel" data-tutorial="jobs-rerank-cancel" @click=${() => this.cancelRerank()}>Cancel</button></span
        ><span class="hint">The match-score order is shown meanwhile.</span>`;
    } else if (v.kind === 'done') {
      body = html`<sl-icon name="stars" aria-hidden="true"></sl-icon><span class="msg">${v.message}</span
        ><span class="end">${v.usage ? html`<span class="elapsed">${v.usage}</span>` : nothing}<button type="button" class="btn sm ghost" data-testid="jobs-rerank-undo" data-tutorial="jobs-rerank-undo" @click=${() => this.undoRerank(v)}>Use match-score order</button></span>`;
    } else if (v.kind === 'stage3') {
      body = html`<span class="msg">Showing the match-score order.</span
        ><span class="end"><button type="button" class="btn sm ghost" data-testid="jobs-rerank-redo" @click=${() => this.redoRerank(v)}>Use Claude’s order</button></span>`;
    } else if (v.kind === 'skipped') {
      const a = afterSkip();
      body = html`<span class="msg">${a.note}</span
        ><span class="end">${aiOn(this.ai.value) === false
          ? html`<hud-ai-needed variant="ai" size="sm" icon="stars" label=${a.action} button-testid="jobs-rank-with-claude"></hud-ai-needed>`
          : html`<button type="button" class="btn sm ai" data-testid="jobs-rank-with-claude" data-tutorial="jobs-rank-with-claude" @click=${() => void this.runRerank()}><sl-icon name="stars" aria-hidden="true"></sl-icon>${a.action}</button>`}</span>`;
    } else if (v.kind === 'unranked') {
      body = html`<sl-icon name="info-circle" aria-hidden="true"></sl-icon><span class="msg">${unrankedText(v.n)}.</span
        ><span class="end">${aiOn(this.ai.value) === false
          ? html`<hud-ai-needed variant="ai" size="sm" icon="stars" label=${rankMoreLabel(v.n)} button-testid="jobs-rank-more"></hud-ai-needed>`
          : html`<button type="button" class="btn sm ai" data-testid="jobs-rank-more" @click=${() => void this.runRerank()}><sl-icon name="stars" aria-hidden="true"></sl-icon>${rankMoreLabel(v.n)}</button>`}</span>`;
    } else if (v.kind === 'note') {
      warn = true;
      const retryId = v.fallback ? 'jobs-rank-retry' : 'jobs-rerank-retry';
      const limit = v.action === 'limit' || v.status === 'cap_reached';
      const retryNeedsAi = v.retry && !limit && aiOn(this.ai.value) === false;
      // The needs-AI Retry already links to Settings; one link is enough.
      const connect = (v.action === 'connect' || v.status === 'unavailable') && !retryNeedsAi;
      const retryLabel = v.fallback ? 'Retry ranking' : 'Retry';
      body = html`<sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>${v.fallback ? html`<span class="msg" data-testid="jobs-rank-notice">${v.message}</span>` : html`<span class="msg">${v.message}</span>`}<span class="end">${v.retry && !limit
          ? retryNeedsAi
            ? html`<hud-ai-needed size="sm" icon="arrow-clockwise" label=${retryLabel} button-testid=${retryId}></hud-ai-needed>`
            : html`<button type="button" class="btn sm" data-testid=${retryId} @click=${() => void this.runRerank()}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>${retryLabel}</button>`
          : nothing}${limit ? html`<button type="button" class="link-btn" data-testid="jobs-rerank-limit" aria-haspopup="dialog" @click=${(e: Event) => void this.openPrefs(e)}>Raise the limit in Preferences</button>` : nothing}${connect
          ? html`<a href=${AI_SETTINGS_HREF}>${TURN_ON_IN_SETTINGS}</a>`
          : nothing}</span>`;
    } else if (v.kind === 'offline') {
      warn = true;
      body = html`<span class="msg">Claude ranking is on, but AI is off, so the match-score order is shown.</span><span class="end"><a href=${AI_SETTINGS_HREF}>${TURN_ON_IN_SETTINGS}</a></span>`;
    }
    // While it runs, a waiting coach card reads what the app is doing from data-tutorial-busy (r12 a3-3).
    return html`<div
      id="jobs-rerank"
      class="note-bar ${warn ? 'warn' : ''}"
      data-testid="jobs-rerank"
      data-tutorial-busy=${v.kind === 'busy' ? 'Reranking the results…' : nothing}
      tabindex="-1"
      ?hidden=${hidden}
    >${body}</div>`;
  }

  /** The ranking step, instead of rows, while Claude ranks a search (D16). */
  private renderStep(v: Extract<RerankView, { kind: 'step' }>) {
    return html`<hud-rank-step
      .plan=${v.plan}
      .found=${v.found}
      .started=${v.started}
      @rank-skip=${() => void this.skipStep()}
      @rank-prefs=${async (e: Event) => {
        await this.skipStep();
        await this.openPrefs(e, 'rerank');
      }}
    ></hud-rank-step>`;
  }

  /** What the search understood (D9): phrases, either-or groups, exclusions, the server's notes. */
  /** The id of the line under the search field (the tip or the hints), for its aria-describedby. */
  private hintsId(): string | null {
    if (queryHints(this.parsed).length) return 'jobs-query-hints';
    return this.searched ? null : 'jobs-query-tip';
  }

  private renderHints() {
    const id = this.hintsId();
    if (!id) return nothing;
    const icon = html`<sl-icon name="info-circle" aria-hidden="true"></sl-icon>`;
    if (id === 'jobs-query-hints') return html`<p class="qhints" id=${id} data-testid=${id}>${icon}<span>This search reads as: ${queryHints(this.parsed).join(' · ')}</span></p>`;
    return html`<p class="qhints" id=${id} data-testid=${id}>${icon}<span>Tip: “quotes” for an exact phrase, -word to leave a word out, OR between words for either.</span></p>`;
  }

  /**
   * "Did you mean" (D13): each suggestion a button; a search or a filter cleared, with progress.
   * `searchesOnly`: the every-listing-hidden panel lists every filter itself, so it leaves the
   * filter suggestion out.
   */
  private renderDidYouMean(searchesOnly = false) {
    const list = searchesOnly ? this.didYouMean.filter((d) => !d.filters_patch) : this.didYouMean;
    if (!list.length) return nothing;
    return html`<div class="dym" data-testid="jobs-did-you-mean" role="group" aria-label="Did you mean">
      <span class="dym-h">Did you mean:</span>
      ${list.map((d) => {
        const busy = this.searching || this.refiltering;
        return html`<button
          type="button"
          class="btn sm"
          aria-disabled=${busy ? 'true' : 'false'}
          aria-busy=${busy && this.dymPressed === d ? 'true' : 'false'}
          @click=${() => {
            if (!busy) void this.useSuggestion(d);
          }}
        >
          ${busy && this.dymPressed === d ? html`<span class="spin" aria-hidden="true"></span>` : html`<sl-icon name=${d.filters_patch ? 'funnel' : 'search'} aria-hidden="true"></sl-icon>`}${didYouMeanLabel(d)}
        </button>`;
      })}
    </div>`;
  }

  /**
   * Where the user can work, under the results: with nothing saved, which profile place the regions
   * come from (fix-d), with Change opening Preferences there; or, when it is unknown and a listing
   * names a place restriction, a prompt to add it (D3 hint).
   */
  private renderRegionsHint() {
    const hiding = this.active.some((a) => a.kind === 'eligibility');
    const notice = this.searched ? regionsNotice(this.regionsInUse, hiding, this.regionLabel) : '';
    if (notice) {
      return html`<p class="hint info regions-hint" data-testid="jobs-regions-notice">
        <sl-icon name="geo-alt" aria-hidden="true"></sl-icon><span>${notice}</span>
        <button type="button" class="link-btn" aria-haspopup="dialog" aria-label="Change where you can work" @click=${(e: Event) => void this.openPrefs(e, 'regions')}>Change</button>
      </p>`;
    }
    if (!regionsUnknown(this.rs.results, this.savedPrefs, this.inferred)) return nothing;
    return html`<p class="hint regions-hint" data-testid="jobs-regions-hint">
      <sl-icon name="geo-alt" aria-hidden="true"></sl-icon><span><button type="button" class="link-btn" aria-haspopup="dialog" @click=${(e: Event) => void this.openPrefs(e, 'regions')}>Add where you can work in Preferences</button> to hide jobs you can't apply to.</span>
    </p>`;
  }

  private renderRefilterError() {
    const e = this.refilterError;
    if (!e) return nothing;
    return html`<div class="fb-err refilter-err" role="alert" data-testid="jobs-refilter-error">
      <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon><span>${e.message}</span>
      ${e.stale
        ? nothing
        : html`<button type="button" class="btn sm" @click=${() => {
            this.cancelMore();
            void this.refilter();
          }}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button>`}
    </div>`;
  }

  /** "N shown · M hidden by your filters" across every page, and Load more while there is more (D25). */
  private renderLoadMore() {
    if (!this.searched || this.rerank.kind === 'step' || (!this.rs.results.length && !this.filtered.length)) return nothing;
    const counts = countsLine({ shown: this.rs.results.length, hidden: this.filtered.length });
    const busy = this.more.busy;
    return html`<div class="load-more" data-testid="jobs-load-more-wrap">
      <span class="counts" data-testid="jobs-totals">${counts}</span>
      ${this.hasMore || busy || this.more.error
        ? html`${busyButton(this.more, {
            testid: 'jobs-load-more',
            tutorial: 'jobs-load-more',
            label: 'Load more results',
            busyLabel: this.moreLead || 'Loading more results…',
            icon: 'arrow-down',
            size: 'sm',
            cancellable: false,
            retry: false,
            disabled: (!this.hasMore && !busy) || this.refiltering,
            title: this.refiltering ? 'Wait until the filters are applied' : undefined,
            onRun: () => this.loadMore(),
          })}${busy ? html`<button type="button" class="btn ghost sm" data-testid="jobs-load-more-cancel" aria-label="Cancel Load more results" @click=${() => this.userCancelMore()}>Cancel</button>` : nothing}${!busy && this.more.error && !this.moreStale ? html`<button type="button" class="btn sm" data-testid="jobs-load-more-retry" @click=${() => {
                void this.loadMore();
                void this.focusLoadMore();
              }}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button>` : nothing}`
        : nothing}
    </div>`;
  }

  private renderAlso() {
    const links = this.also;
    if (!links.length) return html`<nav class="also" data-testid="jobs-also" aria-label="Also search on" hidden></nav>`;
    const safe = links.filter((l) => isHttp(l.url));
    const search = safe.filter((l) => l.access === 'search');
    const browse = safe.filter((l) => l.access !== 'search');
    const link = (l: AlsoLink) =>
      html`<a
        href=${l.url}
        target="_blank"
        rel="noopener noreferrer"
        data-testid="jobs-also-link"
        data-portal-id=${l.id}
        title=${l.tutorial ? 'Demo link from the tutorial: it is not opened' : nothing}
        @click=${l.tutorial ? (e: Event) => this.demoLink(e, l) : nothing}
        >${l.name}<sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon><span class="sr">${l.tutorial ? ' (demo link, not opened)' : ' (opens in a new tab)'}</span></a
      >`;
    return html`<nav class="also" data-testid="jobs-also" data-tutorial="jobs-also" aria-label="Also search on">
      <span class="label">${search.length ? 'Also search on…' : 'Also browse…'}</span>
      ${search.map(link)}
      <a href="#settings-sources" data-testid="jobs-also-choose" data-tutorial="jobs-also-choose">Choose portals</a>
      ${browse.length
        ? html`<details class="disclosure" @toggle=${(e: Event) => {
            if ((e.currentTarget as HTMLDetailsElement).open) tutorialSignal('jobs:also-expanded');
          }}><summary data-testid="jobs-also-more" data-tutorial="jobs-also-more">${browse.length} more portal${browse.length === 1 ? '' : 's'} to browse</summary><div class="also-more">${browse.map(link)}</div></details>`
        : nothing}
    </nav>`;
  }

  private renderShortlist() {
    const items = this.shortlist;
    let body: unknown;
    if (items === null && this.shortlistError) {
      body = html`<hud-error variant="banner" no-dismiss heading="Couldn't load Saved" message=${this.shortlistError} @hud-retry=${() => void this.loadShortlist()}></hud-error>`;
    } else if (items === null) body = html`<div class="empty" aria-busy="true">Loading Saved…</div>`;
    else if (!items.length)
      body = html`<div class="empty">Press Save on a result to keep it here.
        <div class="actions"><button type="button" class="btn sm" @click=${() => this.queryInput.focus()}><sl-icon name="search" aria-hidden="true"></sl-icon>Search jobs</button></div></div>`;
    else body = items.map((l) => this.renderRow(l, { shortlist: true }));
    return html`<section class="panel" aria-labelledby="h-saved">
      <header class="panel-head"><h2 class="panel-title" id="h-saved">Saved${items?.length ? html` <sl-badge variant="neutral" pill>${items.length}</sl-badge>` : nothing}</h2></header>
      <div data-testid="jobs-shortlist">${body}</div>
    </section>`;
  }

  private renderDialog() {
    const q = this.ssQuery;
    const summary = q ? [`“${q.q}”`, q.location ?? '', q.remote_only ? 'remote only' : ''].filter(Boolean).join(' · ') : '';
    return html`<dialog
      class="dlg"
      data-testid="save-search-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ss-title"
      aria-describedby="ss-desc"
      @keydown=${(e: KeyboardEvent) => this.onDialogKey(e)}
      @cancel=${(e: Event) => {
        e.preventDefault();
        this.closeSaveSearch();
      }}
    >
      <form novalidate autocomplete="off" @submit=${(e: Event) => void this.saveSearch(e)}>
        <header class="dlg-head">
          <h2 class="dlg-title" id="ss-title">Save this search</h2>
          <button type="button" class="btn ghost icon-only sm dlg-close" data-testid="ss-close" aria-label="Close Save this search" title="Close" @click=${() => this.closeSaveSearch()}>
            <sl-icon name="x-lg" aria-hidden="true"></sl-icon>
          </button>
        </header>
        <div class="dlg-body">
          <hud-coach-inline></hud-coach-inline>
          <p class="q" data-testid="ss-query">${summary}</p>
          <p class="hint" id="ss-desc">
            It runs on its own; only the search words are sent.<hud-info-tip
              in-modal
              label="About saved searches"
              text="It runs on its own on the schedule below and the bell tells you about new listings that match. Only the search words are sent to the job sites."
            ></hud-info-tip>
          </p>
          <div class="field">
            <sl-select id="ss-interval" data-testid="ss-interval" label="Check every" value="24" hoist>
              <sl-option value="1">1 hour</sl-option>
              <sl-option value="6">6 hours</sl-option>
              <sl-option value="12">12 hours</sl-option>
              <sl-option value="24">24 hours</sl-option>
              <sl-option value="72">3 days</sl-option>
              <sl-option value="168">7 days</sl-option>
            </sl-select>
          </div>
          <div class="field">
            <label class="field-label" for="ss-min">Notify me about new listings scoring at least</label>
            <input
              type="number"
              id="ss-min"
              class="field-input"
              data-testid="ss-min"
              min="0"
              max="100"
              step="1"
              value="60"
              inputmode="numeric"
              aria-describedby="ss-min-hint"
              aria-invalid=${this.ssError && !this.ssError.retry ? 'true' : 'false'}
            />
            <p class="field-help" id="ss-min-hint">0–100 match score (60 is a good start; 0 tells you about every new listing).</p>
          </div>
          ${this.ssError
            ? html`<div class="field-error" data-testid="ss-error" role="alert">
                <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon><span>${this.ssError.message}</span>
                ${this.ssError.retry ? html`<button type="button" class="btn sm" data-testid="ss-retry" @click=${() => void this.saveSearch()}>Retry</button>` : nothing}
              </div>`
            : nothing}
        </div>
        <footer class="dlg-foot">
          <button type="button" class="btn ghost" data-testid="ss-cancel" @click=${() => this.closeSaveSearch()}>Cancel</button>
          <button type="submit" class="btn primary" data-testid="ss-save" ?disabled=${this.ssBusy} aria-busy=${this.ssBusy ? 'true' : 'false'}>
            ${this.ssBusy ? html`<span class="spin" aria-hidden="true"></span>Saving…` : html`<sl-icon name="bookmark" aria-hidden="true"></sl-icon>Save search`}
          </button>
        </footer>
      </form>
    </dialog>`;
  }

  override render() {
    // Round 10 (round-9 W4): the searching line above the skeletons has the time; the status line
    // only tells screen readers, once, that the search started (visually hidden).
    const status = this.searching
      ? html`<span class="sr">Searching your job portals and watchlist…</span>`
      : this.status === INTRO
        ? html`${INTRO_SHORT}<hud-info-tip label="About Jobs search" text=${INTRO}></hud-info-tip>`
        : this.status;
    const learned = this.ranking === 'learned';
    const n = this.rs.results.length;
    return html`<section aria-labelledby="jobs-h1">
      <div class="stage-head"><h1 id="jobs-h1" tabindex="-1">${stage.label}</h1><hud-learn-this area="jobs"></hud-learn-this></div>
      <hud-tutorial-nudge area="jobs"></hud-tutorial-nudge>
      ${sandbox.active.get() ? nothing : html`<hud-index-status
            data-testid="jobs-index"
            @index-state=${(e: CustomEvent<{ empty: boolean }>) => (this.indexEmpty = e.detail.empty)}
            @index-refreshed=${() => this.onIndexRefreshed()}
          ></hud-index-status>`}
      <form class="bar" autocomplete="off" @submit=${(e: Event) => void this.search(e)}>
        <label class="sr" for="jobs-query">Search jobs</label>
        <input
          id="jobs-query"
          class="q"
          data-testid="jobs-query"
          data-tutorial="jobs-query"
          aria-describedby=${this.hintsId() ?? nothing}
          maxlength="200"
          placeholder="What are you looking for? e.g. senior frontend react typescript"
          .value=${this.q}
          @input=${(e: Event) => (this.q = (e.target as HTMLInputElement).value)}
        />
        <label class="sr" for="jobs-location">Location (optional)</label>
        <input id="jobs-location" class="loc" data-testid="jobs-location" data-tutorial="jobs-location" maxlength="100" placeholder="Location (optional)" .value=${this.location} @input=${(e: Event) => (this.location = (e.target as HTMLInputElement).value)} />
        <div class="bar-actions">
        <sl-switch data-testid="jobs-remote" data-tutorial="jobs-remote" ?checked=${this.remoteOnly} @sl-change=${(e: Event) => (this.remoteOnly = (e.target as HTMLInputElement).checked)}>Remote only</sl-switch>
        <button type="submit" class="btn primary" data-testid="jobs-search" data-tutorial="jobs-search" aria-busy=${this.searching ? 'true' : 'false'} aria-disabled=${this.searching ? 'true' : 'false'}>
          ${this.searching ? html`<span class="spin" aria-hidden="true"></span>Searching…` : html`<sl-icon name="search" aria-hidden="true"></sl-icon>Search`}
        </button>
        ${this.searching ? html`<button type="button" class="btn ghost" data-testid="jobs-cancel" @click=${() => this.cancelSearch()}>Cancel</button>` : nothing}
        <button type="button" class="btn" data-testid="jobs-save-search" data-tutorial="jobs-save-search" title="Run this search on its own and get a notification when new matches appear" @click=${() => this.openSaveSearch()}>
          <sl-icon name="bookmark" aria-hidden="true"></sl-icon>Save this search
        </button>
        </div>
      </form>
      ${this.renderHints()}
      <hud-jobs-filters
        .filters=${this.quick}
        .active=${this.active}
        .prefs=${this.savedPrefs}
        .options=${this.filterOptions}
        .busy=${this.refiltering}
        .error=${this.filterError}
        .regionLabel=${this.regionLabel}
        @filters-change=${(e: CustomEvent<FiltersChange>) => this.onFilters(e.detail)}
        @prefs-saved=${(e: CustomEvent<{ preferences: JobPreferences }>) => this.onFiltersSaved(e.detail.preferences)}
        @edit-prefs=${(e: Event) => void this.openPrefs(e)}
      ></hud-jobs-filters>
      <p class="status hint" data-testid="jobs-status" role="status" aria-live="polite">${status}</p>
      ${this.renderIndexFresh()}
      ${this.renderSearchError()} ${this.renderAlso()}
      <div class="grid">
        <section class="panel" aria-labelledby="h-results">
          <header class="panel-head"><h2 class="panel-title" id="h-results" tabindex="-1">
            Results${n ? html` <sl-badge variant="neutral" pill>${n}</sl-badge>` : nothing}
            <span
              class="ranking ${learned ? 'learned' : ''}"
              data-testid="jobs-ranking"
              data-tutorial="jobs-ranking"
              ?hidden=${this.ranking === null}
              title=${learned
                ? 'Ranked by a model learned from your feedback (it beat your weights on your newest feedback). Turn it off in Settings → Preferences.'
                : 'Ranked by your weights from Settings → Preferences.'}
            >${learned ? 'Learned ranking' : 'Your weights'}</span>
          </h2></header>
          <div class="tools">
            <sl-tooltip trigger="hover" content="Change hard filters and weights here; the results update when you save"
              ><button type="button" class="btn sm" data-testid="jobs-prefs-open" data-tutorial="jobs-prefs-open" aria-haspopup="dialog" @click=${(e: Event) => void this.openPrefs(e)}>
                <sl-icon name="sliders" aria-hidden="true"></sl-icon>Preferences${this.prefsDraft && !this.prefsOpen
                  ? html`<span class="prefs-unsaved" data-testid="jobs-prefs-unsaved"> · unsaved changes</span>`
                  : nothing}
              </button></sl-tooltip
            >
            <sl-radio-group
                class="sort"
                size="small"
                name="jobs-sort"
                label="Sort"
                data-testid="jobs-sort"
                data-tutorial="jobs-sort"
                .value=${this.sort}
                @sl-change=${(e: Event) => {
                  this.sort = (e.target as HTMLElement & { value: string }).value as SortKey;
                  void this.updateComplete.then(() => tutorialSignal('jobs:sorted'));
                }}
              >
                <sl-radio-button value="fit">Best match</sl-radio-button>
                <sl-radio-button value="date">Newest</sl-radio-button>
              </sl-radio-group>
            ${this.renderNewChip()}
            <button type="button" class="btn sm" data-testid="jobs-build-selected" data-tutorial="jobs-build-selected" ?disabled=${!this.selected.size} @click=${() => void this.buildSelected()}>
              <sl-icon name="hammer" aria-hidden="true"></sl-icon>${this.selected.size ? `Build selected (${this.selected.size})` : 'Build selected'}
            </button>
          </div>
          <p class="hint weights" id="prefs-weights-hint">
            Score uses your weights:
            <button type="button" class="link-btn" data-testid="jobs-weights-edit" aria-haspopup="dialog" @click=${(e: Event) => void this.openPrefs(e)}>change them in Preferences</button> ·
            <a href="#settings-learning" data-testid="jobs-learning-link" data-tutorial="jobs-learning-link">see what it learned</a><hud-info-tip
              label="About the match score"
              text="The match score weighs each signal by your ranking weights (0 = ignore, 1 = most): change them in Preferences. Save, Dismiss and Pipeline moves teach it your taste: see what it learned."
            ></hud-info-tip>
          </p>
          ${this.offerShow
            ? html`<hud-rerank-offer @offer-answered=${(e: CustomEvent<{ answer: string }>) => void this.offerAnsweredBy(e.detail.answer)}></hud-rerank-offer>`
            : nothing}
          ${this.renderRegionsHint()} ${this.renderRefilterError()} ${this.renderRerank()} ${this.renderFilteredBar()}
          <div class="hidden-box" id="jobs-hidden" data-testid="jobs-hidden" role="region" aria-label="Listings hidden by your preferences" ?hidden=${!this.filtered.length || !this.showHidden}>
            ${this.filtered.length && this.showHidden ? html`<div class="sub" tabindex="-1">Hidden by your preferences</div>${this.filtered.map((f) => this.renderHiddenRow(f))}` : nothing}
          </div>
          <div class="hidden-box" id="jobs-dismissed" data-testid="jobs-dismissed" role="region" aria-label="Dismissed listings" ?hidden=${!this.rs.dismissed.length || !this.showDismissed}>
            ${this.rs.dismissed.length && this.showDismissed
              ? html`<div class="sub">Dismissed (press Restore to bring one back)</div>${this.rs.dismissed.map((l) => this.renderRow(l))}`
              : nothing}
          </div>
          ${this.renderGotoListing()}
          <div
            id="jobs-results"
            data-testid="jobs-results"
            data-tutorial="jobs-results"
            tabindex="-1"
            aria-busy=${this.searching || this.refiltering ? 'true' : 'false'}
            data-stale=${this.isStale() ? 'true' : nothing}
            aria-keyshortcuts="j k"
            aria-describedby="jobs-feed-keys"
            @keydown=${(e: KeyboardEvent) => void this.onFeedKey(e)}
          >${this.renderResults()}</div>
          <p class="sr" id="jobs-feed-keys">In the results, j and k move to the next and previous listing; Enter on a listing opens Why this ranks.</p>
          ${this.rerank.kind === 'step' ? nothing : this.renderFeedMore()} ${this.renderLoadMore()}
        </section>
        <div>${this.renderShortlist()}</div>
      </div>
      ${this.undo
        ? html`<div
            class="undo-toast"
            data-testid="feedback-toast"
            role="status"
            @mouseenter=${() => (this.undoHover = true)}
            @mouseleave=${() => (this.undoHover = false)}
            @keydown=${(e: KeyboardEvent) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                this.closeUndo(true);
              }
            }}
          >
            <span class="msg">${this.undo.message}</span>
            <button
              type="button"
              class="btn sm primary"
              data-testid="feedback-undo"
              data-tutorial="feedback-undo"
              @click=${() => {
                const t = this.undo;
                this.closeUndo(false);
                t?.undo();
              }}
            ><sl-icon name="arrow-counterclockwise" aria-hidden="true"></sl-icon>Undo</button>
            <sl-tooltip trigger="hover" content="Close"><button type="button" class="btn ghost sm icon-only" aria-label="Close" @click=${() => this.closeUndo(true)}><sl-icon name="x-lg" aria-hidden="true"></sl-icon></button></sl-tooltip>
          </div>`
        : nothing}
      ${this.renderDialog()} ${this.renderPrefsDrawer()}
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-stage-jobs': HudStageJobs;
  }
}
