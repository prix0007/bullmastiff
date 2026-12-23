import { assistantContext, assistantOpen, assistantSide, setAssistantItem } from '../../lib/assistant-context';
import { noteBrowser } from '../../lib/browser-name';
import { serveGoto, type GotoTarget } from '../../lib/goto';
import { markOnly, setUnsaved, unsavedItems } from '../../lib/assistant-unsaved';
import { css, html, nothing, type PropertyValues, type TemplateResult } from 'lit';
import { demoChip } from '../../lib/tutorial-chip';
import { customElement, query, state } from 'lit/decorators.js';
import { keyed } from 'lit/directives/keyed.js';
import { repeat } from 'lit/directives/repeat.js';
import { api, isAbort, urls, type AppStatus, type Application, type BuildOptions, type BuildState, type Keyword, type MissionsDoc, type PagesOption, type ParsedLinks, type ResumeDefaultsDoc, type Run, type SectionsOption, type Stats } from '../../api';
import { canTurnOff, cleanOptions, fitSummary, optionsLabel, SECTION_KEYS, SECTION_LABELS, sameOptions, withSection, type SectionKey } from '../../lib/build-options';
import { RebuildAll, rebuildAllText, type RebuildAllState } from './rebuild-all';
import {
  ACTIVE_STAGES,
  DAYS,
  DEFAULT_FILTER,
  PAGE,
  Q_MAX,
  SORTS,
  clearFilters,
  decodeFilter,
  filterChips,
  filterFromAssistant,
  filterHash,
  filterMissions,
  filterSummary,
  isAll,
  loadFlag,
  loadStoredFilter,
  onlyStage,
  rebuildAllLabel,
  rebuildAllTip,
  removeChip,
  sameFilter,
  showAll,
  showingText,
  showsArchived,
  stageCounts,
  storeFilter,
  storeFlag,
  toggleArchived,
  toggleStage,
  type ChipKey,
  type MissionFilter,
  type MissionSort,
} from './missions-filter';
import { missionsFilterStyles } from './missions-filter-styles';
import { controlStyles } from '../../components/styles';
import { formStyles } from '../../components/form-styles';
import { announce } from '../../lib/announce';
import { inSandbox } from '../../lib/sandbox-events';
import { ago } from '../../lib/format';
import { gmailTag } from '../../lib/tracking-model';
import { shortcut } from '../../lib/keys';
import { toasts } from '../../lib/toast';
import { emit, HUD_EVENTS } from '../../lib/events';
import { isActiveRun, runs as runStore } from '../../lib/runs';
import { panelStyles } from '../../components/stage-styles';
import { widthPct } from '../../lib/style-props';
import { isHttpUrl } from '../../lib/href';
import { StageElement } from '../stage-element';
import { atsTone, batchCountText, fmtDur, statusLabel, funnelView, guessJobName, intelRows, JOB_PLACEHOLDER, jobFieldHint, launchPlan, lineEditorLabel, missionBuilding, outputName, pct, staleText, stepOf, type InputMode } from './resumes-model';
import type { HudGenerator } from './hud-generator';
import './hud-generator';
import type { HudApplyCard } from './hud-apply-card';
import './hud-apply-card';
import type { HudApplyDetails } from './hud-apply-details';
import './hud-apply-details';
import { applySession, applyStore } from '../../lib/apply-store';
import { SignalController } from '../../lib/signal-controller';
import { menuAuto, sessionLive, shortDate } from './apply-model';
import { GENERATORS } from './generator-model';
import type { DocKind } from '../../api';
import { EMPTY, profileIsEmpty, type ProfileCounts } from '../../lib/empty-states';
import '../../components/hud-chip';
import '../../components/hud-confirm-delete';
import '../../components/hud-error';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/badge/badge.js';
import stage from './stage';
import '../../tutorials/hud-learn-this';
import { sandbox } from '../../tutorials/sandbox';
import { tutorialSignal } from '../../tutorials/signals';
import { DEMO_PDF } from '../../tutorials/demo-data/resumes';
import { replaceHash, resumesRoute, type DocumentOpener } from '../../lib/deep-links';
import type { HudDocuments } from './documents/hud-documents';
import './documents/hud-documents';
import '@shoelace-style/shoelace/dist/components/radio-group/radio-group.js';
import '@shoelace-style/shoelace/dist/components/radio-button/radio-button.js';
import '@shoelace-style/shoelace/dist/components/switch/switch.js';
import '@shoelace-style/shoelace/dist/components/dialog/dialog.js';
import '../../components/hud-info-tip';
import './hud-jd-view';
import { downloadName, renameStep, type RenameEvent, type RenameState } from './rename-model';
import { checkCompany, checkRole, companyLabel, headlineOriginLine, roleLabel, summaryOriginLine } from './company-model';
import '@shoelace-style/shoelace/dist/components/dropdown/dropdown.js';
import '@shoelace-style/shoelace/dist/components/menu/menu.js';
import '@shoelace-style/shoelace/dist/components/menu-item/menu-item.js';
import '@shoelace-style/shoelace/dist/components/menu-label/menu-label.js';
import '@shoelace-style/shoelace/dist/components/divider/divider.js';

const STATUSES: AppStatus[] = ['generated', 'applied', 'interview', 'offer', 'rejected', 'archived'];
const SCAN_DEBOUNCE_MS = 350;
/** missions-filter (D3): the search applies this long after the last key. */
const SEARCH_DEBOUNCE_MS = 200;
const DENSE_KEY = 'bullmastiff.missions.compact';
/** Cards added per frame after a filter change (D7): each card's Shoelace parts cost about 3 ms. */
const PAINT_CHUNK = 4;
const MISSIONS_HASH = /^#\/?resumes(\?|$)/;
/** The filter a fresh Missions view starts with (D6): the hash, then storage, then the default. */
const initialFilter = (): MissionFilter => decodeFilter(typeof location === 'undefined' ? '' : location.hash) ?? loadStoredFilter() ?? { ...DEFAULT_FILTER, stages: [...DEFAULT_FILTER.stages] };
const REFRESH_MS = 15_000;

const MODES: Record<InputMode, { label: string; placeholder: string; sub: string }> = {
  jd: { label: 'Job description', placeholder: 'Paste the full job description here...', sub: 'keyword match before build' },
  brief: {
    label: 'Describe the resume you want',
    placeholder:
      'Describe the resume to build, e.g. "Backend-leaning resume for platform roles: emphasize Node.js, Go, Rust and Docker, 1 page." It only picks and orders what is already in your profile.',
    sub: 'skills recognized in your brief',
  },
};

interface ScanResult {
  match_pct: number;
  claim_pct: number;
  total_terms: number;
  matched: Keyword[];
  cut: Keyword[];
  gaps: Keyword[];
}

interface DocLineX {
  id: string;
  text: string;
  raw?: string;
  section?: string;
  overridden?: boolean;
}

interface ReportX {
  from_brief?: boolean;
  stale_overrides?: string[];
  /** Non-blocking notes from the build (e.g. the profile has no work experience yet). */
  warnings?: string[];
  confidence?: Array<{ surface: string; confidence: number; level: string; evidence?: string }>;
  rounds?: Array<{ round: number; label: string; score: number; best?: boolean }>;
}

interface LaunchError {
  message: string;
  pasteJd: boolean;
  job: string;
}

/** The PDF's file name as downloaded: it follows a renamed mission (mission-rename D6). */
const fileOf = (a: Application) => downloadName(a);
/** A tutorial's demo mission (design D37): it shows the served demo PDF, never a /pdf or /download route. */
const isDemo = (a: Application) => (a as Application & { tutorial?: boolean }).tutorial === true;
const pdfUrl = (a: Application) => (isDemo(a) ? `${DEMO_PDF}?v=${a.updated_ms}` : `${urls.pdf(a.id)}?v=${a.updated_ms}`);
const dlUrl = (a: Application) => (isDemo(a) ? DEMO_PDF : urls.download(a.id));
const viewSrc = (a: Application, toolbar = true) => `${pdfUrl(a)}#view=FitH&navpanes=0${toolbar ? '' : '&toolbar=0'}`;
/** q2-3 (polish F2): at or below this preview panel width, the header actions fold into More. */
const PREVIEW_TIGHT_PX = 480;
const PREVIEW_TIGHT_ASKING_PX = 560;
const SETTINGS_PROFILE = 'Settings → Profile';
const rep = (a: Application) => a.report as unknown as Omit<Application['report'], 'confidence' | 'rounds'> & ReportX;
/** gmail-match-company, jd-title-headline: the two header fields the one inline editor edits. */
type HeadField = 'company' | 'role';
type HeadMark = { id: string; text: string; title: string } | null;
const HEAD_FIELDS: Record<HeadField, {
  name: string;
  icon: string;
  tip: string;
  label: (a: Application) => { text: string; empty: boolean; mark: HeadMark };
  check: (raw: string, current: string | null | undefined) => { ok: true; value: string | null } | { ok: 'same' } | { ok: false; error: string };
}> = {
  company: {
    name: 'Company',
    icon: 'briefcase',
    tip: 'Gmail tracking uses it to match application emails to this mission. Empty clears it. Esc cancels.',
    label: (a) => {
      const l = companyLabel(a);
      return { text: l.text, empty: l.empty, mark: l.guess ? { id: 'guess', text: 'guess', title: 'Guessed from the mission name' } : null };
    },
    check: (raw, cur) => {
      const c = checkCompany(raw, cur);
      return c.ok === true ? { ok: true, value: c.company } : c;
    },
  },
  role: {
    name: 'Role',
    icon: 'person-badge',
    tip: 'The role becomes the resume headline on the next build. Ranks your profile does not show are left out. Empty clears it. Esc cancels.',
    label: (a) => {
      const l = roleLabel(a);
      return { text: l.text, empty: l.empty, mark: l.ai ? { id: 'ai', text: 'AI', title: 'Read from the job description by Claude' } : null };
    },
    check: (raw, cur) => {
      const c = checkRole(raw, cur);
      return c.ok === true ? { ok: true, value: c.role } : c;
    },
  },
};
const docOf = (a: Application) => (a.report?.document ?? []) as unknown as DocLineX[];

const kwChips = (groups: Array<[string, Keyword[] | undefined]>, empty: string): TemplateResult => {
  const items = groups.flatMap(([tone, list]) => (list ?? []).map((k) => ({ tone, k })));
  if (!items.length) return html`<span class="none">${empty}</span>`;
  return html`${items.map(({ tone, k }) => html`<hud-chip class="chip" tone=${tone} title="${k.term} · ×${k.count} in JD">${k.surface}${k.count > 1 ? html`<small>×${k.count}</small>` : nothing}</hud-chip>`)}`;
};

/**
 * Resumes: the command bar (job link, Paste JD, Describe resume, Attach .txt), Missions with the
 * in-flight builds, Intel, the ATS score and skill confidence of the open mission, the large PDF
 * preview with full screen and new tab, and the click-to-edit text with undoable per-resume edits.
 * The open resume is the global assistant's context (add-assistant 7.1; the header Assistant button
 * and ⌘/Ctrl J open it, remove-ask-claude-entry-points).
 */
