import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { controlStyles, panelStyles } from './styles';
import { formStyles } from './form-styles';
import { isAbort } from '../api';
import { announce } from '../lib/announce';
import { emit, HUD_EVENTS } from '../lib/events';
import { assistantApi, AssistantApiError, ASSISTANT_LIMITS, type ActionCard, type AssistantMessage, type AssistantStatus, type ThreadMessage, type ThreadSummary } from '../lib/assistant-api';
import { assistantContext, setAssistantItem } from '../lib/assistant-context';
import { runs as runStore } from '../lib/runs';
import { sandbox } from '../tutorials/sandbox';
import { tutorialSignal } from '../tutorials/signals';
import { outreachStore } from '../lib/outreach-store';
import { unsavedItems } from '../lib/assistant-unsaved';
import { gotoItem } from '../lib/goto';
import { gateWords, runGate } from '../lib/assistant-gate';
import { copyText } from '../lib/clipboard';
import { api } from '../api';
import { applyStore } from '../lib/apply-store';
import type { ClientAction } from '../lib/assistant-api';
import { acceptAllIds, acceptAnnouncement, autoSummary, blockedHint, cardDone, needsOkText, undoAllAnnouncement, chipIcon, chipText, contextLabel, emptyHint, gotoView, heldByEdits, markdown, plainText, progressText, statusText, suggestionsFor, targetNoun, toolLabel, unverifiedText, type Block, type Inline } from './assistant-model';
import './hud-diff';
import './hud-drawer';
import './hud-chip';
import './hud-state';
import './hud-copy-button';
import './hud-confirm-delete';
import '../tutorials/hud-coach-inline';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/select/select.js';
import '@shoelace-style/shoelace/dist/components/option/option.js';
import '@shoelace-style/shoelace/dist/components/switch/switch.js';
import './hud-info-tip';
import { aiOn, aiStatus, ensureAiStatus } from '../lib/ai-state';
import { AI_OFF, AI_SETTINGS_HREF } from '../lib/ai-copy';
import { EMPTY } from '../lib/empty-states';
import { SignalController } from '../lib/signal-controller';

/** The event the panel sends after an accept or undo changed data: `{areas}` ("profile", "pipeline", "missions"). */
export const ASSISTANT_CHANGED = 'hud-assistant-changed';
/** The event Go to item sends on window: `{kind, id}` of the item a card names. */
export const ASSISTANT_GOTO = 'hud-assistant-goto';

/** The narrowest viewport with the side panel (D1): below it, the modal drawer. From 1024 to 1279 the
 * panel is narrower and the stage keeps a minimum width beside it (shell.css), so the resume
 * preview stays in view while a line is edited. */
export const SIDE_MIN_WIDTH = 1024;

const HINT = 'Nothing changes until you accept a card. Claude may search the web and read the links you paste.';
const HINT_AUTO = 'Auto-accept is on: safe changes apply at once, each with Undo. The rest wait for you and say why.';
/** The composer hints' short lines; the full text is their info tip (ui-concise-instructions). */
const HINT_SHORT = 'Nothing changes until you accept a card.';
const HINT_AUTO_SHORT = 'Auto-accept is on: safe changes apply at once.';
/** The Auto-accept switch's help (add-assistant-auto-accept AA1). */
export const AUTO_HELP = "Applies Claude's changes without asking. Removals and anything blocked still ask. Every change can be undone.";

function inl(parts: Inline[]): Array<TemplateResult | string> {
  return parts.map((p) => {
    switch (p.t) {
      case 'b':
        return html`<strong>${p.text}</strong>`;
      case 'i':
        return html`<em>${p.text}</em>`;
      case 'code':
        return html`<code>${p.text}</code>`;
      case 'link':
        return html`<a href=${p.href} target="_blank" rel="noopener noreferrer nofollow">${p.text}</a>`;
      default:
        return p.text;
    }
  });
}

function blocks(b: Block[]): TemplateResult[] {
  return b.map((x) => {
    switch (x.type) {
      case 'h':
        return html`<p class="md-h">${inl(x.inl)}</p>`;
      case 'ul':
        return html`<ul>${x.items.map((i) => html`<li>${inl(i)}</li>`)}</ul>`;
      case 'ol':
        return html`<ol>${x.items.map((i) => html`<li>${inl(i)}</li>`)}</ol>`;
      case 'code':
        return html`<pre><code>${x.text}</code></pre>`;
      default:
        return html`<p>${inl(x.inl)}</p>`;
    }
  });
}

/** The UI's own request of a user-gated card failed (nothing happened). */
class GateStepError extends Error {}

/** The focused element, followed into shadow roots. */
function deepActive(): HTMLElement | null {
  let a: Element | null = document.activeElement;
  while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement;
  return a instanceof HTMLElement ? a : null;
}

/**
 * The global assistant (add-assistant D1-D4, D9, D10): one panel for the whole app, opened from
 * the header (Ctrl/⌘ J). A side panel in the shell's grid at 1280 px and wider, a `hud-drawer`
 * below. Threads keep their history on the server; the context chip shows what is active; Claude's
 * proposed actions are cards with Accept / Reject, Accept all (never a remove) and Undo.
 *
 * Events: `hud-assistant-close`, and `hud-assistant-changed` {areas} on window after an accept or
 * undo (Settings → Profile and the Pipeline reload).
 */
