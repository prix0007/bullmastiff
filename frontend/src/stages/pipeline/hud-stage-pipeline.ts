import { css, html, nothing, type PropertyValues } from 'lit';
import { serveGoto } from '../../lib/goto';
import { demoChip } from '../../lib/tutorial-chip';
import { customElement, state } from 'lit/decorators.js';
import { api, isAbort, type Application } from '../../api';
import { controlStyles } from '../../components/styles';
import { announce } from '../../lib/announce';
import { goTo, press } from '../../lib/bridge';
import { HUD_EVENTS, emit } from '../../lib/events';
import { trackAssistantItem } from '../../lib/assistant-item';
import { plural } from '../../lib/format';
import { toasts } from '../../lib/toast';
import { tutorialSignal } from '../../tutorials/signals';
import '../../components/hud-chip';
import { StageElement } from '../stage-element';
import '../../components/hud-state';
import '../../components/hud-error';
import '../../components/hud-info-tip';
import '../../components/hud-clamp';
import './hud-pipeline-sync';
import './hud-pipeline-details';
import { cardMailApi, dateFull, dateKindText, dateText, emailsName, emailsText, isSoon, nextDate, type CardMail } from './card-mail';
import '@shoelace-style/shoelace/dist/components/dropdown/dropdown.js';
import '@shoelace-style/shoelace/dist/components/menu/menu.js';
import '@shoelace-style/shoelace/dist/components/menu-item/menu-item.js';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/menu-label/menu-label.js';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';
import '@shoelace-style/shoelace/dist/components/badge/badge.js';
import stage from './stage';
import '../../tutorials/hud-learn-this';
import {
  COLUMNS,
  COLUMN_LABEL,
  EMPTY_HINT,
  applyStatus,
  backText,
  cardName,
  groupCards,
  isColumn,
  kanbanKey,
  moveText,
  neighbour,
  pickupText,
  type Card,
  type Column,
  type KanbanState,
} from './pipeline-model';

/** The feedback kind the server records for a move into each column (learning::feedback::kind_for_status). */
const FEEDBACK_KIND: Readonly<Record<Column, string | null>> = { generated: null, applied: 'apply', interview: 'interview', offer: 'offer', rejected: 'reject' };

/** The Move to… menu's icon per column (p3-11). */
const COLUMN_ICON: Readonly<Record<Column, string>> = { generated: 'hammer', applied: 'send', interview: 'person-badge', offer: 'award', rejected: 'x-circle' };

interface MoveError {
  id: string;
  title: string;
  to: Column;
  message: string;
}

/** Window event the mail stages fire after something that may move a mission (design.md D13). */
const APPS_CHANGED = HUD_EVENTS.appsChanged;

/**
 * Pipeline (p4 T4b): every application as a card on a board, Generated → Applied → Interview →
 * Offer → Rejected. A card moves by pointer drag (native drag and drop, the column
 * under the pointer is the visible drop target), by keyboard (Space picks up, Left/Right choose
 * a column, Enter drops, Esc cancels) or with its "Move to…" menu. A move is optimistic: it calls
 * `PATCH /api/applications/{id}`, which records the feedback event (apply, interview, offer,
 * reject), is announced, offers Undo in a toast, and rolls back with an inline error and Retry.
 */