@customElement('hud-stage-resumes')
export class HudStageResumes extends StageElement {
  static override styles = [
    StageElement.styles,
    controlStyles,
    panelStyles,
    formStyles,
    missionsFilterStyles,
    css`
      :host {
        container-type: inline-size;
      }
      /* desktop-security-hardening D4: why Auto-apply is off on this board, under the disabled item. */
      .apply-auto-note {
        display: flex;
        gap: var(--sp-2);
        align-items: flex-start;
        max-width: 18rem;
        padding: var(--sp-1) var(--sp-4) var(--sp-2);
        font-size: var(--fs-sm);
        line-height: 1.4;
        color: var(--muted);
      }
      .apply-auto-note sl-icon {
        flex: none;
        margin-top: 0.15em;
      }
      .head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-3) var(--sp-6);
        margin-bottom: var(--sp-4);
      }
      .head h1 {
        margin: 0;
      }
      /* add-documents-library (D1): Missions | Documents, between the heading and Learn this. */
      .view-switch {
        margin-right: auto;
      }
      @media (max-width: 599px) {
        .view-switch {
          order: 3;
          flex: 1 0 100%;
          margin-right: 0;
        }
        .view-switch sl-radio-button {
          flex: 1 1 0;
        }
        .view-switch::part(button-group) {
          display: flex;
          width: 100%;
        }
      }
      .command[hidden],
      .main[hidden] {
        display: none;
      }
      /* A Shoelace control named by its label, the label visually hidden (status, Resume view). */
      .label-sr::part(form-control-label) {
        position: absolute;
        width: 1px;
        height: 1px;
        margin: 0;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      /* Icons are decoration: a hit lands on the button itself (the tutorials' coach-mark probe). */
      .btn sl-icon {
        pointer-events: none;
      }
      .command {
        margin-bottom: var(--sp-4);
      }
      /* Launch stays on the job-link row at every width (audit round 5, T1). */
      .cmd-row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        gap: var(--sp-2);
      }
      .cmd-row input {
        min-width: 0;
        min-height: var(--ctl-lg);
      }
      .cmd-row .btn {
        min-height: var(--ctl-lg);
      }
      .cmd-tools {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-top: var(--sp-2);
      }
      /* Paste JD · Describe · Attach: one segmented group; the open one shows the expanded state. */
      .seg {
        display: inline-flex;
        flex-wrap: nowrap;
      }
      .seg .btn {
        border-radius: 0;
      }
      .seg .btn:first-child {
        border-start-start-radius: var(--radius);
        border-end-start-radius: var(--radius);
      }
      .seg .btn:last-child {
        border-start-end-radius: var(--radius);
        border-end-end-radius: var(--radius);
      }
      /* Joined: one shared edge between neighbours, drawn in the accent when either side is active. */
      .seg .btn + .btn {
        border-inline-start-width: 0;
      }
      .seg .btn + .btn:hover,
      .seg .btn + .btn[aria-expanded='true'] {
        box-shadow: -1px 0 0 var(--accent);
      }
      .seg .btn:hover,
      .seg .btn:focus-visible,
      .seg .btn[aria-expanded='true'] {
        position: relative;
        z-index: 1;
      }
      .seg .short {
        display: none;
      }
      @container (max-width: 700px) {
        .seg {
          display: flex;
          width: 100%;
        }
        .seg .btn {
          flex: 1 1 auto;
          min-width: 0;
          padding-inline: var(--sp-1);
        }
        .seg .btn sl-icon {
          display: none;
        }
        .seg .long {
          display: none;
        }
        .seg .short {
          display: inline;
        }
      }
      .cmd-tools .keys {
        margin-left: auto;
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-3);
      }
      /* p2-16: keyboard hints mean nothing on a touch screen. */
      @media (hover: none) {
        .cmd-tools .keys {
          display: none;
        }
      }
      kbd {
        font: var(--fs-xs) var(--font);
        border: 1px solid var(--line-2);
        border-bottom-width: 2px;
        padding: 0 var(--sp-1);
        border-radius: var(--radius-sm);
      }
      .expander {
        margin-top: var(--sp-3);
        padding-top: var(--sp-3);
        border-top: var(--border);
      }
      .jd-grid {
        display: grid;
        grid-template-columns: minmax(0, 3fr) minmax(220px, 2fr);
        gap: var(--sp-4);
      }
      .jd-side {
        display: grid;
        align-content: start;
        gap: var(--sp-3);
      }
      .jd-side .field + .field {
        margin-top: 0;
      }
      /* The launch error sits under the link row with its action (Paste JD instead). */
      #launch-error {
        flex-wrap: wrap;
        gap: var(--sp-2);
        margin-top: var(--sp-2);
        font-size: var(--fs-sm);
      }
      .scanline {
        display: flex;
        flex-wrap: wrap;
        align-items: baseline;
        gap: var(--sp-2);
        margin: var(--sp-2) 0;
      }
      .big {
        font-size: var(--fs-xl);
        font-weight: var(--fw-strong);
        font-variant-numeric: tabular-nums;
      }
      .chips {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-1);
      }
      /* The count is on the type scale (audit round 4, S11). */
      .chips small {
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      .none {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .batch-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2) var(--sp-3);
      }
      .batch-head .batch-help {
        flex-basis: 100%;
      }
      .batch-head hud-chip {
        max-width: 100%;
        min-width: 0;
      }
      .batch-list {
        display: grid;
        gap: var(--sp-1);
        margin-top: var(--sp-2);
        max-height: 240px;
        overflow: auto;
      }
      .batch-item {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        min-height: var(--ctl-sm);
        margin: 0;
        text-transform: none;
        letter-spacing: var(--track-tight);
        color: var(--text);
        font-size: var(--fs-sm);
      }
      .batch-item .bpath {
        color: var(--muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .batch-invalid {
        color: var(--bad);
        font-size: var(--fs-sm);
      }
      /* Three columns when there is room; the preview stays large (>= 600 x 600 at 1440). */
      .main {
        display: grid;
        gap: var(--sp-4);
        /* 256px: a card with a listing link keeps its notes field at least 24px wide (7.1 probe). */
        grid-template-columns: 256px minmax(0, 1fr);
        grid-template-areas: 'missions preview' 'insights preview';
        align-items: start;
      }
      @container (min-width: 1100px) {
        .main {
          grid-template-columns: 280px 240px minmax(0, 1fr);
          grid-template-areas: 'missions insights preview';
        }
      }
      /* p2-1: a narrow stage (a phone, or beside the assistant) stacks the JD and its fields. */
      @container (max-width: 700px) {
        .jd-grid {
          grid-template-columns: minmax(0, 1fr);
        }
      }
      @container (max-width: 700px) {
        .main {
          grid-template-columns: minmax(0, 1fr);
          grid-template-areas: 'missions' 'preview' 'insights';
        }
      }
      /* With the assistant open beside a narrow stage (its side panel, from 1024px), only the resume
         shows, as with the old chat dock: the assistant is there to discuss it (round 5, T1; 7.1;
         integration D1). Behind the phone's drawer the stage keeps its own layout. */
      @container (max-width: 700px) {
        :host([asking-side]) .main {
          grid-template-areas: 'preview';
        }
        :host([asking-side]) .c-missions,
        :host([asking-side]) .c-insights {
          display: none;
        }
      }
      .c-missions {
        grid-area: missions;
        min-width: 0;
      }
      .c-insights {
        grid-area: insights;
        min-width: 0;
      }
      /* ats-align D3: the ATS score and Skill confidence panels are compact (tokens only, this
         stage only): tighter padding and rhythm; chips keep their target size, focus rings stay. */
      .c-insights .panel {
        padding: var(--sp-3);
      }
      .c-insights .panel + .panel {
        margin-top: var(--sp-3);
      }
      .c-insights h2 {
        margin-bottom: var(--sp-2);
      }
      .c-insights .gauge {
        gap: var(--sp-1) var(--sp-3);
      }
      .c-insights dl.readouts {
        gap: var(--sp-0) var(--sp-2);
      }
      .c-insights .sub {
        margin: var(--sp-2) 0 var(--sp-1);
      }
      .c-insights .target {
        margin-top: var(--sp-2);
      }
      .c-insights .conf,
      .c-insights .round {
        gap: var(--sp-1) var(--sp-2);
      }
      .c-preview {
        grid-area: preview;
        min-width: 0;
      }
      .inflight {
        display: grid;
        gap: var(--sp-2);
        margin-bottom: var(--sp-2);
      }
      .pending {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        gap: var(--sp-1) var(--sp-2);
        align-items: center;
        width: 100%;
        padding: var(--sp-2);
        border: 1px dashed var(--accent);
        border-radius: var(--radius);
        background: var(--panel-2);
        color: var(--text);
        font: var(--fs-sm) / var(--lh-tight) var(--font);
        text-align: left;
        cursor: pointer;
      }
      .pending:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .pending .spin {
        color: var(--accent);
      }
      /* The same 2-line title as a built mission (audit round 5, T7). */
      .pending .pj {
        display: -webkit-box;
        font-weight: var(--fw-strong);
        overflow: hidden;
        overflow-wrap: anywhere;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
      }
      .pending .pt {
        color: var(--muted);
        font-variant-numeric: tabular-nums;
      }
      .pending .ps {
        grid-column: 1 / -1;
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      .missions {
        display: grid;
        gap: var(--sp-2);
      }
      .mcard {
        display: grid;
        gap: var(--sp-1);
        padding: var(--sp-2);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
        cursor: pointer;
      }
      .mcard:hover {
        border-color: var(--line-2);
        background: var(--panel-3);
      }
      .mcard.active {
        border-color: var(--accent);
      }
      /* The title is on its own row, up to 2 lines, and is the Open control (audit round 4, S9). */
      .mcard .job {
        display: -webkit-box;
        min-width: 0;
        min-height: var(--target-min);
        padding: 0;
        overflow: hidden;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        overflow-wrap: anywhere;
        border: 0;
        border-radius: var(--radius-sm);
        background: none;
        color: var(--text);
        font: var(--fw-strong) var(--fs-md) / var(--lh-tight) var(--font);
        text-align: left;
        cursor: pointer;
      }
      .mcard .job:hover {
        text-decoration: underline;
        text-underline-offset: 3px;
      }
      .mcard .job:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      /* track-applications-from-gmail: the last move came from an email (evidence in the tip). */
      .mcard .gmail-tag {
        display: inline-flex;
        align-items: center;
        padding-inline-start: var(--sp-2);
        border-radius: var(--radius-pill);
        background: var(--panel-3);
        color: var(--text);
        font-size: var(--fs-xs);
      }
      .mcard .ats {
        color: var(--ok);
        font-variant-numeric: tabular-nums;
      }
      .mcard .ats.mid {
        color: var(--accent);
      }
      .mcard .ats.low {
        color: var(--bad);
      }
      .mcard .dl {
        gap: var(--sp-1);
        padding-inline: var(--sp-1);
        font-variant-numeric: tabular-nums;
      }
      /* One row on every card, so cards in a list keep one height (audit round 5, T7): the status
         select shrinks before anything wraps. */
      /* no-hidden-text resumes-7: "From Gmail" did not fit beside the status and the % in a desktop
         column (it ran past the card), so it sits with the card's other tags below; this row keeps
         one line. */
      .mcard .meta {
        display: flex;
        flex-wrap: nowrap;
        align-items: center;
        gap: var(--sp-1);
        min-width: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      /* p2-11: the status and the % read as two values, not one. */
      .mcard .meta sl-select + .ats {
        margin-inline-start: var(--sp-1);
      }
      .mcard .meta > * {
        flex: none;
      }
      /* The status is the row's most important value: it never gives way (round 6 U5). */
      /* A small sl-select (polish G3): wide enough for "Interview" and "Archived", never shrinking. */
      .mcard .meta sl-select {
        flex: 0 0 auto;
        /* 116px: "Interview" fits, and so does the % in the 1024 card (q2-1). */
        width: calc(var(--sp-12) * 2 + var(--sp-4) + var(--sp-1));
      }
      /* The notes take what is left; with many tags the row wraps rather than squeezing them away. */
      .mcard input.notes {
        width: 100%;
        min-width: 0;
        min-height: var(--ctl-sm);
        height: var(--ctl-sm);
        padding: 0 var(--sp-2);
        font-size: var(--fs-sm);
      }
      /* q2-1 (polish F2): one row: the notes take what is left, then download, the optional listing
         link and delete, each at its own size. Tags have their own line below. In a narrow card the
         row wraps: the notes field is never squeezed to an empty box. */
      .mcard .row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .mcard .row > * {
        flex: none;
      }
      .mcard .row > input.notes {
        flex: 1 1 3.25rem;
        width: auto;
        min-width: 3.25rem;
      }
      /* no-hidden-text resumes-4 / detail-6: once it holds a note (saved or being typed) the field
         gets its own full-width line, never under 8rem (a 36px field showed five letters of a
         note); download, apply, the listing link and delete sit under it. */
      .mcard .row > input.notes:not(:placeholder-shown) {
        flex: 1 1 100%;
        min-width: 8rem;
      }
      /* F1 removed the legacy .tag (q9-2): counts in a heading are sl-badge, the score's job a hud-chip.
         Both keep their own case and spacing, not the h2's uppercase caps (text-transform inherits
         into their shadow roots). */
      h2 sl-badge,
      h2 hud-chip,
      #batch-count {
        text-transform: none;
        letter-spacing: normal;
        vertical-align: middle;
      }
      /* ats-align D1: the job name sits on its own line under "ATS score" and wraps (hud-chip wrap),
         so a long company is always read in full (no tooltip: nothing is hidden). */
      h2 .head-chip {
        flex-basis: 100%;
        max-width: 100%;
        min-width: 0;
      }
      .mcard .tags {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-1);
      }
      .mcard .row .push {
        margin-left: auto;
      }
      .mcard sl-badge sl-icon {
        margin-inline-end: var(--sp-1);
      }
      .funnel,
      .intel {
        display: grid;
        gap: var(--sp-1);
        font-size: var(--fs-sm);
      }
      .frow {
        display: grid;
        grid-template-columns: 80px minmax(0, 1fr) auto;
        gap: var(--sp-2);
        align-items: center;
      }
      /* no-hidden-text review: a long skill ("internationalization") wraps in its 80px column
         instead of running under the bar beside it. */
      .frow > :first-child {
        min-width: 0;
        overflow-wrap: anywhere;
        hyphens: auto;
      }
      .fbar {
        height: var(--sp-1);
        border-radius: var(--radius-pill);
        background: var(--line);
        overflow: hidden;
      }
      .fbar i {
        display: block;
        height: 100%;
        background: var(--muted);
      }
      .intel-item.common .fbar i {
        background: var(--accent);
      }
      .num {
        color: var(--muted);
        font-variant-numeric: tabular-nums;
      }
      .funnel-text {
        margin: 0;
        color: var(--text);
        font-variant-numeric: tabular-nums;
      }
      .gauge {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-4);
      }
      .gauge .v {
        font-size: var(--fs-3xl);
        font-weight: var(--fw-strong);
        font-variant-numeric: tabular-nums;
      }
      .gauge .v.ok {
        color: var(--ok);
      }
      .gauge .v.mid {
        color: var(--accent);
      }
      .gauge .v.low {
        color: var(--bad);
      }
      dl.readouts {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        gap: var(--sp-1) var(--sp-3);
        margin: 0;
        font-size: var(--fs-sm);
      }
      dl.readouts dt {
        color: var(--muted);
      }
      dl.readouts dd {
        margin: 0;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      /* ats-align D2: the Headline wraps to two lines; its tooltip has the full text. */
      dl.readouts dd.clamp {
        display: -webkit-box;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
        line-clamp: 2;
        overflow: hidden;
      }
      /* A clamped headline is read in full by keyboard too: it takes focus and its tooltip opens.
         The ring is drawn inside, so the clamp's overflow can't cut it off. */
      dl.readouts dd.clamp span[tabindex]:focus-visible {
        outline: var(--focus-outline);
        outline-offset: calc(var(--focus-width) * -1);
      }
      .target {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        margin-top: var(--sp-3);
        font-size: var(--fs-sm);
      }
      .target.ok {
        color: var(--ok);
      }
      .target.low {
        color: var(--accent);
      }
      .conf {
        display: grid;
        grid-template-columns: minmax(0, 1fr) 80px auto;
        gap: var(--sp-2);
        align-items: center;
        font-size: var(--fs-sm);
      }
      .lvl {
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      .round {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        gap: var(--sp-2);
        font-size: var(--fs-sm);
      }
      .round .best {
        color: var(--ok);
      }
      .preview-panel {
        position: relative;
        min-height: min(640px, calc(100dvh - 260px));
        padding: var(--sp-4);
      }
      .detail-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-bottom: var(--sp-2);
      }
      .detail-head .title {
        font-size: var(--fs-lg);
        font-weight: var(--fw-strong);
        cursor: text;
      }
      .detail-head .title-row {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        min-width: 0;
        max-width: 100%;
        overflow-wrap: anywhere;
      }
      .detail-head .rename-btn {
        min-width: 24px;
        min-height: 24px;
        flex-shrink: 0;
      }
      .detail-head form.rename {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        flex: 1 1 18rem;
        min-width: 0;
        max-width: 100%;
      }
      .detail-head .rename-input {
        flex: 1 1 12rem;
        min-width: 0;
        font-size: var(--fs-md);
        font-weight: var(--fw-strong);
      }
      .detail-head .rename-error {
        flex-basis: 100%;
        margin: 0;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        color: var(--bad);
        font-size: var(--fs-sm);
      }
      .detail-head .company-wrap,
      .detail-head .role-wrap {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1);
        max-width: 100%;
        min-width: 0;
      }
      /* no-hidden-text resumes-1 (D2, D3): a long company or role wraps inside the pane, from the
         start edge (a .btn is nowrap and centred, which spilled it out on both sides). */
      .detail-head .company-btn,
      .detail-head .role-btn {
        min-height: 24px;
        min-width: 24px;
        max-width: 100%;
        height: auto;
        padding-block: var(--sp-1);
        justify-content: flex-start;
        color: var(--muted);
        text-align: start;
        white-space: normal;
        overflow-wrap: anywhere;
      }
      .detail-head .company-btn sl-icon,
      .detail-head .role-btn sl-icon {
        flex: none;
      }
      .detail-head .company-btn.empty,
      .detail-head .role-btn.empty {
        font-style: italic;
      }
      .detail-head .field-mark {
        font-size: var(--fs-xs);
        color: var(--muted);
      }
      .detail-head .field-saved {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        font-size: var(--fs-xs);
        color: var(--ok);
      }
      .detail-head form.head-field {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        /* no-hidden-text resumes-8: the whole header line while open, so a long value can be read. */
        flex: 1 1 100%;
        min-width: 0;
        max-width: 100%;
      }
      .detail-head form.head-field .field-input {
        flex: 1 1 10rem;
        min-width: 0;
      }
      .detail-head form.head-field .field-error {
        flex-basis: 100%;
        margin: 0;
        color: var(--bad);
        font-size: var(--fs-sm);
      }
      .headline-origin,
      .summary-origin {
        margin: var(--sp-1) 0 0;
      }
      .summary-origin {
        max-width: 100%;
        overflow-wrap: anywhere;
      }
      /* The AI badge: the role button's field-mark, boxed so it reads apart from "Claude". */
      .summary-origin .field-mark {
        margin-inline-start: var(--sp-1);
        padding: 0 var(--sp-1);
        border: 1px solid var(--line-2);
        border-radius: var(--radius-sm);
        font-size: var(--fs-xs);
        color: var(--muted);
      }
      /* "Claude's polish refused" and its tip icon wrap as one unit. */
      .summary-origin .refused {
        white-space: nowrap;
      }
      .detail-head .src {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .detail-actions {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-2);
        margin-left: auto;
        /* add-resume-rebuild: the row moves under the title as a whole instead of shrinking and
           wrapping its own buttons beside a long title. */
        flex-shrink: 0;
        max-width: 100%;
      }
      .doc-tabs {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-bottom: var(--sp-2);
      }
      iframe.preview {
        display: block;
        width: 100%;
        height: max(640px, calc(100dvh - 260px));
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .preview-empty {
        display: grid;
        place-content: center;
        justify-items: center;
        gap: var(--sp-2);
        min-height: 480px;
        color: var(--muted);
        text-align: center;
      }
      .building {
        position: absolute;
        inset: 0;
        z-index: 1;
        display: grid;
        place-content: center;
        justify-items: center;
        gap: var(--sp-2);
        border-radius: var(--radius-lg);
        background: var(--panel);
        text-align: center;
      }
      .building .step {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .doc-pane {
        max-height: max(640px, calc(100dvh - 260px));
        overflow: auto;
      }
      .doc-sec {
        margin: var(--sp-3) 0 var(--sp-1);
        color: var(--muted);
        font-size: var(--fs-xs);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
      }
      .doc-line {
        display: block;
        width: 100%;
        padding: var(--sp-1) var(--sp-2);
        border: 1px solid transparent;
        border-radius: var(--radius);
        background: none;
        color: var(--text);
        font: var(--fs-sm) / var(--lh) var(--font);
        text-align: left;
        cursor: text;
      }
      .doc-line:hover {
        border-color: var(--line-2);
      }
      /* The pane scrolls (overflow: auto), so an outline would be clipped: the inset ring (D5). */
      .doc-line:focus-visible {
        outline: none;
        box-shadow: var(--focus-ring-inset);
      }
      .doc-line.overridden {
        border-left: 2px solid var(--accent);
      }
      .doc-line.rebuilding {
        opacity: 0.6;
      }
      .tagx {
        margin-left: var(--sp-2);
        color: var(--accent);
        font-size: var(--fs-xs);
      }
      .line-editor {
        display: grid;
        gap: var(--sp-1);
        margin: var(--sp-1) 0 var(--sp-2);
        padding: var(--sp-2);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .build-warnings {
        display: flex;
        gap: var(--sp-2);
        align-items: flex-start;
        margin-bottom: var(--sp-2);
        padding: var(--sp-2);
        border: 1px solid rgb(var(--warn-rgb) / 0.6);
        border-radius: var(--radius);
        background: rgb(var(--warn-rgb) / 0.08);
        font-size: var(--fs-sm);
      }
      .build-warnings sl-icon {
        flex: none;
        /* Centred on the first line of text, which is 1lh tall. */
        height: 1lh;
        color: var(--warn);
      }
      .build-warnings p {
        margin: 0;
      }
      .build-warnings ul {
        margin: var(--sp-1) 0;
        padding-left: var(--sp-4);
        overflow-wrap: anywhere;
      }
      /* add-resume-rebuild: the stale notice (calm: info, not an error), Rebuild all, the fit summary */
      .stale-notice {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-2);
        align-items: center;
        margin-bottom: var(--sp-2);
        padding: var(--sp-2);
        border: 1px solid rgb(var(--info-rgb) / 0.5);
        border-radius: var(--radius);
        background: rgb(var(--info-rgb) / 0.08);
      }
      .stale-notice sl-icon {
        flex: none;
        color: var(--info);
      }
      .stale-notice p {
        flex: 1 1 16rem;
        margin: 0;
      }
.more-wrap {
        display: inline-flex;
      }
      .missions-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: var(--sp-2);
      }
      .missions-head h2 {
        margin-bottom: 0;
      }
      /* no-hidden-text resumes-3: "Rebuild all stale (64 · 10 hidden)" wraps in the narrow column
         instead of spilling out on both sides. */
      .missions-head .rebuild-stale {
        max-width: 100%;
        height: auto;
        padding-block: var(--sp-1);
        justify-content: flex-start;
        text-align: start;
        white-space: normal;
      }
      .missions-head .rebuild-stale sl-icon {
        flex: none;
      }
      .rebuild-all {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        font-size: var(--fs-sm);
      }
      .fit-summary {
        margin-bottom: var(--sp-2);
        font-size: var(--fs-sm);
        color: var(--muted);
      }
      .fit-summary.over {
        color: var(--warn);
      }
      .fit-summary summary {
        cursor: pointer;
        min-height: 24px;
      }
      .fit-summary ul {
        margin: var(--sp-1) 0;
        padding-left: var(--sp-4);
      }
      .launch-options {
        margin-top: var(--sp-2);
      }
      .launch-options summary {
        cursor: pointer;
        min-height: 24px;
        font-weight: var(--fw-strong);
      }
      .launch-options .switches,
      .opts-sections {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-2) var(--sp-3);
        margin: var(--sp-2) 0 0;
      }
      .opts-dialog::part(body) {
        display: grid;
        gap: var(--sp-3);
      }
      .opts-dialog sl-radio-group::part(form-control-input) {
        flex-wrap: wrap;
      }
      .opts-foot {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: var(--sp-2);
      }
      .stale {
        margin-bottom: var(--sp-2);
        padding: var(--sp-2);
        border: 1px solid rgb(var(--bad-rgb) / 0.5);
        border-radius: var(--radius);
        color: var(--bad);
        font-size: var(--fs-sm);
      }
      dialog.viewer {
        width: 100vw;
        max-width: 100vw;
        height: 100dvh;
        max-height: 100dvh;
        margin: 0;
        padding: 0;
        border: 0;
        background: var(--bg);
        color: var(--text);
      }
      dialog.viewer[open] {
        display: flex;
        flex-direction: column;
      }
      dialog.viewer::backdrop {
        background: rgb(var(--shadow-rgb) / 0.8);
      }
      .vbar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        padding: var(--sp-2) var(--sp-3);
        border-bottom: var(--border);
      }
      /* no-hidden-text resumes-6 (D2): the title wraps, on its own line when narrow (it shrank to
         "K." at 390 beside the buttons). */
      .vbar .vtitle {
        flex: 1 1 16rem;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      dialog.viewer iframe {
        flex: 1;
        width: 100%;
        border: 0;
      }
    `,
  ];