@customElement('hud-assistant')
export class HudAssistant extends LitElement {
  // no-hidden-text (round 13, shell-5): the context wraps (two missions with one long prefix stay apart); the clear button keeps its place at the end.
  // no-hidden-text (round 13, shell-3): one row that scrolls sideways, so the suggestions never take the room the reply needs. The padding keeps the focus ring inside the scroller.
  // Side panel: the picker has a row of its own under the heading, so it (and its list) gets the panel's whole width.
  static override styles = [
    controlStyles,
    formStyles,
    panelStyles,
    css`
      :host {
        display: block;
        min-width: 0;
        min-height: 0;
      }
      :host([hidden]) {
        display: none;
      }
      .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      .dock {
        display: flex;
        flex-direction: column;
        height: 100%;
        margin: 0;
        padding: 0;
        border-left: var(--border);
        border-radius: 0;
        background: var(--panel);
        overflow: hidden;
      }
      .head {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        padding: var(--sp-2) var(--sp-3);
        border-bottom: var(--border);
      }
      .head h2 {
        margin: 0;
        font-size: var(--fs-md);
      }
      .head sl-select {
        flex: 1 1 0;
        min-width: 0;
      }
      .head sl-select::part(form-control-label) {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      .meta {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        padding: var(--sp-2) var(--sp-3);
        border-bottom: var(--border);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .meta .grow {
        flex: 1;
      }
      .ctx {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        min-width: 0;
        max-width: 100%;
        padding: 0 var(--sp-1) 0 var(--sp-2);
        border: 1px solid var(--line-2);
        border-radius: var(--radius-lg);
        color: var(--text);
      }
      .ctx > span {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .ctx sl-icon,
      .ctx .btn {
        flex: none;
      }
      .msgs {
        /* Contains hud-diff's absolutely positioned screen-reader labels (UX review: page grew). */
        position: relative;
        flex: 1;
        min-height: 0;
        overflow: auto;
        display: flex;
        flex-direction: column;
        gap: var(--sp-3);
        padding: var(--sp-3);
        overscroll-behavior: contain;
      }
      .msg {
        max-width: 100%;
        padding: var(--sp-2) var(--sp-3);
        border-radius: var(--radius-lg);
        background: var(--panel-2);
        font-size: var(--fs-md);
        line-height: var(--lh);
        overflow-wrap: anywhere;
      }
      .msg.user {
        align-self: flex-end;
        max-width: 90%;
        background: var(--panel-3);
        white-space: pre-wrap;
      }
      .msg.err {
        border: 1px solid rgb(var(--bad-rgb) / 0.5);
      }
      .msg p,
      .msg ul,
      .msg ol,
      .msg pre {
        margin: 0 0 var(--sp-2);
      }
      .msg > :last-child {
        margin-bottom: 0;
      }
      .msg pre {
        overflow: auto;
        padding: var(--sp-2);
        border-radius: var(--radius);
        background: var(--panel);
      }
      .md-h {
        font-weight: var(--fw-strong);
      }
      .msg-foot {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-top: var(--sp-2);
      }
      .used {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .chips {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-1);
        margin: var(--sp-2) 0 0;
        padding: 0;
        list-style: none;
      }
      .chip {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        padding: 0 var(--sp-2);
        border: 1px solid var(--line-2);
        border-radius: var(--radius-pill);
        font-size: var(--fs-sm);
        overflow-wrap: anywhere;
      }
      .chip.bad {
        border-color: rgb(var(--warn-rgb) / 0.6);
        background: rgb(var(--warn-rgb) / 0.08);
      }
      /* A reply that mentions facts the profile lacks: kept, with this note (warn, not error; 7.1). */
      .unverified {
        display: flex;
        align-items: flex-start;
        gap: var(--sp-2);
        margin: var(--sp-2) 0 0;
        padding: var(--sp-2);
        border: 1px solid rgb(var(--warn-rgb) / 0.5);
        border-radius: var(--radius);
        background: rgb(var(--warn-rgb) / 0.08);
        color: var(--text);
        font-size: var(--fs-sm);
      }
      .unverified sl-icon {
        flex: none;
        margin-top: var(--sp-1);
        color: var(--warn);
      }
      .notes {
        margin: var(--sp-2) 0 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .cards {
        display: grid;
        gap: var(--sp-2);
        margin-top: var(--sp-2);
      }
      .card {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel);
      }
      .card.blocked {
        border-color: var(--bad);
      }
      .card.remove {
        border-color: rgb(var(--warn-rgb) / 0.7);
      }
      /* assistant-full-coverage C3: a user-gated card is framed by its intent (success: send,
         submit, approve; danger: delete) and says what happens before anything else. */
      .card.gated.success {
        border-color: rgb(var(--ok-rgb) / 0.7);
      }
      .card.gated.danger {
        border-color: var(--bad);
      }
      .gate-what {
        display: flex;
        align-items: flex-start;
        gap: var(--sp-2);
        margin: 0;
        font-weight: var(--fw-strong);
      }
      .gate-what sl-icon {
        flex: none;
        margin-top: var(--sp-1);
      }
      .card.gated.success .gate-what sl-icon {
        color: var(--ok);
      }
      .card.gated.danger .gate-what sl-icon {
        color: var(--bad);
      }
      .gate-preview-wrap {
        display: grid;
        gap: var(--sp-1);
      }
      .gate-only {
        margin: 0;
        font-size: var(--fs-sm);
        font-weight: var(--fw-strong);
      }
      .gate-preview {
        display: grid;
        grid-template-columns: max-content minmax(0, 1fr);
        gap: var(--sp-1) var(--sp-3);
        margin: 0;
        padding: var(--sp-2);
        border-radius: var(--radius);
        background: var(--panel-2);
        font-size: var(--fs-sm);
      }
      .gate-preview dt {
        color: var(--muted);
      }
      .gate-preview dd {
        margin: 0;
        overflow-wrap: anywhere;
      }
      .gate-body {
        grid-column: 1 / -1;
        max-height: 16rem;
        margin: var(--sp-1) 0 0;
        padding: var(--sp-2);
        overflow: auto;
        border: var(--border);
        border-radius: var(--radius-sm);
        background: var(--panel);
        font: inherit;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .gate-body:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .gate-web {
        margin: 0;
        padding: var(--sp-2);
        border-left: 3px solid var(--warn);
        border-radius: var(--radius-sm);
        background: rgb(var(--warn-rgb) / 0.12);
        font-size: var(--fs-sm);
      }
      .card h3 {
        margin: 0;
        font-size: var(--fs-md);
      }
      .card .row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        font-size: var(--fs-sm);
      }
      .guard {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        font-weight: var(--fw-strong);
      }
      .guard.ok {
        color: var(--ok);
      }
      .guard.blocked {
        color: var(--bad);
      }
      .src {
        color: var(--muted);
      }
      .removes,
      .adds {
        margin: 0;
        padding: var(--sp-2);
        border-radius: var(--radius);
        background: var(--panel-2);
        white-space: pre-wrap;
        font-size: var(--fs-sm);
      }
      .removes {
        text-decoration: line-through;
      }
      .done {
        margin: 0;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        font-size: var(--fs-sm);
      }
      .done a {
        display: inline-flex;
        align-items: center;
        min-height: 24px;
        padding-inline: var(--sp-1);
        color: var(--accent);
        font-weight: 600;
      }
      .done a:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .reason {
        margin: 0;
        font-size: var(--fs-sm);
      }
      .held {
        margin: 0;
        padding: var(--sp-2);
        border-left: 3px solid var(--warn);
        border-radius: var(--radius-sm);
        background: rgb(var(--warn-rgb) / 0.12);
        font-size: var(--fs-sm);
      }
      .removed-note {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .why {
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .acts {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-2);
      }
      .pending {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        color: var(--muted);
      }
      .typing {
        display: inline-flex;
        gap: var(--sp-1);
      }
      .typing span {
        width: var(--sp-1);
        height: var(--sp-1);
        border-radius: var(--radius-pill);
        background: var(--accent);
        animation: blink 1.2s infinite;
      }
      .typing span:nth-child(2) {
        animation-delay: 0.2s;
      }
      .typing span:nth-child(3) {
        animation-delay: 0.4s;
      }
      @keyframes blink {
        50% {
          opacity: 0.2;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .typing span {
          animation: none;
        }
      }
      .elapsed {
        font-variant-numeric: tabular-nums;
      }
      .compose {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-3);
        border-top: var(--border);
        background: var(--panel);
      }
      .suggest-row {
        display: flex;
        flex-wrap: nowrap;
        gap: var(--sp-2);
        overflow-x: auto;
        overscroll-behavior-x: contain;
        scrollbar-width: thin;
        padding: var(--sp-1);
        margin: calc(-1 * var(--sp-1));
      }
      /* p2-13: suggestions read as sentence-case pill chips, not uppercase action buttons. */
      /* button-intents: a suggestion asks Claude, so it carries the ai violet (border and text). */
      .suggest {
        flex: none;
        white-space: nowrap;
        min-height: var(--ctl-sm);
        padding: 0 var(--sp-3);
        border: 1px solid rgb(var(--ai-rgb) / 0.6);
        border-radius: var(--radius-pill);
        background: var(--panel-2);
        color: var(--text);
        font: var(--fs-sm) / var(--lh-tight) var(--font);
        text-transform: none;
        letter-spacing: normal;
        cursor: pointer;
      }
      .suggest:hover:not(:disabled) {
        border-color: var(--ai);
        background: rgb(var(--ai-rgb) / 0.12);
      }
      .suggest:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .suggest:disabled {
        opacity: 0.55;
        cursor: not-allowed;
      }
      .send-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .send-row .hint {
        flex: 1 1 12rem;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .counter {
        font-variant-numeric: tabular-nums;
      }
      .h-focus,
      .card h3:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .thread-bar {
        display: flex;
        flex: 1 1 0;
        min-width: 0;
        align-items: center;
        gap: var(--sp-2);
      }
      .thread-bar sl-select {
        flex: 1 1 0;
        min-width: 0;
      }
      .thread-row {
        display: flex;
        padding: 0 var(--sp-3) var(--sp-2);
        border-bottom: var(--border);
      }
      .thread-row sl-select {
        flex: 1 1 0;
        min-width: 0;
      }
      .head .grow {
        flex: 1;
      }
      .thread-row sl-select::part(form-control-label),
      .thread-bar sl-select::part(form-control-label) {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      /* add-assistant-auto-accept (AA1): the switch row under the header; the badge says it is on (ai violet). */
      .auto-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-2);
        padding: var(--sp-2) var(--sp-3);
        border-bottom: var(--border);
      }
      .auto-row sl-switch {
        min-width: 0;
      }
      .auto-row sl-switch + hud-info-tip {
        margin-inline-start: calc(-1 * var(--sp-1));
      }
      .auto-row sl-switch::part(form-control-help-text) {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .auto-badge {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        padding: 0 var(--sp-2);
        border: 1px solid rgb(var(--ai-rgb) / 0.6);
        border-radius: var(--radius-pill);
        background: rgb(var(--ai-rgb) / 0.12);
        color: var(--ai);
        font-size: var(--fs-sm);
        font-weight: var(--fw-strong);
        white-space: nowrap;
      }
      .auto-error {
        flex-basis: 100%;
        margin: 0;
        color: var(--bad);
        font-size: var(--fs-sm);
      }
      .auto-summary {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        padding: var(--sp-1) var(--sp-2);
        border: 1px solid rgb(var(--ai-rgb) / 0.45);
        border-radius: var(--radius);
        background: rgb(var(--ai-rgb) / 0.08);
        font-size: var(--fs-sm);
      }
      .auto-summary sl-icon {
        color: var(--ai);
      }
      .needs-ok {
        margin: 0;
        padding: var(--sp-2);
        border-left: 3px solid var(--warn);
        border-radius: var(--radius-sm);
        background: rgb(var(--warn-rgb) / 0.12);
        font-size: var(--fs-sm);
      }
      .drawer-body {
        display: flex;
        flex-direction: column;
        min-height: 0;
      }
      @media (max-width: 599px) {
        .gate-preview {
          grid-template-columns: minmax(0, 1fr);
        }
        .gate-preview dd {
          margin-bottom: var(--sp-1);
        }
        .gate-body {
          max-height: 10rem;
        }
        .acts .btn,
        .send-row .btn,
        .msg-foot .btn,
        .ctx .btn,
        .thread-bar .btn,
        .auto-summary .btn,
        .suggest {
          min-height: var(--target-touch);
        }
        .ctx .btn {
          min-width: var(--target-touch);
        }
      }
    `,
  ];

  @property({ type: Boolean, reflect: true }) open = false;
  /** 'side' at >= 1024 px (SIDE_MIN_WIDTH), else 'drawer' (reflected for the shell's grid). */
  @property({ reflect: true }) layout: 'side' | 'drawer' = 'drawer';
  /** Where focus goes back on close, when the opener asked (else what had focus when it opened). */
  returnTo: HTMLElement | null = null;

  @state() private status: AssistantStatus | null = null;
  /** Off in Settings → Connections → AI wins at once, with no reload (desktop-ai-provider D7). */
  private readonly ai = new SignalController(this, aiStatus);

  /** The assistant can answer: the server has a provider and AI is not turned off. */
  private offAi: (() => void) | null = null;

