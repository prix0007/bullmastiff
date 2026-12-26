import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { api, ApiError, isAbort, type Application, type ApplyField, type ApplySnapshot, type MissionApply, type OverrideAction } from '../../api';
import { controlStyles, panelStyles } from '../../components/styles';
import { formStyles } from '../../components/form-styles';
import { announce } from '../../lib/announce';
import { applySession, applyStore } from '../../lib/apply-store';
import { applyBrowser, BrowserName, browserName, BrowserWindow, browserWindow, ensureBrowserName } from '../../lib/browser-name';
import { emit, HUD_EVENTS } from '../../lib/events';
import { SignalController } from '../../lib/signal-controller';
import { formatElapsed } from '../../lib/time';
import { toasts } from '../../lib/toast';
import { sandbox } from '../../tutorials/sandbox';
import { tutorialSignal } from '../../tutorials/signals';
import { canAcceptDraft, carriesOn, chipLabel, chipTone, claudeStatus, cooldownLeft, fieldMarks, groupFields, isBlocked, isEditable, pagesText, trailText, progressSteps, reapplyText, sessionLive, shortDate, submitReason, summaryText } from './apply-model';
import '../../components/hud-chip';
import '../../components/hud-drawer';
import '../../components/hud-error';
import '../../components/hud-info-tip';
import '../../components/hud-state';
import '../../tutorials/hud-coach-inline';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

type Phase = 'idle' | 'starting' | 'start-error' | 'reapply' | 'session';

interface Pending {
  appId: string;
  job: string;
  company: string;
  atsLabel: string | null;
  targetHost: string | null;
  employer: string | null;
  maybe: { at_ms: number; by: 'app' | 'you_in_brave' } | null;
}

interface Editing {
  id: string;
  value: string;
  saveDefault: boolean;
}

const LONG = 160;
const FACT_HINT = 'Remove that claim, or add it to your profile first if it is true.';
const TERMINAL = new Set(['submitted', 'failed', 'cancelled']);
const PROGRESS = new Set(['detecting', 'opening', 'filling', 'submitting']);

/**
 * Resumes → Apply → Auto-apply (add-auto-apply, design D18-D21, D32): the review card. One card per
 * stage, following the one session of `lib/apply-store`. It shows progress, then every field the app
 * filled with its value and its source, takes what only the user can answer, and has the one named
 * "Submit application to <Company>" button: nothing is sent without it. Closing it (X or Esc) only
 * hides it: the session goes on and the Activity row reopens it.
 *
 * Fires `hud-apply-close` when the card closes, so the stage can return focus to the Apply trigger.
 */
@customElement('hud-apply-card')
export class HudApplyCard extends LitElement {
  static override styles = [
    controlStyles,
    panelStyles,
    formStyles,
    css`
      :host {
        display: contents;
      }
      /* no-hidden-text D3: one shrinkable track, so an unbroken URL can't widen every section. */
      .card {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: var(--sp-3);
        min-width: 0;
      }
      p {
        margin: 0;
      }
      .hint,
      .note {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      [data-tutorial-spot] {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
      }
      .btn sl-icon {
        pointer-events: none;
      }
      .strip {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        padding: var(--sp-2) var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .strip .host {
        flex: 1 1 12rem;
        min-width: 0;
        font-size: var(--fs-sm);
        overflow-wrap: anywhere;
      }
      .strip .host b {
        font-weight: var(--fw-strong);
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .progress {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .progress-head {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        font-weight: var(--fw-strong);
      }
      .elapsed {
        margin-left: auto;
        color: var(--muted);
        font-size: var(--fs-sm);
        font-variant-numeric: tabular-nums;
      }
      ol.steps {
        display: grid;
        gap: var(--sp-1);
        margin: 0;
        padding: 0;
        list-style: none;
        font-size: var(--fs-sm);
      }
      ol.steps li {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        color: var(--muted);
      }
      ol.steps li.current {
        color: var(--text);
      }
      ol.steps li .ico {
        display: inline-grid;
        place-items: center;
        flex: none;
        width: 1em;
        height: 1em;
      }
      ol.steps li.done .ico {
        color: var(--ok);
      }
      .sending {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-2);
        font-size: var(--fs-sm);
        font-weight: var(--fw-strong);
      }
      .summary {
        font-weight: var(--fw-strong);
        border-radius: var(--radius);
      }
      .summary:focus {
        outline: none;
      }
      .summary:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .alert {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-3);
        border: 1px solid rgb(var(--warn-rgb) / 0.6);
        border-radius: var(--radius);
        background: rgb(var(--warn-rgb) / 0.08);
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .alert.bad {
        border-color: rgb(var(--bad-rgb) / 0.6);
        background: rgb(var(--bad-rgb) / 0.08);
      }
      .alert ul {
        margin: 0;
        padding-left: var(--sp-4);
      }
      section.panel h3 {
        margin: 0 0 var(--sp-2);
        font-size: var(--fs-md);
      }
      ul.rows {
        display: grid;
        gap: var(--sp-2);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      li.row {
        display: grid;
        grid-template-columns: minmax(0, 2fr) minmax(0, 3fr) auto;
        align-items: start;
        gap: var(--sp-1) var(--sp-2);
        padding-block: var(--sp-2);
        border-top: var(--border);
      }
      li.row:first-child {
        border-top: 0;
        padding-top: 0;
      }
      li.row[data-blocking='true'] {
        padding-left: var(--sp-2);
        border-left: 3px solid var(--accent);
      }
      .label {
        font-size: var(--fs-sm);
        overflow-wrap: anywhere;
      }
      .req {
        margin-left: var(--sp-1);
        color: var(--muted);
        font-size: var(--fs-xs);
      }
      .value {
        min-width: 0;
        font-size: var(--fs-sm);
        overflow-wrap: anywhere;
      }
      .value .one {
        display: block;
        white-space: normal;
      }
      .value .empty {
        color: var(--muted);
      }
      .row .more,
      .row .row-note,
      .row .field-error,
      .row .editor,
      .row .row-actions,
      .row .needs,
      .row .marks {
        grid-column: 1 / -1;
      }
      /* no-hidden-text D3: a site's error (often a URL) and a long value break inside the row. */
      .row .more,
      .row .row-note,
      .row .field-error {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      /* apply-agent A8: marks beside the source chip; info (the setting) is blue. */
      .marks {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-1);
      }
      .mark {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        font-size: var(--fs-sm);
        color: var(--muted);
      }
      .mark.info,
      .claude-line .info {
        color: var(--info);
        font-weight: var(--fw-strong);
      }
      .claude-line {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-3);
        margin: 0;
        font-size: var(--fs-sm);
        color: var(--muted);
      }
      .claude-line span {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
      }
      .claude-line .warn {
        color: var(--warn);
      }
      .needs {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
        font-size: var(--fs-sm);
        font-weight: var(--fw-strong);
      }
      .row-actions {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-2);
      }
      .editor {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-2);
        border: var(--border);
        border-radius: var(--radius);
      }
      .confirm-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: flex-end;
        gap: var(--sp-2);
      }
      .confirm-row .q {
        flex-basis: 100%;
        min-width: 0;
        font-size: var(--fs-sm);
        font-weight: var(--fw-strong);
        overflow-wrap: anywhere;
      }
      /* no-hidden-text D2: a long company wraps on Submit at every width; nowrap pushed it off the left edge. */
      .confirm-row .btn {
        min-width: 0;
        max-width: 100%;
        padding-block: var(--sp-1);
        white-space: normal;
        overflow-wrap: anywhere;
        text-align: center;
      }
      .foot {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        flex: 1 1 100%;
        min-width: 0;
        gap: var(--sp-2);
      }
      .foot .hint {
        text-align: right;
      }
      .foot .end {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: var(--sp-2);
      }
      .success {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-3);
        border: 1px solid rgb(var(--ok-rgb) / 0.6);
        border-radius: var(--radius);
      }
      .success h3 {
        margin: 0;
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        font-size: var(--fs-lg);
      }
      .shot {
        display: grid;
        gap: var(--sp-1);
        justify-items: start;
      }
      .shot img {
        max-width: 100%;
        max-height: 320px;
        object-fit: contain;
        border: var(--border);
        border-radius: var(--radius);
      }
      .demo-form {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-3);
        border: 1px dashed var(--accent);
        border-radius: var(--radius);
        font-size: var(--fs-sm);
      }
      .demo-form dl {
        display: grid;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        gap: var(--sp-1) var(--sp-2);
        margin: 0;
      }
      .demo-form dt {
        color: var(--muted);
      }
      .demo-form dd {
        margin: 0;
        overflow-wrap: anywhere;
      }
      .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
      }
      @media (max-width: 599px) {
        li.row {
          grid-template-columns: minmax(0, 1fr);
        }
        .confirm-row {
          justify-content: stretch;
        }
        .confirm-row .btn {
          flex: 1 1 auto;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .spin {
          animation: none;
        }
      }
    `,
  ];