  // ---------------------------------------------------------------- state
  @state() private apps: Application[] = [];
  /** mission-rename: the detail header's inline rename editor, for the mission `renameId`. */
  @state() private renameState: RenameState = { phase: 'idle' };
  private renameId: string | null = null;
  /** gmail-match-company, jd-title-headline: the header's inline company or role editor, one at a time. */
  @state() private fieldEdit: { id: string; field: HeadField; text: string; error: string | null; saving: boolean } | null = null;
  /** The field just saved (a short "Saved" mark beside its button). */
  @state() private fieldSaved: { id: string; field: HeadField } | null = null;
  private fieldSavedTimer: ReturnType<typeof setTimeout> | undefined;
  @state() private stats: Stats | null = null;
  @state() private loaded = false;
  /** No missions and a profile with nothing to build from (desktop-first-run D9); false when unknown. */
  @state() private profileEmpty = false;
  @state() private loadError = '';
  @state() private active: string | null = null;
  /** Resumes → Missions (the command bar and the three columns) or Documents (add-documents-library, D1). */
  @state() private view: 'missions' | 'documents' = 'missions';
  @state() private runs: readonly Run[] = [];
  @state() private follow: string | null = null;
  /** missions-filter: the Missions list's filter (D1-D6), the search as typed, and the window of cards (D7). */
  @state() private filter: MissionFilter = initialFilter();
  @state() private qDraft = this.filter.q;
  @state() private windowSize = PAGE;
  /** How many cards of the window are painted so far (D7: a new list fills in over a few frames). */
  @state() private painted = PAINT_CHUNK;
  /** 390 (D12): the Filters popover. */
  @state() private filtersOpen = false;
  /** Compact list (D13), per browser. */
  @state() private denseList = loadFlag(DENSE_KEY);
  @state() private now = Date.now();
  /** Auto-apply availability per mission (add-auto-apply D1): loaded with the missions and on menu open. */
  @state() private applyDoc: MissionsDoc | null = null;
  @state() private applyDocFailed = false;
  private readonly applyLive = new SignalController(this, applySession);
  /** The Apply trigger that opened the card or the details: focus goes back there (D18). */
  private applyTrigger: HTMLElement | null = null;
  private applyDocSeq = 0;
  private openSeen = applyStore.openRequest.get();
  // command bar
  @state() private url = '';
  @state() private text = '';
  @state() private job = '';
  /** The name last filled in from the JD: while the field still holds it, a new JD may replace it (round 8 V1). */
  private jobAuto = '';
  @state() private headline = '';
  @state() private pages = '';
  @state() private mode: InputMode = 'jd';
  @state() private panel: 'none' | 'jd' | 'batch' = 'none';
  @state() private scan: ScanResult | null = null;
  @state() private scanState = 'idle';
  @state() private launching = false;
  @state() private launchError: LaunchError | null = null;
  @state() private jobError = '';
  @state() private textError = '';
  @state() private batch: ParsedLinks | null = null;
  @state() private batchName = '';
  @state() private batchChecked = new Set<string>();
  @state() private batchBusy = false;
  @state() private batchError = '';
  // detail
  @state() private docTab: 'pdf' | 'edit' = 'pdf';
  @state() private editing: { app: string; id: string; text: string } | null = null;
  @state() private editBusy = false;
  @state() private editError = '';
  @state() private rebuilding: { app: string; id: string } | null = null;
  /** add-resume-rebuild: per mission, stale (built from an older profile or options) and its options label. */
  @state() private buildState: BuildState | null = null;
  /** The mission whose Rebuild request is on its way. */
  @state() private rebuildReq: string | null = null;
  /** Rebuild runs started here: a failed one offers Retry. */
  private rebuildRuns = new Map<string, string>();
  @state() private allState: RebuildAllState | null = null;
  private readonly rebuildAll = new RebuildAll({
    rebuild: async (id) => {
      const r = await api.applications.rebuild(id);
      runStore.track(r.run_id, false);
      return r;
    },
    wait: (runId) => this.waitRun(runId),
    onChange: (st) => (this.allState = st),
  });
  /** add-resume-build-options: the open mission's Build options dialog. */
  @state() private optsFor: string | null = null;
  @state() private optsDraft: BuildOptions = {};
  @state() private optsSaved: BuildOptions = {};
  @state() private optsProfile: ResumeDefaultsDoc['profile'] | null = null;
  @state() private optsLoading = false;
  @state() private optsSaving = false;
  @state() private optsError = '';
  /** The options could not be loaded (the dialog shows the error with Retry, never another mission's options). */
  @state() private optsLoadFailed = false;
  /** The new-resume form's Options: sections turned off for this build. */
  @state() private launchSections: SectionsOption = {};
  @state() private notesDraft = new Map<string, string>();
  /** The global assistant is open (add-assistant 7.1): the stage makes room beside it. */
  @state() private asking = assistantOpen.get();
  /** The assistant is the side panel beside this stage (not the phone's drawer over it). */
  @state() private beside = assistantSide.get();
  @state() private first = 'Your';
  /** The stage (its container) is at most 700px wide: a phone, or beside the assistant (p2-9, p2-16). */
  @state() private compact = false;
  /**
   * q2-3 (polish F2): the preview panel is at most 480px wide (beside the assistant at 1440: 468px; the 1024 layout is 512px and fits):
   * Download joins Full screen and New tab in More, and the PDF opens without its toolbar, which
   * would be clipped there (the More menu and full screen offer what it holds).
   */
  @state() private previewW = 0;
  /**
   * 7.1: beside the assistant's side panel the preview is about 500px, so the actions fold a little
   * earlier there (they would wrap to two rows).
   */
  /** add-resume-rebuild: Rebuild and Build options join More where Full screen and New tab do (q2-3). */
  private get crowded(): boolean {
    return this.compact || this.tight;
  }
  private get tight(): boolean {
    return this.previewW > 0 && (this.previewW <= PREVIEW_TIGHT_PX || (this.asking && this.previewW < PREVIEW_TIGHT_ASKING_PX));
  }
  private readonly sizeWatch = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => {
    for (const e of entries) {
      const w = e.borderBoxSize?.[0]?.inlineSize ?? e.contentRect.width;
      if (!w) continue;
      if (e.target === this) this.compact = w <= 700;
      else this.previewW = w;
    }
  }) : null;
  private watchedPreview: Element | null = null;

  @query('#url') private urlInput!: HTMLInputElement;
  @query('#jd') private textInput?: HTMLTextAreaElement;
  @query('#job') private jobInput?: HTMLInputElement;
  @query('#batch-file') private batchInput?: HTMLInputElement;
  @query('dialog.viewer') private viewer!: HTMLDialogElement;

  private offs: Array<() => void> = [];
  private scanTimer: ReturnType<typeof setTimeout> | null = null;
  private scanSeq = 0;
  private launchedUrl: string | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private viewerReturn: HTMLElement | null = null;
  private refreshing: Promise<void> | null = null;
  /** The follow-up refresh asked for while one was in flight (see refresh()). */
  private refreshAgain: Promise<void> | null = null;

  private readonly onRefresh = () => {
    void this.refresh();
    if (this.view === 'documents') void this.documents()?.load();
  };
  /** The command bar and the open mission as they were when a tutorial's sandbox turned on (design D28). */
  private beforeTutorial: Record<string, unknown> | null = null;
  /** The followed build last announced to a tutorial as on screen (`id@started_ms`). */
  private shownBuild: string | null = null;
  private readonly onSandbox = (e: Event) => void this.sandboxChanged((e as CustomEvent<{ on: boolean }>).detail?.on === true);

  /**
   * The shell hides a stage it leaves (it stays mounted). A failed launch describes a moment; on a
   * later visit it would read as a new failure (round 6 U1). The typed link stays in the field.
   */
  private readonly hiddenWatch = new MutationObserver(() => {
    if (this.hidden) this.launchError = null;
    // missions-filter (D6, D8): back on the stage, the list scrolls where it was and the hash carries the filter.
    else void this.updateComplete.then(() => this.afterShown());
  });
  private qTimer: ReturnType<typeof setTimeout> | null = null;
  /** The list's scrollTop, kept while the stage or the view is hidden (a hidden box loses it). */
  private listScroll = 0;
  /** A mission to scroll into view after the next render (Go to item, Next/Prev, a finished build). */
  private revealId: string | null = null;
  private fadeFrame = 0;
  private memo: { apps: readonly Application[]; filter: MissionFilter; out: Application[] } | null = null;
  private readonly onResize = () => this.sizeList();
  private readonly onOutside = (e: Event) => {
    const bar = this.renderRoot.querySelector('[data-testid="missions-filter"]');
    if (bar && !e.composedPath().includes(bar)) this.filtersOpen = false;
  };

  override connectedCallback(): void {
    super.connectedCallback();
    // Go to item (lib/goto): a mission card opens its mission here, a line card its line.
    this.offs.push(
      serveGoto(this, ['mission', 'missions_filter', 'new_mission'], () => this.loaded, (t) => {
        if (t.kind === 'missions_filter') return this.filterFromAssistant(t);
        // gmail-ack-flow: New mission from an email: Paste JD with its job name, nothing created yet.
        if (t.kind === 'new_mission') return this.openJdPanel((t.text ?? '').slice(0, 120)).then(() => true);
        return this.gotoMission(t);
      }),
    );
    window.addEventListener('resize', this.onResize);
    this.offs.push(assistantOpen.subscribe((o) => (this.asking = o)));
    this.offs.push(assistantSide.subscribe((o) => (this.beside = o)));
    this.offs.push(assistantContext.subscribe((c) => {
      if (c.stage === 'resumes' && !c.item && this.active) this.syncAssistantItem();
    }));
    this.hiddenWatch.observe(this, { attributes: true, attributeFilter: ['hidden'] });
    this.sizeWatch?.observe(this);
    window.addEventListener(HUD_EVENTS.refresh, this.onRefresh);
    window.addEventListener(HUD_EVENTS.sandbox, this.onSandbox);
    // First shown during a tutorial (its sandbox already on): what is typed now is the real state.
    if (sandbox.active.get()) this.keepAside();
    this.offs.push(
      runStore.runs.subscribe((r) => (this.runs = r)),
      runStore.follow.subscribe((f) => (this.follow = f)),
      // Resumes shows every build outcome itself (inline launch error R1, toasts, announcements).
      runStore.onFinished((finished) => {
        void this.onFinished(finished);
        return true;
      }),
      shortcut('/', (e) => {
        if (this.hidden) return;
        e.preventDefault();
        // The job link is in Missions: from Documents, switch first (add-documents-library).
        this.setView('missions');
        void this.updateComplete.then(() => this.urlInput?.focus());
      }),
      shortcut('f', (e) => this.onF(e)),
      shortcut('F', (e) => this.onF(e)),
    );
    this.runs = runStore.runs.get();
    this.follow = runStore.follow.get();
    this.refreshTimer = setInterval(() => {
      if (!this.hidden && document.visibilityState === 'visible') {
        void this.refresh();
        void runStore.poll(); // picks up builds started elsewhere, and recovers after the server was away
      }
    }, REFRESH_MS);
    this.ticker = setInterval(() => {
      if (this.runs.some(isActiveRun)) this.now = Date.now();
    }, 1000);
    void this.refresh();
    void runStore.poll();
    void this.loadAccount();
    // Auto-apply (D1, D23): recover a session after a reload, availability with the missions, and the
    // Activity row's "open the card" requests.
    if (!sandbox.active.get()) void applyStore.init();
    void this.loadApplyDoc();
    this.offs.push(
      applyStore.onFinished(() => void this.loadApplyDoc()),
      applyStore.openRequest.subscribe((n) => {
        if (n === this.openSeen) return;
        this.openSeen = n;
        void this.updateComplete.then(() => this.renderRoot.querySelector<HudApplyCard>('hud-apply-card')?.show('activity'));
      }),
    );
    if (applyStore.openRequest.get() !== this.openSeen) {
      this.openSeen = applyStore.openRequest.get();
      void this.updateComplete.then(() => this.renderRoot.querySelector<HudApplyCard>('hud-apply-card')?.show('activity'));
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.hiddenWatch.disconnect();
    this.sizeWatch?.disconnect();
    this.watchedPreview = null;
    window.removeEventListener(HUD_EVENTS.refresh, this.onRefresh);
    window.removeEventListener(HUD_EVENTS.sandbox, this.onSandbox);
    window.removeEventListener('resize', this.onResize);
    document.removeEventListener('pointerdown', this.onOutside, true);
    if (this.qTimer) clearTimeout(this.qTimer);
    for (const off of this.offs) off();
    this.offs = [];
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    if (this.ticker) clearInterval(this.ticker);
    markOnly('application', null);
  }

  /** Tell the assistant which resume is open (add-assistant D2), while Resumes is the stage. */
  private syncAssistantItem(): void {
    if (assistantContext.get().stage !== 'resumes') return;
    const a = this.apps.find((x) => x.id === this.active);
    setAssistantItem(a ? { kind: 'application', id: a.id, label: a.job } : null);
  }

  /**
   * final-lows 9: a busy Rebuild menu item is aria-disabled, not disabled (ui-components.md: it is
   * announced as unavailable and stays in the arrow-key order; rebuild() ignores the press). Shoelace
   * writes aria-disabled="false" on an item's first update, so it is set again after that.
   */
  private syncMenuAria(): void {
    for (const it of this.renderRoot.querySelectorAll<HTMLElement & { updateComplete?: Promise<unknown> }>('sl-menu-item[data-aria-disabled]')) {
      void (it.updateComplete ?? Promise.resolve()).then(() => {
        const want = it.dataset.ariaDisabled ?? 'false';
        if (it.getAttribute('aria-disabled') !== want) it.setAttribute('aria-disabled', want);
      });
    }
  }

  protected override updated(changed: PropertyValues<this>): void {
    this.syncMenuAria();
    if ((changed as PropertyValues).has('active') || (changed as PropertyValues).has('apps')) this.syncAssistantItem();
    // Notes typed and not saved hold the assistant's notes cards for that application (harden-assistant H4a).
    if ((changed as PropertyValues).has('notesDraft') || (changed as PropertyValues).has('apps')) {
      // Every application with unsaved notes is marked (review round 1: not only the first).
      const dirty = new Set([...this.notesDraft].filter(([id, text]) => text !== (this.apps.find((a) => a.id === id)?.notes ?? '')).map(([id]) => id));
      for (const k of unsavedItems.get()) if (k.startsWith('application:') && !dirty.has(k.slice(12))) setUnsaved('application', k.slice(12), false);
      for (const id of dirty) setUnsaved('application', id, true);
    }
    // A tutorial step waits for the followed build to be on screen as an in-flight mission.
    const building = this.runs.find((r) => r.id === this.follow && isActiveRun(r));
    // Keyed on the start time too: demo run ids start over with every sandbox session
    // (tutorial-run-1 again), and a build of an earlier session still listed must not count.
    const key = building ? `${building.id}@${building.started_ms}` : null;
    if (building && key !== this.shownBuild) {
      this.shownBuild = key;
      tutorialSignal('resumes:build-started');
    }
    this.toggleAttribute('asking', this.asking);
    this.toggleAttribute('asking-side', this.asking && this.beside);
    // missions-filter: the phone layout (D12), the list's height (D8), a reveal, the fades.
    this.toggleAttribute('data-narrow', this.compact);
    if ((changed as PropertyValues).has('filtersOpen')) {
      if (this.filtersOpen) document.addEventListener('pointerdown', this.onOutside, true);
      else document.removeEventListener('pointerdown', this.onOutside, true);
    }
    if ((changed as PropertyValues).has('compact') && !this.compact) this.filtersOpen = false;
    this.sizeList();
    if (this.revealId) this.revealNow();
    this.syncFades();
    const preview = this.renderRoot.querySelector('.preview-panel');
    if (preview && preview !== this.watchedPreview) {
      if (this.watchedPreview) this.sizeWatch?.unobserve(this.watchedPreview);
      this.watchedPreview = preview;
      this.sizeWatch?.observe(preview);
    }
    if (changed.has('route') && this.loaded) void this.refresh();
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('route')) this.followRoute();
  }

  // ---------------------------------------------------------------- views and deep links (add-documents-library)

  /**
   * The route picks the view (design D1) and handles a deep link (D8):
   * `#/resumes/documents[/{kind}/{id}]`, `#/resumes/generate/{id}[/approve]`; anything else is Missions.
   */
  private followRoute(): void {
    const r = resumesRoute(this.route);
    // Any later route supersedes a generator link still on its way.
    if (r.view !== 'generate') this.genSeq++;
    if (r.view === 'generate') {
      // The view changes only once the document and its mission are found (D8: a failure stays put).
      void this.openGenerated(r.id, r.intent);
      return;
    }
    const again = r.view === 'documents' && this.view === 'documents';
    this.view = r.view;
    if (r.view === 'missions' && !sandbox.active.get()) {
      // missions-filter (D6): a hash with a filter sets it; a plain #resumes gets the current one written back.
      const fromHash = decodeFilter(location.hash);
      if (fromHash && !sameFilter(fromHash, this.filter)) this.applyFilter(fromHash);
      else void this.updateComplete.then(() => this.persistFilter());
    }
    // Back into Documents from a source stage: the statuses may have changed there.
    if (again) void this.updateComplete.then(() => this.documents()?.load());
    if (r.view === 'documents' && r.kind && r.id) {
      const { kind, id } = r;
      void this.updateComplete.then(() => this.documents()?.open(kind, id));
    }
  }

  private documents(): HudDocuments | null {
    return this.renderRoot.querySelector<HudDocuments>('hud-documents');
  }

  /** The switch: no history entry and no hashchange (replaceState), so Back leaves the stage. */
  private setView(view: 'missions' | 'documents'): void {
    if (view === this.view) return;
    this.genSeq++;
    this.view = view;
    replaceHash(view === 'documents' ? '#/resumes/documents' : this.missionsHash());
    if (view === 'missions') void this.updateComplete.then(() => this.afterShown());
    announce(view === 'documents' ? 'Documents: every letter, answer and email in one list' : 'Missions');
    if (view === 'documents') void this.updateComplete.then(() => tutorialSignal('documents:view-opened'));
  }

  /** "Go to Missions" from an empty Documents list: the first mission's Generate, or the job link. */
  private async goToMissions(): Promise<void> {
    this.setView('missions');
    if (!this.loaded) await this.refresh();
    const first = this.apps[0];
    if (first) this.openApp(first.id);
    // The columns come back and the mission opens over a few renders (the preview measures itself):
    // focus once the control is on screen.
    for (let i = 0; i < 20; i++) {
      await this.updateComplete;
      const target = first ? this.renderRoot.querySelector<HTMLElement>('[data-testid="generate-btn"]') : this.urlInput;
      if (target?.getClientRects().length) {
        target.focus();
        if (this.renderRoot instanceof ShadowRoot && this.renderRoot.activeElement === target) return;
      }
      await new Promise((r) => requestAnimationFrame(r));
    }
  }

  /**
   * `#/resumes/generate/{id}[/approve]`: the generator drawer on that exact document, for its mission
   * (D8). Approve only focuses the drawer's own Approve button; nothing is armed or approved here.
   */
  private genSeq = 0;

  private async openGenerated(id: string, intent: 'read' | 'approve'): Promise<void> {
    const seq = ++this.genSeq;
    const stay = () => replaceHash(this.view === 'documents' ? '#/resumes/documents' : this.missionsHash());
    let doc: { app_id: string | null };
    try {
      doc = await api.documents.get(id);
    } catch (e) {
      if (isAbort(e) || seq !== this.genSeq) return;
      toasts.show({ message: 'That document no longer exists', variant: 'error', key: 'deep-link' });
      stay();
      return;
    }
    if (!this.loaded) await this.refresh();
    if (seq !== this.genSeq) return;
    const app = doc.app_id ? this.apps.find((a) => a.id === doc.app_id) : undefined;
    if (!app) {
      toasts.show({ message: 'Its mission was deleted: open it from Documents', variant: 'error', key: 'deep-link' });
      stay();
      return;
    }
    this.view = 'missions';
    this.openApp(app.id);
    replaceHash(this.missionsHash());
    await this.updateComplete;
    const gen = this.renderRoot.querySelector('hud-generator') as (HudGenerator & DocumentOpener) | null;
    if (gen) gen.app = app;
    await gen?.openDocument?.(id, intent);
  }

  private onF(e: KeyboardEvent): void {
    if (this.hidden || this.view === 'documents') return;
    e.preventDefault();
    if (this.viewer?.open) this.closeViewer();
    else this.openViewer();
  }

  private async loadAccount(): Promise<void> {
    try {
      const r = await api.account.get();
      const name = r.account?.name ?? r.suggested?.name ?? '';
      const first = name.trim().split(/\s+/)[0];
      if (first) this.first = first;
    } catch {
      /* keep "Your" */
    }
  }

  // ---------------------------------------------------------------- tutorial sandbox
  private static readonly KEPT = ['url', 'text', 'job', 'jobAuto', 'headline', 'pages', 'mode', 'panel', 'scan', 'scanState', 'launchError', 'jobError', 'textError', 'active', 'docTab', 'editing', 'editError', 'notesDraft', 'filter', 'qDraft', 'windowSize', 'filtersOpen'] as const;
  private static readonly BLANK: Record<string, unknown> = { url: '', text: '', job: '', jobAuto: '', headline: '', pages: '', mode: 'jd', panel: 'none', scan: null, scanState: 'idle', launchError: null, jobError: '', textError: '', active: null, docTab: 'pdf', editing: null, editError: '', notesDraft: new Map(), filter: DEFAULT_FILTER, qDraft: '', windowSize: PAGE, filtersOpen: false };

  private keepAside(): void {
    if (this.beforeTutorial) return;
    const self = this as unknown as Record<string, unknown>;
    this.beforeTutorial = Object.fromEntries(HudStageResumes.KEPT.map((k) => [k, self[k]]));
    Object.assign(self, HudStageResumes.BLANK, { notesDraft: new Map() });
  }

  /**
   * A tutorial's sandbox turned on: keep the command bar and the open mission aside and show the
   * demo missions. Off: drop every demo mission, close what the tutorial opened, put the real state
   * back exactly, and reload the real missions and builds.
   */
  private async sandboxChanged(on: boolean): Promise<void> {
    if (this.scanTimer) clearTimeout(this.scanTimer);
    if (this.qTimer) clearTimeout(this.qTimer);
    this.scanSeq++;
    if (this.viewer?.open) this.closeViewer();
    this.listScroll = 0;
    if (on) this.keepAside();
    else {
      const saved = this.beforeTutorial;
      this.beforeTutorial = null;
      if (saved) Object.assign(this as unknown as Record<string, unknown>, saved);
      this.rebuilding = null;
      this.renderRoot.querySelector<HudGenerator>('hud-generator')?.dismiss();
      this.renderRoot.querySelector<HudApplyCard>('hud-apply-card')?.dismiss();
      this.renderRoot.querySelector<HudApplyDetails>('hud-apply-details')?.dismiss();
      // The learner's own filter is back (missions-filter): the hash and storage say it again.
      void this.updateComplete.then(() => this.persistFilter());
    }
    this.apps = [];
    this.loaded = false;
    // Auto-apply's availability belongs to its side too: demo availability while on (mocked), and
    // after the tutorial it is loaded again on the next menu open, never as a request of its own.
    this.applyDocSeq++;
    this.applyDoc = null;
    if (on) {
      this.renderRoot.querySelector<HudApplyCard>('hud-apply-card')?.dismiss();
      this.renderRoot.querySelector<HudApplyDetails>('hud-apply-details')?.dismiss();
      void this.loadApplyDoc();
    }
    // A refresh already on its way answers for the other side of the sandbox: wait it out first.
    if (this.refreshing) await this.refreshing;
    await this.refresh();
    void runStore.poll();
  }

  // ---------------------------------------------------------------- data
  private refresh(): Promise<void> {
    // One already on its way may have read the data before the change that asks now (a status pick):
    // read once more after it, so the caller never gets the older numbers (shared by every such ask).
    if (this.refreshing) {
      this.refreshAgain ??= this.refreshing.then(() => {
        this.refreshAgain = null;
        return this.refresh();
      });
      return this.refreshAgain;
    }
    this.refreshing = (async () => {
      try {
        // An answer from the other side of a tutorial's sandbox is stale: real missions must not
        // replace the demo ones mid-tutorial, nor demo ones the real ones after it.
        const side = sandbox.active.get();
        const [apps, stats] = await Promise.all([api.applications.list(), api.stats()]);
        if (side !== sandbox.active.get()) return;
        this.apps = apps;
        this.stats = stats;
        // The topbar stats (shell) show the same numbers: hand them over instead of a second request.
        emit(HUD_EVENTS.stats, { stats });
        this.loaded = true;
        this.loadError = '';
        if (this.active && !apps.some((a) => a.id === this.active)) this.active = null;
        void this.loadBuildState(side);
        void this.checkProfile(side, apps.length);
      } catch (e) {
        // A demo answer cancelled when the tutorial ended is not a failure (r12 a8-1).
        if (isAbort(e)) return;
        this.loadError = e instanceof Error ? e.message : String(e);
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  /**
   * With no mission, is the profile empty (desktop-first-run D9)? Asked only then, so the warning
   * never shows over real missions; a failed read is not "empty".
   */
  private async checkProfile(side: boolean, missions: number): Promise<void> {
    if (missions > 0 || side) {
      this.profileEmpty = false;
      return;
    }
    try {
      const doc = await api.profile.doc();
      if (side === sandbox.active.get() && !this.apps.length) this.profileEmpty = profileIsEmpty(doc as ProfileCounts);
    } catch {
      this.profileEmpty = false;
    }
  }

  /** GET /api/applications/build-state (add-resume-rebuild): stale flags and options labels; a failure keeps the last answer. */
  private async loadBuildState(side: boolean): Promise<void> {
    try {
      const st = await api.applications.buildState();
      if (side === sandbox.active.get()) this.buildState = st;
    } catch {
      // Non-blocking: the missions show without their stale flags until the next refresh.
    }
  }

  private isStale(a: Application): boolean {
    return !isDemo(a) && this.buildState?.items[a.id]?.stale === true;
  }

  /** Why a stale mission is out of date: its profile, or its build options (the defaults). */
  private staleWhy(a: Application): 'profile' | 'options' {
    return this.buildState?.items[a.id]?.reason === 'options' ? 'options' : 'profile';
  }

  private staleIds(): string[] {
    return this.apps.filter((a) => this.isStale(a)).map((a) => a.id);
  }

  /** Whether this mission is building (its run is queued or running) or its Rebuild is on its way. */
  private isBuilding(a: Application): boolean {
    if (this.rebuildReq === a.id || this.rebuilding?.app === a.id) return true;
    return missionBuilding(this.runs, a.id);
  }

  /** Wait for a run to end (Rebuild all): the runs store polls; this reads the run until it is done. */
  private async waitRun(runId: string): Promise<{ status: string; error?: string | null }> {
    let misses = 0;
    for (;;) {
      if (!this.isConnected) return { status: 'gone' };
      const r = await api.runs.get(runId).catch(() => null);
      if (r && (r.status === 'done' || r.status === 'failed')) return { status: r.status, error: r.error };
      // The run is gone (the server restarted) or the server is away: give up on this one after ~30 s.
      misses = r ? 0 : misses + 1;
      if (misses >= 30) return { status: 'failed', error: 'its build could not be followed (is the server running?); rebuild it on its own' };
      await new Promise((res) => setTimeout(res, 1000));
    }
  }

  private async startRebuildAll(): Promise<void> {
    const ids = this.staleIds();
    if (!ids.length || this.allState?.running) return;
    const run = this.rebuildAll.start(ids);
    // The button became the progress line: keep keyboard focus on its Cancel.
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>('[data-testid="rebuild-all-cancel"]')?.focus();
    const end = await run;
    const hadFocus = this.shadowRoot?.activeElement?.closest?.('.rebuild-all') != null || this.shadowRoot?.activeElement == null;
    await this.refresh();
    const text = rebuildAllText(end);
    announce(text);
    if (hadFocus) {
      await this.updateComplete;
      (this.renderRoot.querySelector<HTMLElement>('[data-testid="rebuild-all-stale"]') ?? this.renderRoot.querySelector<HTMLElement>('#h-log'))?.focus();
    }
    if (end.failed.length) {
      const first = end.failed[0]!;
      const job = this.apps.find((a) => a.id === first.id)?.job ?? first.id;
      const more = end.failed.length > 1 ? ` (and ${end.failed.length - 1} more; see Activity)` : '';
      toasts.show({ message: `${text}. ${job}: ${first.error}${more}`, variant: 'error', key: 'rebuild-all' });
    } else {
      toasts.show({ message: text, variant: end.cancelled ? 'info' : 'ok', key: 'rebuild-all' });
    }
  }

  /** GET /api/apply/missions (D26 #1): cheap, URL patterns only, no network call by the server. */
  private async loadApplyDoc(): Promise<void> {
    const seq = ++this.applyDocSeq;
    try {
      const doc = await api.apply.missions();
      if (seq !== this.applyDocSeq) return;
      this.applyDoc = doc && Array.isArray(doc.missions) ? doc : null;
      this.applyDocFailed = !this.applyDoc;
      noteBrowser(this.applyDoc);
    } catch (e) {
      // The menu says it couldn't check and offers Copy application details; the next open tries again.
      if (seq === this.applyDocSeq && !isAbort(e)) this.applyDocFailed = true;
    }
  }

  private async onFinished(finished: Run[]): Promise<void> {
    this.rebuilding = null;
    await this.refresh();
    for (const r of finished) {
      if (r.status === 'done') {
        // Round 11 (Y3): a demo build is not announced; the tutorial's card moves on and says so.
        if (!inSandbox()) announce(`Build complete: ${r.job}`);
        if (r.id === this.follow && r.app_id) this.openApp(r.app_id);
        void this.updateComplete.then(() => tutorialSignal('resumes:build-done'));
        // The link built: clear it from the command bar (kept until now so a failure loses nothing).
        if (r.id === this.follow && this.launchedUrl && this.url.trim() === this.launchedUrl) {
          this.url = '';
          this.launchedUrl = null;
        }
        if (this.hidden || r.id !== this.follow) toasts.show({ message: `Build complete: ${r.job}`, variant: 'ok', key: `run-${r.id}` });
      } else {
        const linkFailed = /paste/i.test(r.error ?? '') || /^https?:/i.test(r.job ?? '');
        const message = `${r.job}: ${r.error ?? 'build failed'}`;
        announce(`Build failed: ${r.job}`);
        if (r.id === this.follow && this.launchedUrl) {
          // Audit R1: the error stays under the input, the link is kept and focused, nothing covers Launch.
          this.launchError = { message, pasteJd: linkFailed, job: /^https?:/i.test(r.job ?? '') ? '' : r.job };
          await this.updateComplete;
          this.urlInput.focus();
        } else {
          const again = this.apps.find((a) => a.id === this.rebuildRuns.get(r.id));
          toasts.show({
            message,
            variant: 'error',
            key: `run-${r.id}`,
            ...(again ? { action: { label: 'Retry', run: () => void this.rebuild(again) } } : linkFailed ? { action: { label: 'Paste JD instead', run: () => void this.openJdPanel(/^https?:/i.test(r.job ?? '') ? '' : r.job) } } : {}),
          });
        }
        this.rebuildRuns.delete(r.id);
      }
    }
  }

  /** Go to item: open the mission; a line card shows the Edit text tab with that line focused. */
  private async gotoMission(t: GotoTarget): Promise<boolean> {
    if (!t.id || !this.apps.some((a) => a.id === t.id)) return false;
    this.openApp(t.id);
    await this.updateComplete;
    if (t.line) {
      await this.showTab('edit');
      const line = this.renderRoot.querySelector<HTMLElement>(`.doc-line[data-line-id="${CSS.escape(t.line)}"]`);
      if (line) {
        line.scrollIntoView?.({ block: 'center' });
        line.focus({ preventScroll: true });
        return true;
      }
    }
    // missions-filter (D7): openApp grew the list to it; it settles in the middle of the list.
    this.revealId = null;
    this.scrollToCard(t.id, 'center');
    const open = this.renderRoot.querySelector<HTMLElement>(`[data-app-id="${CSS.escape(t.id)}"] [data-testid="open-btn"]`);
    open?.focus({ preventScroll: true });
    return true;
  }

  private openApp(id: string, reveal = true): void {
    if (!this.apps.some((a) => a.id === id)) return;
    if (this.active !== id) {
      this.editing = null;
      this.renameState = { phase: 'idle' };
    }
    this.active = id;
    // missions-filter (D7): chosen from elsewhere (Go to item, Next/Prev, a build), the list grows to it and scrolls it into view.
    if (reveal) {
      this.growTo(id);
      this.revealId = id;
    }
    void this.updateComplete.then(() => tutorialSignal('resumes:opened'));
  }

  // ---------------------------------------------------------------- command bar
  private setPanel(p: 'jd' | 'batch', mode?: InputMode): void {
    if (p === 'jd' && mode) {
      const open = this.panel !== 'jd' || this.mode !== mode;
      if (mode !== this.mode && this.text) {
        this.text = '';
        this.scan = null;
        this.scanState = 'idle';
      }
      this.mode = mode;
      this.panel = open ? 'jd' : 'none';
      if (open) void this.updateComplete.then(() => this.textInput?.focus());
      return;
    }
    this.panel = this.panel === p ? 'none' : p;
    if (this.panel === 'batch') void this.updateComplete.then(() => tutorialSignal('resumes:batch-opened'));
  }

  private async openJdPanel(job: string): Promise<void> {
    this.mode = 'jd';
    this.panel = 'jd';
    if (job) this.job = job;
    this.url = '';
    this.launchError = null;
    await this.updateComplete;
    this.textInput?.focus();
  }

  private onText(v: string): void {
    this.text = v;
    this.textError = '';
    // Name the mission from the JD's first line, unless the user named it (audit round 8, V1).
    if (this.mode === 'jd' && this.job === this.jobAuto) {
      const g = guessJobName(v);
      this.job = g;
      this.jobAuto = g;
      if (g) this.jobError = '';
    }
    if (this.scanTimer) clearTimeout(this.scanTimer);
    this.scanTimer = setTimeout(() => void this.runScan(), SCAN_DEBOUNCE_MS);
  }

  private async runScan(): Promise<void> {
    const jd = this.text;
    if (!jd.trim()) {
      this.scan = null;
      this.scanState = 'idle';
      return;
    }
    const seq = ++this.scanSeq;
    this.scanState = 'scanning…';
    try {
      const r = (await api.analyze({ jd })) as unknown as ScanResult;
      if (seq !== this.scanSeq) return;
      this.scan = r;
      this.scanState = 'locked';
      await this.updateComplete;
      tutorialSignal('resumes:scanned');
    } catch (e) {
      if (seq !== this.scanSeq) return;
      this.scanState = `scan failed: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  private async launch(e?: Event): Promise<void> {
    e?.preventDefault();
    if (this.launching) return;
    this.launchError = null;
    const plan = launchPlan({ url: this.url, text: this.text, job: this.job, mode: this.mode, panelOpen: this.panel === 'jd', headline: this.headline, pages: this.pages, sections: this.launchSections });
    if (!plan.ok) {
      if (plan.field === 'job') {
        this.jobError = plan.message;
        if (this.panel !== 'jd') this.panel = 'jd';
        await this.updateComplete;
        this.jobInput?.focus();
      } else if (plan.field === 'text') {
        this.textError = plan.message;
        await this.updateComplete;
        this.textInput?.focus();
      } else {
        this.launchError = { message: plan.message, pasteJd: false, job: '' };
        await this.updateComplete;
        this.urlInput.focus();
      }
      return;
    }
    this.launching = true; // locked before the request, so a double click can't launch twice
    try {
      await runStore.enqueue(plan.body);
      // Get the inputs out of the way so the mission and preview are in view while it builds.
      this.panel = 'none';
      this.launchSections = {};
      this.launchedUrl = plan.body.url ?? null;
      if (!plan.body.url) {
        this.text = '';
        this.job = '';
        this.jobAuto = '';
        this.scan = null;
        this.scanState = 'idle';
      }
      announce('Build started');
    } catch (err) {
      this.launchError = { message: err instanceof Error ? err.message : String(err), pasteJd: false, job: '' };
      await this.updateComplete;
      this.urlInput.focus();
    } finally {
      this.launching = false;
    }
  }

  private async onBatchFile(e: Event): Promise<void> {
    const input = e.target as HTMLInputElement;
    const f = input.files?.[0];
    if (!f) return;
    this.batchError = '';
    if (f.size > 512 * 1024) {
      this.batchError = 'That file is over 512 KB.';
      return;
    }
    try {
      const parsed = await api.batch.parse({ text: await f.text() });
      this.batch = parsed;
      this.batchChecked = new Set(parsed.valid);
      this.batchName = f.name;
      void this.updateComplete.then(() => tutorialSignal('resumes:batch-parsed'));
    } catch (err) {
      this.batchError = `Could not read the file: ${err instanceof Error ? err.message : String(err)}`;
    }
    input.value = '';
  }

  private async processBatch(list: string[]): Promise<void> {
    if (this.batchBusy) return;
    if (!list.length) {
      this.batchError = 'Select at least one link.';
      return;
    }
    this.batchBusy = true;
    this.batchError = '';
    try {
      const res = await api.batch.start({ urls: list });
      res.queued.forEach((q, i) => runStore.track(q.run_id, i === 0 && !isActiveRun(runStore.get(runStore.follow.get()) ?? { status: 'done' })));
      if (res.queued.length) {
        emit(HUD_EVENTS.activityOpen, { runId: res.queued[0]?.run_id });
        const msg = `Queued ${res.queued.length} build${res.queued.length > 1 ? 's' : ''} (2 run in parallel)`;
        toasts.show({ message: msg, variant: 'ok', key: 'batch' });
        announce(msg);
        void this.updateComplete.then(() => tutorialSignal('resumes:batch-queued'));
      }
      if (res.rejected.length) this.batchError = `${res.rejected.length} not queued: ${res.rejected[0]?.error ?? ''}`;
    } catch (err) {
      this.batchError = `Batch failed: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      this.batchBusy = false;
    }
  }

  // ---------------------------------------------------------------- missions
  private async setStatus(a: Application, status: AppStatus): Promise<void> {
    try {
      await api.applications.update(a.id, { status });
      announce(`${a.job}: ${status}`);
    } catch (err) {
      toasts.show({ message: `Status update failed: ${err instanceof Error ? err.message : String(err)}`, variant: 'error', key: `status-${a.id}`, action: { label: 'Retry', run: () => void this.setStatus(a, status) } });
    }
    await this.refresh();
  }

  // ---------------------------------------------------------------- rename (mission-rename)

  private renameOf(a: Application): RenameState {
    return this.renameId === a.id ? this.renameState : { phase: 'idle' };
  }

  private renameEvent(a: Application, e: RenameEvent): RenameState {
    this.renameId = a.id;
    this.renameState = renameStep(this.renameOf(a), e);
    return this.renameState;
  }

  /** Focus the header's rename input or, when the editor closed, its pencil button. */
  private focusRename(): void {
    void this.updateComplete.then(() => {
      const el = this.renderRoot.querySelector<HTMLElement>('[data-testid="rename-input"]') ?? this.renderRoot.querySelector<HTMLElement>('[data-testid="rename-btn"]');
      el?.focus();
      if (el instanceof HTMLInputElement) el.select();
    });
  }

  private startRename(a: Application): void {
    if (this.renameOf(a).phase !== 'idle') return;
    this.renameEvent(a, { type: 'start', current: a.job });
    this.focusRename();
  }

  private cancelRename(a: Application): void {
    if (this.renameEvent(a, { type: 'cancel' }).phase === 'idle') this.focusRename();
  }

  /**
   * Enter, Save, Retry or leaving the input: save a changed, valid name. `refocus` is false for a
   * blur, so focus stays where the user moved it.
   */
  private async submitRename(a: Application, refocus = true): Promise<void> {
    const before = this.renameOf(a);
    if (before.phase !== 'editing') return;
    const others = this.apps.filter((x) => x.id !== a.id).map((x) => x.job);
    const next = this.renameEvent(a, { type: 'submit', current: a.job, others });
    // An invalid name keeps the editor open with its reason: focus goes back to fix it.
    if (next.phase === 'editing') return this.focusRename();
    if (next.phase !== 'saving') return refocus ? this.focusRename() : undefined;
    try {
      await api.applications.update(a.id, { job: next.text, expect_job: a.job });
      if (this.renameId === a.id) this.renameEvent(a, { type: 'saved' });
      announce(`Renamed to ${next.text}`);
      await this.refresh();
      if (refocus && this.active === a.id) this.focusRename();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (this.renameId === a.id && this.active === a.id) {
        this.renameEvent(a, { type: 'failed', message });
        this.focusRename();
      } else {
        // The user moved to another mission meanwhile: say so where they are.
        toasts.show({ message: `Rename not saved: ${message}`, variant: 'error', key: `rename-${a.id}` });
      }
      // A 409 means it was renamed elsewhere: show that name, keep what the user typed.
      void this.refresh();
    }
  }

  private async saveNotes(a: Application, notes: string): Promise<void> {
    try {
      await api.applications.update(a.id, { notes });
      const m = new Map(this.notesDraft);
      m.delete(a.id);
      this.notesDraft = m;
      announce('Notes saved');
      await this.refresh();
    } catch (err) {
      toasts.show({ message: `Notes not saved: ${err instanceof Error ? err.message : String(err)}`, variant: 'error', key: `notes-${a.id}`, action: { label: 'Retry', run: () => void this.saveNotes(a, notes) } });
    }
  }

  private async removeMission(a: Application): Promise<void> {
    try {
      await api.applications.remove(a.id);
      if (this.active === a.id) this.active = null;
      announce(`Removed ${a.job}`);
      await this.refresh();
    } catch (err) {
      toasts.show({ message: `Delete failed: ${err instanceof Error ? err.message : String(err)}`, variant: 'error', key: `delete-${a.id}`, action: { label: 'Retry', run: () => void this.removeMission(a) } });
    }
  }

  private afterDownload(): void {
    setTimeout(() => void this.refresh(), 400);
    setTimeout(() => void this.refresh(), 1500);
  }

  // ---------------------------------------------------------------- edits
  private afterEdit(r: { run_id: string | null; rebuild_pending: boolean }, label: string): void {
    if (r.run_id) {
      runStore.track(r.run_id);
      toasts.show({ message: label, variant: 'info', key: 'edit' });
    } else if (r.rebuild_pending) {
      toasts.show({ message: 'Saved · this resume rebuilds again as soon as the current build finishes', variant: 'info', key: 'edit' });
      setTimeout(() => void runStore.poll(), 1500);
    }
    announce(label);
  }

  private async sendEdit(a: Application, line: DocLineX, body: { text?: string; hide?: boolean; reset?: boolean; scope: string }, label: string): Promise<void> {
    if (this.editBusy) return;
    this.editBusy = true;
    this.editError = '';
    try {
      const r = await api.edits.save({ app_id: a.id, id: line.id, ...(line.raw !== undefined ? { expected_old: line.raw } : {}), ...body });
      this.editing = null;
      if (r.run_id || r.rebuild_pending) this.rebuilding = { app: a.id, id: line.id };
      this.afterEdit(r, label);
      // An open assistant card for this line may now be stale: the panel reads its cards again.
      emit(HUD_EVENTS.linesChanged, { app: a.id, id: line.id });
      await this.updateComplete;
      if (body.reset) tutorialSignal('resumes:edit-reset');
      else tutorialSignal('resumes:edit-saved');
    } catch (err) {
      this.editError = err instanceof Error ? err.message : String(err);
    } finally {
      this.editBusy = false;
    }
  }

  /** Rebuild (add-resume-rebuild): the same build a line edit starts; busy until it ends; a failure says why with Retry. */
  private async rebuild(a: Application): Promise<void> {
    if (this.isBuilding(a)) return;
    this.rebuildReq = a.id;
    try {
      const r = await api.applications.rebuild(a.id);
      this.rebuildRuns.set(r.run_id, a.id);
      // Busy until the build ends (onFinished clears it), not only until the request returns.
      this.rebuilding = { app: a.id, id: '' };
      runStore.track(r.run_id);
      announce(`Rebuilding ${a.job}…`);
    } catch (err) {
      toasts.show({ message: err instanceof Error ? err.message : String(err), variant: 'error', key: 'rebuild', action: { label: 'Retry', run: () => void this.rebuild(a) } });
    } finally {
      this.rebuildReq = null;
    }
  }

  // ---------------------------------------------------------------- build options (add-resume-build-options)
  private async openOptions(a: Application): Promise<void> {
    this.optsFor = a.id;
    this.optsError = '';
    this.optsLoadFailed = false;
    this.optsDraft = {};
    this.optsSaved = {};
    this.optsLoading = true;
    try {
      const [own, d] = await Promise.all([api.applications.options(a.id), this.optsProfile ? Promise.resolve(null) : api.resumeDefaults.get()]);
      if (d) this.optsProfile = d.profile;
      this.optsSaved = own.options ?? {};
      this.optsDraft = { ...this.optsSaved };
    } catch (e) {
      if (!isAbort(e)) {
        this.optsError = e instanceof Error ? e.message : String(e);
        this.optsLoadFailed = true;
      }
    } finally {
      this.optsLoading = false;
    }
  }

  private closeOptions(): void {
    this.optsFor = null;
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('[data-testid="build-options-btn"], [data-testid="preview-more"]')?.focus());
  }

  private async saveOptions(useDefaults = false): Promise<void> {
    const a = this.apps.find((x) => x.id === this.optsFor);
    if (!a || this.optsSaving) return;
    this.optsSaving = true;
    this.optsError = '';
    try {
      const body = useDefaults ? null : cleanOptions(this.optsDraft);
      const r = await api.applications.setOptions(a.id, body && Object.keys(body).length ? body : null);
      if (r.run_id) {
        this.rebuildRuns.set(r.run_id, a.id);
        runStore.track(r.run_id);
      }
      this.afterEdit({ run_id: r.run_id, rebuild_pending: r.rebuild_pending }, `${r.label} · rebuilding`);
      this.closeOptions();
      void this.loadBuildState(sandbox.active.get());
    } catch (e) {
      this.optsError = e instanceof Error ? e.message : String(e);
    } finally {
      this.optsSaving = false;
    }
  }

  /** Close the line editor and return focus to the line it edited (its read-only copy shows again). */
  private async closeLine(id: string): Promise<void> {
    this.editing = null;
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>(`.doc-line[data-line-id="${CSS.escape(id)}"]`)?.focus();
  }

  private async openLine(line: DocLineX): Promise<void> {
    if (!this.active) return;
    this.editing = { app: this.active, id: line.id, text: line.raw ?? line.text };
    this.editError = '';
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLTextAreaElement>('[data-testid="line-text"]')?.focus();
    tutorialSignal('resumes:edit-opened');
  }

  // ---------------------------------------------------------------- viewer and assistant
  private openViewer(returnTo?: HTMLElement | null): void {
    const a = this.current();
    if (!a) {
      announce('Open a mission first.');
      return;
    }
    if (this.viewer.open) return;
    const root = this.shadowRoot;
    this.viewerReturn = returnTo ?? (root?.activeElement as HTMLElement | null) ?? (document.activeElement as HTMLElement | null);
    this.viewer.showModal();
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('[data-testid="viewer-close"]')?.focus());
  }

  private closeViewer(): void {
    if (!this.viewer?.open) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    this.viewer.close();
    this.viewerReturn?.focus();
    tutorialSignal('resumes:viewer-closed');
  }

  /** Next/Prev mission (the viewer's ← →) go through the filtered list (missions-filter D9). */
  private stepViewer(dir: number): void {
    const list = this.visible();
    if (!list.length) return;
    const i = list.findIndex((a) => a.id === this.active);
    // The open mission is hidden by the filters: start from the first (or the last) one shown.
    const next = i < 0 ? list[dir > 0 ? 0 : list.length - 1] : list[(i + dir + list.length) % list.length];
    if (next) this.openApp(next.id);
  }

  private current(): Application | undefined {
    return this.apps.find((a) => a.id === this.active);
  }

  // ---------------------------------------------------------------- missions filter (missions-filter)

  /** The missions the filter shows, in its order (memoized on the list and the filter). */
  private visible(): Application[] {
    const m = this.memo;
    if (m && m.apps === this.apps && m.filter === this.filter) return m.out;
    const out = filterMissions(this.apps, this.filter, Date.now());
    this.memo = { apps: this.apps, filter: this.filter, out };
    return out;
  }

  private missionsHash(): string {
    return sandbox.active.get() ? '#resumes' : filterHash(this.filter);
  }

  /** Storage and, while Missions shows, the hash (D6). Never during a tutorial's sandbox. */
  private persistFilter(): void {
    if (sandbox.active.get()) return;
    storeFilter(this.filter);
    const hash = location.hash;
    if (this.hidden || this.view !== 'missions' || !MISSIONS_HASH.test(hash)) return;
    replaceHash(filterHash(this.filter));
  }

  private paintFrame = 0;
  /** The next few cards of the window, on the next frame (D7). */
  private paintMore(): void {
    if (this.paintFrame) return;
    this.paintFrame = requestAnimationFrame(() => {
      this.paintFrame = 0;
      this.painted += PAINT_CHUNK;
    });
  }

  /** Take a filter without writing it anywhere (the hash's own, or the tutorial's put-back). */
  private applyFilter(next: MissionFilter): void {
    // The cards on screen that still match stay; the rest fill in over a few frames.
    const before = new Set(this.visible().slice(0, this.windowSize).map((a) => a.id));
    this.filter = next;
    const kept = this.visible().slice(0, PAGE).findIndex((a) => !before.has(a.id));
    this.painted = Math.max(PAINT_CHUNK, kept < 0 ? PAGE : kept + PAINT_CHUNK);
    this.qDraft = next.q;
    this.windowSize = PAGE;
    this.listScroll = 0;
    void this.updateComplete.then(() => {
      const el = this.listEl();
      if (el) el.scrollTop = 0;
    });
  }

  /** A change from the bar, a chip, the funnel or the assistant: shown, saved, back to the top. */
  private setFilter(next: MissionFilter): void {
    if (sameFilter(next, this.filter)) return;
    const cleared = !filterChips(next).length && filterChips(this.filter).length > 0;
    this.applyFilter(next);
    this.persistFilter();
    void this.updateComplete.then(() => {
      if (cleared) tutorialSignal('resumes:filters-cleared');
      else tutorialSignal('resumes:filtered');
    });
  }

  private onSearch(v: string): void {
    this.qDraft = v;
    if (this.qTimer) clearTimeout(this.qTimer);
    this.qTimer = setTimeout(() => {
      this.qTimer = null;
      this.setFilter({ ...this.filter, q: v.slice(0, Q_MAX) });
    }, SEARCH_DEBOUNCE_MS);
  }

  private clearAll(): void {
    if (this.qTimer) clearTimeout(this.qTimer);
    this.qTimer = null;
    this.setFilter(clearFilters(this.filter));
    announce('Filters cleared');
    this.keepFocus();
  }

  /** The control just pressed may be gone (the empty state, the last chip): focus the search then (UX review). */
  private keepFocus(): void {
    void this.updateComplete.then(() => {
      const at = this.shadowRoot?.activeElement;
      if (!at || !at.isConnected) this.renderRoot.querySelector<HTMLElement>('[data-testid="missions-search"]')?.focus();
    });
  }

  /** The assistant's `missions_filter` (D14): as the bar would set it. */
  private filterFromAssistant(t: GotoTarget): boolean {
    this.setView('missions');
    this.setFilter(filterFromAssistant({ statuses: t.statuses, q: t.q, sort: t.sort, days: t.days }));
    const n = this.visible().length;
    announce(`Missions: ${filterSummary(this.filter)}. ${showingText(n, this.apps.length)}.`);
    return true;
  }

  /** Grow the window of cards so that this mission is rendered (D7). */
  private growTo(id: string): void {
    const i = this.visible().findIndex((a) => a.id === id);
    if (i >= this.windowSize) this.windowSize = Math.ceil((i + 1) / PAGE) * PAGE;
    // Painted at once up to it: the reveal and the focus need it in this render.
    if (i >= this.painted) this.painted = i + 1;
  }

  private listEl(): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>('[data-testid="mission-log"]');
  }

  private cardEl(id: string): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(`[data-testid="mission-log"] [data-app-id="${CSS.escape(id)}"]`);
  }

  private revealNow(): void {
    const id = this.revealId;
    if (!id || !this.cardEl(id)) return;
    this.revealId = null;
    this.scrollToCard(id);
  }

  /**
   * Scroll a card into the list's view. The cards just rendered grow once their Shoelace parts
   * upgrade, which moves the card down: look again after a frame and twice more while that settles,
   * scrolling only if it is not in view (so a scroll by the user after that is never undone).
   */
  private scrollToCard(id: string, block: ScrollLogicalPosition = 'nearest'): void {
    const go = () => {
      const card = this.cardEl(id);
      const list = this.listEl();
      if (!card || !list) return;
      const c = card.getBoundingClientRect();
      const l = list.getBoundingClientRect();
      const inView = c.top >= l.top - 1 && c.top + Math.min(c.height, 48) <= l.bottom + 1;
      if (!inView || block === 'center') card.scrollIntoView?.({ block });
    };
    go();
    requestAnimationFrame(() => {
      go();
      block = 'nearest';
    });
    setTimeout(go, 150);
    setTimeout(go, 450);
  }

  /**
   * From 701px the list ends at the bottom of the viewport (D8): its top is measured with the page
   * scrolled to the top, so the filter bar, the header and the preview stay put. On a phone 70dvh.
   */
  private sizeList(): void {
    const el = this.listEl();
    if (!el || this.hidden || this.view !== 'missions') return;
    if (this.compact) {
      el.style.removeProperty('--mlist-max');
      return;
    }
    const main = this.closest('main');
    const box = el.getBoundingClientRect();
    if (!box.width) return;
    const bottom = main ? main.getBoundingClientRect().top + main.clientHeight : window.innerHeight;
    const top = box.top + (main?.scrollTop ?? 0);
    const px = Math.max(240, Math.floor(bottom - top - 24));
    if (el.style.getPropertyValue('--mlist-max') !== `${px}px`) el.style.setProperty('--mlist-max', `${px}px`);
  }

  /** The fades say there is more above or below (D8). */
  private syncFades(): void {
    const el = this.listEl();
    const wrap = el?.parentElement;
    if (!el || !wrap) return;
    const above = el.scrollTop > 2;
    const below = el.scrollTop + el.clientHeight < el.scrollHeight - 2;
    if (wrap.dataset.moreAbove !== String(above)) wrap.dataset.moreAbove = String(above);
    if (wrap.dataset.moreBelow !== String(below)) wrap.dataset.moreBelow = String(below);
  }

  private onListScroll(el: HTMLElement): void {
    this.listScroll = el.scrollTop;
    if (this.fadeFrame) return;
    this.fadeFrame = requestAnimationFrame(() => {
      this.fadeFrame = 0;
      this.syncFades();
      // Near the end of the window: the next 50 (the button stays for keyboard and screen readers).
      if (el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 160 && this.windowSize < this.visible().length) this.windowSize += PAGE;
    });
  }

  /** The stage or the Missions view shows again: its scroll, size and hash. */
  private afterShown(): void {
    if (this.hidden || this.view !== 'missions') return;
    this.sizeList();
    const el = this.listEl();
    if (el && this.listScroll && el.scrollTop !== this.listScroll) el.scrollTop = this.listScroll;
    this.syncFades();
    this.persistFilter();
  }

  /** ↑/↓/Home/End on a card's title move through the filtered list (D9). */
  private onListKey(e: KeyboardEvent): void {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key) || e.altKey || e.ctrlKey || e.metaKey) return;
    const t = e.composedPath()[0] as HTMLElement | undefined;
    if (!t?.matches?.('[data-testid="open-btn"]')) return;
    const id = t.closest('[data-app-id]')?.getAttribute('data-app-id');
    const list = this.visible();
    const i = list.findIndex((a) => a.id === id);
    if (i < 0) return;
    e.preventDefault();
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : i + (e.key === 'ArrowDown' ? 1 : -1);
    const to = list[j];
    if (!to || j === i) return;
    void this.focusCard(to.id);
  }

  private async focusCard(id: string): Promise<void> {
    this.growTo(id);
    // The card may need a frame or two to be painted (UX review: End from the first card).
    for (let i = 0; i < 30; i++) {
      await this.updateComplete;
      const btn = this.cardEl(id)?.querySelector<HTMLElement>('[data-testid="open-btn"]');
      if (btn) {
        btn.focus({ preventScroll: true });
        if (this.shadowRoot?.activeElement === btn) break;
      }
      await new Promise((r) => requestAnimationFrame(r));
    }
    this.scrollToCard(id);
  }

  private setDense(on: boolean): void {
    this.denseList = on;
    storeFlag(DENSE_KEY, on);
  }

  // ---------------------------------------------------------------- render
  private renderCommand() {
    const m = MODES[this.mode];
    const jdOpen = this.panel === 'jd';
    const s = this.scan;
    const hint = jobFieldHint(this.mode, !!this.url.trim());
    return html`<section class="panel command" aria-label="New build" data-tour="command" ?hidden=${this.view === 'documents'}>
      <form autocomplete="off" novalidate @submit=${(e: Event) => void this.launch(e)}>
        <div class="cmd-row">
          <label for="url" class="sr">Job link</label>
          <input
            id="url"
            type="url"
            data-testid="url-input"
            data-tutorial="resumes-link"
            maxlength="2000"
            placeholder=${this.compact ? 'Paste a job link' : this.asking ? 'Paste a job link, press Enter' : 'Paste a job link (Greenhouse, Lever, Ashby or any careers page) and press Enter'}
            aria-invalid=${this.launchError ? 'true' : 'false'}
            aria-describedby=${this.launchError ? 'launch-error' : nothing}
            .value=${this.url}
            @input=${(e: Event) => {
              this.url = (e.target as HTMLInputElement).value;
              this.launchError = null;
            }}
            @keydown=${(e: KeyboardEvent) => {
              if (e.key === 'Escape') (e.target as HTMLElement).blur();
            }}
          />
          <button class="btn ${this.warnProfile() ? '' : 'primary'}" data-testid="launch-btn" data-tutorial="resumes-launch" type="submit" aria-busy=${this.launching ? 'true' : 'false'} ?disabled=${this.launching}>
            ${this.launching ? html`<span class="spin" aria-hidden="true"></span>Launching…` : html`<sl-icon name="play-fill" aria-hidden="true"></sl-icon>Launch`}
          </button>
        </div>
        ${this.launchError
          ? html`<div class="field-error" id="launch-error" data-testid="launch-error" role="alert">
              <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon><span>${this.launchError.message}</span>
              ${this.launchError.pasteJd ? html`<button type="button" class="btn sm" @click=${() => void this.openJdPanel(this.launchError?.job ?? '')}>Paste JD instead</button>` : nothing}
            </div>`
          : nothing}
        <div class="cmd-tools">
          <div class="seg" role="group" aria-label="Start from">
          <button type="button" class="btn sm" data-testid="jd-toggle" data-tutorial="resumes-paste-jd" aria-expanded=${jdOpen && this.mode === 'jd' ? 'true' : 'false'} aria-controls="jd-panel" @click=${() => this.setPanel('jd', 'jd')}>
            <sl-icon name="clipboard" aria-hidden="true"></sl-icon>Paste JD
          </button>
          <button
            type="button"
            class="btn sm"
            data-testid="brief-toggle"
            data-tutorial="resumes-brief"
            aria-expanded=${jdOpen && this.mode === 'brief' ? 'true' : 'false'}
            aria-controls="jd-panel"
            title="No job description? Describe the resume you want built"
            @click=${() => this.setPanel('jd', 'brief')}
          ><sl-icon name="pencil" aria-hidden="true"></sl-icon><span>Describe<span class="long"> resume</span></span></button>
          <button type="button" class="btn sm" data-testid="batch-toggle" data-tutorial="resumes-batch" aria-expanded=${this.panel === 'batch' ? 'true' : 'false'} aria-controls="batch-panel" @click=${() => this.setPanel('batch')}>
            <sl-icon name="paperclip" aria-hidden="true"></sl-icon><span>Attach<span class="long"> .txt of links</span><span class="short"> links</span></span>
          </button>
          </div>
          <span class="keys hint"><span><kbd>/</kbd> focus</span><span><kbd>f</kbd> full screen</span><span><kbd>Esc</kbd> close</span></span>
        </div>
        <div class="expander" id="jd-panel" ?hidden=${!jdOpen}>
          <div class="jd-grid">
            <div class="field">
              <label class="field-label" for="jd">${m.label}</label>
              <textarea
                id="jd"
                class="field-input"
                data-size="lg"
                data-testid="jd-input"
                data-tutorial="resumes-text"
                placeholder=${m.placeholder}
                aria-invalid=${this.textError ? 'true' : 'false'}
                aria-describedby=${this.textError ? 'jd-error scan-sub' : 'scan-sub'}
                .value=${this.text}
                @input=${(e: Event) => this.onText((e.target as HTMLTextAreaElement).value)}
              ></textarea>
              ${this.textError ? html`<p class="field-error" id="jd-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.textError}</p>` : nothing}
              <div class="scanline">
                <span class="big" data-testid="scan-match">${s ? pct(s.match_pct) : '--'}</span>
                <span class="hint" id="scan-sub">${s ? `${s.matched.length}/${s.total_terms} keywords · claimable ${pct(s.claim_pct)}` : m.sub}</span>
                <span class="hint" role="status">${this.scanState === 'idle' ? '' : this.scanState}</span>
              </div>
              <div class="chips" data-testid="scan-chips" aria-label="Keywords found">
                ${s ? kwChips([['ok', s.matched], ['warn', s.cut], ['bad', s.gaps]], 'No known keywords found.') : html`<span class="none">${this.mode === 'brief' ? 'Describe the resume to scan.' : 'Paste a JD to scan.'}</span>`}
              </div>
              ${s ? html`<div class="hint">Green: on your resume · amber: in your profile, cut for space · red: gap (never added).</div>` : nothing}
            </div>
            <div class="jd-side">
              <div class="field">
              <label class="field-label" for="job">Job name <span class="opt">${hint.note}</span></label>
              <input
                id="job"
                class="field-input"
                data-testid="job-input"
                data-tutorial="resumes-job"
                placeholder=${JOB_PLACEHOLDER}
                maxlength="120"
                aria-required=${hint.required ? 'true' : 'false'}
                aria-invalid=${this.jobError ? 'true' : 'false'}
                aria-describedby=${this.jobError ? 'job-error job-help' : 'job-help'}
                .value=${this.job}
                @input=${(e: Event) => {
                  this.job = (e.target as HTMLInputElement).value;
                  this.jobError = '';
                }}
              />
              <p class="field-help" id="job-help">Saved as ${outputName(this.job, this.first)}</p>
              ${this.jobError ? html`<p class="field-error" id="job-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.jobError}</p>` : nothing}
              </div>
              <div class="field">
                <label class="field-label" for="headline">Headline override <span class="opt">(optional)</span></label>
                <input id="headline" class="field-input" data-testid="headline-input" placeholder="Auto-selected from your profile" maxlength="200" .value=${this.headline} @input=${(e: Event) => (this.headline = (e.target as HTMLInputElement).value)} />
              </div>
              <div class="field">
                <sl-radio-group
                  size="small"
                  label="Pages"
                  name="pages"
                  data-testid="pages-select"
                  .value=${this.pages || 'auto'}
                  @sl-change=${(e: Event) => {
                    const v = (e.target as HTMLElement & { value: string }).value;
                    this.pages = v === 'auto' ? '' : v;
                  }}
                >
                  <sl-radio-button value="auto">Auto</sl-radio-button>
                  <sl-radio-button value="1">1 page</sl-radio-button>
                  <sl-radio-button value="2">2 pages</sl-radio-button>
                  <sl-radio-button value="fit">Fit content</sl-radio-button>
                </sl-radio-group>
              </div>
              <details class="launch-options" data-testid="launch-options">
                <summary>Options <span class="opt">· ${optionsLabel({ sections: this.launchSections })}</span></summary>
                <p class="field-help">
                  Sections for this resume only. Defaults: <a href="#settings-resume">Settings → Resume defaults</a>.<hud-info-tip
                    label="About resume sections"
                    text="Sections for this resume only; it keeps them on Rebuild. Your defaults are in Settings → Resume defaults."
                  ></hud-info-tip>
                </p>
                <div class="switches">
                  ${SECTION_KEYS.map((k: SectionKey) => {
                    const on = this.launchSections[k] !== false;
                    const locked = on && !canTurnOff(this.launchSections, k);
                    return html`<sl-switch size="small" data-testid="launch-section-${k}" .checked=${on} ?disabled=${locked} @sl-change=${(e: Event) => (this.launchSections = withSection(this.launchSections, k, (e.currentTarget as HTMLInputElement).checked))}
                      >${SECTION_LABELS[k]}${locked ? html`<span slot="help-text">The last content section stays on.</span>` : nothing}</sl-switch
                    >`;
                  })}
                </div>
              </details>
            </div>
          </div>
        </div>
      </form>
      <div class="expander" id="batch-panel" ?hidden=${this.panel !== 'batch'}>
        <div class="batch-head">
          <input type="file" id="batch-file" data-testid="batch-file" accept=".txt,text/plain" hidden @change=${(e: Event) => void this.onBatchFile(e)} />
          <button type="button" class="btn sm" data-testid="batch-choose" data-tutorial="resumes-batch-file" aria-describedby="batch-help batch-count" @click=${() => this.batchInput?.click()}>
            <sl-icon name="paperclip" aria-hidden="true"></sl-icon>${this.batchName ? 'Choose another file' : 'Choose a .txt file'}
          </button>
          ${this.batchName ? html`<sl-tooltip trigger="hover" content=${this.batchName}><hud-chip data-testid="batch-file-name"><sl-icon name="file-earmark-text" aria-hidden="true"></sl-icon>${this.batchName}</hud-chip></sl-tooltip>` : nothing}
          <sl-badge variant="neutral" pill id="batch-count" data-testid="batch-count">${this.batch ? batchCountText(this.batch) : 'no file'}</sl-badge>
          <span class="hint batch-help" id="batch-help">One job link per line, or separated by commas · lines starting with <code>#</code> are skipped</span>
        </div>
        ${this.batch && this.batch.valid.length
          ? html`<div class="actions-row">
              <button type="button" class="btn sm primary" data-testid="batch-process-all" data-tutorial="resumes-batch-process" ?disabled=${this.batchBusy} @click=${() => void this.processBatch(this.batch?.valid ?? [])}>
                <sl-icon name="play-fill" aria-hidden="true"></sl-icon>Process all
              </button>
              <button type="button" class="btn sm" data-testid="batch-process-selected" ?disabled=${this.batchBusy} @click=${() => void this.processBatch((this.batch?.valid ?? []).filter((u) => this.batchChecked.has(u)))}>
                Process selected (${this.batchChecked.size})
              </button>
              <sl-checkbox
                class="push"
                data-testid="batch-select-all"
                ?checked=${(this.batch?.valid ?? []).every((u) => this.batchChecked.has(u))}
                ?indeterminate=${this.batchChecked.size > 0 && this.batchChecked.size < (this.batch?.valid.length ?? 0)}
                @sl-change=${(e: Event) => {
                  const on = (e.target as HTMLElement & { checked: boolean }).checked;
                  this.batchChecked = on ? new Set(this.batch?.valid ?? []) : new Set();
                }}
              >Select all</sl-checkbox>
            </div>`
          : nothing}
        ${this.batchError ? html`<div class="field-error" role="alert">${this.batchError}</div>` : nothing}
        <div class="batch-list" data-testid="batch-list">
          ${this.batch
            ? html`${this.batch.valid.map((href) => {
                let host = href;
                let path = '';
                try {
                  const u = new URL(href);
                  host = u.hostname;
                  path = `${u.pathname}${u.search}`;
                } catch {
                  /* shown as given */
                }
                return html`<label class="batch-item check-row" title=${href}>
                  <input
                    type="checkbox"
                    class="check"
                    .checked=${this.batchChecked.has(href)}
                    value=${href}
                    @change=${(e: Event) => {
                      const s = new Set(this.batchChecked);
                      if ((e.target as HTMLInputElement).checked) s.add(href);
                      else s.delete(href);
                      this.batchChecked = s;
                    }}
                  /><span>${host}</span><span class="bpath">${path}</span>
                </label>`;
              })}${this.batch.invalid.map((t) => html`<div class="batch-invalid" title="Not an http(s) link: skipped">Skipped: ${t}</div>`)}${!this.batch.valid.length && !this.batch.invalid.length
                ? html`<div class="empty">The file had no links.</div>`
                : nothing}`
            : nothing}
        </div>
      </div>
    </section>`;
  }

  private renderInflight() {
    const active = this.runs.filter(isActiveRun);
    return html`<div class="inflight" aria-live="polite">
      ${active.map((r, i) => {
        const since = r.status === 'queued' ? r.started_ms : (r.running_ms ?? r.started_ms);
        return html`<button
          type="button"
          class="pending"
          data-testid="mission-inflight"
          data-tutorial=${i === 0 ? 'resumes-inflight' : nothing}
          data-run-id=${r.id}
          title="Show this build's log"
          @click=${() => {
            // The build queue and log live in the shell's Activity dock (design.md D14).
            emit(HUD_EVENTS.activityOpen, { runId: r.id });
          }}
        >
          <span class="spin" aria-hidden="true"></span><span class="pj">${r.job}</span><span class="pt">${r.status === 'queued' ? `queued #${r.position ?? 1} · ${fmtDur(this.now - since)}` : fmtDur(this.now - since)}</span>
          <span class="ps">${r.status === 'queued' ? 'Waiting for a build slot…' : stepOf(r)}</span>
        </button>`;
      })}
    </div>`;
  }

  /** track-applications-from-gmail: "From Gmail" when the last status change came from an email. */
  private gmailChip(a: Application) {
    const g = gmailTag(a);
    return g ? html`<span class="gmail-tag" data-testid="gmail-tag" @click=${(e: Event) => e.stopPropagation()}>From Gmail<hud-info-tip trigger="hover" label="Why ${a.job} moved" text=${g}></hud-info-tip></span>` : nothing;
  }

  private renderMission(a: Application, pos: number, size: number) {
    const m = a.report?.match_pct ?? 0;
    const file = fileOf(a);
    const draft = this.notesDraft.get(a.id);
    const tone = atsTone(m);
    const stop = (e: Event) => e.stopPropagation();
    const applyChip = this.applyChip(a);
    const gmailChip = this.gmailChip(a);
    return html`<article class="mcard ${this.active === a.id ? 'active' : ''} ${this.denseList ? 'dense' : ''}" role="listitem" aria-posinset=${pos} aria-setsize=${size} data-app-id=${a.id} @click=${() => this.openApp(a.id, false)}>
      <sl-tooltip trigger="hover" data-testid="mission-title-tip" content="${a.job} · built ${ago(a.updated_ms)}" placement="top-start" hoist>
        <button
          type="button"
          class="job"
          data-testid="open-btn"
          data-tutorial="resumes-open"
          aria-label="Open ${a.job}"
          aria-current=${this.active === a.id ? 'true' : nothing}
          @click=${(e: Event) => {
            stop(e);
            // q2-6 (polish F2): the hover tooltip would cover the card being opened.
            void ((e.currentTarget as HTMLElement).closest('sl-tooltip') as (HTMLElement & { hide?: () => Promise<void> }) | null)?.hide?.();
            this.openApp(a.id, false);
          }}
        >${a.job}</button>
      </sl-tooltip>
      <div class="meta">
        <sl-select
          class="label-sr"
          size="small"
          hoist
          data-testid="status-select"
          label="Status for ${a.job}"
          aria-label="Status for ${a.job}"
          .value=${a.status}
          @click=${stop}
          @sl-change=${(e: Event) => {
            const v = (e.target as HTMLElement & { value: string }).value as AppStatus;
            if (v && v !== a.status) void this.setStatus(a, v);
          }}
        >
          ${STATUSES.map((st) => html`<sl-option value=${st}>${statusLabel(st)}</sl-option>`)}
        </sl-select>
        <span class="ats ${tone}" title="ATS match">${pct(m)}</span>
      </div>
      <div class="row">
        <input
          class="notes field-input"
          placeholder="Notes…"
          maxlength="2000"
          aria-label="Notes for ${a.job}"
          title=${(draft ?? a.notes ?? '') || nothing}
          .value=${draft ?? a.notes ?? ''}
          @click=${stop}
          @input=${(e: Event) => {
            const m2 = new Map(this.notesDraft);
            m2.set(a.id, (e.target as HTMLInputElement).value);
            this.notesDraft = m2;
          }}
          @change=${(e: Event) => void this.saveNotes(a, (e.target as HTMLInputElement).value)}
        />
          <sl-tooltip trigger="hover" content=${a.last_download_ms ? `Download ${file} · downloaded ${a.downloads}×, last ${new Date(a.last_download_ms).toLocaleString()}` : `Download ${file} · never downloaded`} hoist>
            <a
              class="btn sm dl"
              data-testid="download-btn"
              href=${dlUrl(a)}
              download=${file}
              aria-label="Download ${file} (downloaded ${a.downloads} time${a.downloads === 1 ? '' : 's'})"
              @click=${(e: Event) => {
                stop(e);
                this.afterDownload();
              }}
              ><sl-icon name="download" aria-hidden="true"></sl-icon><span data-testid="downloads" aria-hidden="true">${a.downloads}</span></a
            >
          </sl-tooltip>
        ${this.renderApplyMenu(a, 'card')}
        ${isHttpUrl(a.report?.source?.url)
          ? html`<sl-tooltip trigger="hover" content="Open the job listing" hoist
              ><a class="btn sm ghost icon-only" href=${a.report.source?.url ?? ''} target="_blank" rel="noopener noreferrer" data-testid="source-link" aria-label="Open the job listing for ${a.job}" @click=${stop}
                ><sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon></a
            ></sl-tooltip>`
          : nothing}
        <hud-confirm-delete size="sm" icon-only label="Delete" item="${a.job} from the tracker" hint="Delete from the tracker (keeps the PDF on disk)" @click=${stop} @hud-confirm=${() => void this.removeMission(a)}></hud-confirm-delete>
      </div>
      ${isDemo(a) || rep(a).from_brief || applyChip !== nothing || gmailChip !== nothing || this.isStale(a)
        ? html`<div class="tags">
            ${gmailChip}
            ${this.isStale(a) ? html`<hud-chip tone="info" data-testid="stale-badge">${this.staleWhy(a) === 'options' ? 'Defaults changed' : 'Profile changed'}</hud-chip>` : nothing}
            ${applyChip}
            ${isDemo(a) ? html`${demoChip('Demo mission from the tutorial: not a real resume', 'mission-tutorial-chip')}` : nothing}
            ${rep(a).from_brief ? html`<hud-chip data-testid="brief-tag" data-tutorial="resumes-brief-tag" title="Built from your description, not a job description">from brief</hud-chip>` : nothing}
          </div>`
        : nothing}
    </article>`;
  }

  /** The empty-profile warning is on screen: its Complete your profile is the stage's one primary. */
  private warnProfile(): boolean {
    return this.loaded && !this.apps.length && this.profileEmpty && !sandbox.active.get();
  }

  private renderMissions() {
    let body: unknown;
    // An error is never shown next to "No missions yet"; "loaded before" only when there is something
    // on screen from before (audit round 4, S3).
    const had = this.loaded && this.apps.length > 0;
    // One error component (audit round 5, T2); the banner stacks Retry under the text (T3).
    const alert = this.loadError
      ? html`<hud-error
          variant="banner"
          data-testid="missions-error"
          heading=${had ? "Couldn't refresh your missions" : "Couldn't load your missions"}
          message=${this.loadError}
          note=${had ? 'Showing what was loaded before.' : ''}
          ?no-dismiss=${!had}
          @hud-retry=${() => void this.refresh()}
        ></hud-error>`
      : nothing;
    const shown = this.visible();
    const cards = shown.length > 0 && had;
    if (this.loadError && !had) body = nothing;
    else if (!this.loaded) body = html`<div class="empty" aria-busy="true">Loading missions…</div>`;
    else if (this.warnProfile())
      body = html`<hud-state data-testid="resumes-empty-profile" heading=${EMPTY.profile.heading} message=${EMPTY.profile.message}>
        <a slot="action" class="btn primary" href=${EMPTY.profile.href}><sl-icon name="person-badge" aria-hidden="true"></sl-icon>${EMPTY.profile.cta}</a>
      </hud-state>`;
    else if (!this.apps.length)
      body = html`<div class="empty" ?hidden=${this.runs.some(isActiveRun)}>No missions yet. Paste a job link above and press Enter.
        <div class="actions"><button type="button" class="btn sm" @click=${() => this.urlInput.focus()}><sl-icon name="link-45deg" aria-hidden="true"></sl-icon>Paste a job link</button></div></div>`;
    else if (!shown.length)
      body = html`<div class="empty" data-testid="missions-empty">No missions match these filters
        <div class="actions"><button type="button" class="btn sm" data-tutorial="resumes-filter-clear" @click=${() => this.clearAll()}><sl-icon name="x-circle" aria-hidden="true"></sl-icon>Clear filters</button></div></div>`;
    else {
      const win = shown.slice(0, this.windowSize);
      const rest = shown.length - win.length;
      const paint = win.slice(0, Math.max(this.painted, PAINT_CHUNK));
      if (paint.length < win.length) this.paintMore();
      // repeat: a card already on screen is moved, never built again, when the filter or order changes.
      body = html`${repeat(paint, (a) => a.id, (a, i) => this.renderMission(a, i + 1, shown.length))}${rest > 0
        ? html`<div class="more-row" role="listitem"><button type="button" class="btn sm" data-testid="missions-more" @click=${() => (this.windowSize += PAGE)}>Show ${Math.min(PAGE, rest)} more <span class="n">(${rest} left)</span></button></div>`
        : nothing}`;
    }
    const hiddenOpen = !!this.active && had && shown.length > 0 && !shown.some((a) => a.id === this.active) && this.apps.some((a) => a.id === this.active);
    return html`<section class="panel" aria-labelledby="h-log" data-tour="missions">
        <div class="missions-head">
          <h2 id="h-log" tabindex="-1">Missions ${this.apps.length ? html`<sl-badge variant="neutral" pill>${this.apps.length} tracked</sl-badge>` : nothing}</h2>
          ${this.renderRebuildAll(shown)}
        </div>
        ${alert} ${this.renderInflight()} ${had ? this.renderFilterBar(shown) : nothing}
        ${hiddenOpen
          ? html`<p class="mf-hidden" data-testid="missions-hidden-note">Open mission hidden by filters · <button type="button" class="linkish" @click=${() => this.clearAll()}>Show all</button></p>`
          : nothing}
        <div class="mlist-wrap" data-testid="mission-log-wrap">
          <div
            class="missions"
            data-testid="mission-log"
            role=${cards ? 'list' : nothing}
            aria-label=${cards ? 'Missions' : nothing}
            @scroll=${(e: Event) => this.onListScroll(e.currentTarget as HTMLElement)}
            @keydown=${(e: KeyboardEvent) => this.onListKey(e)}
          >
            ${body}
          </div>
        </div>
      </section>
      ${this.renderIntel()}`;
  }

  /**
   * The filter bar (D2): the search, the stage pills with their counts, the active filters as chips,
   * then the count with the View menu (sort, date, Compact list). On a phone (D12) the pills fold into
   * the "Filters (N)" popover.
   */
  private renderFilterBar(shown: Application[]) {
    const f = this.filter;
    const counts = stageCounts(this.apps, f, Date.now());
    const chips = filterChips(f);
    const all = isAll(f);
    const narrow = this.compact;
    const activeTotal = ACTIVE_STAGES.reduce((n, s) => n + counts[s], 0);
    const days = DAYS.some((d) => d.value === f.days) ? DAYS : [...DAYS, { value: f.days, label: `Past ${f.days} days` }];
    const sortLabel = SORTS.find((o) => o.value === f.sort)?.label ?? 'Newest';
    const view = html`<sl-dropdown
      hoist
      placement="bottom-end"
      data-testid="missions-view"
      @sl-select=${(e: CustomEvent<{ item: { value: string } }>) => {
        const [k, v] = e.detail.item.value.split(':');
        if (k === 'sort') this.setFilter({ ...this.filter, sort: v as MissionSort });
        else if (k === 'days') this.setFilter({ ...this.filter, days: Number(v) || 0 });
        else if (k === 'dense') this.setDense(!this.denseList);
      }}
    >
      <button type="button" class="btn sm ghost mf-view" slot="trigger" data-testid="missions-sort" aria-haspopup="menu" aria-label="Sort and view: ${sortLabel}"><sl-icon name="sort-down" aria-hidden="true"></sl-icon>${sortLabel}</button>
      <sl-menu>
        <sl-menu-label>Sort</sl-menu-label>
        ${SORTS.map((o) => html`<sl-menu-item type="checkbox" value="sort:${o.value}" ?checked=${f.sort === o.value}>${o.label}</sl-menu-item>`)}
        <sl-divider></sl-divider>
        <sl-menu-label>Reached its stage</sl-menu-label>
        ${days.map((o) => html`<sl-menu-item type="checkbox" value="days:${o.value}" ?checked=${f.days === o.value}>${o.label}</sl-menu-item>`)}
        <sl-divider></sl-divider>
        <sl-menu-item type="checkbox" value="dense" data-testid="missions-compact" ?checked=${this.denseList}>Compact list</sl-menu-item>
      </sl-menu>
    </sl-dropdown>`;
    const pills = html`<div class="mf-stages" role="group" aria-label="Stage">
      <button type="button" class="mf-pill" data-testid="missions-stage" data-stage="all" aria-pressed=${all ? 'true' : 'false'} @click=${() => this.setFilter(showAll(f))}>All <span class="n">${activeTotal}</span></button>
      ${ACTIVE_STAGES.map(
        (st) => html`<button
          type="button"
          class="mf-pill"
          data-testid="missions-stage"
          data-stage=${st}
          data-tutorial=${st === 'applied' ? 'resumes-filter-stage' : nothing}
          aria-pressed=${!all && f.stages.includes(st) ? 'true' : 'false'}
          @click=${() => this.setFilter(toggleStage(f, st))}
        >${statusLabel(st)} <span class="n">${counts[st]}</span></button>`,
      )}
      <button type="button" class="mf-pill arch" data-testid="missions-archived" aria-pressed=${showsArchived(f) ? 'true' : 'false'} @click=${() => this.setFilter(toggleArchived(f))}>Show archived (${counts.archived})</button>
    </div>`;
    const panel = html`<div
      class="mf-panel"
      id="mf-panel"
      ?hidden=${narrow && !this.filtersOpen}
      @keydown=${(e: KeyboardEvent) => {
        if (narrow && e.key === 'Escape' && this.filtersOpen) {
          e.stopPropagation();
          this.filtersOpen = false;
          void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('[data-testid="missions-filters-toggle"]')?.focus());
        }
      }}
    >
      ${pills}
    </div>`;
    return html`<div class="mfilter" data-testid="missions-filter" role="search" aria-label="Filter missions">
      <div class="mf-top">
        <input
          type="search"
          class="field-input mf-search"
          data-testid="missions-search"
          data-tutorial="resumes-filter-search"
          placeholder="Company or role"
          aria-label="Search missions"
          maxlength=${Q_MAX}
          .value=${this.qDraft}
          @input=${(e: Event) => this.onSearch((e.target as HTMLInputElement).value)}
        />
        ${narrow
          ? html`<button
              type="button"
              class="btn sm"
              data-testid="missions-filters-toggle"
              data-tutorial="resumes-filters-toggle"
              aria-expanded=${this.filtersOpen ? 'true' : 'false'}
              aria-controls="mf-panel"
              @click=${() => (this.filtersOpen = !this.filtersOpen)}
            ><sl-icon name="funnel" aria-hidden="true"></sl-icon>Filters${chips.length ? ` (${chips.length})` : ''}</button>`
          : nothing}
      </div>
      ${panel}
      ${chips.length
        ? html`<div class="mf-chips">
            ${chips.map((c) => html`<button type="button" class="mf-chip" data-testid="missions-chip" data-key=${c.key} title=${c.label} aria-label="Remove filter: ${c.label}" @click=${() => this.removeChip(c.key)}><span>${c.label}</span><sl-icon name="x-lg" aria-hidden="true"></sl-icon></button>`)}
            <button type="button" class="btn sm ghost" data-testid="missions-clear" data-tutorial=${shown.length ? 'resumes-filter-clear' : nothing} @click=${() => this.clearAll()}>Clear filters</button>
          </div>`
        : nothing}
      <div class="mf-foot">
        <p class="mf-status" data-testid="missions-status" role="status" aria-live="polite">${showingText(shown.length, this.apps.length)}</p>
        ${view}
      </div>
    </div>`;
  }

  private removeChip(key: ChipKey): void {
    if (key === 'q' && this.qTimer) {
      clearTimeout(this.qTimer);
      this.qTimer = null;
    }
    this.setFilter(removeChip(this.filter, key));
    this.keepFocus();
  }

  /** "Rebuild all stale (N)" (only when N > 0), then its progress with Cancel, then what happened. */
  private renderRebuildAll(shown: Application[]) {
    const st = this.allState;
    if (st?.running) {
      return html`<div class="rebuild-all" data-testid="rebuild-all-progress" role="status" aria-live="polite">
        <span class="spin" aria-hidden="true"></span><span>${rebuildAllText(st)}</span>
        <button type="button" class="btn sm ghost" data-testid="rebuild-all-cancel" aria-disabled=${st.cancelling ? 'true' : 'false'} @click=${() => this.rebuildAll.cancel()}>Cancel</button>
      </div>`;
    }
    const stale = this.staleIds();
    const n = stale.length;
    if (!n) return nothing;
    // missions-filter (D11): it stays global; the label says how many of them the filters hide.
    const showing = new Set(shown.map((a) => a.id));
    const hidden = stale.filter((id) => !showing.has(id)).length;
    return html`<sl-tooltip trigger="hover" content=${rebuildAllTip(n, hidden)}
      ><button type="button" class="btn sm rebuild-stale" data-testid="rebuild-all-stale" @click=${() => void this.startRebuildAll()}>
        <sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>${rebuildAllLabel(n, hidden)}
      </button></sl-tooltip
    >`;
  }

  private renderIntel() {
    const s = this.stats;
    const rows = s ? intelRows(s) : [];
    // No zeros while the missions are loading or failed (T3); words below 3 applications (T11).
    const ready = this.loaded && !(this.loadError && !this.apps.length);
    const fv = funnelView(s?.by_status, ready);
    let funnel: unknown;
    if (fv.mode === 'pending') funnel = STATUSES.map((k) => html`<div class="frow"><span>${statusLabel(k)}</span><span></span><span class="num" title="Not loaded yet">—</span></div>`);
    else if (fv.mode === 'text') funnel = html`<p class="funnel-text">${fv.text}</p>`;
    else
      funnel = STATUSES.map((k) => {
        const n = s?.by_status[k] ?? 0;
        // missions-filter: a row is a quick filter (only that stage).
        const only = this.filter.stages.length === 1 && this.filter.stages[0] === k;
        return html`<button
          type="button"
          class="frow fbtn"
          data-testid="funnel-row"
          data-stage=${k}
          aria-pressed=${only ? 'true' : 'false'}
          aria-label="${statusLabel(k)}, ${n}"
          title="Show only ${statusLabel(k)}"
          @click=${() => {
            this.setView('missions');
            this.setFilter(onlyStage(this.filter, k));
            // The list may be out of view (a phone: the funnel is below it).
            void this.updateComplete.then(() => this.renderRoot.querySelector('[data-testid="missions-filter"]')?.scrollIntoView?.({ block: 'nearest' }));
          }}
        ><span>${statusLabel(k)}</span><span class="fbar" aria-hidden="true"><i ${widthPct((100 * n) / fv.max)}></i></span><span class="num">${n}</span></button>`;
      });
    // Round 10 (X8): Intel counts only real missions (GET /api/stats is a real read in the sandbox),
    // so beside the demo missions of a tutorial it says so instead of "No missions yet".
    if (sandbox.active.get())
      return html`<section class="panel" aria-labelledby="h-intel">
        <h2 id="h-intel">Intel</h2>
        <p class="none" data-testid="intel-sandbox">Hidden during the tutorial: Intel counts only your own missions, never the demo ones.</p>
      </section>`;
    return html`<section class="panel" aria-labelledby="h-intel">
      <h2 id="h-intel">Intel</h2>
      <div class="funnel" data-testid="intel-funnel" role="group" aria-label="Missions by status" aria-busy=${fv.mode === 'pending' && !this.loadError ? 'true' : 'false'}>${funnel}</div>
      <div class="sub">Most requested skills you lack</div>
      <div class="intel" data-testid="intel-gaps">
        ${rows.length
          ? rows.map(
              (r) => html`<div class="frow intel-item ${r.common ? 'common' : ''}">
                <span>${r.term}</span>${r.bar === null ? html`<span></span>` : html`<span class="fbar" aria-hidden="true"><i ${widthPct(r.bar)}></i></span>`}<span class="num">${r.label}</span>
              </div>`,
            )
          : html`<div class="none">No gaps recorded yet.</div>`}
      </div>
    </section>`;
  }

  private renderInsights() {
    const a = this.current();
    const r = a?.report;
    const x = a ? rep(a) : undefined;
    const m = Math.max(0, Math.min(100, r?.match_pct ?? 0));
    const conf = x?.confidence ?? [];
    const rounds = x?.rounds ?? [];
    return html`<section class="panel" aria-labelledby="h-score" data-tour="score" data-tutorial-result>
        <h2 id="h-score">ATS score ${a
          ? html`<hud-chip class="head-chip" wrap data-testid="score-job">${a.job}</hud-chip>`
          : html`<hud-chip class="head-chip">no mission</hud-chip>`}</h2>
        <div class="gauge">
          <div data-tutorial="resumes-ats"><div class="v ${r ? atsTone(m) : ''}" data-testid="gauge-match">${r ? pct(r.match_pct) : '--'}</div><div class="k hint">ATS match</div></div>
          <dl class="readouts">
            <dt>Claimable</dt><dd data-testid="gauge-claim">${r ? pct(r.claim_pct) : '--'}</dd>
            <dt>PDF verified</dt><dd data-testid="gauge-verified">${r ? (r.pdf_check?.status === 'not_verified' ? 'Not verified' : pct(r.verified_pct)) : '--'}</dd>
            <dt>Keywords</dt><dd>${r ? `${r.matched.length} / ${r.total_terms}` : '--'}</dd>
            <dt>Pages</dt><dd>${r?.pages || '--'}</dd>
            <dt>Headline</dt><dd class="clamp" data-testid="gauge-headline">${r?.headline ? html`<sl-tooltip trigger="hover focus" content=${r.headline}><span tabindex="0">${r.headline}</span></sl-tooltip>` : '--'}</dd>
          </dl>
        </div>
        ${headlineOriginLine(r) ? html`<p class="hint headline-origin" data-testid="headline-origin">Headline: ${headlineOriginLine(r)}</p>` : nothing}
        ${this.renderSummaryOrigin(r)}
        ${r
          ? m >= 95
            ? html`<div class="target ok"><sl-icon name="check-circle" aria-hidden="true"></sl-icon>Target met: ≥95% ATS match</div>`
            : html`<div class="target low"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${(95 - m).toFixed(1)} pts below the 95% target${r.gaps.length ? ` · ${r.gaps.length} gap${r.gaps.length > 1 ? 's' : ''}` : ''}</div>`
          : nothing}
        <div class="sub">Matched</div>
        <div class="chips" data-testid="matched-chips">${r ? kwChips([['ok', r.matched]], 'None') : html`<span class="none">--</span>`}</div>
        <div class="sub">Gaps &amp; cut for space</div>
        <div class="chips" data-testid="gap-chips" data-tutorial="resumes-gaps">${r ? kwChips([['warn', r.cut], ['bad', r.gaps]], 'No gaps: everything the JD asks for is on your resume.') : html`<span class="none">--</span>`}</div>
      </section>
      <section class="panel" aria-labelledby="h-conf">
        <h2 id="h-conf">Skill confidence <sl-badge variant="neutral" pill data-testid="confidence-score">${conf.length ? `${Math.round((r?.confidence_score ?? 0) * 100)}%` : '--'}</sl-badge></h2>
        <div class="hint" data-testid="source-info">
          ${r?.source
            ? html`Source: ${isHttpUrl(r.source.url) ? html`<a href=${r.source.url} target="_blank" rel="noopener noreferrer">${r.source.title || r.source.url}</a>` : r.source.title || r.source.url} · via ${r.source.strategy} · extraction quality ${Number(r.source.quality).toFixed(2)}`
            : a
              ? 'Source: pasted JD'
              : nothing}
          ${a ? html`<hud-jd-view app-id=${a.id}></hud-jd-view>` : nothing}
        </div>
        <div class="sub">Evidence per JD skill</div>
        <div data-testid="confidence-list">
          ${conf.length
            ? conf.map(
                (c) => {
                  const row = html`<div class="conf">
                    <span>${c.surface}</span><span class="fbar" aria-hidden="true"><i ${widthPct(Math.round(c.confidence * 100))}></i></span><span class="lvl">${c.level}</span>
                  </div>`;
                  return c.evidence ? html`<sl-tooltip trigger="hover" content=${c.evidence}>${row}</sl-tooltip>` : row;
                },
              )
            : html`<span class="none">${a ? 'Not evaluated for this build (rebuild to score evidence).' : 'Built resumes show how strongly each skill is evidenced.'}</span>`}
        </div>
        <div class="sub">Build rounds</div>
        <div data-testid="rounds">
          ${rounds.length
            ? rounds.map(
                (rd) => html`<div class="round"><span class=${rd.best ? 'best' : ''}>R${rd.round}${rd.best ? ' · best' : ''}</span><span title=${rd.label}>${rd.label}</span><span class="num ${rd.best ? 'best' : ''}">${rd.best ? `${rd.score.toFixed(1)} best` : rd.score.toFixed(1)}</span></div>`,
              )
            : html`<span class="none">--</span>`}
        </div>
      </section>`;
  }

  private renderDoc(a: Application) {
    const doc = docOf(a);
    if (!doc.length) {
      return html`<div class="empty">This resume was built before click-to-edit existed.
        <div class="actions"><button type="button" class="btn sm" data-testid="doc-rebuild" @click=${() => void this.rebuild(a)}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Rebuild to enable editing</button></div></div>`;
    }
    const stale = rep(a).stale_overrides ?? [];
    let section: string | undefined;
    const out: unknown[] = [];
    // The first bullet is the anchor the "Edit the resume text" tutorial points at.
    const firstBullet = doc.find((l) => l.id.startsWith('exp/'))?.id;
    if (stale.length) out.push(html`<div class="stale" data-testid="stale-overrides" role="status">${staleText(stale)}</div>`);
    for (const l of doc) {
      if (l.section !== section) {
        section = l.section;
        out.push(html`<div class="doc-sec">${section}</div>`);
      }
      const rebuilding = this.rebuilding?.app === a.id && this.rebuilding.id === l.id;
      const open = !!this.editing && this.editing.app === a.id && this.editing.id === l.id;
      // While a line is edited its read-only copy is hidden: the editor shows the text once (round 6 U7).
      out.push(html`<button type="button" class="doc-line ${l.overridden ? 'overridden' : ''} ${rebuilding ? 'rebuilding' : ''}" data-line-id=${l.id} data-tutorial=${l.id === firstBullet ? 'resumes-line' : nothing} title="Click to edit" ?hidden=${open} aria-expanded=${open ? 'true' : 'false'} @click=${() => void this.openLine(l)}>
        ${l.text}${l.overridden ? html`<span class="tagx">this resume</span>` : nothing}
      </button>`);
      if (open) out.push(this.renderLineEditor(a, l));
    }
    return out;
  }

  private renderLineEditor(a: Application, l: DocLineX) {
    const isBullet = l.id.startsWith('exp/');
    const text = this.editing?.text ?? '';
    return html`<div class="line-editor">
      <label class="field-label" for="line-text">${lineEditorLabel(l)}</label>
      <textarea
        id="line-text"
        class="field-input"
        data-size="sm"
        data-testid="line-text"
        data-tutorial="resumes-line-text"
        .value=${text}
        @input=${(e: Event) => {
          if (this.editing) this.editing = { ...this.editing, text: (e.target as HTMLTextAreaElement).value };
        }}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            this.closeLine(l.id);
          }
        }}
      ></textarea>
      ${this.editError ? html`<div class="field-error" role="alert">${this.editError}</div>` : nothing}
      <div class="actions-row">
        <button type="button" class="btn sm primary" data-testid="line-save-resume" data-tutorial="resumes-line-save" ?disabled=${this.editBusy} aria-busy=${this.editBusy ? 'true' : 'false'} @click=${() => void this.sendEdit(a, l, { text: this.editing?.text ?? '', scope: 'resume' }, 'Saved for this resume · rebuilding')}>Save: this resume</button>
        <button type="button" class="btn sm" data-testid="line-save-everywhere" ?disabled=${this.editBusy} @click=${() => void this.sendEdit(a, l, { text: this.editing?.text ?? '', scope: 'everywhere' }, 'Saved to your profile · rebuilding')}>Save: everywhere</button>
        ${isBullet ? html`<button type="button" class="btn sm" data-testid="line-hide" ?disabled=${this.editBusy} @click=${() => void this.sendEdit(a, l, { hide: true, scope: 'resume' }, 'Hidden on this resume · rebuilding')}>Hide on this resume</button>` : nothing}
        ${l.overridden ? html`<button type="button" class="btn sm ghost" data-testid="line-reset" data-tutorial="resumes-line-reset" ?disabled=${this.editBusy} @click=${() => void this.sendEdit(a, l, { reset: true, scope: 'resume' }, 'Reset to your profile · rebuilding')}>Reset</button>` : nothing}
        <button type="button" class="btn sm ghost push" @click=${() => this.closeLine(l.id)}>Cancel</button>
      </div>
    </div>`;
  }

  private renderPreview() {
    const a = this.current();
    const followed = this.runs.find((r) => r.id === this.follow && isActiveRun(r));
    const building = followed
      ? html`<div class="building" data-testid="preview-building" role="status" aria-live="polite">
          <span class="spin" aria-hidden="true"></span>
          <div class="big">Building ${followed.job}… ${fmtDur(this.now - (followed.running_ms ?? followed.started_ms))}</div>
          <div class="step">${followed.status === 'queued' ? `Queued #${followed.position ?? 1}: waiting for a build slot` : stepOf(followed)}</div>
        </div>`
      : html`<div class="building" data-testid="preview-building" hidden></div>`;
    return html`<section class="panel preview-panel" aria-labelledby="detail-title" data-tour="preview">
      ${building}
      <div class="detail-head">
        ${a ? this.renderTitle(a) : html`<span class="title" id="detail-title" data-testid="detail-title">No mission open</span>`}
        ${a ? html`${this.renderField(a, 'company')}${this.renderField(a, 'role')}` : nothing}
        ${a
          ? html`<span class="src">${isHttpUrl(a.report?.source?.url)
                ? html`<a href=${a.report.source?.url ?? ''} target="_blank" rel="noopener noreferrer">Job listing<span class="sr"> (opens in a new tab)</span></a>`
                : 'Pasted job description'} · built ${ago(a.updated_ms)} ·
                <span data-testid="options-label">${this.buildState?.items[a.id]?.label ?? 'Uses your defaults'}</span></span>
              <div class="detail-actions">
                ${this.renderGenerateMenu(a)} ${this.renderApplyMenu(a, 'header')}
                ${this.crowded ? nothing : this.renderRebuildControls(a)}
                ${this.crowded
                  ? html`<span class="more-wrap" data-tutorial="resumes-rebuild">${this.renderMoreMenu(a)}</span>`
                  : html`<sl-tooltip content="Full screen (F)"
                        ><button type="button" class="btn sm icon-only" data-testid="fullscreen-btn" data-tutorial="resumes-fullscreen" aria-label="Full screen" aria-keyshortcuts="F" @click=${() => this.openViewer()}><sl-icon name="arrows-fullscreen" aria-hidden="true"></sl-icon></button
                      ></sl-tooltip>
                      <sl-tooltip content="Open the PDF in a new tab"
                        ><a class="btn sm icon-only" data-testid="open-new-tab" href=${pdfUrl(a)} target="_blank" rel="noopener" aria-label="Open the PDF in a new tab"><sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon></a
                      ></sl-tooltip>`}
                ${this.tight
                  ? nothing
                  : html`<a class="btn sm" data-testid="preview-download" href=${dlUrl(a)} download=${fileOf(a)} @click=${() => this.afterDownload()}><sl-icon name="download" aria-hidden="true"></sl-icon>Download</a>`}
              </div>`
          : nothing}
      </div>
      ${a
        ? html`<div class="doc-tabs">
            <sl-radio-group
              size="small"
              class="label-sr"
              label="Resume view"
              name="doc-view"
              data-testid="doc-tabs"
              .value=${this.docTab}
              @sl-change=${(e: Event) => void this.showTab((e.target as HTMLElement & { value: string }).value === 'edit' ? 'edit' : 'pdf')}
            >
              <sl-radio-button value="pdf" data-testid="doc-tab-pdf" data-tutorial="resumes-tab-pdf"><sl-icon slot="prefix" name="file-earmark-pdf" aria-hidden="true"></sl-icon>PDF</sl-radio-button>
              <sl-radio-button value="edit" data-testid="doc-tab-edit" data-tutorial="resumes-tab-edit"><sl-icon slot="prefix" name="pencil" aria-hidden="true"></sl-icon>Edit text</sl-radio-button>
            </sl-radio-group>
            <span class="hint">Click any line to change it for this resume or everywhere; the PDF rebuilds automatically.</span>
          </div>`
        : nothing}
      ${a ? this.renderStaleNotice(a) : nothing} ${a ? this.renderPdfCheck(a) : nothing} ${a ? this.renderBuildWarnings(a) : nothing} ${a ? this.renderFitSummary(a) : nothing}
      <div class="doc-pane" data-testid="doc-lines" ?hidden=${!a || this.docTab !== 'edit'}>${a && this.docTab === 'edit' ? this.renderDoc(a) : nothing}</div>
      <div class="preview-empty" data-testid="preview-empty" ?hidden=${!!a || !!followed}>
        <sl-icon class="icon-lg" name="file-earmark-text" aria-hidden="true"></sl-icon>
        <div>Paste a job link above, or open a mission on the left.</div>
        <button type="button" class="btn sm" data-testid="preview-empty-cta" @click=${() => this.urlInput.focus()}><sl-icon name="link-45deg" aria-hidden="true"></sl-icon>Paste a job link</button>
      </div>
      ${a ? keyed(this.tight, html`<iframe class="preview" data-testid="pdf-preview" title="Resume PDF preview" src=${viewSrc(a, !this.tight)} ?hidden=${this.docTab !== 'pdf'}></iframe>`) : nothing}
    </section>`;
  }

  /**
   * The detail header's title (mission-rename): click it or the pencil to rename in place. Enter,
   * Save or leaving the input saves; Esc cancels; a failed save keeps the text with Retry.
   */
  private renderTitle(a: Application) {
    const r = this.renameOf(a);
    if (r.phase === 'idle') {
      return html`<span class="title-row">
        <sl-tooltip trigger="hover" content=${fileOf(a)}
          ><span class="title" id="detail-title" data-testid="detail-title" @click=${() => this.startRename(a)}>${a.job}</span></sl-tooltip
        ><sl-tooltip trigger="hover" content="Rename"
          ><button type="button" class="btn sm ghost icon-only rename-btn" data-testid="rename-btn" aria-label="Rename mission" @click=${() => this.startRename(a)}>
            <sl-icon name="pencil" aria-hidden="true"></sl-icon></button
        ></sl-tooltip>
      </span>`;
    }
    const saving = r.phase === 'saving';
    const error = r.phase === 'editing' ? r.error : null;
    return html`<form
      class="rename"
      data-testid="rename-form"
      aria-busy=${saving ? 'true' : 'false'}
      @submit=${(e: Event) => {
        e.preventDefault();
        void this.submitRename(a);
      }}
    >
      <span class="sr" id="detail-title">${a.job}</span>
      <input
        class="field-input rename-input"
        data-testid="rename-input"
        aria-label="Mission name"
        aria-invalid=${error ? 'true' : 'false'}
        aria-describedby=${error ? 'rename-error' : nothing}
        autocomplete="off"
        spellcheck="false"
        ?readonly=${saving}
        .value=${r.text}
        @input=${(e: Event) => this.renameEvent(a, { type: 'input', text: (e.target as HTMLInputElement).value })}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            this.cancelRename(a);
          } else if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault();
            void this.submitRename(a);
          }
        }}
        @blur=${() => {
          // Leaving the input saves, unless it is showing an error (Retry is the way on).
          const now = this.renameOf(a);
          if (now.phase === 'editing' && !now.error) void this.submitRename(a, false);
        }}
      />
      <button type="submit" class="btn sm" data-testid="rename-save" aria-disabled=${saving ? 'true' : 'false'}>
        ${saving ? html`<span class="spin" aria-hidden="true"></span>Saving…` : 'Save'}
      </button>
      <hud-info-tip label="About renaming" text="Only the name changes. The resume, its files and its history stay; downloads use the new name. Esc cancels."></hud-info-tip>
      ${error
        ? html`<p class="rename-error" id="rename-error" role="alert" data-testid="rename-error">
            ${error}
            ${r.phase === 'editing' && r.failed
              ? html`<button type="button" class="btn sm" data-testid="rename-retry" @click=${() => void this.submitRename(a)}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button>`
              : nothing}
          </p>`
        : nothing}
    </form>`;
  }

  /** summary-follows-title: how the summary was matched, beside the headline line (spoken as shown). */
  private renderSummaryOrigin(r: Application['report'] | undefined) {
    const s = summaryOriginLine(r);
    if (!s) return nothing;
    const kept = r?.summary_origin === 'role_swap' ? ' Your summary was kept, with its opening matched to the job title.' : '';
    // The tip leads with the reason; the visible words already say the polish was refused.
    const why = s.refused?.replace(/\.+$/, '') ?? '';
    const reason = why ? `${why.charAt(0).toUpperCase()}${why.slice(1)}.${kept}` : '';
    return html`<p class="hint summary-origin" data-testid="summary-origin">
      ${s.text}${s.ai
        ? html`<span class="field-mark" data-testid="summary-ai" aria-hidden="true" title="Polished by Claude from your summary">AI</span>`
        : nothing}${s.refused
        ? html` · <span class="refused"
              ><span data-testid="summary-refused">Claude's polish refused</span
              ><hud-info-tip label="Why Claude's polish was refused" text=${reason}></hud-info-tip
            ></span>`
        : nothing}
    </p>`;
  }

  /**
   * The mission's company (gmail-match-company) and role (jd-title-headline): a compact button that
   * turns into an input. Enter or Save saves, Esc cancels (focus back on the button), a refused value
   * shows inline. One editor for both fields; only one is open at a time.
   */
  private renderField(a: Application, field: HeadField) {
    const e = this.fieldEdit?.id === a.id && this.fieldEdit.field === field ? this.fieldEdit : null;
    const f = HEAD_FIELDS[field];
    if (!e) {
      const l = f.label(a);
      const saved = this.fieldSaved?.id === a.id && this.fieldSaved.field === field;
      return html`<span class="${field}-wrap"
        ><button
          type="button"
          class="btn sm ghost ${field}-btn ${l.empty ? 'empty' : ''}"
          data-testid="${field}-btn"
          aria-label=${l.empty ? l.text : `${f.name}: ${l.text}. Edit`}
          @click=${() => this.startField(a, field)}
        >
          <sl-icon name=${f.icon} aria-hidden="true"></sl-icon>${l.text}</button
        >${l.mark ? html`<span class="field-mark" data-testid="${field}-${l.mark.id}" title=${l.mark.title}>${l.mark.text}</span>` : nothing}${saved
          ? html`<span class="field-saved" data-testid="${field}-saved"><sl-icon name="check2" aria-hidden="true"></sl-icon>Saved</span>`
          : nothing}</span
      >`;
    }
    return html`<form
      class="head-field ${field}"
      data-testid="${field}-form"
      aria-busy=${e.saving ? 'true' : 'false'}
      @submit=${(ev: Event) => {
        ev.preventDefault();
        void this.saveField(a, field);
      }}
    >
      <input
        class="field-input ${field}-input"
        data-testid="${field}-input"
        aria-label=${f.name}
        aria-invalid=${e.error ? 'true' : 'false'}
        aria-describedby=${e.error ? `${field}-error` : nothing}
        autocomplete="off"
        spellcheck="false"
        ?readonly=${e.saving}
        .value=${e.text}
        @input=${(ev: Event) => (this.fieldEdit = { ...e, text: (ev.target as HTMLInputElement).value, error: null })}
        @keydown=${(ev: KeyboardEvent) => {
          if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            this.fieldEdit = null;
            this.focusField(field);
          } else if (ev.key === 'Enter' && !ev.isComposing) {
            ev.preventDefault();
            void this.saveField(a, field);
          }
        }}
      />
      <button type="submit" class="btn sm" data-testid="${field}-save" aria-disabled=${e.saving ? 'true' : 'false'}>
        ${e.saving ? html`<span class="spin" aria-hidden="true"></span>Saving…` : 'Save'}
      </button>
      <hud-info-tip label="About the ${field}" text=${f.tip}></hud-info-tip>
      ${e.error ? html`<p class="field-error ${field}-error" id="${field}-error" role="alert" data-testid="${field}-error">${e.error}</p>` : nothing}
    </form>`;
  }

  private focusField(field: HeadField): void {
    void this.updateComplete.then(() => {
      const el = this.renderRoot.querySelector<HTMLElement>(`[data-testid="${field}-input"]`) ?? this.renderRoot.querySelector<HTMLElement>(`[data-testid="${field}-btn"]`);
      el?.focus();
    });
  }

  private startField(a: Application, field: HeadField): void {
    this.fieldSaved = null;
    this.fieldEdit = { id: a.id, field, text: a[field] ?? '', error: null, saving: false };
    this.focusField(field);
  }

  private async saveField(a: Application, field: HeadField): Promise<void> {
    const e = this.fieldEdit;
    if (!e || e.id !== a.id || e.field !== field || e.saving) return;
    const f = HEAD_FIELDS[field];
    const c = f.check(e.text, a[field]);
    if (c.ok === false) {
      this.fieldEdit = { ...e, error: c.error };
      return this.focusField(field);
    }
    if (c.ok === 'same') {
      this.fieldEdit = null;
      return this.focusField(field);
    }
    this.fieldEdit = { ...e, saving: true };
    try {
      await api.applications.update(a.id, { [field]: c.value ?? '' });
      await this.refresh();
      if (this.fieldEdit?.id === a.id && this.fieldEdit.field === field) this.fieldEdit = null;
      this.fieldSaved = { id: a.id, field };
      clearTimeout(this.fieldSavedTimer);
      this.fieldSavedTimer = setTimeout(() => (this.fieldSaved = null), 4000);
      announce(c.value ? `${f.name} set to ${c.value}` : `${f.name} cleared`);
      this.focusField(field);
    } catch (err) {
      if (this.fieldEdit?.id === a.id && this.fieldEdit.field === field) this.fieldEdit = { ...e, saving: false, error: err instanceof Error ? err.message : String(err) };
      this.focusField(field);
    }
  }

  /** Rebuild and Build options in the header (add-resume-rebuild, add-resume-build-options). */
  private renderRebuildControls(a: Application) {
    const busy = this.isBuilding(a);
    const wide = this.previewW === 0 || this.previewW >= 600;
    if (!wide) {
      // 480-600px of preview (1024): one icon trigger holds Rebuild and Build options, so the row
      // keeps Full screen, New tab and Download as buttons (q2-3) on one line.
      return html`<sl-dropdown
        hoist
        placement="bottom-end"
        @sl-select=${(e: CustomEvent<{ item: { value: string } }>) => {
          if (e.detail.item.value === 'rebuild') void this.rebuild(a);
          else void this.openOptions(a);
        }}
      >
        <button slot="trigger" type="button" class="btn sm icon-only" data-testid="preview-rebuild-menu" data-tutorial="resumes-rebuild" aria-label="Rebuild and build options for ${a.job}" aria-busy=${busy ? 'true' : 'false'}>
          ${busy ? html`<span class="spin" aria-hidden="true"></span>` : html`<sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>`}
        </button>
        <sl-menu aria-label="Rebuild">
          <sl-menu-item value="rebuild" data-testid="more-rebuild" aria-disabled=${busy ? 'true' : 'false'} data-aria-disabled=${busy ? 'true' : 'false'}><sl-icon slot="prefix" name="arrow-clockwise" aria-hidden="true"></sl-icon>${busy ? 'Rebuilding…' : 'Rebuild'}</sl-menu-item>
          <sl-menu-item value="options" data-testid="more-options"><sl-icon slot="prefix" name="sliders" aria-hidden="true"></sl-icon>Build options</sl-menu-item>
        </sl-menu>
      </sl-dropdown>`;
    }
    // Busy: aria-disabled, not disabled (ui-components.md), so the button keeps focus and its
    // tooltip still says why on hover and focus; rebuild() ignores a press while it builds.
    return html`<sl-tooltip trigger="hover focus" content=${busy ? 'This resume is building' : 'Build this resume again from your current profile'}
        ><button
          type="button"
          class="btn sm${wide ? '' : ' icon-only'}"
          data-testid="preview-rebuild"
          data-tutorial="resumes-rebuild"
          aria-label=${wide ? nothing : `Rebuild ${a.job}`}
          aria-disabled=${busy ? 'true' : 'false'}
          aria-busy=${busy ? 'true' : 'false'}
          @click=${() => void this.rebuild(a)}
        >${busy ? html`<span class="spin" aria-hidden="true"></span>` : html`<sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>`}${wide ? (busy ? 'Rebuilding…' : 'Rebuild') : nothing}</button
      ></sl-tooltip>
      <sl-tooltip trigger="hover" content="Build options for this resume"
        ><button type="button" class="btn sm icon-only" data-testid="build-options-btn" aria-label="Build options for ${a.job}" aria-haspopup="dialog" @click=${() => void this.openOptions(a)}
          ><sl-icon name="sliders" aria-hidden="true"></sl-icon></button
      ></sl-tooltip>`;
  }

  /** A calm notice on a stale mission (add-resume-rebuild): what changed and Rebuild. */
  private renderStaleNotice(a: Application) {
    if (!this.isStale(a)) return nothing;
    const busy = this.isBuilding(a);
    const why = this.staleWhy(a) === 'options' ? 'Your resume defaults changed since this resume was built.' : 'Your profile changed since this resume was built.';
    return html`<div class="stale-notice" data-testid="stale-notice">
      <sl-icon name="info-circle" aria-hidden="true"></sl-icon>
      <p>${why} Rebuild it to use them now; your edits on this resume are kept.</p>
      <button type="button" class="btn sm" data-testid="stale-rebuild" ?disabled=${busy} aria-busy=${busy ? 'true' : 'false'} @click=${() => void this.rebuild(a)}>
        <sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>${busy ? 'Rebuilding…' : 'Rebuild'}
      </button>
    </div>`;
  }

  /** Honest page fitting (add-resume-build-options): what was left out to fit, listed. */
  private renderFitSummary(a: Application) {
    const fit = fitSummary(a.report as unknown as { pages?: number; page_limit?: number | null; fit_content?: boolean; trimmed?: string[] });
    if (!fit) return nothing;
    return html`<details class="fit-summary ${fit.over ? 'over' : ''}" data-testid="fit-summary">
      <summary>${fit.text}</summary>
      ${fit.items.length ? html`<ul>${fit.items.map((t) => html`<li>${t}</li>`)}</ul>` : nothing}
      <p class="hint">Nothing was shortened or reworded. To keep everything, choose Fit content in Build options.</p>
    </details>`;
  }

  /** The Build options dialog: page limit, headline and sections for this resume only; saving rebuilds it. */
  private renderOptionsDialog() {
    const a = this.apps.find((x) => x.id === this.optsFor);
    const p = this.optsProfile;
    const d = this.optsDraft;
    const has = p?.sections;
    const dirty = !sameOptions(d, this.optsSaved);
    const hIndex = d.headline && p ? p.headlines.indexOf(d.headline) : -1;
    return html`<sl-dialog
      class="opts-dialog"
      data-testid="build-options"
      label=${a ? `Build options: ${a.job}` : 'Build options'}
      ?open=${!!a}
      @sl-request-close=${(e: Event) => {
        if (e.target !== e.currentTarget) return;
        if (this.optsSaving) e.preventDefault();
      }}
      @sl-after-hide=${(e: Event) => {
        if (e.target === e.currentTarget && this.optsFor) this.closeOptions();
      }}
    >
      ${this.optsLoading
        ? html`<p class="hint" role="status"><span class="spin" aria-hidden="true"></span>Loading this resume's options…</p>`
        : !p || this.optsLoadFailed
          ? html`<hud-error variant="block" data-testid="build-options-error" heading="Couldn't load the build options" message=${this.optsError || 'Try again.'} @hud-retry=${() => a && void this.openOptions(a)}></hud-error>`
          : html`<p class="hint">Only this resume. ${optionsLabel(this.optsSaved)}. Saving rebuilds it; your line edits are kept.</p>
              <sl-radio-group
                size="small"
                label="Page limit"
                name="opts-pages"
                data-testid="opts-pages"
                .value=${String(d.pages ?? 'auto')}
                @sl-change=${(e: Event) => {
                  const v = (e.target as HTMLElement & { value: string }).value;
                  const next = { ...this.optsDraft };
                  if (v === 'auto') delete next.pages;
                  else next.pages = v === 'fit' ? 'fit' : (Number(v) as PagesOption);
                  this.optsDraft = next;
                }}
              >
                <sl-radio-button value="auto">My defaults</sl-radio-button>
                <sl-radio-button value="1">1 page</sl-radio-button>
                <sl-radio-button value="2">2 pages</sl-radio-button>
                <sl-radio-button value="fit">Fit content</sl-radio-button>
              </sl-radio-group>
              <sl-select
                size="small"
                hoist
                label="Headline"
                data-testid="opts-headline"
                .value=${hIndex >= 0 ? `h${hIndex}` : 'auto'}
                @sl-change=${(e: Event) => {
                  const v = (e.target as HTMLElement & { value: string }).value;
                  const next = { ...this.optsDraft };
                  if (v === 'auto') delete next.headline;
                  else next.headline = p.headlines[Number(v.slice(1))];
                  this.optsDraft = next;
                }}
              >
                <sl-option value="auto">My defaults</sl-option>
                ${p.headlines.map((h, i) => html`<sl-option value="h${i}" title=${h}>${h.length > 70 ? `${h.slice(0, 69)}…` : h}</sl-option>`)}
              </sl-select>
              <fieldset class="opts-sections">
                <legend class="field-label">Sections</legend>
                ${SECTION_KEYS.filter((k) => has?.[k]).map((k: SectionKey) => {
                  const on = d.sections?.[k] !== false;
                  const locked = on && !canTurnOff(d.sections, k, has);
                  return html`<sl-switch size="small" data-testid="opts-section-${k}" .checked=${on} ?disabled=${locked} @sl-change=${(e: Event) => (this.optsDraft = { ...this.optsDraft, sections: withSection(this.optsDraft.sections, k, (e.currentTarget as HTMLInputElement).checked) })}
                    >${SECTION_LABELS[k]}${locked ? html`<span slot="help-text">The last content section stays on.</span>` : nothing}</sl-switch
                  >`;
                })}
              </fieldset>
              ${this.optsError ? html`<p class="field-error" role="alert" data-testid="build-options-save-error"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.optsError}</p>` : nothing}`}
      <div slot="footer" class="opts-foot">
        <button type="button" class="btn sm ghost" data-testid="opts-defaults" ?disabled=${this.optsSaving || !p || this.optsLoadFailed || !Object.keys(cleanOptions(this.optsSaved)).length} @click=${() => void this.saveOptions(true)}>Use my defaults and rebuild</button>
        <button type="button" class="btn sm ghost" data-testid="opts-cancel" ?disabled=${this.optsSaving} @click=${() => this.closeOptions()}>Cancel</button>
        <button type="button" class="btn sm primary" data-testid="opts-save" ?disabled=${this.optsSaving || !p || this.optsLoadFailed || !dirty} aria-busy=${this.optsSaving ? 'true' : 'false'} @click=${() => void this.saveOptions()}>
          ${this.optsSaving ? html`<span class="spin" aria-hidden="true"></span>Saving…` : 'Save and rebuild'}
        </button>
      </div>
    </sl-dialog>`;
  }

  /** What the finished PDF lost, or that it was never read back; nothing when it passed or for older builds. */
  private renderPdfCheck(a: Application) {
    const c = a.report?.pdf_check;
    if (!c || c.status === 'passed') return nothing;
    const missing = c.missing ?? [];
    const items = missing.length ? missing : (c.out_of_order ?? []);
    const n = items.length;
    const title =
      c.status === 'not_verified'
        ? 'Not verified'
        : missing.length
          ? `${n} ${n === 1 ? 'thing is' : 'things are'} missing or garbled in this PDF`
          : `${n} ${n === 1 ? 'thing reads' : 'things read'} out of order in this PDF`;
    return html`<div class="build-warnings" data-testid="pdf-check" role="status">
      <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
      <div>
        <p><strong>${title}</strong></p>
        ${c.status === 'not_verified'
          ? html`<p>The finished PDF couldn't be read back to check it${c.reason ? ` (${c.reason.replace(/\.$/, '')})` : ''}. Look it over before you send it.</p>`
          : html`<ul>${items.map((t) => html`<li>${t}</li>`)}</ul>
              <p>${missing.length ? 'Unusual characters are the most likely cause. Fix the text, then rebuild.' : 'A job site may read these lines in the wrong place. Look it over before you send it.'}</p>`}
      </div>
    </div>`;
  }

  /** The build's non-blocking notes (fix-a): shown above the PDF and the text alike; nothing when there are none. */
  private renderBuildWarnings(a: Application) {
    const warnings = (rep(a).warnings ?? []).filter((w) => w.trim());
    if (!warnings.length) return nothing;
    return html`<div class="build-warnings" data-testid="build-warnings" role="status">
      <sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>
      <div>${warnings.map((w) => {
        // "Settings → Profile" in a note links there, like the Connections hint in Outreach.
        const [before, after] = w.split(SETTINGS_PROFILE, 2);
        return html`<p>${after === undefined ? w : html`${before}<a href="#settings-profile">${SETTINGS_PROFILE}</a>${after}`}</p>`;
      })}</div>
    </div>`;
  }

  /** Resumes → Generate (v2 final): cover letter, application answers, interview prep for this mission. */
  /** The PDF or the click-to-edit text; the PDF tab tells a tutorial the preview is back. */
  private async showTab(tab: 'pdf' | 'edit'): Promise<void> {
    this.docTab = tab;
    await this.updateComplete;
    if (tab === 'pdf') tutorialSignal('resumes:preview-opened');
  }

  private renderGenerateMenu(a: Application) {
    return html`<sl-dropdown
      data-testid="generate-menu"
      hoist
      @sl-select=${(e: CustomEvent<{ item: { value: string } }>) => this.openGenerator(a, e.detail.item.value as DocKind)}
    >
      <button slot="trigger" type="button" class="btn sm" data-testid="generate-btn" data-tutorial="resumes-generate" aria-label="Generate a document for ${a.job}" title="Cover letter, application answers or interview prep">
        <sl-icon name="stars" aria-hidden="true"></sl-icon>Generate<sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon>
      </button>
      <sl-menu aria-label="Generate">
        ${GENERATORS.map((g) => html`<sl-menu-item value=${g.kind} data-testid="gen-${g.kind}" data-tutorial=${g.kind === 'cover_letter' ? 'resumes-gen-cover-letter' : nothing}>${g.label}</sl-menu-item>`)}
      </sl-menu>
    </sl-dropdown>`;
  }

  /**
   * p2-9: in a narrow stage, Full screen and Open in a new tab fold into one More menu (the testids
   * move to its items). The tutorials' Full screen anchor is the trigger, the control on screen.
   */
  private renderMoreMenu(a: Application) {
    return html`<sl-dropdown
      hoist
      placement="bottom-end"
      @sl-select=${(e: CustomEvent<{ item: { value: string } }>) => {
        const trigger = this.renderRoot.querySelector<HTMLElement>('[data-testid="preview-more"]');
        const v = e.detail.item.value;
        if (v === 'rebuild') void this.rebuild(a);
        else if (v === 'options') void this.openOptions(a);
        else if (v === 'full') this.openViewer(trigger);
        else if (v === 'download') this.download(a);
        else window.open(pdfUrl(a), '_blank', 'noopener');
      }}
    >
      <button slot="trigger" type="button" class="btn sm" data-testid="preview-more" data-tutorial="resumes-fullscreen" aria-label=${this.tight ? 'More: rebuild, build options, download, full screen, new tab' : 'More: rebuild, build options, full screen, new tab'}>
        <sl-icon name="three-dots" aria-hidden="true"></sl-icon>More<sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon>
      </button>
      <sl-menu aria-label="More">
        <sl-menu-item value="rebuild" data-testid="more-rebuild" aria-disabled=${this.isBuilding(a) ? 'true' : 'false'} data-aria-disabled=${this.isBuilding(a) ? 'true' : 'false'}><sl-icon slot="prefix" name="arrow-clockwise" aria-hidden="true"></sl-icon>${this.isBuilding(a) ? 'Rebuilding…' : 'Rebuild'}</sl-menu-item>
        <sl-menu-item value="options" data-testid="more-options"><sl-icon slot="prefix" name="sliders" aria-hidden="true"></sl-icon>Build options</sl-menu-item>
        ${this.tight ? html`<sl-menu-item value="download" data-testid="preview-download"><sl-icon slot="prefix" name="download" aria-hidden="true"></sl-icon>Download</sl-menu-item>` : nothing}
        <sl-menu-item value="full" data-testid="fullscreen-btn"><sl-icon slot="prefix" name="arrows-fullscreen" aria-hidden="true"></sl-icon>Full screen<kbd slot="suffix">F</kbd></sl-menu-item>
        <sl-menu-item value="tab" data-testid="open-new-tab"><sl-icon slot="prefix" name="box-arrow-up-right" aria-hidden="true"></sl-icon>Open the PDF in a new tab</sl-menu-item>
      </sl-menu>
    </sl-dropdown>`;
  }

  /** Download from the More menu: the same file name and count as the Download link. */
  private download(a: Application): void {
    const link = document.createElement('a');
    link.href = dlUrl(a);
    link.download = fileOf(a);
    this.renderRoot.appendChild(link);
    link.click();
    link.remove();
    this.afterDownload();
  }

  /**
   * Resumes → Apply (add-auto-apply D1): one menu on the mission card and in the preview header.
   * "Auto-apply on <ATS>" (or why not, in its own text), "Open listing" and "Copy application details".
   */
  private renderApplyMenu(a: Application, where: 'card' | 'header') {
    const m = this.applyDoc?.missions.find((x) => x.app_id === a.id);
    const auto = menuAuto(a, m, this.applyDoc, this.applyLive.value, this.applyDocFailed);
    const url = isHttpUrl(a.report?.source?.url) ? (a.report.source?.url ?? '') : '';
    const stop = (e: Event) => e.stopPropagation();
    // The card's row (beside Notes) and a compact header (the chat open, a narrow stage) keep one
    // row: the trigger is the icon with its chevron, named "Apply to <job>".
    const short = where === 'card' || this.compact || this.tight;
    const noteId = `apply-auto-note-${where}-${a.id}`;
    return html`<sl-dropdown
      hoist
      data-testid="apply-menu"
      @click=${stop}
      @sl-show=${() => void this.loadApplyDoc()}
      @sl-select=${(e: CustomEvent<{ item: { value: string } }>) => this.onApplySelect(a, e.detail.item.value, e.currentTarget as HTMLElement)}
    >
      <button slot="trigger" type="button" class="btn sm" data-testid="apply-btn" data-tutorial=${where === 'header' ? 'resumes-apply' : nothing} aria-label="Apply to ${a.job}" title=${short ? 'Apply' : nothing}>
        <sl-icon name="send" aria-hidden="true"></sl-icon>${short ? nothing : 'Apply'}<sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon>
      </button>
      <sl-menu aria-label="Apply">
        <sl-menu-item value="auto" data-testid="apply-auto" data-tutorial=${where === 'header' ? 'resumes-apply-auto' : nothing} ?disabled=${!auto.enabled} aria-describedby=${auto.note ? noteId : nothing}><sl-icon slot="prefix" name="magic" aria-hidden="true"></sl-icon>${auto.text}</sl-menu-item>
        ${auto.note ? html`<div class="apply-auto-note" role="none" id=${noteId} data-testid="apply-auto-note"><sl-icon name="info-circle" aria-hidden="true"></sl-icon><span>${auto.note}</span></div>` : nothing}
        <sl-menu-item value="open" data-testid="apply-open-listing" ?disabled=${!url}><sl-icon slot="prefix" name="box-arrow-up-right" aria-hidden="true"></sl-icon>Open listing</sl-menu-item>
        <sl-menu-item value="details" data-testid="apply-copy-details"><sl-icon slot="prefix" name="clipboard" aria-hidden="true"></sl-icon>Copy application details</sl-menu-item>
      </sl-menu>
    </sl-dropdown>`;
  }

  private onApplySelect(a: Application, value: string, dropdown: HTMLElement): void {
    this.applyTrigger = dropdown.querySelector<HTMLElement>('[data-testid="apply-btn"]');
    if (value === 'open') {
      const url = a.report?.source?.url;
      if (isHttpUrl(url)) window.open(url, '_blank', 'noopener');
      return;
    }
    if (value === 'details') {
      void this.updateComplete.then(() => this.renderRoot.querySelector<HudApplyDetails>('hud-apply-details')?.show(a));
      return;
    }
    const m = this.applyDoc?.missions.find((x) => x.app_id === a.id);
    const auto = menuAuto(a, m, this.applyDoc, this.applyLive.value);
    if (!auto.enabled) return;
    void this.updateComplete.then(async () => {
      const card = this.renderRoot.querySelector<HudApplyCard>('hud-apply-card');
      if (!card) return;
      if (auto.mode === 'show') card.show();
      else card.start(a, m);
      await card.updateComplete;
      tutorialSignal('resumes:apply-opened');
    });
  }

  /** The mission's last auto-apply, on its card (the full history is in Copy application details). */
  private applyChip(a: Application) {
    const m = this.applyDoc?.missions.find((x) => x.app_id === a.id);
    const s = this.applyLive.value;
    if (s && s.app_id === a.id && sessionLive(s)) return html`<hud-chip tone="accent" data-testid="mission-apply-chip">Auto-apply in progress</hud-chip>`;
    const last = m?.last_attempt;
    if (last?.state === 'submitted') return html`<hud-chip tone="ok" data-testid="mission-apply-chip">Auto-applied ${shortDate(last.submitted_ms ?? last.started_ms)}</hud-chip>`;
    if (m?.maybe_applied) return html`<hud-chip tone="warn" data-testid="mission-apply-chip">May have been sent ${shortDate(m.maybe_applied.at_ms)}</hud-chip>`;
    return nothing;
  }

  /** The card or the details closed: back to the Apply trigger that opened it. */
  private onApplyClose(origin?: string): void {
    const t = this.applyTrigger;
    void this.updateComplete.then(() => {
      if (origin === 'activity') {
        const row = document.querySelector<HTMLElement>('[data-testid="activity-apply"]') ?? document.querySelector('hud-app')?.shadowRoot?.querySelector<HTMLElement>('[data-testid="activity-apply"]');
        if (row && row.getClientRects().length) return row.focus();
      }
      if (t?.isConnected) t.focus();
      else this.renderRoot.querySelector<HTMLElement>('[data-testid="apply-btn"]')?.focus();
    });
  }

  private openGenerator(a: Application, kind: DocKind): void {
    void this.updateComplete.then(() => this.renderRoot.querySelector<HudGenerator>('hud-generator')?.show(a, kind));
  }

  /** The generator panel closed: back to the button that opened it. */
  private onGeneratorClose(): void {
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('[data-testid="generate-btn"]')?.focus());
  }

  private renderViewer() {
    const a = this.current();
    return html`<dialog
      class="viewer"
      data-testid="viewer"
      aria-labelledby="viewer-title"
      @cancel=${(e: Event) => {
        e.preventDefault();
        this.closeViewer();
      }}
      @keydown=${(e: KeyboardEvent) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          this.stepViewer(e.key === 'ArrowLeft' ? -1 : 1);
        }
      }}
    >
      <div class="vbar">
        <button type="button" class="btn sm icon-only" aria-label="Previous mission" title="Previous mission (←)" @click=${() => this.stepViewer(-1)}><sl-icon name="arrow-left" aria-hidden="true"></sl-icon></button>
        <button type="button" class="btn sm icon-only" aria-label="Next mission" title="Next mission (→)" @click=${() => this.stepViewer(1)}><sl-icon name="arrow-right" aria-hidden="true"></sl-icon></button>
        <span class="vtitle" id="viewer-title" data-testid="viewer-title">${a ? `${a.job} · ${fileOf(a)}` : ''}</span>
        <button
          type="button"
          class="btn sm"
          @click=${() => {
            void this.viewer.requestFullscreen?.().catch(() => toasts.show({ message: 'Full screen was blocked by the browser.', variant: 'error', key: 'fullscreen' }));
          }}
        ><sl-icon name="fullscreen" aria-hidden="true"></sl-icon>True full screen</button>
        ${a
          ? html`<a class="btn sm" href=${pdfUrl(a)} target="_blank" rel="noopener"><sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>New tab</a>
              <a class="btn sm" href=${dlUrl(a)} download=${fileOf(a)} @click=${() => this.afterDownload()}><sl-icon name="download" aria-hidden="true"></sl-icon>Download</a>`
          : nothing}
        <button type="button" class="btn sm" data-testid="viewer-close" title="Close (Esc)" @click=${() => this.closeViewer()}><sl-icon name="x-lg" aria-hidden="true"></sl-icon>Close</button>
      </div>
      ${a ? html`<iframe title="Resume PDF, full screen" src=${viewSrc(a)}></iframe>` : nothing}
    </dialog>`;
  }

  override render() {
    return html`<section aria-labelledby="resumes-h1">
      <div class="head stage-head">
        <h1 id="resumes-h1" tabindex="-1">${stage.label}</h1>
        <sl-radio-group
          class="view-switch label-sr"
          size="small"
          label="View"
          name="resumes-view"
          aria-label="Resumes view"
          data-testid="resumes-view"
          data-tutorial="resumes-view"
          .value=${this.view}
          @sl-change=${(e: Event) => this.setView((e.target as HTMLElement & { value: string }).value === 'documents' ? 'documents' : 'missions')}
        >
          <sl-radio-button value="missions">Missions</sl-radio-button>
          <sl-radio-button value="documents">Documents</sl-radio-button>
        </sl-radio-group>
        <hud-learn-this area="resumes"></hud-learn-this>
      </div>
      <hud-tutorial-nudge area="resumes"></hud-tutorial-nudge>
      ${this.renderCommand()}
      <hud-documents ?hidden=${this.view !== 'documents'} .active=${this.view === 'documents'} @hud-documents-missions=${() => void this.goToMissions()}></hud-documents>
      <div class="main" ?hidden=${this.view === 'documents'}>
        <div class="c-missions">${this.renderMissions()}</div>
        <div class="c-insights">${this.renderInsights()}</div>
        <div class="c-preview">${this.renderPreview()}</div>
      </div>
      ${this.renderViewer()} ${this.renderOptionsDialog()}
      <hud-generator @hud-generator-close=${() => this.onGeneratorClose()}></hud-generator>
      <hud-apply-card @hud-apply-close=${(e: CustomEvent<{ origin?: string }>) => this.onApplyClose(e.detail?.origin)}></hud-apply-card>
      <hud-apply-details @hud-apply-details-close=${() => this.onApplyClose()}></hud-apply-details>
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-stage-resumes': HudStageResumes;
  }
}
