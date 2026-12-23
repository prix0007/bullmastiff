import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { api, ApiError, isAbort, type Application, type DocKind, type GeneratedDoc, type GenJob } from '../../api';
import { controlStyles, panelStyles } from '../../components/styles';
import { formStyles } from '../../components/form-styles';
import { announce } from '../../lib/announce';
import { saveFile } from '../../lib/save-file';
import { formatElapsed } from '../../lib/time';
import { approveConfirmLabel, generatorByKind, itemChip, MAX_QUESTIONS, parseQuestions, POLL_MS, progressHead, replaceWarning, statusBadge, statusSpeech, stepsView } from './generator-model';
import { below } from '../../design/breakpoints';
import { sandbox } from '../../tutorials/sandbox';
import { tutorialSignal } from '../../tutorials/signals';
import { toasts } from '../../lib/toast';
import type { DocumentOpener } from '../../lib/deep-links';
import '../../components/hud-copy-button';
import '../../components/hud-busy-button';
import '../../components/hud-chip';
import '../../components/hud-drawer';
import '../../components/hud-error';
import '../../components/hud-state';
import '../../tutorials/hud-coach-inline';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/dropdown/dropdown.js';
import '@shoelace-style/shoelace/dist/components/menu/menu.js';
import '@shoelace-style/shoelace/dist/components/menu-item/menu-item.js';
import { markOnly } from '../../lib/assistant-unsaved';
import '../../components/hud-info-tip';
import '../../components/hud-ai-needed';
import { aiOn, aiStatus, ensureAiStatus } from '../../lib/ai-state';
import { SignalController } from '../../lib/signal-controller';

type Phase = 'loading' | 'load-error' | 'form' | 'running' | 'doc';

/**
 * Resumes → Generate (v2 final, P5 UI): one generator at a time in a side panel. The form (questions
 * for application answers, an opt-in polish), progress with the steps, elapsed time and Cancel, and the
 * draft viewer: DRAFT until approved, Approve, Edit (fact-guarded by the server), Regenerate (asks before
 * replacing approved or hand-edited text), a new draft, and the cover letter's PDF. Nothing is sent.
 *
 * Fires `hud-generator-close` when the panel closes, so the stage can return focus to "Generate".
 */
@customElement('hud-generator')
export class HudGenerator extends LitElement implements DocumentOpener {
  static override styles = [
    controlStyles,
    panelStyles,
    formStyles,
    css`
      :host {
        display: contents;
      }
      .gen {
        display: grid;
        gap: var(--sp-3);
      }
      p {
        margin: 0;
      }
      .hint {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      /*
       * Round 11 (Y6): the panel sits in the top layer during a tutorial, above the coach mark's
       * spotlight ring, so the step's control (marked by the coach mark) is ringed here instead.
       */
      [data-tutorial-spot] {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
      }
      /* Icons are decoration: a hit lands on the button itself (the tutorials' coach-mark probe). */
      .btn sl-icon {
        pointer-events: none;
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
      /* p2-15: every step marker sits in the same 1em box (a tick, the one spinner, an hourglass). */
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
      /* p2-10: the draft's actions, slotted into the drawer's sticky footer (it lays out its slot). */
      .gen-foot {
        display: grid;
        flex: 1 1 100%;
        gap: var(--sp-2);
      }
      .gen-foot .more {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        align-items: center;
        gap: var(--sp-2);
      }
      /* q2-2 (polish F2): the secondary actions wrap as a group; Edit and Approve never part. */
      .gen-foot .sec,
      .gen-foot .pri {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
      }
      .gen-foot .sec {
        flex-wrap: wrap;
        justify-content: flex-end;
      }
      .gen-foot .pri {
        flex-wrap: nowrap;
      }
      /* add-documents-library: at phone width Copy takes its own row, so More, Edit and Approve keep one. */
      .gen-foot .copy-row {
        display: flex;
        justify-content: flex-end;
      }
      /* q7-8 (polish F2): the form's actions in the footer, the primary last on the right. */
      .gen-foot.form-foot {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        align-items: center;
      }
      /* q2-4 (polish F2): scrolled to the top, the panel keeps the drawer body's padding above it. */
      .gen {
        scroll-margin-block-start: var(--sp-4);
      }
      /* A confirm (app-wide standard): the question, then Cancel/Keep, then the action, last on the right. */
      .confirm-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: flex-end;
        gap: var(--sp-2);
      }
      .confirm-row .q {
        flex-basis: 100%;
        font-size: var(--fs-sm);
        font-weight: var(--fw-strong);
      }
      .status-line {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        border-radius: var(--radius);
      }
      /* Focused when a draft opens (round 12, a5-3): a ring for keyboard users, none after a click. */
      .status-line:focus {
        outline: none;
      }
      .status-line:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .draft-banner {
        padding: var(--sp-2) var(--sp-3);
        border: 1px dashed var(--accent);
        border-radius: var(--radius);
        color: var(--text);
        font-size: var(--fs-sm);
      }
      .body {
        margin: 0;
        padding: var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        font: var(--fs-md) / var(--lh) var(--font);
      }
      .body.draft {
        border-style: dashed;
      }
      h3.panel-title {
        margin-bottom: var(--sp-2);
      }
      ul.items {
        display: grid;
        gap: var(--sp-1);
        margin: 0;
        padding: 0;
        list-style: none;
        font-size: var(--fs-sm);
      }
      /* p2-14: the status chip in one column, the question (and its note) in the other. */
      ul.items li {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        align-items: start;
        gap: var(--sp-1) var(--sp-2);
      }
      ul.items li .note {
        grid-column: 2;
      }
      /* no-hidden-text D3: a URL in a question breaks inside the drawer. */
      ul.items li > span {
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .chips {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-1);
      }
      .note {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .confirm {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-3);
        border: 1px solid rgb(var(--bad-rgb) / 0.6);
        border-radius: var(--radius);
        background: rgb(var(--bad-rgb) / 0.08);
      }
    `,
  ];