@customElement('hud-stage-pipeline')
export class HudStagePipeline extends StageElement {
  static override styles = [
    StageElement.styles,
    controlStyles,
    css`
      h2 {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        margin: 0;
        font-size: var(--fs-sm);
        font-weight: var(--fw-strong);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
      }
      .hint {
        color: var(--muted);
        font-size: var(--fs-sm);
        line-height: var(--lh);
      }
      .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      /* The intro line, then the keyboard help behind an icon button (polish G4). */
      .intro-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-2);
        margin: 0 0 var(--sp-4);
      }
      /* The hint and its keyboard button stay together; the hint wraps inside, never the button. */
      .intro-main {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        min-width: 0;
      }
      /* no-hidden-text pipeline-1/2 (D3): a long path, URL or address in an error banner or an info
         tip wraps inside its box (inherited into their shadow roots and the tooltip body). */
      hud-error,
      hud-info-tip {
        overflow-wrap: anywhere;
      }
      /* The Gmail sync line (pipeline-gmail-sync-status): at the row's end, wrapping under the hint. */
      hud-pipeline-sync {
        margin-inline-start: auto;
      }
      .intro {
        margin: 0;
        max-width: 90ch;
      }
      .keys-help {
        margin: calc(var(--sp-2) * -1) 0 var(--sp-4);
        padding: var(--sp-2) var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
        max-width: 90ch;
      }
      /* p3-7: the columns of a row end on one bottom edge. pipeline-rejected-column-and-cards: five
         columns by the board's own width (the sidebar and the dock change it), else 2 (as the tutorials'
         coach placement at 1024 expects), then 1. */
      .board-wrap {
        container-type: inline-size;
      }
      .board {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: var(--sp-3);
      }
      @container (min-width: 440px) {
        .board {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
      }
      @container (min-width: 1000px) {
        .board {
          grid-template-columns: repeat(5, minmax(0, 1fr));
        }
      }
      .col {
        display: flex;
        flex-direction: column;
        gap: var(--sp-2);
        min-width: 0;
        min-height: 160px;
        padding: var(--sp-3);
        border: var(--border);
        border-radius: var(--radius-panel);
        background: var(--panel);
        transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
      }
      .col.target {
        border-color: var(--accent);
        border-style: dashed;
        background: rgb(var(--accent-rgb) / 0.08);
      }
      /* One column header (p3-8): icon and label left, the count badge right, one height. */
      .col h2 {
        min-height: var(--ctl-sm);
      }
      .col h2 .label {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .col h2 > sl-icon {
        flex: none;
        color: var(--muted);
        font-size: var(--icon-sm);
      }
      .col h2 sl-badge {
        letter-spacing: var(--track-tight);
      }
      /* Rejected: a column like the others, quieter (red icon, neutral count, flat muted cards). */
      .col.rejected h2 > sl-icon {
        color: var(--bad);
      }
      .col.rejected h2 .label {
        color: var(--muted);
      }
      .col.rejected .card:not(:hover, :focus-visible, .carrying) {
        background: transparent;
      }
      .col.rejected .card:not(:hover, :focus-visible, .carrying) :is(.company, .role) {
        color: var(--muted);
      }
      .col h2:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      ul {
        display: grid;
        gap: var(--sp-2);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      /* A card (pipeline-rejected-column-and-cards): header, meta chips, footer. */
      .card {
        display: flex;
        flex-direction: column;
        gap: var(--sp-2);
        min-width: 0;
        padding: var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
        cursor: grab;
        transition: border-color var(--dur-fast) var(--ease), background var(--dur-fast) var(--ease);
      }
      /* p3-10: a card answers the pointer. */
      .card:hover {
        border-color: var(--line-2);
        background: var(--panel-3);
      }
      .card:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .card.carrying {
        border-color: var(--accent);
        box-shadow: var(--elev-2);
        cursor: grabbing;
      }
      .card.dragging {
        opacity: 0.5;
      }
      .card[aria-busy='true'] {
        opacity: 0.75;
      }
      .head {
        display: grid;
        gap: var(--sp-1);
        min-width: 0;
        line-height: var(--lh-tight);
      }
      /* no-hidden-text pipeline-3/4: hud-clamps. The company on one line (a title and a focus
         tooltip when cut), the job name on two (Show more when cut): readable by mouse, keyboard
         and touch, not only by a hover title. */
      .company {
        font-size: var(--fs-md);
        font-weight: var(--fw-strong);
      }
      .role {
        font-size: var(--fs-sm);
      }
      .role.solo {
        font-size: var(--fs-md);
        font-weight: var(--fw-strong);
      }
      .meta {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1);
      }
      .chip {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        min-height: var(--target-min);
        padding: 0 var(--sp-2);
        border-radius: var(--radius-sm);
        /* A tint, not a fill: the chip stays visible on a hovered (panel-3) card. */
        background: rgb(var(--text-rgb) / 0.06);
        color: var(--muted);
        font-size: var(--fs-xs);
        letter-spacing: var(--track-tight);
        white-space: nowrap;
      }
      .chip strong {
        color: var(--text);
        font-weight: var(--fw-strong);
      }
      .chip > sl-icon {
        font-size: var(--fs-xs);
      }
      /* track-applications-from-gmail: the last move came from an email (evidence in the tip). */
      .chip.gmail-tag {
        padding-inline-end: 0;
        color: var(--text);
      }
      .chip.busy {
        color: var(--accent);
      }
      /* pipeline-card-details: the emails and the next date, on their own row under the facts. */
      button.chip {
        border: 0;
        color: var(--text);
        font-family: inherit;
        cursor: pointer;
      }
      button.chip:hover {
        background: rgb(var(--text-rgb) / 0.12);
      }
      button.chip:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      button.chip.unread {
        box-shadow: inset 0 0 0 1px var(--accent);
      }
      .chip.date {
        color: var(--text);
        white-space: normal;
      }
      .chip.date.soon {
        box-shadow: inset 0 0 0 1px var(--warn);
      }
      .meta .chip {
        font-variant-numeric: tabular-nums;
      }
      /* p3-1: Move to… left and Open right, on one row below a hairline. */
      .acts {
        display: flex;
        flex-wrap: nowrap;
        align-items: center;
        gap: var(--sp-1);
        padding-top: var(--sp-2);
        border-top: var(--border);
      }
      /* sl-tooltip is display: contents, so the button itself is the flex item pushed right. */
      .acts .details {
        margin-inline-start: auto;
      }
      .empty {
        margin: 0;
        padding: var(--sp-3);
        border: 1px dashed var(--line);
        border-radius: var(--radius);
        color: var(--muted);
        font-size: var(--fs-sm);
        line-height: var(--lh);
      }
      .note {
        margin: var(--sp-2) 0 0;
      }
      @media (prefers-reduced-motion: reduce) {
        .col,
        .card {
          transition: none;
        }
      }
      /* p3-1: one column on a phone; each column keeps its header and cards. */
      @media (max-width: 599px) {
        .col {
          min-height: 0;
        }
      }
    `,
  ];