  @property({ type: Boolean, reflect: true }) open = false;

  private readonly live = new SignalController(this, applySession);
  /** The chosen browser's name in the copy (desktop-first-run D6). */
  protected readonly browserNamed = new SignalController(this, applyBrowser);
  @state() private phase: Phase = 'idle';
  @state() private pending: Pending | null = null;
  @state() private startError: { message: string; retryable: boolean; showActive?: boolean } | null = null;
  @state() private editing: Editing | null = null;
  @state() private rowErrors: Record<string, string> = {};
  @state() private busy: string | null = null;
  @state() private note = '';
  @state() private actionError: { message: string; retry: () => void } | null = null;
  @state() private approving: string | null = null;
  @state() private braveClosed = false;
  @state() private now = Date.now();
  /** Where the card was opened from, for focus on close: the Apply menu or the Activity row. */
  private origin: 'menu' | 'activity' = 'menu';
  private tick: ReturnType<typeof setInterval> | null = null;
  private lastState = '';
  private lastSiteErrors = '';
  private signalled = '';

  private get snap(): ApplySnapshot | null {
    const s = this.live.value;
    if (!s) return null;
    // The card follows one mission at a time: a session of another mission shows only when asked.
    if (this.pending && s.app_id !== this.pending.appId) return null;
    return s;
  }