  /** The application the documents are for. */
  @property({ attribute: false }) app: Application | null = null;
  @property() kind: DocKind = 'cover_letter';
  @property({ type: Boolean }) open = false;

  @state() private phase: Phase = 'loading';
  @state() private doc: GeneratedDoc | null = null;
  @state() private job: GenJob | null = null;
  @state() private polish = false;
  /** Polish follows Settings → Connections → AI live (desktop-ai-provider D7). */
  private readonly ai = new SignalController(this, aiStatus);
  @state() private questions = '';
  @state() private questionsError = '';
  @state() private failure: { message: string; retry: () => void } | null = null;
  @state() private editError: { message: string; refused: boolean; conflict?: boolean } | null = null;
  @state() private loadError = '';
  @state() private note = '';
  @state() private editing = false;
  @state() private editText = '';
  @state() private confirmReplace = false;
  /** Approve asks a named confirm first (round 12, a5-3), as Letters does. */
  @state() private confirmApprove = false;
  @state() private clientElapsed = 0;
  /** A phone-width drawer (q2-2): New draft, Download PDF and Regenerate go into a More menu. */
  @state() private narrow = false;
  private narrowQuery: MediaQueryList | null = null;
  private readonly onNarrow = (): void => {
    this.narrow = !!this.narrowQuery?.matches;
  };

  /** What the panel shows now: (app, kind). A load or job for another key is ignored. */
  private key = '';
  private poll: ReturnType<typeof setTimeout> | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private loadCtrl: AbortController | null = null;
  /** Where to go back when a job ends without a document (cancel, failure). */
  private origin: 'form' | 'doc' = 'form';

  private get def() {
    return generatorByKind(this.kind);
  }