  @state() private apps: Application[] = [];
  @state() private loaded = false;
  @state() private loadError = '';
  @state() private refreshError = '';
  @state() private kb: KanbanState = { mode: 'idle' };
  @state() private dragId: string | null = null;
  @state() private dropTarget: Column | null = null;
  @state() private pending = new Set<string>();
  @state() private moveError: MoveError | null = null;
  @state() private keysOpen = false;
  /** Each application's emails and dates (pipeline-card-details), by id. */
  @state() private mail: Record<string, CardMail> = {};
  /** The application open in the details dialog. */
  @state() private openId: string | null = null;
  private openAt: 'top' | 'emails' = 'top';
  private loadCtrl: AbortController | null = null;
  /** The card last focused or clicked: the assistant's selected application (add-assistant 6.4). */
  private selectedId: string | null = null;
  private readonly assistantItem = trackAssistantItem('pipeline', () => {
    const a = this.selectedId ? this.apps.find((x) => x.id === this.selectedId) : undefined;
    return a ? { kind: 'application', id: a.id, label: a.job } : null;
  });

  private readonly onChanged = () => void this.load();

  /** The board switches between real and demo data: drop the old cards, a carried card and a stale error first. */
  private readonly onSandbox = () => {
    this.kb = { mode: 'idle' };
    this.moveError = null;
    this.pending = new Set();
    this.apps = [];
    this.mail = {};
    this.openId = null;
    this.loaded = false;
    void this.load();
  };

  /**
   * The shell hides a stage it leaves (it stays mounted). A move error describes a moment: on a
   * later visit its Retry could redo a move the user has since made by hand (round 6 U1).
   */
  private readonly hiddenWatch = new MutationObserver(() => {
    if (this.hidden) this.moveError = null;
  });

  override connectedCallback(): void {
    super.connectedCallback();
    this.hiddenWatch.observe(this, { attributes: true, attributeFilter: ['hidden'] });
    window.addEventListener(HUD_EVENTS.refresh, this.onChanged);
    window.addEventListener(HUD_EVENTS.runFinished, this.onChanged);
    window.addEventListener(APPS_CHANGED, this.onChanged);
    // A tutorial's sandbox on: the demo board; off: the real board again (nothing demo stays).
    window.addEventListener(HUD_EVENTS.sandbox, this.onSandbox);
    // Go to item (lib/goto): an application card focuses its card on the board.
    this.offGoto = serveGoto(this, ['application'], () => this.loaded, async (t) => {
      if (!t.id || !this.cardEl(t.id)) return false;
      this.cardEl(t.id)?.scrollIntoView?.({ block: 'center', inline: 'center' });
      await this.focusCard(t.id);
      return true;
    });
    void this.load();
  }