  private readonly escEditing = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !this.open || (!this.editing && !this.approving)) return;
    // Esc first closes an open list (sl-select): the edit stays.
    if (e.composedPath().some((n) => n instanceof HTMLElement && n.localName === 'sl-select' && n.hasAttribute('open'))) return;
    e.preventDefault();
    e.stopPropagation();
    const id = this.editing?.id ?? this.approving;
    this.editing = null;
    this.approving = null;
    if (id) this.focusRow(id);
  };

  override connectedCallback(): void {
    super.connectedCallback();
    this.addEventListener('keydown', this.escEditing, true);
    this.tick = setInterval(() => {
      const s = this.snap;
      if (this.open && s && (PROGRESS.has(s.state) || (s.cooldown_until_ms ?? 0) > Date.now() - 1000)) this.now = Date.now();
    }, 500);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.removeEventListener('keydown', this.escEditing, true);
    if (this.tick) clearInterval(this.tick);
    this.tick = null;
  }

  // ---------------------------------------------------------------- opening and closing

  /** Start auto-apply for `app` (the D32 warning first when it may already have been applied to). */
  start(app: Pick<Application, 'id' | 'job'>, m?: MissionApply | null): void {
    this.reset();
    this.origin = 'menu';
    this.pending = {
      appId: app.id,
      job: app.job,
      company: m?.company ?? app.job,
      atsLabel: m?.ats_label ?? null,
      targetHost: m?.target_host ?? null,
      employer: m?.employer ?? null,
      maybe: m?.maybe_applied ?? null,
    };
    this.open = true;
    if (this.pending.maybe) {
      this.phase = 'reapply';
      this.focusSoon('[data-testid="apply-reapply-cancel"]');
      return;
    }
    void this.doStart(false);
  }

  /** Show the session the store follows (the Activity row, "Show auto-apply"). */
  show(origin: 'menu' | 'activity' = 'menu'): void {
    const s = applySession.get();
    if (!s) return;
    // A session recovered after a reload: the browser's name for the copy, if not known yet.
    ensureBrowserName();
    this.reset();
    this.origin = origin;
    this.pending = { appId: s.app_id, job: s.job, company: s.company, atsLabel: s.ats_label, targetHost: s.target_host, employer: s.employer, maybe: null };
    this.phase = 'session';
    this.open = true;
    this.lastState = '';
  }

  /** Close without a trace (the tutorial ended). */
  dismiss(): void {
    this.reset();
    this.pending = null;
    this.phase = 'idle';
    this.open = false;
  }

  private reset(): void {
    this.editing = null;
    this.rowErrors = {};
    this.busy = null;
    this.note = '';
    this.actionError = null;
    this.approving = null;
    this.braveClosed = false;
    this.startError = null;
    this.signalled = '';
    this.lastSiteErrors = '';
  }

  private close(how: 'user' | 'quiet' = 'user'): void {
    if (!this.open) return;
    this.open = false;
    this.editing = null;
    this.approving = null;
    const s = this.snap;
    if (how === 'user' && s && sessionLive(s) && !s.result?.needs_mark_applied) {
      announce(PROGRESS.has(s.state) ? `Auto-apply is still ${s.state === 'submitting' ? 'sending' : 'working'}. Follow it in Activity.` : 'Auto-apply is still waiting. Open it from Activity.');
      if (!sandbox.active.get()) emit(HUD_EVENTS.activityOpen);
    }
    this.dispatchEvent(new CustomEvent('hud-apply-close', { detail: { origin: this.origin }, bubbles: true, composed: true }));
  }

  private async doStart(confirm: boolean): Promise<void> {
    const p = this.pending;
    if (!p || this.busy === 'start') return;
    this.busy = 'start';
    this.phase = 'starting';
    this.focusSoon('[data-testid="apply-progress-head"]');
    this.startError = null;
    announce('Starting auto-apply…');
    try {
      const snap = await api.apply.start(p.appId, confirm ? { confirm: true } : {});
      if (this.pending !== p) return;
      applyStore.track(snap);
      this.phase = 'session';
      this.lastState = '';
      this.busy = null;
    } catch (e) {
      this.busy = null;
      if (this.pending !== p || isAbort(e)) return;
      const err = e instanceof ApiError ? e : null;
      if (err?.code === 'maybe_applied') {
        const at = Number(err.body?.at_ms ?? Date.now());
        const by = err.body?.by === 'you_in_brave' ? 'you_in_brave' : 'app';
        this.pending = { ...p, company: String(err.body?.company ?? p.company), maybe: { at_ms: at, by } };
        this.phase = 'reapply';
        this.focusSoon('[data-testid="apply-reapply-cancel"]');
        return;
      }
      if (err?.code === 'apply_busy' && applySession.get()) {
        this.startError = { message: 'Another application is in progress. Finish or cancel it first.', retryable: false, showActive: true };
      } else {
        const message = e instanceof Error ? e.message : String(e);
        this.startError = { message, retryable: !!err && (err.retryable || err.code === 'browser_unavailable' || err.code === 'internal') };
      }
      this.phase = 'start-error';
      this.focusSoon(this.startError.showActive ? '[data-testid="apply-show-active"]' : '[data-testid="apply-start-error"]');
    }
  }

  // ---------------------------------------------------------------- focus and announcements

  /** Focus `sel` once rendered; a control in the drawer's footer shows only after the drawer saw its slot. */
  private focusSoon(sel: string): void {
    const go = () => {
      const el = this.renderRoot.querySelector<HTMLElement>(sel);
      if (el?.localName === 'hud-error') {
        // An error with Retry focuses Retry; one without takes focus itself (it is the news).
        if (el.hasAttribute('no-retry')) {
          el.tabIndex = -1;
          el.focus();
        } else (el as HTMLElement & { focusRetry: () => void }).focusRetry();
      } else el?.focus();
      return el;
    };
    void this.updateComplete.then(() =>
      requestAnimationFrame(() => {
        const el = go();
        if (el && (this.renderRoot as ShadowRoot).activeElement !== el && el.closest('[slot="footer"]')) {
          const drawer = this.renderRoot.querySelector<HTMLElement & { updateComplete?: Promise<unknown> }>('hud-drawer');
          void drawer?.updateComplete?.then(() => requestAnimationFrame(() => go()));
        }
      }),
    );
  }

  /** A row's first action (Edit, Use this answer…), or the row's editor input when open. */
  private focusRow(id: string): void {
    void this.updateComplete.then(() => {
      const row = this.renderRoot.querySelector<HTMLElement>(`[data-testid="apply-field"][data-field-id="${CSS.escape(id)}"]`);
      const target = row?.querySelector<HTMLElement>('[data-testid="apply-edit-input"]') ?? row?.querySelector<HTMLElement>('.row-actions button, .row-actions a');
      target?.focus();
      if (!target) row?.querySelector<HTMLElement>('button')?.focus();
    });
  }

  private focusFirstBlocking(): void {
    const s = this.snap;
    const first = s?.blocking[0]?.field_id ?? s?.fields.find((f) => f.blocking)?.id;
    if (first) this.focusRow(first);
  }

  protected override updated(changed: PropertyValues<this>): void {
    super.updated(changed);
    const s = this.snap;
    if (!this.open || this.phase !== 'session' || !s) return;
    const key = `${s.session_id}:${s.state}`;
    if (key !== this.lastState) {
      const entering = this.lastState;
      this.lastState = key;
      this.onState(s, entering === '' || !entering.endsWith(':review') && !entering.endsWith(':needs_input'));
    }
    const se = s.site_errors.map((e) => `${e.field_id}:${e.message}`).join('|');
    if (se && se !== this.lastSiteErrors) {
      this.lastSiteErrors = se;
      const first = s.site_errors.find((e) => e.field_id)?.field_id;
      if (first) this.focusRow(first);
    } else if (!se) this.lastSiteErrors = '';
  }

  private onState(s: ApplySnapshot, entering: boolean): void {
    switch (s.state) {
      case 'review':
      case 'needs_input':
        if (entering) {
          // Focus reads the summary; with site errors their alert speaks and focus goes to the field.
          if (!s.site_errors.length) void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('[data-testid="apply-summary"]')?.focus({ preventScroll: true }));
        }
        this.signalOnce(`${s.session_id}:review`, () => tutorialSignal('apply:review'));
        break;
      case 'handoff':
        // The alert (role=alert) speaks the message; Continue is the next thing to press.
        this.focusSoon('[data-testid="apply-continue"]');
        break;
      case 'submitted':
        announce(this.successHeading(s));
        this.focusSoon(s.result?.needs_mark_applied ? '[data-testid="apply-mark-applied"]' : '[data-testid="apply-done"]');
        this.signalOnce(`${s.session_id}:submitted`, () => tutorialSignal('apply:submitted'));
        break;
      case 'failed':
        this.focusSoon('[data-testid="apply-error"]');
        break;
      case 'cancelled':
        this.focusSoon('[data-testid="apply-start-again"]');
        break;
      case 'submitting':
        this.focusSoon('[data-testid="apply-sending"]');
        break;
      default:
        // The progress view is a status region: it says each step itself.
        break;
    }
  }

  private signalOnce(key: string, fire: () => void): void {
    if (this.signalled.includes(`|${key}|`)) return;
    this.signalled += `|${key}|`;
    void this.updateComplete.then(fire);
  }

  // ---------------------------------------------------------------- session actions

  private failAction(e: unknown, retry: () => void): void {
    if (isAbort(e)) return;
    this.actionError = { message: e instanceof Error ? e.message : String(e), retry };
  }

  /** The answers that only need a fresh snapshot: the user then decides again. */
  private async onConflict(e: ApiError): Promise<boolean> {
    if (e.code === 'form_changed' && e.body?.session) {
      applyStore.apply(e.body.session as ApplySnapshot);
      this.note = `Some values were changed in ${browserWindow()}. Check them, then press Submit again.`;
      announce(this.note);
      return true;
    }
    if (e.code === 'rev_conflict' || e.code === 'bad_state' || e.code === 'blocked_fields' || e.code === 'captcha_waiting' || e.code === 'cooldown') {
      await applyStore.refresh();
      if (e.code === 'rev_conflict') this.note = 'The form changed since you looked at it. Check it, then press Submit again.';
      else if (e.code === 'cooldown') this.note = '';
      announce(this.note || e.message);
      if (e.code === 'blocked_fields') this.focusFirstBlocking();
      return true;
    }
    return false;
  }

  private async submit(): Promise<void> {
    if (this.busy) return;
    const seen = this.snap;
    if (!seen) return;
    // The rev the user is looking at, taken at the click, before anything else can land.
    const rev = seen.review_rev;
    this.busy = 'submit';
    await applyStore.settled();
    const s = this.snap;
    if (!s) {
      this.busy = null;
      return;
    }
    if (s.review_rev !== rev) {
      this.busy = null;
      this.note = 'The form changed since you looked at it. Check it, then press Submit again.';
      announce(this.note);
      return;
    }
    if (isBlocked(s)) {
      this.busy = null;
      announce(submitReason(s, Date.now()));
      this.focusFirstBlocking();
      return;
    }
    if (cooldownLeft(s, Date.now())) {
      this.busy = null;
      announce(submitReason(s, Date.now()));
      return;
    }
    this.note = '';
    this.actionError = null;
    try {
      const next = await api.apply.submit(s.session_id, s.review_rev);
      applyStore.apply(next);
    } catch (e) {
      // Retry never submits: it reloads what is shown and puts focus back on Submit, the one named click.
      if (!(e instanceof ApiError && (await this.onConflict(e))))
        this.failAction(e, () =>
          void applyStore.refresh().then((now) => {
            // Only a snapshot that shows the form waiting (no click on record) proves nothing went.
            if (now && (now.state === 'review' || now.state === 'needs_input') && now.session_id === s.session_id && !now.handoff?.submit_clicked) {
              this.note = 'Nothing was sent. Press Submit again when you are ready.';
              this.focusSoon('[data-testid="apply-submit"]');
            } else if (!now || now.state === s.state) {
              this.note = `Couldn't check whether it was sent. Look at ${browserWindow()} before you press Submit again.`;
            } else this.note = '';
            if (this.note) announce(this.note);
          }),
        );
    } finally {
      this.busy = null;
    }
  }

  private async cancel(): Promise<void> {
    const s = this.snap;
    if (!s || this.busy === 'cancel') return;
    this.busy = 'cancel';
    this.actionError = null;
    try {
      const next = await api.apply.cancel(s.session_id);
      applyStore.apply(next);
      const msg = 'Auto-apply cancelled. Nothing was sent.';
      toasts.show({ message: msg, variant: 'ok', key: 'apply-cancel' });
      announce(msg);
      this.close('quiet');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'too_late') {
        this.note = "It's being sent: it can't be cancelled now.";
        announce(this.note);
        await applyStore.refresh();
      } else if (e instanceof ApiError && e.code === 'bad_state') {
        await applyStore.refresh();
      } else this.failAction(e, () => void this.cancel());
    } finally {
      this.busy = null;
    }
  }

  private async closeBrave(): Promise<void> {
    const s = this.snap;
    if (!s) return;
    this.busy = 'close-brave';
    try {
      applyStore.apply(await api.apply.cancel(s.session_id));
      this.braveClosed = true;
      announce(`${BrowserWindow()} is closed.`);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'bad_state') this.braveClosed = true;
      else this.failAction(e, () => void this.closeBrave());
    } finally {
      this.busy = null;
    }
  }

  private async rescan(): Promise<void> {
    const s = this.snap;
    if (!s || this.busy) return;
    this.busy = 'rescan';
    this.note = '';
    this.actionError = null;
    try {
      applyStore.apply(await api.apply.rescan(s.session_id));
      const after = this.snap;
      if (after?.state === 'handoff') {
        this.note = `Still waiting: finish in ${browserWindow()}, then press Continue.`;
        announce(this.note);
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === 'cooldown') {
        this.note = 'Checked a moment ago. Try again in a few seconds.';
        announce(this.note);
      } else if (!(e instanceof ApiError && (await this.onConflict(e)))) this.failAction(e, () => void this.rescan());
    } finally {
      this.busy = null;
    }
  }

  private async showBrave(): Promise<void> {
    const s = this.snap;
    if (!s) return;
    try {
      await api.apply.focus(s.session_id);
      announce(`${BrowserName()} is in front.`);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'bad_state') {
        this.note = `${BrowserWindow()} is closed.`;
        announce(this.note);
      } else this.failAction(e, () => void this.showBrave());
    }
  }

  private async markApplied(): Promise<void> {
    const s = this.snap;
    if (!s || this.busy) return;
    this.busy = 'mark';
    this.actionError = null;
    try {
      applyStore.apply(await api.apply.markApplied(s.session_id));
      announce('Marked Applied in your Pipeline.');
      emit(HUD_EVENTS.appsChanged);
      this.focusSoon('[data-testid="apply-done"]');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'bad_state') await applyStore.refresh();
      else this.failAction(e, () => void this.markApplied());
    } finally {
      this.busy = null;
    }
  }

  private done(): void {
    const s = this.snap;
    this.close('quiet');
    if (s && !sessionLive(s)) applyStore.clear();
    void this.updateComplete.then(() => tutorialSignal('apply:closed'));
  }

  private retryStart(): void {
    const s = this.snap;
    const p = this.pending ?? (s ? { appId: s.app_id, job: s.job, company: s.company, atsLabel: s.ats_label, targetHost: s.target_host, employer: s.employer, maybe: null } : null);
    if (!p) return;
    this.reset();
    this.pending = p;
    void this.doStart(false);
  }

  private async override(f: ApplyField, action: OverrideAction, value?: string, saveDefault = false): Promise<void> {
    const s = this.snap;
    if (!s || this.busy) return;
    this.busy = `row:${f.id}`;
    this.actionError = null;
    const errs = { ...this.rowErrors };
    delete errs[f.id];
    this.rowErrors = errs;
    const o: { field_id: string; action: OverrideAction; value?: string; save_to_defaults?: boolean } = { field_id: f.id, action };
    if (value !== undefined) o.value = value;
    if (saveDefault) o.save_to_defaults = true;
    try {
      const next = await api.apply.overrides(s.session_id, { review_rev: s.review_rev, overrides: [o] });
      applyStore.apply(next);
      this.editing = null;
      this.note = '';
      const label = f.label || 'the field';
      if (action === 'set') {
        announce(`Saved ${label}.${saveDefault ? ' Also saved for next time in Preferences.' : ''}`);
        void this.updateComplete.then(() => tutorialSignal('apply:field-set'));
      } else if (action === 'accept_draft') {
        announce(`Using the draft answer for ${label}.`);
        void this.updateComplete.then(() => tutorialSignal('apply:draft-accepted'));
      } else if (action === 'decline') announce(`Declined to self-identify: ${label}.`);
      else if (action === 'skip') announce(`Skipped ${label}.`);
      else announce(`Checked ${label} again.`);
      this.focusRow(f.id);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'fact_guard') {
        const problem = String(e.body?.problem ?? e.message).replace(/[.\s]+$/, '');
        this.rowErrors = { ...this.rowErrors, [f.id]: `${problem}. ${FACT_HINT}` };
        announce(`${problem}. ${FACT_HINT}`);
        this.focusRow(f.id);
      } else if (e instanceof ApiError && (e.code === 'invalid_override' || e.code === 'required_field')) {
        const first = (e.body?.errors as Array<{ message?: string }> | undefined)?.[0]?.message;
        this.rowErrors = { ...this.rowErrors, [f.id]: first || e.message };
        announce(first || e.message);
        this.focusRow(f.id);
      } else if (!(e instanceof ApiError && (await this.onConflict(e)))) {
        this.failAction(e, () => void this.override(f, action, value, saveDefault));
      }
    } finally {
      this.busy = null;
    }
  }

  private async approveCover(f: ApplyField): Promise<void> {
    if (!f.draft_doc_id || f.draft_version == null || this.busy) return;
    this.busy = `approve:${f.id}`;
    try {
      await api.documents.approve(f.draft_doc_id, f.draft_version);
      this.approving = null;
      this.busy = null;
      announce('Cover letter approved.');
      await this.override(f, 'reload');
    } catch (e) {
      this.busy = null;
      this.rowErrors = { ...this.rowErrors, [f.id]: e instanceof Error ? e.message : String(e) };
    }
  }

  private startEdit(f: ApplyField): void {
    this.approving = null;
    this.editing = { id: f.id, value: f.control === 'checkbox' ? (f.value === 'true' ? 'true' : 'false') : f.value, saveDefault: false };
    this.focusRow(f.id);
  }

  // ---------------------------------------------------------------- render: parts

  private successHeading(s: ApplySnapshot): string {
    if (sandbox.active.get() || s.result?.warnings.some((w) => /^Tutorial/.test(w))) return 'Submitted (tutorial: nothing was sent)';
    return s.result?.submitted_by === 'you_in_brave' ? `You sent it in ${browserName()}` : `Application sent to ${s.company}`;
  }

  private renderStrip(s: ApplySnapshot | null) {
    const p = this.pending;
    const label = s?.ats_label ?? p?.atsLabel;
    const host = s?.target_host ?? p?.targetHost;
    const employer = s?.employer ?? p?.employer;
    if (!label && !host) return nothing;
    const recheck = s && ['review', 'needs_input', 'handoff'].includes(s.state);
    const canFocus = s && !TERMINAL.has(s.state) && !this.braveClosed;
    return html`<div class="strip" data-testid="apply-strip" data-tutorial="apply-card">
      ${label ? html`<hud-chip tone="accent">${label}</hud-chip>` : nothing}
      ${host ? html`<span class="host">Your details go only to <b>${host}${employer ? `/${employer}` : ''}</b></span>` : nothing}
      ${canFocus || (s?.state === 'failed' && !this.braveClosed)
        ? html`<button type="button" class="btn sm" data-testid="apply-show-browser" @click=${() => void this.showBrave()}><sl-icon name="window" aria-hidden="true"></sl-icon>Show in ${browserName()}</button>`
        : nothing}
      ${recheck
        ? html`<button type="button" class="btn sm ghost" data-testid="apply-recheck" aria-busy=${this.busy === 'rescan' ? 'true' : 'false'} @click=${() => void this.rescan()}>
            ${this.busy === 'rescan' ? html`<span class="spin" aria-hidden="true"></span>Checking…` : html`<sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Re-check the form`}
          </button>`
        : nothing}
    </div>`;
  }

  private renderDemoForm(s: ApplySnapshot | null) {
    if (!sandbox.active.get() || !s) return nothing;
    return html`<section class="demo-form" data-testid="apply-demo-form" aria-label="Demo form">
      <p class="note">Tutorial · a demo listing on a fictional ATS: no browser was opened.</p>
      ${s.fields.length
        ? html`<dl>
            ${s.fields.map((f) => html`<dt>${f.label}</dt><dd>${this.displayValue(f) || '—'}</dd>`)}
          </dl>`
        : nothing}
    </section>`;
  }

  private renderProgress(s: ApplySnapshot | null) {
    const steps = progressSteps(s ?? { state: 'detecting', progress: null });
    const started = s?.started_ms ?? this.now;
    const sending = s?.state === 'submitting';
    return html`<div class="progress" data-testid="apply-progress" role="status" aria-live="polite" aria-busy="true">
      <div class="progress-head" tabindex="-1" data-testid="apply-progress-head">
        <span>${sending ? `Sending to ${s?.company ?? ''}…` : s?.step || 'Starting auto-apply…'}</span>
        <span class="elapsed" aria-hidden="true">${formatElapsed(Math.max(0, this.now - started))}</span>
      </div>
      <ol class="steps" aria-label="Steps">
        ${steps.map(
          (st) => html`<li class=${st.state}>
            <span class="ico" aria-hidden="true">${st.state === 'done' ? html`<sl-icon name="check2"></sl-icon>` : st.state === 'current' ? html`<span class="spin"></span>` : html`<sl-icon name="hourglass-split"></sl-icon>`}</span>
            <span>${st.name}${st.state === 'done' ? ' (done)' : st.state === 'current' ? ' (now)' : ''}</span>
          </li>`,
        )}
      </ol>
      <p class="hint">Watch it fill in ${browserWindow()}. Nothing is sent until you press Submit.</p>
      <div class="actions">
        ${sending
          ? html`<span class="sending" data-testid="apply-sending" tabindex="-1"><span class="spin" aria-hidden="true"></span>Sending… you can't cancel now</span>`
          : html`<button type="button" class="btn ghost danger" data-testid="apply-cancel" aria-busy=${this.busy === 'cancel' ? 'true' : 'false'} ?disabled=${!s || this.busy === 'cancel'} @click=${() => void this.cancel()}>
              <sl-icon name="stop-fill" aria-hidden="true"></sl-icon>Cancel
            </button>`}
      </div>
    </div>`;
  }

  private displayValue(f: ApplyField): string {
    if (!f.value) return '';
    if (f.control === 'checkbox') return f.value === 'true' ? 'Ticked' : 'Not ticked';
    if (f.options?.length) return f.options.find((o) => o.value === f.value)?.label ?? f.value;
    return f.value;
  }

  private renderValue(f: ApplyField) {
    const v = this.displayValue(f);
    if (!v) return html`<span class="empty">Empty</span>`;
    if (v.length <= LONG) return html`<span class="one" title=${v}>${v}</span>`;
    return html`<span class="one">${v.slice(0, LONG)}…</span>
      <details class="disclosure more"><summary>Show all</summary><p>${v}</p></details>`;
  }

  private renderEditor(f: ApplyField, ed: Editing) {
    const errId = `apply-err-${f.id}`;
    const err = this.rowErrors[f.id];
    const inputId = `apply-in-${f.id}`;
    const set = (v: string) => (this.editing = { ...(this.editing ?? ed), value: v });
    const common = { invalid: err ? 'true' : 'false', describedby: err ? errId : nothing };
    const opts = f.options?.filter((o) => o.value !== '') ?? [];
    let control;
    if (f.control === 'checkbox') {
      control = html`<label class="check-row"
        ><input type="checkbox" class="check" id=${inputId} data-testid="apply-edit-input" .checked=${ed.value === 'true'} aria-invalid=${common.invalid} aria-describedby=${common.describedby}
          @change=${(e: Event) => set((e.target as HTMLInputElement).checked ? 'true' : 'false')} />
        Tick it on the form</label>`;
    } else if (opts.length > 4) {
      control = html`<sl-select hoist id=${inputId} data-testid="apply-edit-input" label=${f.label} .value=${ed.value} help-text=${err ?? ''} aria-invalid=${common.invalid}
        @sl-change=${(e: Event) => set(String((e.target as HTMLElement & { value: string }).value))}>
        ${opts.map((o) => html`<sl-option value=${o.value}>${o.label}</sl-option>`)}
      </sl-select>`;
    } else if (opts.length) {
      control = html`<sl-radio-group id=${inputId} data-testid="apply-edit-input" label=${f.label} name=${inputId} .value=${ed.value} help-text=${err ?? ''}
        @sl-change=${(e: Event) => set(String((e.target as HTMLElement & { value: string }).value))}>
        ${opts.map((o) => html`<sl-radio value=${o.value}>${o.label}</sl-radio>`)}
      </sl-radio-group>`;
    } else if (f.control === 'textarea' || f.key === 'custom_question' || f.key === 'cover_letter_text') {
      control = html`<label class="field-label" for=${inputId}>${f.label}</label>
        <textarea id=${inputId} class="field-input" data-size="sm" data-testid="apply-edit-input" maxlength=${f.max_length ?? nothing} aria-invalid=${common.invalid} aria-describedby=${common.describedby}
          .value=${ed.value} @input=${(e: Event) => set((e.target as HTMLTextAreaElement).value)}></textarea>`;
    } else {
      const type = f.control === 'email' || f.control === 'tel' || f.control === 'url' || f.control === 'number' || f.control === 'date' ? f.control : 'text';
      control = html`<label class="field-label" for=${inputId}>${f.label}</label>
        <input id=${inputId} class="field-input" type=${type} data-testid="apply-edit-input" maxlength=${f.max_length ?? nothing} aria-invalid=${common.invalid} aria-describedby=${common.describedby}
          .value=${ed.value} @input=${(e: Event) => set((e.target as HTMLInputElement).value)}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void this.override(f, 'set', this.editing?.value ?? ed.value, this.editing?.saveDefault ?? ed.saveDefault);
            }
          }} />`;
    }
    const busy = this.busy === `row:${f.id}`;
    return html`<div class="editor field">
      ${control}
      ${f.can_save_default
        ? html`<label class="check-row"
            ><input type="checkbox" class="check" data-testid="apply-save-default" .checked=${ed.saveDefault} @change=${(e: Event) => (this.editing = { ...(this.editing ?? ed), saveDefault: (e.target as HTMLInputElement).checked })} />
            Save for next time in Preferences</label>`
        : nothing}
      ${err ? html`<p class="field-error" id=${errId} role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${err}</p>` : nothing}
      <div class="actions">
        <button type="button" class="btn sm" data-testid="apply-edit-save" aria-busy=${busy ? 'true' : 'false'} @click=${() => void this.override(f, 'set', this.editing?.value ?? ed.value, this.editing?.saveDefault ?? ed.saveDefault)}>
          ${busy ? html`<span class="spin" aria-hidden="true"></span>Saving…` : 'Save'}
        </button>
        <button type="button" class="btn sm ghost" data-testid="apply-edit-cancel" @click=${() => {
            this.editing = null;
            this.focusRow(f.id);
          }}>Cancel</button>
      </div>
    </div>`;
  }

  private renderRow(f: ApplyField, anchorId: string | null) {
    const ed = this.editing?.id === f.id ? this.editing : null;
    const editable = isEditable(f);
    const draft = canAcceptDraft(f);
    const marks = fieldMarks(f);
    const coverDraft = (f.key === 'cover_letter_file' || f.key === 'cover_letter_text') && !!f.draft_doc_id && f.status === 'needs_input';
    const chip = chipLabel(f);
    const err = this.rowErrors[f.id];
    const siteErr = f.site_error;
    const label = f.label || 'This field';
    const busy = this.busy === `row:${f.id}`;
    return html`<li class="row" data-testid="apply-field" data-field-id=${f.id} data-field-key=${f.key} data-blocking=${f.blocking ? 'true' : 'false'}>
      <span class="label">${label}${f.required ? html`<span class="req">Required</span>` : nothing}</span>
      <span class="value">${this.renderValue(f)}</span>
      <hud-chip data-testid="apply-field-source" tone=${chipTone(f)}>${chip}</hud-chip>
      ${marks.length
        ? html`<span class="marks">${marks.map(
            (m) => html`<span class="mark ${m.tone}" data-testid="apply-field-mark">${m.text}${m.tip ? html`<hud-info-tip label="About: ${m.text}" text=${m.tip}></hud-info-tip>` : nothing}</span>`,
          )}</span>`
        : nothing}
      ${f.blocking && chip !== 'Needs you' ? html`<span class="needs"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>Needs you</span>` : nothing}
      ${f.note ? html`<p class="row-note note">${f.note}</p>` : nothing}
      ${siteErr ? html`<p class="field-error">${siteErr}</p>` : nothing}
      ${err && !ed ? html`<p class="field-error" role="alert">${err}</p>` : nothing}
      ${ed
        ? this.renderEditor(f, ed)
        : this.approving === f.id
          ? html`<div class="confirm-row row-actions" role="group" aria-labelledby="apply-approve-q-${f.id}">
              <span class="q" id="apply-approve-q-${f.id}">Approve this cover letter? It is used as it is.</span>
              <button type="button" class="btn ghost sm" @click=${() => {
                  this.approving = null;
                  this.focusRow(f.id);
                }}>Cancel</button>
              <button type="button" class="btn sm success solid" data-testid="apply-approve-confirm" aria-busy=${this.busy === `approve:${f.id}` ? 'true' : 'false'} @click=${() => void this.approveCover(f)}>Approve</button>
            </div>`
          : html`<div class="row-actions">
              ${editable
                ? html`<button type="button" class="btn sm" data-testid="apply-edit" data-tutorial=${anchorId === f.id ? 'apply-needs-you' : nothing} aria-label="Edit: ${label}" ?disabled=${!!this.busy && !busy}
                    @click=${() => this.startEdit(f)}><sl-icon name="pencil" aria-hidden="true"></sl-icon>Edit</button>`
                : nothing}
              ${draft
                ? html`<button type="button" class="btn sm" data-testid="apply-accept-draft" data-tutorial="apply-accept-draft" aria-label="Use this answer: ${label}" aria-busy=${busy ? 'true' : 'false'} ?disabled=${!!this.busy && !busy}
                    @click=${() => void this.override(f, 'accept_draft')}>${busy ? html`<span class="spin" aria-hidden="true"></span>Saving…` : html`<sl-icon name="check2" aria-hidden="true"></sl-icon>Use this answer`}</button>`
                : nothing}
              ${f.can_decline && !f.locked && f.source !== 'declined'
                ? html`<button type="button" class="btn sm" data-testid="apply-decline" aria-label="Decline to self-identify: ${label}" ?disabled=${!!this.busy && !busy} @click=${() => void this.override(f, 'decline')}>Decline to self-identify</button>`
                : nothing}
              ${coverDraft
                ? html`<button type="button" class="btn sm" data-testid="apply-approve" @click=${() => {
                    this.approving = f.id;
                    this.focusSoon(`[data-field-id="${CSS.escape(f.id)}"] [data-testid="apply-approve-confirm"]`);
                  }}>Approve it</button>`
                : nothing}
              ${!f.required && !f.locked && f.status !== 'skipped' && f.source !== 'declined' && f.control !== 'unknown'
                ? html`<button type="button" class="btn sm ghost" data-testid="apply-skip" aria-label="Skip: ${label}" ?disabled=${!!this.busy && !busy} @click=${() => void this.override(f, 'skip')}>Skip</button>`
                : nothing}
            </div>`}
    </li>`;
  }

  private renderFields(s: ApplySnapshot) {
    const groups = groupFields(s.fields);
    const anchor = s.fields.find((f) => f.blocking && f.source === 'needs_you' && f.control !== 'file')?.id ?? s.fields.find((f) => f.blocking && f.control !== 'file')?.id ?? null;
    return html`<div class="card" data-testid="apply-fields">
      <p class="summary" data-testid="apply-summary" tabindex="-1">${summaryText(s)}</p>
      ${this.renderClaude(s)}
      ${s.captcha_waiting
        ? html`<div class="alert" data-testid="apply-captcha" role="alert">
            <p><b>This form has a CAPTCHA.</b> Complete it in ${browserWindow()} to unlock Submit.</p>
            <div class="actions"><button type="button" class="btn sm" data-testid="apply-captcha-show" @click=${() => void this.showBrave()}><sl-icon name="window" aria-hidden="true"></sl-icon>Show the CAPTCHA</button></div>
          </div>`
        : nothing}
      ${s.site_errors.length
        ? html`<div class="alert bad" data-testid="apply-site-errors" role="alert">
            <p><b>The site asked for changes:</b></p>
            <ul>
              ${s.site_errors.map((e) => html`<li>${e.message}</li>`)}
            </ul>
          </div>`
        : nothing}
      ${groups.map(
        (g) => html`<section class="panel" aria-labelledby="apply-g-${g.group}">
          <h3 id="apply-g-${g.group}">${g.label}</h3>
          <ul class="rows">
            ${g.fields.map((f) => this.renderRow(f, anchor))}
          </ul>
        </section>`,
      )}
    </div>`;
  }

  /** apply-agent A8: one short line on Claude's part, the detail in an info tip. */
  private renderClaude(s: ApplySnapshot) {
    const c = claudeStatus(s);
    const pages = pagesText(s);
    const way = trailText(s);
    if (!c && !pages && !way && !s.fill_all) return nothing;
    return html`<p class="claude-line" data-testid="apply-claude-status">
      ${way ? html`<span data-testid="apply-trail">${way.text}<hud-info-tip label="How it found the form" text=${way.tip}></hud-info-tip></span>` : nothing}
      ${c ? html`<span class=${s.claude?.failed ? 'warn' : 'info'}><sl-icon name="stars" aria-hidden="true"></sl-icon>${c.text}<hud-info-tip label="About Claude's part" text=${c.tip}></hud-info-tip></span>` : nothing}
      ${pages
        ? html`<span data-testid="apply-pages">${pages}<hud-info-tip label="About earlier pages" text=${`Fields from earlier pages are already in the form and can't be changed here. Go back in ${browserName()} to change them.`}></hud-info-tip></span>`
        : nothing}
      ${s.fill_all ? html`<span class="info" data-testid="apply-fill-all-on">Fill every field: on</span>` : nothing}
    </p>`;
  }

  private renderHandoff(s: ApplySnapshot) {
    return html`<div class="alert" data-testid="apply-handoff" role="alert">
      ${s.handoff?.message ? html`<p>${s.handoff.message}</p>` : nothing}
      <p class="note">${BrowserName()} is waiting for you. ${carriesOn(s) ? "Auto-apply carries on when you're done." : "When you're done there, press Continue."}</p>
    </div>`;
  }

  private renderSubmitted(s: ApplySnapshot) {
    const r = s.result;
    const mine = r?.submitted_by !== 'you_in_brave';
    const atsLabel = s.ats_label;
    return html`<div class="success" data-testid="apply-success" data-tutorial-result>
      <h3><sl-icon name=${mine ? 'check-circle' : 'person-check'} aria-hidden="true"></sl-icon>${this.successHeading(s)}</h3>
      ${r ? html`<p class="note">${mine ? 'Sent' : 'Seen'} at ${new Date(r.submitted_ms).toLocaleString()} on ${atsLabel}.</p>` : nothing}
      ${r?.needs_mark_applied ? html`<p>It isn't marked Applied yet: Bullmastiff didn't send it, so it asks first.</p>` : nothing}
      ${r?.applied ? html`<p data-testid="apply-marked">Marked Applied in your Pipeline</p>` : nothing}
      ${r?.warnings.filter((w) => !/^Tutorial/.test(w)).map((w) => html`<p class="note">${w}</p>`)}
    </div>
    ${r?.screenshot_url && /^\/api\/apply\/attempts\/ap-[0-9]{13}-[0-9a-f]{6}\/screenshot$/.test(r.screenshot_url)
      ? html`<div class="shot">
          <img data-testid="apply-screenshot" src=${r.screenshot_url} alt="Confirmation page from ${atsLabel}" />
          <a href=${r.screenshot_url} target="_blank" rel="noopener">Open full size<span class="sr"> (opens in a new tab)</span></a>
        </div>`
      : nothing}`;
  }

  private renderFailed(s: ApplySnapshot) {
    const e = s.error;
    return html`<hud-error
        data-testid="apply-error"
        heading="Auto-apply stopped"
        message=${e?.message ?? 'Something went wrong.'}
        ?no-retry=${!e?.retryable}
        retry-label="Start again"
        @hud-retry=${() => this.retryStart()}
      ></hud-error>
      ${this.braveClosed
        ? html`<p class="note">${BrowserWindow()} is closed.</p>`
        : html`<div class="actions">
            <button type="button" class="btn" data-testid="apply-close-brave" aria-busy=${this.busy === 'close-brave' ? 'true' : 'false'} @click=${() => void this.closeBrave()}>
              <sl-icon name="x-circle" aria-hidden="true"></sl-icon>Close ${browserName()}
            </button>
          </div>`}`;
  }

  private renderCancelled(s: ApplySnapshot) {
    const expired = s.error?.code === 'expired';
    return html`<hud-state kind="empty" data-testid="apply-cancelled" heading=${expired ? 'Auto-apply stopped: it waited too long' : 'Auto-apply cancelled'} message="Nothing was sent.">
      <button slot="action" type="button" class="btn" data-testid="apply-start-again" @click=${() => this.retryStart()}>Start again</button>
    </hud-state>`;
  }

  private renderBody() {
    const s = this.snap;
    const p = this.pending;
    switch (this.phase) {
      case 'reapply':
        return p?.maybe
          ? html`<div class="alert" data-testid="apply-reapply" role="alert">
              <p><b>${reapplyText(p.company, p.maybe.at_ms)}</b></p>
              <p class="note">${p.maybe.by === 'you_in_brave' ? `You sent this application in ${browserName()} during an earlier auto-apply.` : `Bullmastiff pressed Submit for it on ${shortDate(p.maybe.at_ms)}, and no confirmation was recorded.`} Check your email or the employer's site before you apply again.</p>
            </div>`
          : nothing;
      case 'starting':
        return this.renderProgress(null);
      case 'start-error':
        return html`<hud-error data-testid="apply-start-error" heading="Auto-apply didn't start" message=${this.startError?.message ?? ''} ?no-retry=${!this.startError?.retryable} @hud-retry=${() => void this.doStart(false)}></hud-error>
          ${this.startError?.showActive
            ? html`<div class="actions"><button type="button" class="btn" data-testid="apply-show-active" @click=${() => this.show(this.origin)}>Show the application in progress</button></div>`
            : nothing}`;
      case 'session':
        break;
      default:
        return nothing;
    }
    if (!s) return html`<hud-state kind="loading" heading="Loading auto-apply…"></hud-state>`;
    if (PROGRESS.has(s.state)) return this.renderProgress(s);
    switch (s.state) {
      case 'review':
      case 'needs_input':
        return this.renderFields(s);
      case 'handoff':
        return this.renderHandoff(s);
      case 'submitted':
        return this.renderSubmitted(s);
      case 'failed':
        return this.renderFailed(s);
      default:
        return this.renderCancelled(s);
    }
  }

  private renderFoot() {
    const s = this.snap;
    if (this.phase === 'reapply' && this.pending) {
      const p = this.pending;
      return html`<div slot="footer" class="foot">
        <div class="confirm-row" role="group" aria-labelledby="apply-reapply-q">
          <span class="q" id="apply-reapply-q">Apply to ${p.company} again?</span>
          <button type="button" class="btn ghost" data-testid="apply-reapply-cancel" @click=${() => this.close('quiet')}>Cancel</button>
          <button type="button" class="btn danger solid" data-testid="apply-reapply-confirm" aria-busy=${this.busy === 'start' ? 'true' : 'false'} @click=${() => void this.doStart(true)}>${this.busy === 'start' ? html`<span class="spin" aria-hidden="true"></span>Starting…` : 'Apply again anyway'}</button>
        </div>
      </div>`;
    }
    if (this.phase !== 'session' || !s) return nothing;
    if (s.state === 'review' || s.state === 'needs_input') {
      const blocked = isBlocked(s) || cooldownLeft(s, this.now) > 0;
      const sending = this.busy === 'submit';
      return html`<div slot="footer" class="foot">
        <div class="confirm-row" role="group" aria-labelledby="apply-q">
          <span class="q" id="apply-q">Submit this application to ${s.company}${s.ats === 'generic' ? '' : ` on ${s.ats_label}`}?</span>
          <button type="button" class="btn ghost danger" data-testid="apply-cancel" aria-busy=${this.busy === 'cancel' ? 'true' : 'false'} @click=${() => void this.cancel()}>Cancel</button>
          <button
            type="button"
            class="btn success solid"
            data-testid="apply-submit"
            data-tutorial="apply-submit"
            aria-disabled=${blocked ? 'true' : 'false'}
            aria-busy=${sending ? 'true' : 'false'}
            aria-describedby="apply-submit-reason"
            @click=${() => void this.submit()}
          >${sending ? html`<span class="spin" aria-hidden="true"></span>Sending…` : s.submit_label || `Submit application to ${s.company}`}</button>
        </div>
        <p class="hint" id="apply-submit-reason" data-testid="apply-submit-reason">${submitReason(s, this.now)}</p>
        ${this.note ? html`<p class="note" data-testid="apply-note" role="status">${this.note}</p>` : nothing}
        ${this.renderActionError()}
      </div>`;
    }
    if (s.state === 'handoff') {
      return html`<div slot="footer" class="foot">
        <div class="confirm-row" role="group" aria-labelledby="apply-handoff-q">
          <span class="q" id="apply-handoff-q">Done in ${browserWindow()}?</span>
          ${s.handoff?.submit_clicked
            ? nothing
            : html`<button type="button" class="btn ghost danger" data-testid="apply-cancel" aria-busy=${this.busy === 'cancel' ? 'true' : 'false'} @click=${() => void this.cancel()}>Cancel</button>`}
          <button type="button" class="btn primary" data-testid="apply-continue" aria-busy=${this.busy === 'rescan' ? 'true' : 'false'} @click=${() => void this.rescan()}>${this.busy === 'rescan' ? html`<span class="spin" aria-hidden="true"></span>Checking…` : 'Continue'}</button>
        </div>
        ${this.note ? html`<p class="note" data-testid="apply-note" role="status">${this.note}</p>` : nothing}
        ${this.renderActionError()}
      </div>`;
    }
    if (s.state === 'submitted') {
      if (s.result?.needs_mark_applied) {
        return html`<div slot="footer" class="foot">
          <div class="confirm-row" role="group" aria-labelledby="apply-mark-q">
            <span class="q" id="apply-mark-q">Mark as Applied?</span>
            <button type="button" class="btn ghost" data-testid="apply-mark-not-now" @click=${() => this.close('quiet')}>Not now</button>
            <button type="button" class="btn success solid" data-testid="apply-mark-applied" aria-busy=${this.busy === 'mark' ? 'true' : 'false'} @click=${() => void this.markApplied()}>${this.busy === 'mark' ? html`<span class="spin" aria-hidden="true"></span>Marking…` : 'Mark as Applied'}</button>
          </div>
          ${this.renderActionError()}
        </div>`;
      }
      return html`<div slot="footer" class="foot">
        <div class="end">
          ${sandbox.active.get() ? nothing : html`<a class="btn" data-testid="apply-open-pipeline" href="#pipeline" @click=${() => this.close('quiet')}>Open Pipeline</a>`}
          <button type="button" class="btn primary" data-testid="apply-done" data-tutorial="apply-done" @click=${() => this.done()}>Done</button>
        </div>
      </div>`;
    }
    return nothing;
  }

  private renderActionError() {
    const a = this.actionError;
    if (!a) return nothing;
    return html`<hud-error variant="banner" no-dismiss data-testid="apply-action-error" heading="That didn't work" message=${a.message} @hud-retry=${() => {
        this.actionError = null;
        a.retry();
      }}></hud-error>`;
  }

  override render() {
    const s = this.snap;
    const job = s?.job ?? this.pending?.job ?? '';
    const label = job ? `Auto-apply: ${job}` : 'Auto-apply';
    return html`<hud-drawer
      data-testid="apply-card"
      label=${label}
      .open=${this.open}
      ?modeless=${sandbox.active.get()}
      .anchor=${'apply'}
      @hud-drawer-close=${() => this.close('user')}
    >
      <div class="card">
        <hud-coach-inline></hud-coach-inline>
        ${this.open ? html`${this.renderStrip(s)} ${this.renderDemoForm(s)} ${this.renderBody()}` : nothing}
        ${this.open && this.phase === 'session' && s && !['review', 'needs_input', 'handoff', 'submitted'].includes(s.state) ? this.renderActionError() : nothing}
        ${this.open && this.phase === 'session' && s && PROGRESS.has(s.state) && this.note ? html`<p class="note" role="status">${this.note}</p>` : nothing}
      </div>
      ${this.open ? this.renderFoot() : nothing}
    </hud-drawer>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-apply-card': HudApplyCard;
  }
}