  /**
   * Round 13 (b5-2): Esc while the Approve confirm is armed only disarms it. Caught on the way down
   * (capture), before the drawer's own key handler, and default-prevented so a modal dialog gets no
   * `cancel` (its close watcher) and the drawer stays open; stopped, so a tutorial is not exited.
   */
  private readonly escArmed = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !this.confirmApprove || !this.open) return;
    e.preventDefault();
    e.stopPropagation();
    this.disarmApprove();
  };

  override connectedCallback(): void {
    super.connectedCallback();
    void ensureAiStatus();
    this.addEventListener('keydown', this.escArmed, true);
    this.narrowQuery = typeof window.matchMedia === 'function' ? window.matchMedia(below('sm')) : null;
    this.narrowQuery?.addEventListener('change', this.onNarrow);
    this.onNarrow();
    window.addEventListener('hud-assistant-changed', this.onAssistantChanged);
  }

  /** An assistant accept or undo changed a document (add-assistant 6.2): show the stored text unless you are editing it. */
  private readonly onAssistantChanged = (e: Event) => {
    const areas = (e as CustomEvent<{ areas?: string[] }>).detail?.areas ?? [];
    const d = this.doc;
    if (!areas.includes('documents') || !d || !this.open || this.editing) return;
    void api.documents.get(d.id).then(
      (fresh) => {
        if (this.doc?.id === fresh.id && !this.editing) this.doc = fresh;
      },
      () => undefined,
    );
  };

  /** Unsaved edits hold the assistant's cards for this document (add-assistant 6.2). */
  protected override updated(changed: Map<PropertyKey, unknown>): void {
    super.updated(changed);
    const d = this.doc;
    markOnly('document', this.open && this.editing && d && this.editText !== d.body ? d.id : null);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.removeEventListener('keydown', this.escArmed, true);
    this.narrowQuery?.removeEventListener('change', this.onNarrow);
    window.removeEventListener('hud-assistant-changed', this.onAssistantChanged);
    markOnly('document', null);
    this.stopPolling();
    this.loadCtrl?.abort();
  }

  /** Close without a trace (a tutorial ended): stop following its job, no focus move, no event. */
  dismiss(): void {
    this.stopPolling();
    this.key = '';
    this.doc = null;
    this.job = null;
    this.phase = 'loading';
    this.open = false;
  }

  /** Open for `app` and `kind`. The same generator still running keeps its progress. */
  show(app: Application, kind: DocKind): void {
    const key = `${app.id}:${kind}`;
    this.app = app;
    this.kind = kind;
    this.open = true;
    if (key === this.key && this.phase === 'running') return;
    this.stopPolling();
    this.key = key;
    this.doc = null;
    this.job = null;
    this.failure = null;
    this.note = '';
    this.editing = false;
    this.confirmReplace = false;
    this.confirmApprove = false;
    this.questionsError = '';
    // Polish is opt-in every time the panel opens: nothing leaves the machine unless ticked again.
    this.polish = false;
    if (kind !== 'answers') this.questions = '';
    void this.loadLatest();
  }

  /**
   * Open one exact document (add-documents-library D8: `#/resumes/generate/{id}[/approve]`), even
   * when it is not the latest of its kind. `app` is the mission the stage opened for it. 'approve'
   * focuses the existing Approve button: it never arms or confirms the approval.
   */
  private openSeq = 0;

  async openDocument(id: string, intent: 'read' | 'approve'): Promise<void> {
    const seq = ++this.openSeq;
    let d: GeneratedDoc;
    try {
      d = await api.documents.get(id);
    } catch (e) {
      if (isAbort(e) || seq !== this.openSeq) return;
      toasts.show({ message: 'That document no longer exists', variant: 'error', key: 'deep-link' });
      return;
    }
    if (seq !== this.openSeq) return;
    const app = this.app;
    if (!app || !d.app_id || d.app_id !== app.id) {
      toasts.show({ message: 'Its mission was deleted: open it from Documents', variant: 'error', key: 'deep-link' });
      return;
    }
    this.stopPolling();
    this.loadCtrl?.abort();
    this.kind = d.kind;
    this.key = `${app.id}:${d.kind}`;
    this.doc = d;
    this.job = null;
    this.failure = null;
    this.note = '';
    this.editing = false;
    this.confirmReplace = false;
    this.confirmApprove = false;
    this.questionsError = '';
    this.polish = false;
    this.phase = 'doc';
    this.open = true;
    announce(statusSpeech(this.def.label, d));
    this.focusAfter(intent === 'approve' && d.status !== 'approved' ? 'approve' : 'primary-doc');
    void this.updateComplete.then(() => tutorialSignal('resumes:generator-opened'));
  }

  private close(): void {
    this.open = false;
    this.dispatchEvent(new CustomEvent('hud-generator-close', { bubbles: true, composed: true }));
    tutorialSignal('resumes:generator-closed');
  }

  private async loadLatest(): Promise<void> {
    const app = this.app;
    if (!app) return;
    const key = this.key;
    this.loadCtrl?.abort();
    const ctrl = new AbortController();
    this.loadCtrl = ctrl;
    this.phase = 'loading';
    this.loadError = '';
    try {
      const { documents } = await api.documents.list({ kind: this.kind, app_id: app.id }, { signal: ctrl.signal });
      if (key !== this.key) return;
      const latest = [...documents].sort((a, b) => b.updated_ms - a.updated_ms)[0] ?? null;
      this.doc = latest;
      this.phase = latest ? 'doc' : 'form';
      if (latest) announce(statusSpeech(this.def.label, latest));
      this.focusAfter(latest ? 'primary-doc' : 'primary-form');
      void this.updateComplete.then(() => tutorialSignal('resumes:generator-opened'));
    } catch (e) {
      if (isAbort(e) || key !== this.key) return;
      this.loadError = e instanceof Error ? e.message : String(e);
      this.phase = 'load-error';
    }
  }

  private focusAfter(what: 'primary-form' | 'primary-doc' | 'questions' | 'edit' | 'keep' | 'regenerate' | 'approve' | 'approve-confirm'): void {
    void this.updateComplete.then(() => {
      const q = (sel: string) => this.renderRoot.querySelector<HTMLElement>(sel);
      let el: HTMLElement | null = null;
      if (what === 'primary-doc') {
        // Round 12 (a5-3): the status ("Draft, not approved") at the top, never Approve: Enter must
        // not approve text nobody has read, and the DRAFT chip and banner stay in view.
        q('.gen')?.scrollIntoView?.({ block: 'start' });
        q('[data-testid="gen-doc-status"]')?.focus({ preventScroll: true });
        return;
      }
      if (what === 'primary-form') el = this.def.needsQuestions ? q('#gen-questions') : q('[data-testid="gen-start"]');
      else if (what === 'approve') el = q('[data-testid="gen-approve"]');
      else if (what === 'approve-confirm') el = q('[data-testid="gen-approve-confirm"]');
      else if (what === 'questions') el = q('#gen-questions');
      else if (what === 'edit') el = q('[data-testid="gen-edit-text"]');
      else if (what === 'keep') el = q('[data-testid="gen-replace-no"]');
      else el = q('[data-testid="gen-regenerate"]');
      const target = el?.shadowRoot?.querySelector<HTMLElement>('button') ?? el;
      // A busy button's host takes no focus: its own button does.
      target?.focus();
      // q7-8: a control in the drawer's footer shows once the drawer has seen its slot change (the
      // footer is hidden until then): try again after that render.
      if (target && target.closest('[slot="footer"]') && (this.renderRoot as ShadowRoot).activeElement !== target) {
        const drawer = this.renderRoot.querySelector<HTMLElement & { updateComplete?: Promise<unknown> }>('hud-drawer');
        requestAnimationFrame(() => void drawer?.updateComplete?.then(() => target.focus()));
      }
    });
  }

  // ---------------------------------------------------------------- jobs

  private startNew(): void {
    if (this.phase === 'running' || !this.app) return;
    const questions = this.def.needsQuestions ? parseQuestions(this.questions) : [];
    if (this.def.needsQuestions && !questions.length) {
      this.questionsError = 'Paste at least one question from the application form, one per line.';
      this.focusAfter('questions');
      return;
    }
    this.questionsError = '';
    const app = this.app;
    void this.runJob('form', (signal, polish) => api.generate.start(this.kind, { app_id: app.id, polish, ...(questions.length ? { questions } : {}) }, { signal }));
  }

  private regenerate(confirmed: boolean): void {
    const d = this.doc;
    if (!d || this.phase === 'running') return;
    this.confirmApprove = false;
    if (!confirmed && replaceWarning(d)) {
      this.confirmReplace = true;
      this.focusAfter('keep');
      void this.updateComplete.then(() => tutorialSignal('resumes:gen-replace-asked'));
      return;
    }
    this.confirmReplace = false;
    const replace = !!replaceWarning(d);
    void this.runJob('doc', (signal, polish) => api.documents.regenerate(d.id, { version: d.version, confirm: replace, polish }, { signal }));
  }

  private keepText(): void {
    this.confirmReplace = false;
    this.focusAfter('regenerate');
  }

  /**
   * Start a job and follow it to the end; failures keep what was on screen and offer Retry.
   * `polish` is read from the box on every send (Retry included), never frozen at the first press:
   * unticking it before Retry keeps the text on this machine.
   */
  private async runJob(from: 'form' | 'doc', begin: (signal: AbortSignal, polish: boolean) => Promise<{ job_id: string }>): Promise<void> {
    const key = this.key;
    this.origin = from;
    this.failure = null;
    this.note = '';
    this.editing = false;
    this.phase = 'running';
    this.job = null;
    this.startTick();
    announce(`Generating the ${this.def.label.toLowerCase()}…`);
    const retry = () => void this.runJob(from, begin);
    try {
      const { job_id } = await begin(new AbortController().signal, this.polish && aiOn(this.ai.value) !== false);
      if (key !== this.key) return;
      this.job = { id: job_id, kind: this.kind, state: 'running', step: 'Selecting evidence', steps: ['Selecting evidence'], started_ms: Date.now(), elapsed_ms: 0, document: null, error: null };
      this.schedulePoll(key, retry);
      void this.updateComplete.then(() => tutorialSignal('resumes:gen-started'));
    } catch (e) {
      if (key !== this.key) return;
      this.fail(e instanceof Error ? e.message : String(e), retry);
    }
  }

  private schedulePoll(key: string, retry: () => void): void {
    this.poll = setTimeout(() => void this.pollOnce(key, retry), POLL_MS);
  }

  private async pollOnce(key: string, retry: () => void): Promise<void> {
    const id = this.job?.id;
    if (!id || key !== this.key || this.phase !== 'running') return;
    let j: GenJob;
    try {
      j = await api.generate.job(id);
    } catch (e) {
      if (key !== this.key || this.phase !== 'running') return;
      this.fail(`Lost track of the generator: ${e instanceof Error ? e.message : String(e)}`, retry);
      return;
    }
    if (key !== this.key || this.phase !== 'running' || this.job?.id !== id) return;
    this.job = j;
    if (j.state === 'running') return this.schedulePoll(key, retry);
    this.stopPolling();
    if (j.state === 'cancelled') return;
    if (j.document) {
      this.doc = j.document;
      this.phase = 'doc';
      this.confirmReplace = false;
      if (j.state === 'failed' && j.error) this.note = j.error.message;
      this.confirmApprove = false;
      announce(`${this.def.label} draft ready. Draft, not approved: read it before you approve it.`);
      this.focusAfter('primary-doc');
      void this.updateComplete.then(() => tutorialSignal('resumes:generated'));
      return;
    }
    this.fail(j.error?.message ?? 'The generator stopped without a document.', retry);
  }

  private fail(message: string, retry: () => void): void {
    this.stopPolling();
    this.phase = this.origin === 'doc' && this.doc ? 'doc' : 'form';
    this.failure = { message, retry };
  }

  private async cancel(): Promise<void> {
    const id = this.job?.id;
    this.stopPolling();
    this.phase = this.origin === 'doc' && this.doc ? 'doc' : 'form';
    this.note = this.origin === 'doc' ? 'Cancelled. The text was not replaced.' : 'Cancelled. Nothing was saved.';
    announce(this.note);
    this.focusAfter(this.phase === 'doc' ? 'regenerate' : 'primary-form');
    void this.updateComplete.then(() => tutorialSignal('resumes:gen-cancelled'));
    if (id) {
      try {
        await api.generate.cancel(id);
      } catch {
        // The job may have just finished; nothing for the user to do.
      }
    }
  }

  private startTick(): void {
    this.stopTick();
    const t0 = Date.now();
    this.clientElapsed = 0;
    this.tick = setInterval(() => (this.clientElapsed = Date.now() - t0), 500);
  }

  private stopTick(): void {
    if (this.tick) clearInterval(this.tick);
    this.tick = null;
  }

  private stopPolling(): void {
    if (this.poll) clearTimeout(this.poll);
    this.poll = null;
    this.stopTick();
  }

  // ---------------------------------------------------------------- document actions

  private readonly approveAction = (signal: AbortSignal) => {
    const d = this.doc;
    if (!d) return Promise.resolve(null);
    return api.documents.approve(d.id, d.version, { signal });
  };

  /** Approve, step 1: show the named confirm (nothing is sent yet). */
  private armApprove(): void {
    if (!this.doc || this.phase !== 'doc') return;
    this.confirmReplace = false;
    this.confirmApprove = true;
    announce('Confirm the approval');
    this.focusAfter('approve-confirm');
  }

  private disarmApprove(): void {
    this.confirmApprove = false;
    this.focusAfter('approve');
  }

  private onApproved(e: CustomEvent<GeneratedDoc | null>): void {
    if (!e.detail) return;
    this.confirmApprove = false;
    this.doc = e.detail;
    this.note = '';
    announce(`${this.def.label} approved.`);
    this.focusAfter('regenerate');
    void this.updateComplete.then(() => tutorialSignal('resumes:approved'));
  }

  private startEdit(): void {
    if (!this.doc) return;
    this.editError = null;
    this.editText = this.doc.body;
    this.editing = true;
    this.confirmReplace = false;
    this.confirmApprove = false;
    this.focusAfter('edit');
  }

  private readonly saveEditAction = (signal: AbortSignal) => {
    this.editError = null;
    const d = this.doc;
    if (!d) return Promise.resolve(null);
    return api.documents.edit(d.id, { body: this.editText, version: d.version }, { signal });
  };

  private onEdited(e: CustomEvent<GeneratedDoc | null>): void {
    if (!e.detail) return;
    this.doc = e.detail;
    this.editing = false;
    this.note = '';
    announce('Saved. It is a draft until you approve it.');
    this.focusAfter('primary-doc');
    void this.updateComplete.then(() => tutorialSignal('resumes:gen-edited'));
  }

  /** A refusal (the fact guard, a 4xx) can't pass unchanged: point at the fix, keep focus in the text. */
  private async onEditFailed(e: CustomEvent<unknown>): Promise<void> {
    const err = e.detail;
    // Saved elsewhere since this text was opened (another tab, the assistant): the text stays, and
    // Reload or Overwrite decides (harden-assistant H9).
    const conflict = err instanceof ApiError && err.status === 409;
    this.editError = conflict
      ? { message: 'This document changed since you opened it (in another tab or with the assistant). Your text is still here, not saved.', refused: false, conflict: true }
      : { message: err instanceof Error && err.message ? err.message : 'Not saved.', refused: err instanceof ApiError && !err.retryable };
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLTextAreaElement>('[data-testid="gen-edit-text"]')?.focus();
  }

  /** Conflict: keep this text and save it over the version saved elsewhere. */
  private async overwriteEdit(): Promise<void> {
    const d = this.doc;
    if (!d) return;
    try {
      const fresh = await api.documents.get(d.id);
      this.doc = fresh;
      const saved = await api.documents.edit(fresh.id, { body: this.editText, version: fresh.version });
      this.onEdited(new CustomEvent('hud-done', { detail: saved }));
    } catch (e) {
      void this.onEditFailed(new CustomEvent('hud-error', { detail: e }));
    }
  }

  /** Conflict: drop this text and show the saved version. */
  private async reloadEdit(): Promise<void> {
    const d = this.doc;
    if (!d) return;
    try {
      const fresh = await api.documents.get(d.id);
      this.doc = fresh;
      this.editText = fresh.body;
      this.editError = null;
      announce('Reloaded the saved document; your edits were discarded.');
      await this.updateComplete;
      this.renderRoot.querySelector<HTMLTextAreaElement>('[data-testid="gen-edit-text"]')?.focus();
    } catch (e) {
      this.editError = { message: e instanceof Error ? e.message : String(e), refused: false };
    }
  }

  private cancelEdit(): void {
    this.editError = null;
    this.editing = false;
    this.focusAfter('primary-doc');
  }

  private newDraft(): void {
    this.phase = 'form';
    this.note = '';
    this.failure = null;
    this.confirmReplace = false;
    this.confirmApprove = false;
    this.editing = false;
    this.focusAfter('primary-form');
  }

  private readonly pdfAction = async (signal: AbortSignal) => {
    const d = this.doc;
    if (!d) return null;
    const file = await api.documents.pdf(d.id, { signal });
    saveFile(file.blob, file.filename);
    return file.filename;
  };

  // ---------------------------------------------------------------- render

  private renderPolish() {
    if (aiOn(this.ai.value) === false) {
      return html`<hud-ai-needed size="sm" icon="stars" label="Polish the wording" button-testid="gen-polish"></hud-ai-needed>`;
    }
    return html`<sl-switch
      data-testid="gen-polish"
      .checked=${this.polish}
      @sl-change=${(e: Event) => (this.polish = (e.target as HTMLInputElement).checked)}
      >Polish the wording with your connected Claude (optional)
      <div slot="help-text">
        Sends the draft and the job description, never your contact details.<hud-info-tip
          in-modal
          label="About Polish"
          text="It sends the draft and the job description, never your contact details; every sentence is fact-checked again."
        ></hud-info-tip>
      </div>
    </sl-switch>`;
  }

  /** In the form, Generate draft is the one way to try again: no second Retry beside it (audit round 8, V4). */
  private renderFailure(inForm = false) {
    if (!this.failure) return nothing;
    const f = this.failure;
    const message = inForm ? `${f.message.replace(/[.\s]+$/, '')}. Press Generate draft to try again.` : f.message;
    return html`<hud-error data-testid="gen-error" heading="Not generated" message=${message} ?no-retry=${inForm} @hud-retry=${() => f.retry()}></hud-error>`;
  }

  private renderForm() {
    const d = this.def;
    return html`<form class="gen" novalidate @submit=${(e: Event) => {
        e.preventDefault();
        this.startNew();
      }}>
      <p class="hint">${d.blurb} It stays a draft until you approve it.</p>
      ${d.needsQuestions
        ? html`<div class="field">
            <label class="field-label" for="gen-questions">Questions from the application</label>
            <textarea
              id="gen-questions"
              class="field-input"
              data-testid="gen-questions"
              aria-invalid=${this.questionsError ? 'true' : 'false'}
              aria-describedby=${this.questionsError ? 'gen-questions-help gen-questions-error' : 'gen-questions-help'}
              placeholder="Why do you want to work here?"
              .value=${this.questions}
              @input=${(e: Event) => {
                this.questions = (e.target as HTMLTextAreaElement).value;
                if (this.questionsError) this.questionsError = '';
              }}
            ></textarea>
            <p class="field-help" id="gen-questions-help">One per line, at most ${MAX_QUESTIONS}.</p>
            ${this.questionsError ? html`<p class="field-error" id="gen-questions-error" data-testid="gen-questions-error"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.questionsError}</p>` : nothing}
          </div>`
        : nothing}
      ${this.renderPolish()} ${this.renderFailure(true)}
      ${this.note ? html`<p class="note" data-testid="gen-note" role="status">${this.note}</p>` : nothing}
    </form>`;
  }

  /** q7-8 (polish F2): the form's actions in the drawer's sticky footer, Generate draft (the primary) last. */
  private renderFormFoot() {
    return html`<div slot="footer" class="gen-foot form-foot" data-testid="gen-form-foot">
      <div class="more">
        ${this.doc ? html`<button type="button" class="btn ghost" data-testid="gen-back" @click=${() => (this.phase = 'doc')}>Back to the draft</button>` : nothing}
        <button type="button" class="btn ai solid" data-testid="gen-start" @click=${() => this.startNew()} data-tutorial="gen-start"><sl-icon name="stars" aria-hidden="true"></sl-icon>Generate draft</button>
      </div>
    </div>`;
  }

  private renderProgress() {
    const j = this.job;
    const steps = stepsView(j ?? { step: 'Selecting evidence', steps: [], state: 'running' }, this.polish);
    const ms = Math.max(j?.elapsed_ms ?? 0, this.clientElapsed);
    return html`<div class="progress" data-testid="gen-progress" data-tutorial-busy=${progressHead(this.def.label)} role="status" aria-live="polite" aria-busy="true">
      <div class="progress-head">
        <span>${progressHead(this.def.label)}</span>
        <span class="elapsed" aria-label="Elapsed">${formatElapsed(ms)}</span>
      </div>
      <ol class="steps" aria-label="Steps">
        ${steps.map(
          (s) => html`<li class=${s.state}>
            <span class="ico" aria-hidden="true">${s.state === 'done' ? html`<sl-icon name="check2"></sl-icon>` : s.state === 'current' ? html`<span class="spin"></span>` : html`<sl-icon name="hourglass-split"></sl-icon>`}</span>
            <span>${s.name}${s.state === 'done' ? ' (done)' : s.state === 'current' ? ' (now)' : ''}</span>
          </li>`,
        )}
      </ol>
      <p class="hint">Closing this panel doesn't stop it. Cancel stops it; nothing is saved.</p>
      <div class="actions">
        <button type="button" class="btn" data-testid="gen-cancel" data-tutorial="gen-cancel" @click=${() => void this.cancel()}><sl-icon name="stop-fill" aria-hidden="true"></sl-icon>Cancel</button>
      </div>
    </div>`;
  }

  private renderDoc(d: GeneratedDoc) {
    const badge = statusBadge(d);
    const approved = d.status === 'approved';
    return html`<div class="gen" data-testid="gen-doc">
      <div class="status-line" data-testid="gen-doc-status" tabindex="-1" role="group" aria-label=${statusSpeech(this.def.label, d)}>
        <hud-chip data-testid="gen-status" tone=${badge.tone}>${badge.text}</hud-chip>
        ${d.edited ? html`<hud-chip data-testid="gen-edited">Edited by hand</hud-chip>` : nothing}
        ${d.polished ? html`<hud-chip tone="accent">Polished</hud-chip>` : nothing}
        <span class="note">${d.word_count} words</span>
      </div>
      ${approved
        ? html`<p class="hint">Approved. You can use it; editing or regenerating makes it a draft again.</p>`
        : html`<p class="draft-banner">Draft: not approved. Read it, edit what you want, then approve it.${this.def.pdf ? ' Until then its PDF is watermarked DRAFT.' : ''}</p>`}
      ${d.notes.map((n) => html`<p class="note">${n}</p>`)}
      ${this.note ? html`<p class="note" data-testid="gen-note" role="status">${this.note}</p>` : nothing}
      ${this.renderFailure()}
      ${this.editing
        ? html`<div class="field">
            <label class="field-label" for="gen-edit-text">Edit the text</label>
            <p class="field-help" id="gen-edit-help">Checked against your profile when you save.</p>
            <textarea
              id="gen-edit-text"
              class="field-input"
              data-size="lg"
              data-testid="gen-edit-text"
              aria-invalid=${this.editError ? 'true' : 'false'}
              aria-describedby=${this.editError ? 'gen-edit-help gen-edit-error' : 'gen-edit-help'}
              .value=${this.editText}
              @input=${(e: Event) => (this.editText = (e.target as HTMLTextAreaElement).value)}
            ></textarea>
            <div class="actions">
              <hud-busy-button
                data-testid="gen-edit-save"
                .anchor=${'gen-edit-save'}
                variant="primary"
                label="Save"
                busy-label="Checking and saving…"
                no-inline-error
                .action=${this.saveEditAction}
                @hud-done=${(e: CustomEvent<GeneratedDoc | null>) => this.onEdited(e)}
                @hud-error=${(e: CustomEvent<unknown>) => void this.onEditFailed(e)}
              ></hud-busy-button>
              <button type="button" class="btn ghost" data-testid="gen-edit-cancel" @click=${() => this.cancelEdit()}>Cancel</button>
            </div>
            ${this.editError
              ? html`<div class="field-error" id="gen-edit-error" data-testid="gen-edit-error" role="alert">
                  ${this.editError.message}${this.editError.refused ? html` <span class="hint">Remove that claim, or add it to your profile first if it is true. Then save again.</span>` : nothing}
                  ${this.editError.conflict
                    ? html`<div class="actions" data-testid="gen-edit-conflict">
                        <button type="button" class="btn sm warning" data-testid="gen-edit-overwrite" @click=${() => void this.overwriteEdit()}><sl-icon name="floppy" aria-hidden="true"></sl-icon>Overwrite with my text</button>
                        <button type="button" class="btn sm" data-testid="gen-edit-reload" @click=${() => void this.reloadEdit()}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Discard my edits and reload</button>
                      </div>`
                    : nothing}
                </div>`
              : nothing}
          </div>`
        : html`<pre class="body ${approved ? '' : 'draft'}" data-testid="gen-body" tabindex="0" aria-label="${this.def.label} text">${d.body}</pre>`}
      ${d.items.length
        ? html`<div>
            <h3 class="panel-title">Questions</h3>
            <ul class="items" data-testid="gen-items">
              ${d.items.map(
                (it) => html`<li>
                  ${((c) => html`<hud-chip data-testid="gen-item-chip" tone=${c.tone}><sl-icon name=${c.icon} aria-hidden="true"></sl-icon>${c.text}</hud-chip>`)(itemChip(it))}
                  <span>${it.question}</span>${it.note ? html`<span class="note">${it.note}</span>` : nothing}
                </li>`,
              )}
            </ul>
          </div>`
        : nothing}
      ${d.missing.length
        ? html`<div>
            <h3 class="panel-title">Asked for, not in your profile</h3>
            <p class="hint">Left out on purpose: add them to your profile only if they are true.</p>
            <div class="chips">${d.missing.map((m) => html`<hud-chip>${m}</hud-chip>`)}</div>
          </div>`
        : nothing}
      ${this.confirmReplace
        ? html`<div class="confirm" data-testid="gen-replace-confirm" role="alertdialog" aria-labelledby="gen-replace-text">
            <p id="gen-replace-text">${replaceWarning(d)}</p>
            <div class="confirm-row">
              <button type="button" class="btn ghost" data-testid="gen-replace-no" @click=${() => this.keepText()}>Keep this text</button>
              <button type="button" class="btn warning solid" data-testid="gen-replace-yes" data-tutorial="gen-replace-yes" @click=${() => this.regenerate(true)}><sl-icon name="arrow-repeat" aria-hidden="true"></sl-icon>Replace with a new draft</button>
            </div>
          </div>`
        : nothing}
      ${this.editing ? nothing : this.renderPolish()}
    </div>`;
  }

  /**
   * p2-10: the draft's actions in the drawer's sticky footer (slot="footer"): the secondary actions,
   * then Approve, the primary, last on the right. An armed Approve confirm takes its own row above.
   */
  private renderDocFoot(d: GeneratedDoc) {
    const approved = d.status === 'approved';
    // add-documents-library D14: Copy, inside the modal drawer (in-modal: a title, no sl-tooltip).
    const copy = html`<hud-copy-button
      data-testid="gen-copy"
      in-modal
      item-title=${d.job ? `${this.def.label} · ${d.job}` : this.def.label}
      draft=${approved ? '' : 'approval'}
      .text=${d.body}
    ></hud-copy-button>`;
    return html`<div slot="footer" class="gen-foot" data-testid="gen-foot">
      ${!approved && this.confirmApprove ? this.renderApproveConfirm() : nothing}
      ${this.narrow ? html`<div class="copy-row">${copy}</div>` : nothing}
      <div class="more" role="group" aria-label="Draft actions">
        ${this.narrow
          ? this.renderFootMenu()
          : html`<div class="sec">
              ${copy}
              <button type="button" class="btn ghost" data-testid="gen-new" @click=${() => this.newDraft()}><sl-icon name="plus-lg" aria-hidden="true"></sl-icon>New draft</button>
              ${this.def.pdf
                ? html`<hud-busy-button data-testid="gen-pdf" icon="file-earmark-pdf" label="Download PDF" busy-label="Rendering the PDF…" cancellable .action=${this.pdfAction}></hud-busy-button>`
                : nothing}
              <button type="button" class="btn" data-testid="gen-regenerate" data-tutorial="gen-regenerate" aria-expanded=${this.confirmReplace ? 'true' : 'false'} @click=${() => this.regenerate(false)}>
                <sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Regenerate
              </button>
            </div>`}
        <div class="pri">
          <button type="button" class="btn" data-testid="gen-edit" data-tutorial="gen-edit" @click=${() => this.startEdit()}><sl-icon name="pencil" aria-hidden="true"></sl-icon>Edit</button>
          ${approved || this.confirmApprove ? nothing : html`<button type="button" class="btn success" data-testid="gen-approve" data-tutorial="gen-approve" aria-expanded="false" @click=${() => this.armApprove()}><sl-icon name="patch-check" aria-hidden="true"></sl-icon>Approve</button>`}
        </div>
      </div>
    </div>`;
  }

  /**
   * Approve, step 2 (round 12, a5-3): a named confirm in place of Approve, as Letters has. It carries
   * the step's tutorial anchor, so a coach mark on Approve follows it. Esc (see escArmed) or Cancel keeps
   * the draft.
   */
  private renderApproveConfirm() {
    return html`<div
      class="confirm-row"
      data-testid="gen-approve-row"
      role="group"
      aria-labelledby="gen-approve-q"
    >
      <span class="q" id="gen-approve-q">Approve this ${this.def.label.toLowerCase()}?</span>
      <button type="button" class="btn ghost" data-testid="gen-approve-cancel" @click=${() => this.disarmApprove()}>Cancel</button>
      <hud-busy-button
        data-testid="gen-approve-confirm"
        .anchor=${'gen-approve'}
        variant="primary"
        icon="patch-check"
        label=${approveConfirmLabel(this.def.label)}
        busy-label="Approving…"
        .action=${this.approveAction}
        @hud-done=${(e: CustomEvent<GeneratedDoc | null>) => this.onApproved(e)}
      ></hud-busy-button>
    </div>`;
  }

  /**
   * q2-2 (polish F2): at phone width the secondary actions are one More menu, so Edit and Approve keep
   * one row with it. Regenerate's tutorial anchor moves to the trigger, the control on screen.
   */
  private renderFootMenu() {
    return html`<sl-dropdown
      placement="top-start"
      data-testid="gen-foot-more-menu"
      @sl-select=${(e: CustomEvent<{ item: { value: string } }>) => {
        const v = e.detail.item.value;
        if (v === 'new') this.newDraft();
        else if (v === 'pdf') void this.pdfFromMenu();
        else this.regenerate(false);
      }}
    >
      <button slot="trigger" type="button" class="btn" data-testid="gen-foot-more" data-tutorial="gen-regenerate" aria-label="More: new draft${this.def.pdf ? ', download PDF' : ''}, regenerate">
        <sl-icon name="three-dots" aria-hidden="true"></sl-icon>More<sl-icon class="chev" name="chevron-up" aria-hidden="true"></sl-icon>
      </button>
      <sl-menu aria-label="More draft actions">
        <sl-menu-item value="new" data-testid="gen-new"><sl-icon slot="prefix" name="plus-lg" aria-hidden="true"></sl-icon>New draft</sl-menu-item>
        ${this.def.pdf ? html`<sl-menu-item value="pdf" data-testid="gen-pdf"><sl-icon slot="prefix" name="file-earmark-pdf" aria-hidden="true"></sl-icon>Download PDF</sl-menu-item>` : nothing}
        <sl-menu-item value="regenerate" data-testid="gen-regenerate"><sl-icon slot="prefix" name="arrow-clockwise" aria-hidden="true"></sl-icon>Regenerate</sl-menu-item>
      </sl-menu>
    </sl-dropdown>`;
  }

  /** Download PDF from the narrow footer's menu: progress and the outcome in the status note, Retry on a failure. */
  private async pdfFromMenu(): Promise<void> {
    this.failure = null;
    this.note = 'Rendering the PDF…';
    announce(this.note);
    try {
      const name = await this.pdfAction(new AbortController().signal);
      this.note = name ? `Downloaded ${name}` : '';
      if (name) announce(this.note);
    } catch (e) {
      this.note = '';
      this.failure = { message: e instanceof Error ? e.message : String(e), retry: () => void this.pdfFromMenu() };
    }
  }

  private renderBody() {
    switch (this.phase) {
      case 'loading':
        return html`<hud-state kind="loading" heading="Loading your ${this.def.label.toLowerCase()} drafts…"></hud-state>`;
      case 'load-error':
        return html`<hud-error heading="Couldn't load your drafts" message=${this.loadError} @hud-retry=${() => void this.loadLatest()}></hud-error>`;
      case 'running':
        return this.renderProgress();
      case 'doc':
        return this.doc ? this.renderDoc(this.doc) : this.renderForm();
      default:
        return this.renderForm();
    }
  }

  override render() {
    const label = this.app ? `${this.def.label}: ${this.app.job}` : this.def.label;
    // During a tutorial the panel is modeless, so the coach card beside it stays usable (design D39).
    // The testid is on the drawer: it holds the body and the footer (p2-10), and specs scope to both.
    return html`<hud-drawer data-testid="generator" label=${label} .open=${this.open} ?modeless=${sandbox.active.get()} .anchor=${'gen'} @hud-drawer-close=${() => this.close()}>
      <div class="gen">
        <hud-coach-inline></hud-coach-inline>
        ${this.open ? this.renderBody() : nothing}
      </div>
      ${this.open && this.phase === 'doc' && this.doc && !this.editing ? this.renderDocFoot(this.doc) : nothing}
      ${this.open && (this.phase === 'form' || (this.phase === 'doc' && !this.doc)) ? this.renderFormFoot() : nothing}
    </hud-drawer>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-generator': HudGenerator;
  }
}