  private get available(): boolean {
    return !!this.status?.available && aiOn(this.ai.value) !== false;
  }
  @state() private statusError = '';
  @state() private threads: ThreadSummary[] = [];
  @state() private thread: string | null = null;
  @state() private msgs: ThreadMessage[] = [];
  @state() private loadingThread = false;
  @state() private busy = false;
  @state() private acting = false;
  @state() private elapsed = 0;
  @state() private draft = '';
  @state() private ctx = assistantContext.get();
  /** Items with unsaved edits in an open editor: cards that write to them wait (tasks 6.2). */
  @state() private unsaved = unsavedItems.get();
  @state() private inline = '';
  /** The Auto-accept switch is being saved. */
  @state() private autoSaving = false;
  /** Why the last save of the switch failed (shown next to it). */
  @state() private autoError = '';
  /** The answer whose Undo all is running. */
  @state() private undoingAll = '';
  /** The user-gated card whose confirm is running (`session:id`): its button shows the step. */
  @state() private gating = '';
  /** A delete card armed by a first click (`session:id`): the second click deletes. */
  @state() private armed = '';
  private armTimer: ReturnType<typeof setTimeout> | null = null;

  private ac: AbortController | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private lastAsked = '';
  private opener: HTMLElement | null = null;
  private mq: MediaQueryList | null = null;
  private readonly onMq = () => this.syncLayout();
  private readonly onLinesChanged = () => void this.refreshCards();
  private offCtx: (() => void) | null = null;
  private offUnsaved: (() => void) | null = null;
  private offSandbox: (() => void) | null = null;
  /** Bumped when the tutorial sandbox turns on or off: answers of the other side are dropped. */
  private epoch = 0;
  /** Bumped on every thread load: only the latest load is shown. */
  private loadSeq = 0;
  /** The user chose a new thread: reopening doesn't load the latest one over it. */
  private freshChosen = false;
  /** Scroll to the bottom only when a message is added or Claude starts working. */
  private shownCount = 0;