  private offGoto: (() => void) | null = null;

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.hiddenWatch.disconnect();
    window.removeEventListener(HUD_EVENTS.refresh, this.onChanged);
    window.removeEventListener(HUD_EVENTS.runFinished, this.onChanged);
    window.removeEventListener(APPS_CHANGED, this.onChanged);
    window.removeEventListener(HUD_EVENTS.sandbox, this.onSandbox);
    this.offGoto?.();
    this.loadCtrl?.abort();
    this.assistantItem.off();
  }

  private select(id: string): void {
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.assistantItem.sync();
  }

  protected override updated(changed: PropertyValues<this>): void {
    // Every visit reloads: a build, a send or a reply may have moved a mission elsewhere.
    if (changed.has('route') && changed.get('route') !== undefined) void this.load();
  }

  // ---------------------------------------------------------------- data
  private async load(): Promise<void> {
    // An optimistic move in flight owns the board until it settles.
    if (this.pending.size) return;
    this.loadCtrl?.abort();
    const ctrl = new AbortController();
    this.loadCtrl = ctrl;
    try {
      const apps = await api.applications.list({ signal: ctrl.signal });
      void this.loadMail(ctrl.signal);
      if (this.pending.size) return;
      this.apps = apps;
      this.loaded = true;
      this.loadError = '';
      this.refreshError = '';
      // The selected card may be gone or renamed: the assistant's context follows.
      if (this.selectedId && !apps.some((a) => a.id === this.selectedId)) this.selectedId = null;
      this.assistantItem.sync();
    } catch (e) {
      if (isAbort(e)) return;
      const message = e instanceof Error ? e.message : String(e);
      // Keep the board on a failed refresh. With nothing on it (first load, or an empty board) the
      // error is all there is to show: no empty state beside it (audit round 4, S3).
      if (this.loaded && this.apps.length) this.refreshError = message;
      else {
        this.loaded = false;
        this.refreshError = '';
        this.loadError = message;
      }
    }
  }

  /** The cards' emails and dates. An extra: when it fails the board stays as it is. */
  private async loadMail(signal: AbortSignal): Promise<void> {
    try {
      const { missions } = await cardMailApi.summary({ signal });
      if (!signal.aborted) this.mail = missions ?? {};
    } catch {
      /* The details dialog says why, with Retry. */
    }
  }

  // ---------------------------------------------------------------- details
  private openDetails(id: string, at: 'top' | 'emails' = 'top'): void {
    this.openAt = at;
    this.openId = id;
  }

  private closeDetails(): void {
    const id = this.openId;
    if (!id) return;
    this.openId = null;
    void this.updateComplete
      .then(() => this.renderRoot.querySelector('hud-pipeline-details')?.closed())
      .then(() => {
        if (!this.hidden && !this.openId) void this.focusCard(id);
      });
  }

  /** A click on the card itself opens it; its buttons, menu, tips and Show more keep their own. */
  private onCardClick(e: MouseEvent, id: string): void {
    const path = e.composedPath();
    const inner = path.slice(0, path.indexOf(e.currentTarget as EventTarget));
    if (this.kb.mode === 'idle' && !inner.some((n) => n instanceof Element && n.matches('button, a, sl-dropdown, sl-menu, hud-info-tip'))) this.openDetails(id);
  }

  /**
   * The one place a card moves: optimistic, PATCH (the server records the feedback event),
   * announce, Undo; on failure roll back to exactly the previous application and show Retry.
   */
  private async move(id: string, to: Column, opts: { undo?: boolean; focus?: boolean } = {}): Promise<boolean> {
    const prev = this.apps.find((a) => a.id === id);
    if (!prev || prev.status === to || this.pending.has(id)) return false;
    const from = isColumn(prev.status) ? prev.status : 'generated';
    const title = prev.job;
    this.moveError = null;
    this.apps = applyStatus(this.apps, id, to);
    this.pending = new Set([...this.pending, id]);
    if (opts.focus) void this.focusCard(id);
    const startedMs = Date.now();
    try {
      const saved = await api.applications.update(id, { status: to });
      this.apps = this.apps.map((a) => (a.id === id ? { ...a, ...saved } : a));
      const text = opts.undo ? backText(title, to) : moveText(title, to);
      announce(text);
      void this.updateComplete.then(() => {
        if (opts.undo) tutorialSignal('pipeline:undone');
        else tutorialSignal('pipeline:moved');
      });
      if (opts.undo) toasts.dismiss(`move-${id}`);
      else toasts.show({ message: text, variant: 'ok', key: `move-${id}`, action: { label: 'Undo', run: () => void this.undo(id, from, to, startedMs) } });
      // Which dates stand follows the status (none for a rejected application).
      void this.loadMail(this.loadCtrl?.signal ?? new AbortController().signal);
      // Stats and Resumes follow the status.
      emit(HUD_EVENTS.refresh);
      return true;
    } catch (e) {
      this.apps = this.apps.map((a) => (a.id === id ? prev : a));
      const message = e instanceof Error ? e.message : String(e);
      this.moveError = { id, title, to, message };
      if (opts.focus) void this.focusCard(id);
      return false;
    } finally {
      const next = new Set(this.pending);
      next.delete(id);
      this.pending = next;
    }
  }

  /**
   * Undo: move the card back, then withdraw the feedback event the undone move recorded (same
   * application and kind, recorded since the move started), so the ranking never learns from a
   * mis-drag. An older event of that kind (the server records each kind once) is left alone.
   */
  private async undo(id: string, back: Column, undone: Column, sinceMs: number): Promise<void> {
    if (!(await this.move(id, back, { undo: true }))) return;
    const kind = FEEDBACK_KIND[undone];
    if (!kind) return;
    try {
      const { events } = await api.feedback.list();
      for (const ev of events) {
        if (ev.app_id === id && ev.kind === kind && ev.at_ms >= sinceMs) await api.feedback.undo(String(ev.id));
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      toasts.show({ message: `Moved back, but its ${kind} feedback could not be withdrawn: ${message}`, variant: 'error', key: `move-${id}` });
    }
  }

  private retryMove(): void {
    const err = this.moveError;
    if (!err) return;
    this.moveError = null;
    void this.move(err.id, err.to, { focus: true });
  }

  private async focusCard(id: string): Promise<void> {
    await this.updateComplete;
    this.cardEl(id)?.focus();
  }

  private cardEl(id: string): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(`.card[data-app-id="${CSS.escape(id)}"]`);
  }

  // ---------------------------------------------------------------- keyboard
  private onCardKey(e: KeyboardEvent, card: Card): void {
    // Keys from the card's own buttons and menu are theirs.
    if (e.target !== e.currentTarget) return;
    if (this.pending.has(card.id) && e.key === ' ') {
      e.preventDefault();
      return;
    }
    if (e.key === 'Enter' && this.kb.mode === 'idle') {
      e.preventDefault();
      this.openDetails(card.id);
      return;
    }
    const { state: next, effect } = kanbanKey(this.kb, e.key, card);
    this.kb = next;
    switch (effect.kind) {
      case 'none':
        return;
      case 'pickup':
        e.preventDefault();
        announce(pickupText(card.title, card.column));
        void this.updateComplete.then(() => tutorialSignal('pipeline:picked'));
        return;
      case 'hover':
        e.preventDefault();
        announce(`Over ${COLUMN_LABEL[effect.to]}`);
        return;
      case 'drop':
        e.preventDefault();
        void this.move(effect.id, effect.to, { focus: true });
        return;
      case 'cancel':
        e.preventDefault();
        announce(`Cancelled. ${card.title} stays in ${COLUMN_LABEL[card.column]}`);
        return;
      case 'focus':
        e.preventDefault();
        this.focusNeighbour(card, effect.dx, effect.dy);
        return;
    }
  }

  /** Arrow-key focus between cards (the model's neighbour): up/down in a column, left/right across columns. */
  private focusNeighbour(card: Card, dx: number, dy: number): void {
    const target = neighbour(groupCards(this.apps), card, dx, dy);
    if (target) this.cardEl(target.id)?.focus();
  }

  // ---------------------------------------------------------------- pointer drag
  private onDragStart(e: DragEvent, card: Card): void {
    this.dragId = card.id;
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', card.id);
    }
  }

  private onDragEnd(): void {
    this.dragId = null;
    this.dropTarget = null;
  }

  private onDragOver(e: DragEvent, col: Column): void {
    if (!this.dragId) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    this.dropTarget = col;
  }

  private onDragLeave(e: DragEvent, col: Column): void {
    const to = e.relatedTarget as Node | null;
    if (to && (e.currentTarget as HTMLElement).contains(to)) return;
    if (this.dropTarget === col) this.dropTarget = null;
  }

  private onDrop(e: DragEvent, col: Column): void {
    e.preventDefault();
    const id = this.dragId ?? e.dataTransfer?.getData('text/plain') ?? '';
    this.dragId = null;
    this.dropTarget = null;
    if (id) void this.move(id, col);
  }

  // ---------------------------------------------------------------- render
  private isTarget(col: Column): boolean {
    return this.dropTarget === col || (this.kb.mode === 'carrying' && this.kb.to === col && this.kb.from !== col);
  }

  private dropHandlers(col: Column) {
    return {
      over: (e: DragEvent) => this.onDragOver(e, col),
      leave: (e: DragEvent) => this.onDragLeave(e, col),
      drop: (e: DragEvent) => this.onDrop(e, col),
    };
  }

  private renderCard(card: Card) {
    const carrying = this.kb.mode === 'carrying' && this.kb.id === card.id;
    const busy = this.pending.has(card.id);
    const tid = `card-${card.id}-t`;
    const mid = `card-${card.id}-m`;
    const name = cardName(card);
    const mail = this.mail[card.id];
    const date = mail && nextDate(mail.dates);
    return html`<li
      class="card ${carrying ? 'carrying' : ''} ${this.dragId === card.id ? 'dragging' : ''}"
      data-app-id=${card.id}
      data-tutorial=${carrying ? 'pipeline-carried' : 'pipeline-card'}
      tabindex="0"
      draggable="true"
      aria-label=${name}
      aria-describedby="${mid} pipeline-help"
      aria-grabbed=${carrying ? 'true' : 'false'}
      aria-busy=${busy ? 'true' : 'false'}
      @keydown=${(e: KeyboardEvent) => this.onCardKey(e, card)}
      @click=${(e: MouseEvent) => this.onCardClick(e, card.id)}
      @focusin=${() => this.select(card.id)}
      @dragstart=${(e: DragEvent) => this.onDragStart(e, card)}
      @dragend=${() => this.onDragEnd()}
      @blur=${(e: FocusEvent) => {
        if (carrying && e.target === e.currentTarget) {
          this.kb = { mode: 'idle' };
          announce(`Cancelled. ${card.title} stays in ${COLUMN_LABEL[card.column]}`);
        }
      }}
    >
      <span class="head title" id=${tid} title=${name}
        >${card.company ? html`<hud-clamp class="company">${card.company}</hud-clamp> ` : nothing}<hud-clamp class="role ${card.company ? '' : 'solo'}" lines="2"
          >${card.role}</hud-clamp
        ></span
      >
      <span class="meta" id=${mid}>
        <span class="chip" data-testid="card-ats">ATS <strong>${card.ats}%</strong></span>
        <span class="chip" data-testid="card-age" title="Last change: ${new Date(card.updatedMs).toLocaleString()}"><sl-icon name="clock" aria-hidden="true"></sl-icon>${card.age}</span>
        ${card.gmail
          ? html`<span class="chip gmail-tag" data-testid="gmail-tag">From Gmail<hud-info-tip trigger="hover" label="Why ${card.title} moved" text=${card.gmail}></hud-info-tip></span>`
          : nothing}
        ${card.tutorial ? demoChip('Demo application from the tutorial', 'card-tutorial-chip') : nothing}
        ${busy ? html`<span class="chip busy"><span class="spin" aria-hidden="true"></span>Saving…</span>` : nothing}
        ${date
          ? html`<span class="chip date ${isSoon(date) ? 'soon' : ''}" data-testid="card-date" title="${dateKindText(date)}: ${dateFull(date)}"><sl-icon name="calendar3" aria-hidden="true"></sl-icon>${dateText(date)}</span>`
          : nothing}
      </span>
      ${mail?.emails
        ? html`<span class="meta">
            <button type="button" class="chip ${mail.unread ? 'unread' : ''}" data-testid="card-emails" aria-haspopup="dialog" aria-label=${emailsName(mail, card.title)} @click=${() => this.openDetails(card.id, 'emails')}>
              <sl-icon name="envelope" aria-hidden="true"></sl-icon>${emailsText(mail)}${mail.unread ? ` · ${mail.unread} unread` : ''}
            </button>
          </span>`
        : nothing}
      <span class="acts">
        <sl-dropdown data-testid="move-to" hoist @sl-select=${(e: CustomEvent<{ item: { value: string } }>) => {
          const to = e.detail.item.value;
          if (isColumn(to)) void this.move(card.id, to, { focus: true });
        }}>
          <button slot="trigger" type="button" class="btn sm" data-tutorial="pipeline-move-to" aria-label="Move ${card.title} to…" ?disabled=${busy}>
            Move to…<sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon>
          </button>
          <sl-menu>
            <sl-menu-label>Move to</sl-menu-label>
            ${COLUMNS.map((c) =>
              c === card.column
                ? html`<sl-menu-item value=${c} disabled><sl-icon slot="prefix" name=${COLUMN_ICON[c]} aria-hidden="true"></sl-icon>${COLUMN_LABEL[c]}<span slot="suffix">Current</span></sl-menu-item>`
                : html`<sl-menu-item value=${c}><sl-icon slot="prefix" name=${COLUMN_ICON[c]} aria-hidden="true"></sl-icon>${COLUMN_LABEL[c]}</sl-menu-item>`,
            )}
          </sl-menu>
        </sl-dropdown>
        <sl-tooltip content="Details">
          <button type="button" class="btn sm ghost icon-only details" data-testid="card-details" aria-haspopup="dialog" aria-label="Details of ${card.title}" @click=${() => this.openDetails(card.id)}>
            <sl-icon name="arrows-angle-expand" aria-hidden="true"></sl-icon>
          </button>
        </sl-tooltip>
        <sl-tooltip content="Open in Resumes">
          <button type="button" class="btn sm ghost icon-only open" data-testid="card-open" aria-label="Open ${card.title} in Resumes" @click=${() => void this.openInResumes(card.id)}>
            <sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>
          </button>
        </sl-tooltip>
      </span>
    </li>`;
  }

  private async openInResumes(id: string): Promise<void> {
    goTo('resumes');
    await press(`.mcard[data-app-id="${CSS.escape(id)}"] [data-testid="open-btn"]`);
  }

  private renderColumn(col: Column, cards: Card[]) {
    const h = this.dropHandlers(col);
    const hid = `col-${col}-h`;
    return html`<section
      class="col ${col} ${this.isTarget(col) ? 'target' : ''}"
      data-testid="col-${col}"
      aria-labelledby=${hid}
      @dragover=${h.over}
      @dragenter=${h.over}
      @dragleave=${h.leave}
      @drop=${h.drop}
    >
      <h2 id=${hid} tabindex="-1"><sl-icon name=${COLUMN_ICON[col]} aria-hidden="true"></sl-icon><span class="label">${COLUMN_LABEL[col]}</span> ${this.countBadge(cards.length, col !== 'rejected')}</h2>
      ${cards.length ? html`<ul>${cards.map((c) => this.renderCard(c))}</ul>` : html`<p class="empty" data-testid="col-empty">${EMPTY_HINT[col]}</p>`}
    </section>`;
  }

  /** A column's count (p3-9): a badge, accent when the column holds cards; the unit is spoken. */
  private countBadge(n: number, live = true) {
    return html`<sl-badge data-testid="col-count" pill variant=${n && live ? 'primary' : 'neutral'}>${n}</sl-badge><span class="sr"> ${n === 1 ? 'card' : 'cards'}</span>`;
  }

  private renderBody() {
    if (!this.loaded) {
      if (this.loadError)
        return html`<hud-error variant="block" heading="Couldn't load your applications" message=${this.loadError} @hud-retry=${() => {
          this.loadError = '';
          void this.load();
        }}></hud-error>`;
      return html`<hud-state kind="loading" heading="Loading your applications…"></hud-state>`;
    }
    const groups = groupCards(this.apps);
    const onBoard = COLUMNS.reduce((n, c) => n + groups[c].length, 0);
    if (!onBoard)
      return html`<hud-state heading="No applications yet" message="Every resume you build becomes a card here. Move it along as you apply, interview and get offers.">
        <a slot="action" class="btn primary" href="#resumes"><sl-icon name="hammer" aria-hidden="true"></sl-icon>Build a resume</a>
      </hud-state>`;
    const archived = this.apps.length - onBoard;
    return html`
      <div class="board-wrap"><div class="board">${COLUMNS.map((c) => this.renderColumn(c, groups[c]))}</div></div>
      <p class="hint note">Each move updates the application and counts as feedback for your job ranking.</p>
      ${archived ? html`<p class="hint note">${plural(archived, 'archived application')} not shown.</p>` : nothing}
    `;
  }

  override render() {
    const err = this.moveError;
    const open = this.apps.find((a) => a.id === this.openId) ?? null;
    return html`<section aria-labelledby="pipeline-h1">
      <div class="stage-head"><h1 id="pipeline-h1" tabindex="-1">${stage.label}</h1><hud-learn-this area="pipeline"></hud-learn-this></div>
      <hud-tutorial-nudge area="pipeline"></hud-tutorial-nudge>
      ${this.loaded && this.apps.some((a) => a.status !== 'archived')
        ? html`<div class="intro-row">
              <div class="intro-main">
                <p class="hint intro" id="pipeline-intro">Drag cards between columns, or use Move to… on a card.</p>
                <sl-tooltip content="Keyboard moves">
                  <button
                    type="button"
                    class="btn ghost icon-only sm"
                    data-testid="pipeline-keys"
                    aria-label="Keyboard moves"
                    aria-expanded=${this.keysOpen ? 'true' : 'false'}
                    aria-controls="pipeline-help"
                    @click=${() => (this.keysOpen = !this.keysOpen)}
                  >
                    <sl-icon name="keyboard" aria-hidden="true"></sl-icon>
                  </button>
                </sl-tooltip>
              </div>
              <hud-pipeline-sync></hud-pipeline-sync>
            </div>
            <p class="hint keys-help" id="pipeline-help" ?hidden=${!this.keysOpen}>Focus a card, press Space to pick it up, the arrow keys to choose a column, then Enter to drop it (Escape cancels). Enter on a card opens its details.</p>`
        : nothing}
      ${err
        ? html`<hud-error
            variant="banner"
            data-testid="move-error"
            retry-testid="move-retry"
            heading="Couldn't move ${err.title} to ${COLUMN_LABEL[err.to]}"
            message=${err.message}
            note="It is back where it was."
            @hud-retry=${() => this.retryMove()}
            @hud-dismiss=${() => (this.moveError = null)}
          ></hud-error>`
        : nothing}
      ${this.refreshError
        ? html`<hud-error
            variant="banner"
            data-testid="refresh-error"
            heading="Couldn't refresh the board"
            message=${this.refreshError}
            note="Showing what was loaded before."
            @hud-retry=${() => void this.load()}
            @hud-dismiss=${() => (this.refreshError = '')}
          ></hud-error>`
        : nothing}
      ${this.renderBody()}
      <hud-pipeline-details
        .app=${open}
        .section=${this.openAt}
        .busy=${!!open && this.pending.has(open.id)}
        .moveError=${err && err.id === open?.id ? err.message : ''}
        @details-close=${() => this.closeDetails()}
        @details-move=${(e: CustomEvent<{ to: Column }>) => open && void this.move(open.id, e.detail.to)}
        @details-open=${() => {
          this.openId = null;
          if (open) void this.openInResumes(open.id);
        }}
      ></hud-pipeline-details>
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-stage-pipeline': HudStagePipeline;
  }
}