  override connectedCallback(): void {
    super.connectedCallback();
    this.syncLayout();
    this.offCtx = assistantContext.subscribe((c) => (this.ctx = c));
    // AI turned back on in Settings: ask the server again (its provider was switched live).
    this.offAi = aiStatus.subscribe((a) => {
      if (aiOn(a) && this.status && !this.status.available) void this.refresh();
    });
    this.offUnsaved = unsavedItems.subscribe((u) => (this.unsaved = u));
    window.addEventListener(HUD_EVENTS.linesChanged, this.onLinesChanged);
    this.offSandbox = sandbox.active.subscribe(() => {
      // A conversation never crosses the tutorial sandbox: drop it (and every answer on its way) and read again.
      this.epoch += 1;
      this.loadSeq += 1;
      this.stop();
      this.busy = false;
      this.acting = false;
      this.loadingThread = false;
      this.freshChosen = false;
      this.thread = null;
      this.msgs = [];
      this.threads = [];
      this.status = null;
      if (this.open) void this.refresh();
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offAi?.();
    this.offAi = null;
    this.mq?.removeEventListener?.('change', this.onMq);
    this.mq = null;
    this.offCtx?.();
    this.offUnsaved?.();
    this.offSandbox?.();
    window.removeEventListener(HUD_EVENTS.linesChanged, this.onLinesChanged);
    this.stop();
  }

  private syncLayout(): void {
    if (typeof window.matchMedia !== 'function') return;
    if (!this.mq) {
      this.mq = window.matchMedia(`(min-width: ${SIDE_MIN_WIDTH}px)`);
      this.mq.addEventListener?.('change', this.onMq);
    }
    const next = this.mq.matches ? 'side' : 'drawer';
    if (next === this.layout) return;
    this.layout = next;
    this.dispatchEvent(new CustomEvent('hud-assistant-layout', { detail: { layout: next }, bubbles: true, composed: true }));
  }

  protected override updated(changed: PropertyValues): void {
    // Ready to send (for people and the E2E helpers alike): the status is in, the latest thread is open
    // and no answer is coming. A draft can be typed before; Send waits for this.
    this.dataset.ready = String(this.available && !this.loadingThread && !this.busy && !this.capped);
    const log = this.renderRoot.querySelector<HTMLElement>('.msgs');
    const grew = this.msgs.length > this.shownCount || (changed.has('busy') && this.busy);
    this.shownCount = this.msgs.length;
    if (log && grew) {
      log.scrollTop = log.scrollHeight;
      // In the drawer the body scrolls, not the log: bring the newest message into view.
      if (this.layout === 'drawer') log.lastElementChild?.scrollIntoView?.({ block: 'end' });
    }
    if (!changed.has('open')) return;
    if (this.open) {
      this.opener = this.returnTo ?? deepActive();
      this.returnTo = null;
      void this.refresh();
      void this.updateComplete.then(() => {
        // The input is disabled until the status arrives: the heading takes focus meanwhile.
        if (!this.focusInput() && this.layout === 'side') this.renderRoot.querySelector<HTMLElement>('#assistant-h')?.focus();
      });
    } else if (changed.get('open') === true) {
      const back = this.opener;
      this.opener = null;
      // Back to the opener without scrolling the page when it is in view (round 13 b9-2: an opener
      // near the fold at 390 was scrolled into view, and the stage heading went under the top bar).
      if (back?.isConnected) {
        const r = back.getBoundingClientRect();
        back.focus({ preventScroll: r.bottom > 0 && r.top < window.innerHeight });
      }
    }
  }

  /** Put `prompt` in the composer (not sent) and focus it. */
  async prefill(prompt: string): Promise<void> {
    this.draft = prompt.slice(0, ASSISTANT_LIMITS.message_chars);
    await this.updateComplete;
    this.focusInput(true);
    tutorialSignal('assistant:prefilled');
  }

  /** Focus the composer; false when it isn't usable yet. */
  focusInput(selectPlaceholder = false): boolean {
    const ta = this.renderRoot.querySelector<HTMLTextAreaElement>('[data-testid="assistant-input"]');
    if (!ta || ta.disabled) return false;
    ta.focus();
    const ph = /<[^>]+>/.exec(ta.value);
    if (selectPlaceholder && ph) ta.setSelectionRange(ph.index, ph.index + ph[0].length);
    else ta.setSelectionRange(ta.value.length, ta.value.length);
    return true;
  }

  private async refresh(): Promise<void> {
    void ensureAiStatus();
    const epoch = this.epoch;
    try {
      const st = await assistantApi.status();
      if (epoch !== this.epoch) return;
      this.status = st;
      this.statusError = '';
      await this.updateComplete;
      // Focus is still on the heading, the drawer's Close or nowhere useful: the composer takes it.
      const at = deepActive();
      const inside = !!at && (this.renderRoot as ShadowRoot).contains?.(at);
      if (this.open && (!at || at === document.body || at.id === 'assistant-h' || at.getAttribute('data-testid') === 'drawer-close' || !inside)) this.focusInput();
    } catch (e) {
      if (isAbort(e) || epoch !== this.epoch) return;
      this.statusError = e instanceof Error ? e.message : String(e);
    }
    try {
      const list = (await assistantApi.threads()).threads;
      if (epoch !== this.epoch) return;
      this.threads = list;
      if (!this.thread && !this.freshChosen && !this.msgs.length && !this.busy && this.threads[0]) await this.loadThread(this.threads[0].id);
    } catch {
      /* threads stay as they are */
    }
  }

  private async loadThread(id: string): Promise<void> {
    if (this.busy) return;
    const seq = ++this.loadSeq;
    const epoch = this.epoch;
    this.loadingThread = true;
    try {
      const t = await assistantApi.thread(id);
      if (seq !== this.loadSeq || epoch !== this.epoch) return;
      this.thread = id;
      this.inline = '';
      this.freshChosen = false;
      this.msgs = t.messages ?? [];
      this.shownCount = 0;
    } catch (e) {
      if (seq !== this.loadSeq || epoch !== this.epoch) return;
      if (!isAbort(e)) this.inline = `Couldn't open that thread: ${e instanceof Error ? e.message : String(e)}`;
      // The picker goes back to the thread on screen.
      const sel = this.renderRoot.querySelector<HTMLElement & { value: string }>('[data-testid="assistant-thread"]');
      if (sel) sel.value = this.thread ?? '';
    } finally {
      if (seq === this.loadSeq) this.loadingThread = false;
    }
  }

  /** Read the open thread's cards again (a line edited elsewhere makes a line-edit card stale). Only
   * the cards change; the conversation, the draft and the scroll stay. */
  private async refreshCards(): Promise<void> {
    const id = this.thread;
    if (!id || this.loadingThread || !this.msgs.some((m) => m.role === 'assistant' && (m.actions ?? []).some((c) => c.status === 'open'))) return;
    const epoch = this.epoch;
    try {
      const t = await assistantApi.thread(id);
      if (epoch !== this.epoch || id !== this.thread || this.loadingThread) return;
      const fresh = new Map<string, ActionCard[]>();
      for (const m of t.messages ?? []) if (m.role === 'assistant' && m.session) fresh.set(m.session, m.actions ?? []);
      this.msgs = this.msgs.map((m) => (m.role === 'assistant' && m.session && fresh.has(m.session) ? { ...m, actions: fresh.get(m.session)! } : m));
    } catch {
      /* the cards stay; an accept still checks on the server */
    }
  }

  private newThread(): void {
    if (this.busy) return;
    this.loadSeq += 1;
    this.loadingThread = false;
    this.freshChosen = true;
    this.thread = null;
    this.msgs = [];
    this.inline = '';
    announce('New thread');
    this.focusInput();
  }

  private async clearThread(): Promise<void> {
    const id = this.thread;
    if (!id || this.busy) return;
    try {
      await assistantApi.deleteThread(id);
      this.threads = this.threads.filter((t) => t.id !== id);
      this.newThread();
      announce('Thread cleared');
    } catch (e) {
      this.inline = `Couldn't clear this thread: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  private stop(): void {
    this.ac?.abort();
    this.ac = null;
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }

  private close(): void {
    this.stop();
    this.dispatchEvent(new CustomEvent('hud-assistant-close', { bubbles: true, composed: true }));
  }

  // ------------------------------------------------------------------ sending

  private async send(text?: string): Promise<void> {
    const message = (text ?? this.draft).trim();
    if (!message || this.busy || this.loadingThread || !this.available) return;
    if ([...message].length > ASSISTANT_LIMITS.message_chars) {
      this.inline = `A message is at most ${ASSISTANT_LIMITS.message_chars} characters.`;
      return;
    }
    this.inline = '';
    this.lastAsked = message;
    this.draft = '';
    // A failed or stopped turn before this one is not kept: Retry resends it.
    this.msgs = [...this.msgs.filter((m) => !(m.role === 'assistant' && (m.error || m.stopped))), { role: 'user', content: message }];
    const ac = new AbortController();
    const epoch = this.epoch;
    this.ac = ac;
    this.busy = true;
    this.elapsed = 0;
    this.ticker = setInterval(() => (this.elapsed += 1), 1000);
    try {
      const r = await assistantApi.send({ thread: this.thread, message, context: this.ctx.stage ? this.ctx : null, unsaved: [...this.unsaved] }, { signal: ac.signal });
      if (ac.signal.aborted || epoch !== this.epoch) return;
      this.thread = r.thread;
      this.msgs = [...this.msgs, r.message];
      if (this.status) this.status = { ...this.status, usage: r.usage };
      const n = r.message.actions?.length ?? 0;
      const blocked = (r.message.actions ?? []).filter((c) => c.guard.status === 'blocked').length;
      const note = r.message.unverified ? " The reply mentions facts that aren't in your profile." : '';
      // Auto-accept applied some on the server: the stages reload as after a manual accept.
      const autoApplied = r.message.auto?.applied ?? [];
      // The cards an open editor could hold wait for what is unsaved now (harden-assistant H4a).
      if (r.message.session && r.message.auto?.deferred?.length) void this.confirmAuto(r.message.session, epoch);
      if (autoApplied.length) this.changed(r.message.actions ?? [], autoApplied, r.message.auto?.runs ?? []);
      const waiting = (r.message.actions ?? []).filter((c) => c.status === 'open').length;
      const autoNote = autoApplied.length
        ? ` Auto-accepted ${autoApplied.length} change${autoApplied.length === 1 ? '' : 's'}${waiting ? `; ${waiting} wait${waiting === 1 ? 's' : ''} for you` : ''}. Each has Undo.`
        : '';
      announce(`${n ? `Claude answered with ${n} suggestion${n === 1 ? '' : 's'}${blocked ? `, ${blocked} blocked` : ''}.` : 'Claude answered.'}${autoNote}${note}`);
      if (!this.threads.some((t) => t.id === r.thread)) this.threads = [{ id: r.thread, title: r.title, updated_ms: Date.now(), count: 2 }, ...this.threads];
      await this.updateComplete;
      tutorialSignal('assistant:answered');
    } catch (e) {
      if (epoch !== this.epoch) return;
      const stopped = isAbort(e) || ac.signal.aborted;
      const code = e instanceof AssistantApiError ? e.assistantCode : '';
      const content = stopped
        ? 'Stopped. Ask again whenever you like.'
        : code === 'assistant_cap'
          ? "Today's assistant limit is used up. It resets at 00:00 UTC; until then you can edit by hand."
          : code === 'not_connected'
            ? AI_OFF
            : `Couldn't get an answer: ${e instanceof Error ? e.message : String(e)}`;
      this.msgs = [...this.msgs, { role: 'assistant', content, error: !stopped && code !== 'assistant_cap' && code !== 'not_connected', stopped }];
      announce(content);
      if (code === 'not_connected' || code === 'assistant_cap') void this.refresh();
      this.busy = false;
      await this.updateComplete;
      if (this.open) this.renderRoot.querySelector<HTMLElement>('[data-testid="assistant-retry"]')?.focus();
      return;
    } finally {
      if (this.ac === ac) this.ac = null;
      if (epoch === this.epoch) {
        if (this.ticker) clearInterval(this.ticker);
        this.ticker = null;
        this.busy = false;
      }
    }
    if (this.open) this.focusInput();
  }

  private retry(): void {
    if (this.busy || !this.lastAsked) return;
    const msgs = [...this.msgs];
    while (msgs.length && msgs[msgs.length - 1]?.role === 'assistant') msgs.pop();
    if (msgs[msgs.length - 1]?.role === 'user' && msgs[msgs.length - 1]?.content === this.lastAsked) msgs.pop();
    this.msgs = msgs;
    void this.send(this.lastAsked);
  }

  private pick(s: { prompt: string; fill?: boolean }): void {
    if (s.fill) void this.prefill(s.prompt);
    else void this.send(s.prompt);
  }

  // ------------------------------------------------------------------ cards

  private cardOf(session: string, id: string): ActionCard | undefined {
    for (const m of this.msgs) if (m.role === 'assistant' && m.session === session) return (m.actions ?? []).find((c) => c.id === id);
    return undefined;
  }

  private replaceCards(session: string, cards: ActionCard[]): void {
    this.msgs = this.msgs.map((m) => (m.role === 'assistant' && m.session === session ? { ...m, actions: cards } : m));
  }

  private changed(cards: ActionCard[], ids: string[], runs: readonly string[] = []): void {
    const areas = [...new Set(cards.filter((c) => ids.includes(c.id)).map((c) => c.area))];
    window.dispatchEvent(new CustomEvent(ASSISTANT_CHANGED, { detail: { areas } }));
    if (areas.includes('pipeline') || areas.includes('missions')) emit(HUD_EVENTS.appsChanged);
    // Jobs and Settings reload the saved preferences (and the Jobs stage re-filters its results).
    if (cards.some((c) => ids.includes(c.id) && c.name === 'preferences.set')) emit(HUD_EVENTS.preferencesSaved);
    // A draft or a contact changed: Outreach and Inbox show the store. A refresh already in
    // flight may predate the change, so a fresh one follows it.
    if (areas.includes('outreach')) void outreachStore.refresh().then(() => outreachStore.refresh());
    // A mission change rebuilds its resume: the build shows in Resumes like any other.
    for (const id of runs) runStore.track(id, 'if-none');
  }

  private async act(kind: 'accept' | 'reject' | 'undo', session: string, ids: string[]): Promise<void> {
    if (this.acting || !ids.length) return;
    const epoch = this.epoch;
    this.acting = true;
    this.inline = '';
    try {
      const r =
        kind === 'accept' ? await assistantApi.accept({ session, ids }) : kind === 'reject' ? await assistantApi.reject({ session, ids }) : await assistantApi.undo({ session, id: ids[0]! });
      if (epoch !== this.epoch) return;
      this.replaceCards(session, r.actions);
      this.acting = false;
      await this.updateComplete;
      // The pressed button is gone: Undo after an accept, the card's heading otherwise.
      const at = kind === 'accept' ? (r.applied.at(-1) ?? ids[0]!) : ids[0]!;
      const cardEl = [...this.renderRoot.querySelectorAll<HTMLElement>('[data-card-key]')].find((x) => x.dataset.cardKey === `${session}:${at}`);
      const undoBtn = kind === 'accept' ? cardEl?.querySelector<HTMLElement>('[data-testid="assistant-undo"]') : null;
      (undoBtn ?? cardEl?.querySelector<HTMLElement>('h3'))?.focus();
      if (kind === 'accept') {
        this.changed(r.actions, r.applied, r.runs);
        announce(acceptAnnouncement(r.actions, r.applied, r.runs ?? []));
        await this.updateComplete;
        tutorialSignal('assistant:accepted');
        // assistant-full-coverage C2: an accepted stage action runs through the stage's own code.
        for (const c of r.actions) {
          if (!r.applied.includes(c.id) || !c.client) continue;
          announce(`Running: ${c.title}.`);
          try {
            await this.runClient(c.client);
          } catch (e) {
            announce(`${c.title} didn't run: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      } else if (kind === 'undo') {
        this.changed(r.actions, r.undone ?? [], r.runs);
        announce('Undone');
        await this.updateComplete;
        tutorialSignal('assistant:undone');
      } else {
        announce('Rejected');
      }
    } catch (e) {
      if (epoch !== this.epoch) return;
      const code = e instanceof AssistantApiError ? e.assistantCode : '';
      // An accept that failed part-way: what applied shows applied (with Undo) and the stages reload,
      // so no stale view is left to be saved over the change.
      const body = e instanceof AssistantApiError ? e.body : null;
      let partWay = '';
      if (kind === 'accept' && body && Array.isArray(body.actions)) {
        const cards = body.actions as ActionCard[];
        const applied = Array.isArray(body.applied) ? (body.applied as string[]) : [];
        this.replaceCards(session, cards);
        if (applied.length) this.changed(cards, applied, Array.isArray(body.runs) ? (body.runs as string[]) : []);
        // Accept all that failed part-way (harden-assistant H11): say what applied and which didn't.
        const failed = (Array.isArray(body.ids) ? (body.ids as string[]) : []).map((id) => cards.find((c) => c.id === id)?.title).filter(Boolean);
        if (applied.length) partWay = `Applied ${applied.length} of ${ids.length}; each has Undo. Not applied${failed.length ? ` (${failed.join(', ')})` : ''}: ${e instanceof Error ? e.message : String(e)}`;
      }
      this.inline = partWay
        ? partWay
        : code === 'session_expired'
          ? 'These suggestions expired. Ask again.'
          : code === 'blocked'
            ? `${e instanceof Error ? e.message : ''} ${blockedHint(this.cardOf(session, ids[0]!) ?? { name: '' })}`
            : `${kind === 'undo' ? 'Not undone' : kind === 'accept' ? 'Not applied' : 'Not rejected'}: ${e instanceof Error ? e.message : String(e)}`;
      await this.updateComplete;
      this.renderRoot.querySelector<HTMLElement>('[data-testid="assistant-inline-error"]')?.focus();
    } finally {
      this.acting = false;
    }
  }

  // ------------------------------------------------------------------ assistant-full-coverage

  /** Run an accepted stage action (C2) the way the page's own button does. */
  private async runClient(c: ClientAction): Promise<void> {
    switch (c.kind) {
      case 'jobs_run': {
        if (this.layout === 'drawer') this.close();
        const { kind: _k, ...rest } = c;
        gotoItem({ kind: 'jobs_run', ...rest });
        return;
      }
      case 'tutorial': {
        this.close();
        const { tutorialRunner } = await import('../tutorials/runner');
        void tutorialRunner.start(c.id);
        return;
      }
      case 'copy': {
        const ok = await copyText(c.text);
        announce(ok ? `Copied the ${(c.label ?? 'text').toLowerCase()} to the clipboard.` : "Couldn't copy: open it in Resumes → Documents and press Copy there.");
        return;
      }
      case 'inbox_check': {
        if (this.layout === 'drawer') this.close();
        if (location.hash !== '#inbox') location.hash = '#inbox';
        try {
          const r = await api.outreach.checkInbox();
          await outreachStore.refresh();
          announce(r.new ? `Checked: ${r.new} new repl${r.new === 1 ? 'y' : 'ies'}.` : 'Checked: no new replies.');
        } catch (e) {
          announce(`Couldn't check the inbox: ${e instanceof Error ? e.message : String(e)}`);
        }
        return;
      }
      case 'missions_filter': {
        // missions-filter: Resumes applies it as its own filter bar does.
        if (this.layout === 'drawer') this.close();
        gotoItem({ kind: 'missions_filter', statuses: c.status, q: c.q ?? '', sort: c.sort ?? 'newest', days: c.days ?? null });
        return;
      }
      case 'apply_start': {
        if (this.layout === 'drawer') this.close();
        if (location.hash !== '#resumes') location.hash = '#resumes';
        try {
          const snap = await api.apply.start(c.id);
          applyStore.track(snap);
          applyStore.requestOpen();
        } catch (e) {
          announce(`Auto-apply didn't start: ${e instanceof Error ? e.message : String(e)}`);
        }
        return;
      }
    }
  }

  /** A user-gated card's own confirm button (C3): the server checks the card is still as shown,
   * the UI's own request runs (its endpoint and confirmation, with the card's version), then the
   * server checks it happened and marks the card done. */
  private async confirmGate(session: string, c: ActionCard): Promise<void> {
    if (this.acting || !c.gate) return;
    const key = `${session}:${c.id}`;
    const words = gateWords(c.gate.kind);
    // A delete takes a second click (review round 1): the first one arms it for a few seconds.
    if (c.gate.intent === 'danger' && this.armed !== key) {
      this.armed = key;
      if (this.armTimer) clearTimeout(this.armTimer);
      this.armTimer = setTimeout(() => (this.armed = ''), 6000);
      announce(`Click ${c.gate.button ?? 'Delete'} again to delete. There is no Undo.`);
      return;
    }
    this.armed = '';
    const epoch = this.epoch;
    this.acting = true;
    this.gating = key;
    this.inline = '';
    announce(words.busy);
    // Once the UI's own request answered, the change happened: never say "not done" after it.
    let ran = false;
    try {
      const { gate } = await assistantApi.gate({ session, id: c.id });
      try {
        await runGate({ ...gate, kind: c.gate.kind, id: c.gate.id });
      } catch (e) {
        if (isAbort(e)) throw e;
        throw new GateStepError(`${words.not}: ${(e instanceof Error ? e.message : String(e)).replace(/[.\s]+$/, '')}.`);
      }
      ran = true;
      const r = await assistantApi.gateDone({ session, id: c.id });
      if (epoch !== this.epoch) return;
      this.replaceCards(session, r.actions);
      this.acting = false;
      this.changed(r.actions, [c.id]);
      const done = r.actions.find((x) => x.id === c.id);
      announce(`${c.gate.confirm ?? c.title}: done.${done?.done ? ` ${done.done}` : ''}`);
      await this.updateComplete;
      [...this.renderRoot.querySelectorAll<HTMLElement>('[data-card-key]')].find((x) => x.dataset.cardKey === `${session}:${c.id}`)?.querySelector<HTMLElement>('h3')?.focus();
      tutorialSignal('assistant:gated');
    } catch (e) {
      if (epoch !== this.epoch) return;
      const code = e instanceof AssistantApiError ? e.assistantCode : '';
      const msg = e instanceof Error ? e.message : String(e);
      if (ran) {
        // It happened; only the card's confirmation failed. The stages reload to show it.
        this.inline = `${words.done}, but the assistant couldn't confirm it on the card. Check ${words.noun}.`;
        this.changed([c], [c.id]);
      } else if (e instanceof GateStepError) {
        this.inline = `${e.message}${e.message.includes('409') || /changed/i.test(e.message) ? ' It changed since the card was made; ask again.' : ''}`;
      } else {
        this.inline = code === 'stale' || code === 'session_expired' ? msg : `${words.not}: ${msg.replace(/[.\s]+$/, '')}.`;
      }
      void this.refreshCards();
      await this.updateComplete;
      this.renderRoot.querySelector<HTMLElement>('[data-testid="assistant-inline-error"]')?.focus();
    } finally {
      if (epoch === this.epoch) {
        this.acting = false;
        this.gating = '';
      }
    }
  }

  private renderGated(c: ActionCard, session: string) {
    const g = c.gate!;
    const open = c.status === 'open';
    const blocked = c.guard.status === 'blocked';
    const danger = g.intent === 'danger';
    const hid = `card-${session}-${c.id}`;
    const stale = open && !!c.stale;
    const staleId = `stale-${session}-${c.id}`;
    const onlyId = `only-${session}-${c.id}`;
    const needsOk = needsOkText(c);
    const icon = danger ? 'trash3' : g.kind.startsWith('send') ? 'send' : g.kind.startsWith('approve') ? 'patch-check' : 'check2-square';
    const fields = g.preview?.fields ?? [];
    const body = g.preview?.body ?? null;
    const word = g.button ?? (danger ? 'Delete' : 'Confirm');
    const statusIcon = c.status === 'applied' ? 'check2-circle' : 'hand-index';
    const busy = this.gating === `${session}:${c.id}`;
    const armed = this.armed === `${session}:${c.id}`;
    // The draft is open in Outreach with unsaved edits: the card would send (or delete) the saved
    // text it shows, not what is on that screen. It waits until they are saved or discarded.
    const held = open && (g.kind === 'send_email' || g.kind === 'delete_draft') && this.unsaved.has(`email:${g.id}`);
    const heldId = `held-${session}-${c.id}`;
    return html`<article class="card gated ${danger ? 'danger' : 'success'} ${blocked ? 'blocked' : ''}" data-testid="assistant-card" data-card=${c.id} data-card-key="${session}:${c.id}" data-gated="true" aria-labelledby=${hid}>
      <h3 id=${hid} tabindex="-1">${c.title}</h3>
      <div class="row">
        <span class="guard ${blocked ? 'blocked' : 'ok'}" data-testid="assistant-card-status"><sl-icon name=${statusIcon} aria-hidden="true"></sl-icon>${statusText(c)}</span>
        <span class="src" data-testid="assistant-card-source">${c.source.label}</span>
      </div>
      <p class="gate-what" data-testid="assistant-gate-what"><sl-icon name=${icon} aria-hidden="true"></sl-icon><span>${g.confirm ?? c.title}</span></p>
      ${g.web_note ? html`<p class="gate-web" role="note" data-testid="assistant-gate-web"><sl-icon name="globe2" aria-hidden="true"></sl-icon> ${g.web_note}</p>` : nothing}
      ${stale ? html`<p class="reason" id=${staleId} data-testid="assistant-card-stale"><sl-icon name="clock" aria-hidden="true"></sl-icon> ${c.stale}</p>` : nothing}
      ${held && !stale ? html`<p class="held" id=${heldId} data-testid="assistant-card-held"><sl-icon name="pencil" aria-hidden="true"></sl-icon> You have unsaved edits to this draft in Outreach. Save or discard them first: this card ${g.kind === 'send_email' ? 'sends' : 'deletes'} the saved text shown here.</p>` : nothing}
      ${blocked ? html`<p class="reason" data-testid="assistant-card-blocked">Blocked: ${(c.guard as { reason: string }).reason}</p>` : nothing}
      <section class="gate-preview-wrap" data-testid="assistant-gate-preview" aria-label="Preview: ${g.confirm ?? c.title}">
        <dl class="gate-preview">${fields.map((f) => html`<dt>${f.label}</dt><dd>${f.value}</dd>`)}</dl>
        ${body !== null ? html`<pre class="gate-body" tabindex="0" aria-label="The full text">${body}</pre>` : nothing}
      </section>
      ${c.reason ? html`<p class="why" data-testid="assistant-gate-note">Claude's note (not part of what happens): ${c.reason}</p>` : nothing}
      ${needsOk ? html`<p class="needs-ok" data-testid="assistant-card-needs-ok"><sl-icon name="hand-index" aria-hidden="true"></sl-icon> ${needsOk}</p>` : nothing}
      ${c.status === 'applied' && c.done ? html`<p class="done" data-testid="assistant-card-done"><span>${c.done}</span></p>` : nothing}
      ${open ? html`<p class="gate-only" id=${onlyId} data-testid="assistant-gate-only-you">Only your click on ${word} does this. There is no Undo; the assistant can't do it and Auto-accept never does.</p>` : nothing}
      <div class="acts">
        ${open && !blocked
          ? html`<button
              type="button"
              class="btn sm ${danger ? 'danger' : 'success'}"
              data-testid="assistant-gate-confirm"
              data-tutorial="assistant-gate-confirm"
              aria-label="${word}: ${g.confirm ?? c.title}"
              aria-describedby=${stale ? staleId : held ? heldId : onlyId}
              aria-busy=${busy ? 'true' : 'false'}
              aria-disabled=${held && !stale ? 'true' : nothing}
              ?disabled=${this.acting || stale}
              @click=${() => (held ? announce('Not yet: you have unsaved edits to this draft in Outreach. Save or discard them first.') : void this.confirmGate(session, c))}
            >${busy ? html`<span class="spin" aria-hidden="true"></span>${gateWords(g.kind).busy}` : armed ? html`<sl-icon name="trash3" aria-hidden="true"></sl-icon>Click again to delete` : html`<sl-icon name=${icon} aria-hidden="true"></sl-icon>${word}`}</button>`
          : nothing}
        ${open
          ? html`<button type="button" class="btn sm ghost" data-testid="assistant-reject" aria-label="${blocked ? 'Dismiss' : 'Not now'}: ${c.title}" ?disabled=${this.acting} @click=${() => void this.act('reject', session, [c.id])}>${blocked ? 'Dismiss' : 'Not now'}</button>`
          : nothing}
        ${gotoView(c) === 'go'
          ? html`<button type="button" class="btn sm ghost" data-testid="assistant-goto" aria-label="Go to item: ${c.title}" @click=${() => this.goto(c)}><sl-icon name="arrow-right" aria-hidden="true"></sl-icon>Go to item</button>`
          : gotoView(c) === 'removed'
            ? html`<span class="removed-note" data-testid="assistant-removed"><sl-icon name="trash3" aria-hidden="true"></sl-icon>Removed</span>`
            : nothing}
      </div>
    </article>`;
  }

  // ------------------------------------------------------------------ Auto-accept (add-assistant-auto-accept)

  /** Save the switch on the server; on failure it goes back and the panel says why. */
  private async setAuto(on: boolean): Promise<void> {
    const st = this.status;
    if (!st || this.autoSaving) return;
    const was = !!st.auto_accept;
    if (on === was) return;
    const epoch = this.epoch;
    this.autoSaving = true;
    this.autoError = '';
    this.status = { ...st, auto_accept: on };
    try {
      const r = await assistantApi.settings({ auto_accept: on });
      if (epoch !== this.epoch) return;
      if (this.status) this.status = { ...this.status, auto_accept: r.auto_accept };
      announce(r.auto_accept ? "Auto-accept on. Claude's safe changes apply without asking; removals and anything blocked still ask." : 'Auto-accept off. Every change waits for you.');
      if (r.auto_accept) {
        await this.updateComplete;
        tutorialSignal('assistant:auto-accept-on');
      }
    } catch (e) {
      if (epoch !== this.epoch) return;
      if (this.status) this.status = { ...this.status, auto_accept: was };
      const sw = this.renderRoot.querySelector<HTMLElement & { checked: boolean }>('[data-testid="assistant-auto-accept"]');
      if (sw) sw.checked = was;
      this.autoError = `Couldn't change Auto-accept: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      if (epoch === this.epoch) this.autoSaving = false;
    }
  }

  /** Auto-accept's deferred cards: the server applies them unless an editor holds unsaved edits to
   * them now (this tab's and other tabs', harden-assistant H4a). The cards and stages update as
   * after an accept; a failure leaves the cards open to accept by hand. */
  private async confirmAuto(session: string, epoch: number): Promise<void> {
    try {
      const r = await assistantApi.autoConfirm({ session, unsaved: [...unsavedItems.get()] });
      // What applied has applied: the stages reload even if the panel moved on (review round 1).
      if (epoch !== this.epoch) {
        if (r.applied.length) this.changed(r.actions, r.applied, r.runs);
        return;
      }
      this.replaceCards(session, r.actions);
      if (r.applied.length) {
        this.changed(r.actions, r.applied, r.runs);
        announce(`Auto-accepted ${r.applied.length} more change${r.applied.length === 1 ? '' : 's'}. Each has Undo.`);
      }
    } catch {
      /* the cards stay open: Accept still works */
    }
  }

  /** Undo all: the answer's auto-accepted cards, newest first (the server decides the order). */
  private async undoAll(session: string): Promise<void> {
    if (this.acting || !session) return;
    const epoch = this.epoch;
    this.acting = true;
    this.undoingAll = session;
    this.inline = '';
    try {
      const r = await assistantApi.undoAll({ session });
      if (epoch !== this.epoch) return;
      this.replaceCards(session, r.actions);
      this.acting = false;
      const undone = r.undone ?? [];
      const failed = r.failed ?? [];
      if (undone.length) this.changed(r.actions, undone, r.runs);
      const msg = undoAllAnnouncement(undone, failed);
      announce(msg);
      await this.updateComplete;
      if (failed.length) {
        this.inline = msg;
        await this.updateComplete;
        this.renderRoot.querySelector<HTMLElement>('[data-testid="assistant-inline-error"]')?.focus();
      } else {
        // The line is gone with what it undid: focus the first reopened card in the list (the
        // server undoes newest first), else the heading.
        const el = [...this.renderRoot.querySelectorAll<HTMLElement>('[data-card-key]')].find((x) => undone.some((id) => x.dataset.cardKey === `${session}:${id}`));
        (el?.querySelector<HTMLElement>('h3') ?? this.renderRoot.querySelector<HTMLElement>('#assistant-h'))?.focus();
      }
    } catch (e) {
      if (epoch !== this.epoch) return;
      const code = e instanceof AssistantApiError ? e.assistantCode : '';
      this.inline = code === 'session_expired' ? 'These suggestions expired. Undo each change from where it was made.' : `Not undone: ${e instanceof Error ? e.message : String(e)}`;
      await this.updateComplete;
      this.renderRoot.querySelector<HTMLElement>('[data-testid="assistant-inline-error"]')?.focus();
    } finally {
      if (epoch === this.epoch) {
        this.acting = false;
        this.undoingAll = '';
      }
    }
  }

  private renderAuto() {
    const st = this.status;
    if (!st || !this.available) return nothing;
    const on = !!st.auto_accept;
    return html`<div class="auto-row" data-testid="assistant-auto-row">
      <sl-switch
        size="small"
        data-testid="assistant-auto-accept"
        data-tutorial="assistant-auto-accept"
        .checked=${on}
        help-text=${this.autoSaving ? 'Saving…' : ''}
        @sl-change=${(e: Event) => void this.setAuto((e.target as HTMLElement & { checked: boolean }).checked)}
        >Auto-accept</sl-switch
      ><hud-info-tip data-testid="assistant-auto-help" ?in-modal=${this.layout !== 'side'} label="About Auto-accept" text=${AUTO_HELP}></hud-info-tip>
      ${on ? html`<span class="auto-badge" data-testid="assistant-auto-badge" aria-hidden="true"><sl-icon name="lightning-charge" aria-hidden="true"></sl-icon>Auto-accept on</span>` : nothing}
      ${this.autoError ? html`<p class="auto-error" role="alert" data-testid="assistant-auto-error"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon> ${this.autoError}</p>` : nothing}
    </div>`;
  }

  // ------------------------------------------------------------------ render

  override render() {
    if (!this.open) return nothing;
    const body = html`${this.renderMeta()}<div class="msgs" data-testid="assistant-msgs" role="log" aria-label="Conversation" aria-live="off">
        ${this.renderMsgs()}
      </div>`;
    if (this.layout === 'side') {
      return html`<aside
        class="panel dock"
        data-testid="assistant-panel"
        aria-labelledby="assistant-h"
        @keydown=${(e: KeyboardEvent) => {
          // An open listbox or popover inside takes Esc first (sl-select, the clear confirm).
          const popup = e.composedPath().some((n) => n instanceof HTMLElement && n.tagName !== 'ASIDE' && n.hasAttribute('open') && n !== (this as HTMLElement));
          if (e.key === 'Escape' && !e.defaultPrevented && !popup) {
            e.preventDefault();
            this.close();
          }
        }}
      >
        ${this.renderHead()} ${body} ${this.renderCompose()}
      </aside>`;
    }
    return html`<hud-drawer label="Assistant" .open=${this.open} ?modeless=${sandbox.active.get()} @hud-drawer-close=${(e: Event) => {
      e.stopPropagation();
      this.close();
    }}>
      <div data-testid="assistant-panel" class="drawer-body">
        <hud-coach-inline></hud-coach-inline>
        ${this.renderAuto()} ${this.renderThreadBar()} ${body}
      </div>
      <div slot="footer" class="drawer-foot">${this.renderCompose()}</div>
    </hud-drawer>`;
  }

  private renderHead() {
    return html`<header class="head">
        <h2 id="assistant-h" tabindex="-1">Assistant</h2>
        <span class="grow"></span>
        ${this.renderThreadActions()}
        <button type="button" class="btn ghost icon-only sm close" data-testid="assistant-close" aria-label="Close the assistant" title="Close (Esc)" @click=${() => this.close()}>
          <sl-icon name="x-lg" aria-hidden="true"></sl-icon>
        </button>
      </header>
      <div class="thread-row">${this.renderThreadSelect()}</div>
      ${this.renderAuto()}`;
  }

  private renderThreadBar() {
    return html`<div class="thread-bar">${this.renderThreadSelect()}${this.renderThreadActions()}</div>`;
  }

  private renderThreadSelect() {
    const cur = this.threads.find((t) => t.id === this.thread);
    return html`<sl-select
        size="small"
        hoist
        title=${cur?.title ?? nothing}
        data-testid="assistant-thread"
        label="Thread"
        placeholder=${this.threads.length ? 'New thread' : 'No threads yet'}
        ?disabled=${this.busy || !this.threads.length}
        .value=${this.thread ?? ''}
        @sl-change=${(e: Event) => {
          const id = (e.target as HTMLElement & { value: string }).value;
          if (id && id !== this.thread) void this.loadThread(id);
        }}
      >
        ${this.threads.map((t) => html`<sl-option value=${t.id}>${t.title}</sl-option>`)}
      </sl-select>`;
  }

  private renderThreadActions() {
    const cur = this.threads.find((t) => t.id === this.thread);
    return html`<button type="button" class="btn ghost icon-only sm" data-testid="assistant-new" aria-label="New thread" title="New thread" ?disabled=${this.busy} @click=${() => this.newThread()}>
        <sl-icon name="plus-lg" aria-hidden="true"></sl-icon>
      </button>
      <hud-confirm-delete data-testid="assistant-clear" size="sm" icon-only label="Clear" item=${cur ? `the thread "${cur.title}"` : 'this thread'} ?disabled=${!this.thread || this.busy} @hud-confirm=${() => void this.clearThread()}></hud-confirm-delete>`;
  }

  private renderMeta() {
    const st = this.status;
    const label = contextLabel(this.ctx);
    const usage = st?.usage ? (st.usage.cap > 0 ? `${st.usage.used} of ${st.usage.cap} today` : `${st.usage.used} today`) : '';
    return html`<div class="meta" data-testid="assistant-meta">
      ${label
        ? html`<span class="ctx" data-testid="assistant-context" data-tutorial="assistant-context"
            ><sl-icon name="crosshair" aria-hidden="true"></sl-icon><span>${label}</span
            ><button type="button" class="btn ghost icon-only sm" data-testid="assistant-context-clear" aria-label="Clear the context (${label})" title="Clear the context" @click=${() => {
              assistantContext.set({ stage: null, item: null });
              setAssistantItem(null);
              announce('Context cleared');
              // The clear button is gone with the chip: focus goes on to the composer, not the page.
              void this.updateComplete.then(() => this.focusInput());
            }}><sl-icon name="x-lg" aria-hidden="true"></sl-icon></button
          ></span>`
        : html`<span>No context</span>`}
      <span class="grow"></span>
      ${this.available ? html`<span data-testid="assistant-usage">${usage}</span>` : nothing}
    </div>`;
  }

  private renderMsgs() {
    const st = this.status;
    if (this.statusError && !st) {
      return html`<hud-state kind="error" heading="Couldn't reach the assistant" message=${this.statusError} @hud-retry=${() => void this.refresh()}></hud-state>`;
    }
    if (!st) return html`<hud-state kind="loading" heading="Checking Claude…"></hud-state>`;
    if (!this.available) {
      // desktop-first-run D9: "AI is off" with Turn on AI (Settings → Connections), no chat box.
      return html`<hud-state kind="empty" data-testid="assistant-not-connected" heading=${EMPTY.assistant.heading} message=${EMPTY.assistant.message}>
        <a slot="action" class="btn primary" href=${AI_SETTINGS_HREF} @click=${() => this.close()}><sl-icon name="plug" aria-hidden="true"></sl-icon>${EMPTY.assistant.cta}</a>
      </hud-state>`;
    }
    if (this.loadingThread) return html`<hud-state kind="loading" heading="Opening the thread…"></hud-state>`;
    const out: TemplateResult[] = [];
    if (!this.msgs.length && !this.busy) {
      out.push(html`<div class="msg assistant" data-testid="assistant-empty">
        <p data-testid="assistant-empty-hint"><strong>${emptyHint(this.ctx)}</strong></p>
        <p>Ask about anything in the app: I can also search the web and read the links you paste. Pick a suggestion below, or type your own.</p>
        <p>${st.auto_accept
          ? 'Auto-accept is on: safe changes are applied as they come back, and each card has Undo. The rest wait for you and say why.'
          : 'Changes come back as cards: nothing is saved until you accept one, and every accept can be undone.'} I can offer to send, submit, approve or delete one item, but only your click on that card does it.</p>
      </div>`);
    }
    this.msgs.forEach((m, i) => out.push(m.role === 'user' ? html`<div class="msg user" data-testid="assistant-user-msg">${m.content}</div>` : this.renderAnswer(m, i === this.msgs.length - 1)));
    if (this.busy) {
      out.push(html`<div class="msg assistant pending" role="status" data-testid="assistant-pending">
        <span class="typing" aria-hidden="true"><span></span><span></span><span></span></span>
        <span>${progressText(this.elapsed, /https?:\/\//.test(this.lastAsked) || /search/i.test(this.lastAsked))}</span>
        <span class="elapsed" aria-hidden="true">${this.elapsed} s</span>
      </div>`);
    }
    if (this.inline) out.push(html`<div class="msg err" role="alert" tabindex="-1" data-testid="assistant-inline-error">${this.inline}</div>`);
    return out;
  }

  private renderAnswer(m: AssistantMessage, last: boolean) {
    const cards = m.actions ?? [];
    const all = acceptAllIds(cards, this.unsaved);
    const session = m.session ?? '';
    const auto = autoSummary(cards);
    return html`<div class="msg assistant ${m.error ? 'err' : ''}" data-testid="assistant-answer">
      ${m.error || m.stopped ? html`<p>${m.content}</p>` : blocks(markdown(m.content))}
      ${m.unverified && !m.error
        ? html`<p class="unverified" role="note" data-testid="assistant-unverified"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon><span>${unverifiedText(m.unverified)}</span></p>`
        : nothing}
      ${m.tools?.length ? html`<p class="used" data-testid="assistant-tools">${m.tools.map((t) => `${toolLabel(t.name)}${t.ok ? '' : " (couldn't)"}`).join(' · ')}</p>` : nothing}
      ${m.web?.length
        ? html`<ul class="chips" aria-label="Web">
            ${m.web.map(
              (c) => html`<li class="chip ${c.kind === 'read' && !c.ok ? 'bad' : ''}" data-testid="assistant-web-chip"
                ><sl-icon name=${chipIcon(c)} aria-hidden="true"></sl-icon>${chipText(c)}</li>`,
            )}
          </ul>`
        : nothing}
      ${m.notes?.length ? html`<p class="notes" data-testid="assistant-notes">${m.notes.join(' ')}</p>` : nothing}
      ${auto
        ? html`<div class="auto-summary" data-testid="assistant-auto-summary">
            <sl-icon name="lightning-charge" aria-hidden="true"></sl-icon><span>${auto.text}</span><span aria-hidden="true">·</span>
            <button type="button" class="btn sm ghost" data-testid="assistant-undo-all" aria-label="Undo all ${auto.count} auto-accepted change${auto.count === 1 ? '' : 's'}" aria-busy=${this.acting ? 'true' : 'false'} ?disabled=${this.acting} @click=${() => void this.undoAll(session)}>
              ${this.undoingAll === session
                ? html`<span class="spin" aria-hidden="true"></span>Undoing…`
                : html`<sl-icon name="arrow-counterclockwise" aria-hidden="true"></sl-icon>Undo all`}
            </button>
          </div>`
        : nothing}
      ${cards.length
        ? html`<div class="cards">
            ${all.length > 1
              ? html`<div class="acts"><button type="button" class="btn sm success" data-testid="assistant-accept-all" aria-busy=${this.acting ? 'true' : 'false'} ?disabled=${this.acting} @click=${() => void this.act('accept', session, all)}>
                  <sl-icon name="check2-all" aria-hidden="true"></sl-icon>Accept all (${all.length})
                </button></div>`
              : nothing}
            ${cards.some((c) => heldByEdits(c, this.unsaved))
              ? html`<p class="notes" data-testid="assistant-held-note">${cards.filter((c) => heldByEdits(c, this.unsaved)).length} waiting for your unsaved edits${all.length > 1 ? ': Accept all leaves them out' : ''}.</p>`
              : nothing}
            ${cards.map((c) => this.renderCard(c, session))}
          </div>`
        : nothing}
      <div class="msg-foot">
        ${(m.error || m.stopped) && last ? html`<button type="button" class="btn sm" data-testid="assistant-retry" @click=${() => this.retry()}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button>` : nothing}
        ${!m.error && !m.stopped && m.content ? html`<hud-copy-button size="sm" variant="ghost" item-title="the answer" ?in-modal=${this.layout === 'drawer'} .getText=${() => plainText(m.content)}></hud-copy-button>` : nothing}
      </div>
    </div>`;
  }

  private renderCard(c: ActionCard, session: string) {
    if (c.kind === 'user_gated' && c.gate) return this.renderGated(c, session);
    const blocked = c.guard.status === 'blocked';
    const reason = c.guard.status === 'blocked' ? c.guard.reason : '';
    const open = c.status === 'open';
    const hid = `card-${session}-${c.id}`;
    const held = heldByEdits(c, this.unsaved);
    const heldId = `held-${session}-${c.id}`;
    const stale = open && !blocked && !!c.stale;
    const staleId = `stale-${session}-${c.id}`;
    const needsOk = needsOkText(c);
    const needsId = `needs-${session}-${c.id}`;
    const icon = blocked ? 'shield-x' : c.status === 'applied' ? (c.auto ? 'lightning-charge' : 'check2-circle') : 'check-circle';
    const done = cardDone(c);
    // A draft is saved, never sent: its Accept says so (add-assistant 6.4).
    const draft = c.name === 'outreach.draft_email' || c.name === 'inbox.draft_reply';
    // A stage action runs a page's button once accepted (assistant-full-coverage C2).
    const run = c.kind === 'stage';
    // A destructive card with a before and an after replaces a line (a mission edit, add-assistant 7.1).
    const replace = c.destructive && !!c.before && !!c.after;
    const acceptText = c.destructive ? (replace ? 'Accept replace' : 'Accept remove') : draft ? 'Save draft' : run ? 'Run' : 'Accept';
    const acceptLabel = c.destructive ? (replace ? 'Accept the replace' : 'Accept the remove') : draft ? 'Save the draft' : run ? 'Run' : 'Accept';
    return html`<article class="card ${blocked ? 'blocked' : ''} ${c.destructive ? 'remove' : ''}" data-testid="assistant-card" data-card=${c.id} data-card-key="${session}:${c.id}" aria-labelledby=${hid}>
      <h3 id=${hid} tabindex="-1">${c.title}</h3>
      <div class="row">
        <span class="guard ${blocked ? 'blocked' : 'ok'}" data-testid="assistant-card-status"><sl-icon name=${icon} aria-hidden="true"></sl-icon>${statusText(c)}</span>
        <span class="src" data-testid="assistant-card-source">${c.source.label}</span>
      </div>
      ${held && !blocked
        ? html`<p class="held" id=${heldId} data-testid="assistant-card-held"><sl-icon name="pencil" aria-hidden="true"></sl-icon> You have unsaved edits to ${targetNoun(c.target?.kind ?? '')}. Save or discard them first: accepting would replace them.</p>`
        : nothing}
      ${needsOk ? html`<p class="needs-ok" id=${needsId} data-testid="assistant-card-needs-ok"><sl-icon name="hand-index" aria-hidden="true"></sl-icon> ${needsOk}</p>` : nothing}
      ${stale ? html`<p class="reason" id=${staleId} data-testid="assistant-card-stale"><sl-icon name="clock" aria-hidden="true"></sl-icon> ${c.stale}</p>` : nothing}
      ${blocked ? html`<p class="reason" data-testid="assistant-card-blocked">Blocked: ${reason.replace(/[.\s]+$/, '')}. ${blockedHint(c)}</p>` : nothing}
      ${c.before && c.after
        ? html`<hud-diff .oldText=${c.before} .newText=${c.after}></hud-diff>`
        : c.after
          ? html`<p class="adds"><span class="sr">Adds: </span>${c.after}</p>`
          : c.before
            ? html`<p class="removes"><span class="sr">Removes: </span>${c.before}</p>`
            : nothing}
      ${c.summary ? html`<p class="why">${c.summary}</p>` : nothing}
      ${c.status === 'applied' && c.demotes ? html`<p class="needs-ok" data-testid="assistant-card-demotes"><sl-icon name="info-circle" aria-hidden="true"></sl-icon> ${c.demotes}</p>` : nothing}
      ${c.alone && open && !blocked && !needsOk ? html`<p class="why" data-testid="assistant-card-alone">Accept this one on its own: one listing or company at a time.</p>` : nothing}
      ${done
        ? html`<p class="done" data-testid="assistant-card-done">
            <span>${done.text}</span>
            ${done.href
              ? html`<a
                  href=${done.href}
                  data-testid="assistant-card-open"
                  aria-label="Open the draft in Outreach: ${c.title}"
                  @click=${() => {
                    // In the drawer the link would open Outreach behind it: close the drawer
                    // first (unless an answer is still coming: closing would stop it).
                    if (this.layout === 'drawer' && !this.busy) this.close();
                  }}
                  >Open the draft</a
                >`
              : nothing}
          </p>`
        : nothing}
      ${c.reason ? html`<p class="why">${c.reason}</p>` : nothing}
      <div class="acts">
        ${open && !blocked
          ? html`<button
              type="button"
              class="btn sm ${c.destructive ? 'danger' : 'success'}"
              data-testid="assistant-accept"
              data-tutorial="assistant-accept"
              aria-label="${acceptLabel}: ${c.title}"
              aria-describedby=${stale ? staleId : held ? heldId : needsOk ? needsId : nothing}
              aria-disabled=${held && !stale ? 'true' : nothing}
              ?disabled=${this.acting || stale}
              @click=${() => (held ? announce(`Not yet: you have unsaved edits to ${targetNoun(c.target?.kind ?? '')}. Save or discard them first.`) : void this.act('accept', session, [c.id]))}
            >
              <sl-icon name=${c.destructive ? 'trash3' : draft ? 'floppy' : run ? 'play-fill' : 'check-lg'} aria-hidden="true"></sl-icon>${acceptText}
            </button>`
          : nothing}
        ${open
          ? html`<button type="button" class="btn sm ghost" data-testid="assistant-reject" aria-label="${blocked ? 'Dismiss' : 'Reject'}: ${c.title}" ?disabled=${this.acting} @click=${() => void this.act('reject', session, [c.id])}>${blocked ? 'Dismiss' : 'Reject'}</button>`
          : nothing}
        ${gotoView(c) === 'go'
          ? html`<button type="button" class="btn sm ghost" data-testid="assistant-goto" aria-label="Go to item: ${c.title}" @click=${() => this.goto(c)}>
              <sl-icon name="arrow-right" aria-hidden="true"></sl-icon>Go to item
            </button>`
          : gotoView(c) === 'removed'
            ? html`<span class="removed-note" data-testid="assistant-removed"><sl-icon name="trash3" aria-hidden="true"></sl-icon>Removed</span>`
            : nothing}
        ${c.status === 'applied' && c.can_undo
          ? html`<button type="button" class="btn sm" data-testid="assistant-undo" data-tutorial="assistant-undo" aria-label="Undo: ${c.title}" ?disabled=${this.acting} @click=${() => void this.act('undo', session, [c.id])}>
              <sl-icon name="arrow-counterclockwise" aria-hidden="true"></sl-icon>Undo
            </button>`
          : nothing}
      </div>
    </article>`;
  }

  /** Go to item: the item's stage opens (lib/goto) and shows it once loaded; the drawer closes so it is in view. */
  private goto(c: ActionCard): void {
    if (!c.goto) return;
    if (this.layout === 'drawer') this.close();
    gotoItem(c.goto);
  }

  private get capped(): boolean {
    const u = this.status?.usage;
    return !!u && u.cap > 0 && u.used >= u.cap;
  }

  private renderCompose() {
    const st = this.status;
    const ready = this.available && !this.loadingThread && !this.capped;
    if (st && !this.available) return nothing;
    const n = [...this.draft].length;
    return html`<div class="compose">
      <div class="suggest-row" role="group" aria-label="Suggestions">
        ${suggestionsFor(this.ctx).map(
          (s) => html`<button type="button" class="suggest" data-testid="assistant-suggest" data-tutorial=${s.tutorial ?? nothing} ?disabled=${this.busy || !ready} @click=${() => this.pick(s)}>${s.label}</button>`,
        )}
      </div>
      ${this.capped
        ? html`<p class="hint" role="status" data-testid="assistant-cap">Today's assistant limit is used up. It resets at 00:00 UTC; until then you can edit by hand.</p>`
        : nothing}
      <label class="sr" for="assistant-input">Message the assistant</label>
      <textarea
        id="assistant-input"
        class="field-input"
        data-size="sm"
        data-testid="assistant-input"
        data-tutorial="assistant-input"
        maxlength=${ASSISTANT_LIMITS.message_chars}
        placeholder="Ask, or tell me what to change…"
        aria-describedby="assistant-count"
        .value=${this.draft}
        ?disabled=${!this.available || this.capped}
        @input=${(e: Event) => (this.draft = (e.target as HTMLTextAreaElement).value)}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            void this.send();
          }
        }}
      ></textarea>
      <div class="send-row">
        ${this.busy
          ? html`<button type="button" class="btn danger" data-testid="assistant-stop" @click=${() => this.stop()}><sl-icon name="stop-fill" aria-hidden="true"></sl-icon>Stop</button>`
          : html`<button type="button" class="btn ai solid" data-testid="assistant-send" data-tutorial="assistant-send" ?disabled=${!ready || !this.draft.trim()} @click=${() => void this.send()}>
              <sl-icon name="send" aria-hidden="true"></sl-icon>Send
            </button>`}
        <span class="hint" data-testid="assistant-hint"
          >${this.busy
            ? 'Claude is working on it. Stop (or closing the panel) cancels; nothing is saved.'
            : html`${st?.auto_accept ? HINT_AUTO_SHORT : HINT_SHORT}<hud-info-tip
                  ?in-modal=${this.layout !== 'side'}
                  label="About the assistant"
                  placement="top"
                  text=${st?.auto_accept ? HINT_AUTO : HINT}
                ></hud-info-tip>`}</span
        >
        <span class="counter field-help" id="assistant-count">${n}/${ASSISTANT_LIMITS.message_chars}</span>
      </div>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-assistant': HudAssistant;
  }
}
