import { css, html, nothing, type PropertyValues } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { StageElement } from '../stage-element';
import { ApiError, isAbort, type Application } from '../../api';
import { controlStyles, panelStyles } from '../../components/styles';
import { formStyles } from '../../components/form-styles';
import { announce } from '../../lib/announce';
import { SignalController } from '../../lib/signal-controller';
import { toasts } from '../../lib/toast';
import '../../components/hud-state';
import { EMPTY } from '../../lib/empty-states';
import '../../components/hud-error';
import '../../components/hud-confirm-delete';
import { lettersApi, localLetterDate, type CatalogBullet, type Letter, type LettersOverview, type Recommender, type RecommenderInput } from '../../lib/outreach-api';
import { BusyController, busyButton, confirmLabel } from '../../components/busy-controller';
import { outreachStore } from '../../lib/outreach-store';
import { outreachStyles } from '../../components/outreach-styles';
import { ago } from '../../lib/format';
import { approveConfirmParts, evidenceGroups, existingLetter, generateAction, letterNextStep, letterTitle, recommenderHeadline, recommenderMeta, renderStateText, reviewConfirmParts, serverFieldError, statusLabel, statusVariant, validateRecommender, type LetterStep, type RecField } from './logic';
import '../../tutorials/hud-learn-this';
import { tutorialSignal } from '../../tutorials/signals';
import { tutorialChip } from '../../lib/tutorial-chip';
import { onSandboxChange } from '../../lib/sandbox-events';
import { COPY_TEXTS } from '../../lib/clipboard';
import { lettersRoute, replaceHash } from '../../lib/deep-links';
import '../../components/hud-copy-button';
import { ASSISTANT_CHANGED } from '../../components/hud-assistant';
import { setAssistantItem } from '../../lib/assistant-context';
import { markOnly } from '../../lib/assistant-unsaved';
import '../../components/hud-info-tip';

/** What a newly opened letter's status means, said after Draft letter / Open draft (round 13, b5-3). */
function statusSpeech(l: Pick<Letter, 'status'>): string {
  if (l.status === 'approved') return 'Approved.';
  if (l.status === 'sent_for_review') return 'Sent for review, not approved yet.';
  return 'Draft, not approved: read it, then preview the PDF.';
}

const EMPTY_FORM: Record<RecField, string> = { name: '', email: '', title: '', org: '', relationship: '', known_since: '', notes: '' };
const FIELDS: Array<{ key: RecField; label: string; placeholder: string; type?: string }> = [
  { key: 'name', label: 'Name', placeholder: 'Alex Kim' },
  { key: 'email', label: 'Email', placeholder: 'alex@company.com', type: 'email' },
  { key: 'title', label: 'Their title', placeholder: 'Engineering Manager' },
  { key: 'org', label: 'Organization', placeholder: 'Company' },
  { key: 'relationship', label: 'How they know you', placeholder: 'their report on the platform team' },
  { key: 'known_since', label: 'Known since', placeholder: '2023' },
];
/** The "For" picker's value for a general letter (an sl-option value cannot be empty). */
const GENERAL = 'general';
const GENERAL_LABEL = 'General (no specific job)';
const TESTID: Record<RecField, string> = { name: 'rec-name', email: 'rec-email', title: 'rec-title', org: 'rec-org', relationship: 'rec-relationship', known_since: 'rec-since', notes: 'rec-notes' };

/**
 * Letters of recommendation (p4 T2c): recommenders and the profile work they saw first-hand, a
 * letter drafted on the server from that evidence (fact-guarded, the UI writes no claim), edits,
 * a PDF that says DRAFT until you confirm the recommender approved this exact text, and "Send for
 * review" (a DRAFT copy by email). Approve and Send each sit behind one armed, named confirm, on its
 * own row with Cancel; only one can be armed at a time.
 */

@customElement('hud-stage-letters')
export class HudStageLetters extends StageElement {
  static override styles = [
    StageElement.styles,
    controlStyles,
    outreachStyles,
    formStyles,
    panelStyles,
    css`
      /* harden-assistant H9: a save that found the letter changed elsewhere. */
      .conflict {
        margin: var(--sp-2) 0;
        padding: var(--sp-2) var(--sp-3);
        border-left: 3px solid var(--warn);
        border-radius: var(--radius-sm);
        background: rgb(var(--warn-rgb) / 0.12);
      }
      .conflict p {
        margin: 0 0 var(--sp-2);
      }
      .conflict sl-icon {
        color: var(--warn);
      }
      /* Two columns only when each has room: below a 1180px stage the form and the letter stack
         (audit round 4, S15: at 1024 the recommender card wrapped 2-3 words per line). Stacked, the
         panels read in task order (polish G5, p4-6): Recommenders, Letter, All letters, then the
         Add recommender form. */
      :host {
        container-type: inline-size;
      }
      .col > .panel + .panel {
        margin-top: 0;
      }
      @container (max-width: 1180px) {
        .cols {
          grid-template-columns: minmax(0, 1fr);
        }
        .col {
          display: contents;
        }
        .p-recs {
          order: 1;
        }
        .p-letter {
          order: 2;
        }
        .p-letters {
          order: 3;
        }
        .p-recform {
          order: 4;
        }
      }
      .intro {
        margin: 0 0 var(--sp-4);
        max-width: 90ch;
      }
      .evidence {
        display: grid;
        gap: var(--sp-2);
        max-height: calc(var(--sp-12) * 6);
        overflow: auto;
        padding: var(--sp-2) var(--sp-3);
        border: 1px solid var(--line-2);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .evidence summary {
        font-size: var(--fs-sm);
      }
      .evidence summary .count {
        margin-left: auto;
        color: var(--muted);
        font-weight: var(--fw-regular);
        font-variant-numeric: tabular-nums;
      }
      .evidence .items {
        display: grid;
        gap: var(--sp-1);
        padding-left: var(--sp-5);
      }
      .evidence .check-row {
        align-items: flex-start;
        min-height: 0;
        padding-block: var(--sp-1);
        font-size: var(--fs-sm);
      }
      .evidence .check-row input {
        margin-top: calc(var(--sp-1) / 2);
      }
      .editor {
        display: grid;
        /* A child's min-content (a long unbroken name in a confirm) never widens the editor (no-hidden-text). */
        grid-template-columns: minmax(0, 1fr);
        gap: var(--sp-3);
        margin-top: var(--sp-4);
        padding-top: var(--sp-4);
        border-top: var(--border);
      }
      .preview {
        width: 100%;
        height: calc(var(--sp-12) * 14);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .send-help {
        margin: 0;
        flex-basis: 100%;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .opt-meta {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      /* p4-12: hover is a faint tint; the open letter is an accent border, an inset bar and a tint. */
      .letter-item {
        width: 100%;
        text-align: left;
        cursor: pointer;
        color: var(--text);
        font: inherit;
      }
      .letter-item:hover {
        border-color: var(--line-2);
        background: var(--panel-3);
      }
      .letter-item[aria-current='true'] {
        border-color: var(--accent);
        background: rgb(var(--accent-rgb) / 0.08);
        box-shadow: inset 3px 0 0 var(--accent);
      }
      .letter-item:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      @container (max-width: 1180px) {
        .p-letters {
          order: 4;
        }
        .p-recform {
          order: 5;
        }
      }
    `,
  ];

  private readonly mail = new SignalController(this, outreachStore.state);
  private off: (() => void) | null = null;

  @state() private data: LettersOverview | null = null;
  @state() private bullets: CatalogBullet[] = [];
  @state() private apps: Application[] = [];
  @state() private loadError: ApiError | Error | null = null;

  @state() private form: Record<RecField, string> = { ...EMPTY_FORM };
  @state() private evidence = new Set<string>();
  @state() private editRec: string | null = null;
  @state() private recErrors: Partial<Record<RecField, string>> = {};

  @state() private selRec = '';
  @state() private selApp = '';
  @state() private letterId: string | null = null;
  @state() private edit = { addressee: '', body: '' };
  /** The version (`updated_ms`) the editor's text is based on: sent with a save (harden-assistant H9). */
  private editBase: number | null = null;
  /** A save found the letter changed elsewhere: Reload or Overwrite (harden-assistant H9). */
  @state() private conflict = false;
  @state() private armed: 'approve' | 'send' | null = null;
  @state() private stateText = '';
  @state() private previewSrc: string | null = null;
  /** A preview was rendered for the open letter (the next step moves on, p4-5). */
  @state() private previewed = false;
  /** The evidence groups (roles) shown open; the first, and any with a ticked item, start open. */
  @state() private openGroups = new Set<string>();

  private readonly recBusy = new BusyController(this, 'Save recommender');
  private readonly recRemoveBusy = new BusyController(this, 'Delete recommender');
  private readonly generateBusy = new BusyController(this, 'Draft letter');
  private readonly saveBusy = new BusyController(this, 'Save letter');
  private readonly renderBusy = new BusyController(this, 'Preview PDF');
  private readonly approveBusy = new BusyController(this, 'Approve');
  private readonly sendBusy = new BusyController(this, 'Send for review');
  private readonly deleteBusy = new BusyController(this, 'Delete letter');

  private readonly onAppsChanged = () => void this.load();

  /**
   * An assistant accept or undo changed letters or recommenders (add-assistant 6.2): reload; an open
   * letter without unsaved edits shows the new text (with unsaved edits the assistant held the card).
   */
  private readonly onAssistantChanged = (e: Event) => {
    const areas = (e as CustomEvent<{ areas?: string[] }>).detail?.areas ?? [];
    if (!areas.includes('letters')) return;
    const before = this.letter;
    const clean = !this.unsaved;
    void this.load().then(() => {
      const now = this.letter;
      if (!clean || !now || !before || now.id !== before.id) return;
      if (now.body === before.body && now.addressee === before.addressee && now.status === before.status) return;
      this.edit = { addressee: now.addressee, body: now.body };
      this.armed = null;
      this.previewSrc = null;
      this.previewed = false;
      this.stateText = now.status === 'draft' ? 'Draft: changed with the assistant. Preview it, then mark it approved again once your recommender has seen it.' : statusLabel(now.status);
    });
  };
  private offSandbox: (() => void) | null = null;
  /** Bumped when a tutorial sandbox turns on or off: a load answered from before is dropped. */
  private gen = 0;

  override connectedCallback(): void {
    super.connectedCallback();
    this.setAttribute('data-testid', 'view-letters');
    this.off = outreachStore.subscribe();
    window.addEventListener('hud-applications-changed', this.onAppsChanged);
    window.addEventListener(ASSISTANT_CHANGED, this.onAssistantChanged);
    this.offSandbox = onSandboxChange((on) => this.sandboxChanged(on));
    if (!outreachStore.state.get().data) void outreachStore.refresh();
    void this.load();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.off?.();
    this.offSandbox?.();
    window.removeEventListener('hud-applications-changed', this.onAppsChanged);
    window.removeEventListener(ASSISTANT_CHANGED, this.onAssistantChanged);
    markOnly('letter', null);
    markOnly('recommender', null);
  }

  /** Unsaved edits hold the assistant's cards for that letter or recommender (add-assistant 6.2). */
  protected override updated(changed: PropertyValues<this>): void {
    super.updated(changed);
    // While the text is the saved text, the base follows the saved version; once typed in, it stays.
    if (this.letter && !this.unsaved) this.editBase = this.letter.updated_ms;
    markOnly('letter', this.unsaved ? this.letterId : null);
    markOnly('recommender', this.recUnsaved ? this.editRec : null);
  }

  /** The recommender form differs from the saved recommender it edits. */
  private get recUnsaved(): boolean {
    const r = this.rec(this.editRec ?? undefined);
    if (!r) return false;
    const f = this.form;
    const same = f.name === r.name && f.email === r.email && f.title === r.title && f.org === r.org && f.relationship === r.relationship && f.known_since === r.known_since && f.notes === r.notes;
    return !same || this.evidence.size !== r.evidence.length || r.evidence.some((x) => !this.evidence.has(x));
  }

  /**
   * A tutorial's sandbox turned on or off (design D28): forget everything shown from the other
   * side (letters, recommenders, the evidence bullets, the form) and load again.
   */
  private keptAside: { form: Record<RecField, string>; evidence: Set<string>; editRec: string | null; selRec: string; selApp: string; letterId: string | null; edit: { addressee: string; body: string } } | null = null;

  private sandboxChanged(on: boolean): void {
    // Your own unsaved work (the recommender form, an open letter's edits) is kept aside and put back.
    if (on && !this.keptAside) {
      this.keptAside = { form: { ...this.form }, evidence: new Set(this.evidence), editRec: this.editRec, selRec: this.selRec, selApp: this.selApp, letterId: this.letterId, edit: { ...this.edit } };
    }
    const back = on ? null : this.keptAside;
    if (!on) this.keptAside = null;
    this.gen++;
    this.closeLetter();
    this.fillForm(null);
    this.data = null;
    this.bullets = [];
    this.apps = [];
    this.selRec = '';
    this.selApp = '';
    this.stateText = '';
    this.loadError = null;
    for (const b of [this.recBusy, this.recRemoveBusy, this.generateBusy, this.saveBusy, this.renderBusy, this.approveBusy, this.sendBusy, this.deleteBusy]) b.clear();
    void this.load().then(() => {
      if (back) this.putBack(back);
    });
  }

  private putBack(back: NonNullable<HudStageLetters['keptAside']>): void {
    const d = this.data;
    if (!d) return;
    this.form = back.form;
    this.evidence = back.evidence;
    this.editRec = back.editRec && d.recommenders.some((r) => r.id === back.editRec) ? back.editRec : null;
    if (d.recommenders.some((r) => r.id === back.selRec)) this.selRec = back.selRec;
    if (!back.selApp || this.apps.some((a) => a.id === back.selApp)) this.selApp = back.selApp;
    if (back.letterId && d.letters.some((l) => l.id === back.letterId)) {
      this.openLetter(back.letterId);
      this.edit = back.edit;
    }
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('route')) this.pendingLink = lettersRoute(this.route) ?? this.pendingLink;
    if (changed.has('route') && changed.get('route') !== undefined) void this.load();
  }

  /** A deep link `#/letters/letter/{id}[/approve]` waiting for the letters to load (add-documents-library D8). */
  private pendingLink: { id: string; approve: boolean } | null = null;

  /**
   * Open the linked letter with focus on the panel heading; `/approve` then focuses Approve without
   * arming its confirm. The hash goes back to `#letters`, so reload and Back behave.
   */
  private applyLink(): void {
    const link = this.pendingLink;
    const d = this.data;
    if (!link || !d) return;
    this.pendingLink = null;
    replaceHash('#letters');
    const l = d.letters.find((x) => x.id === link.id);
    if (!l) {
      toasts.show({ message: 'That letter no longer exists', variant: 'error', key: 'deep-link' });
      return;
    }
    this.openLetter(l.id, 'heading');
    // Registered after openLetter's own heading focus, so it runs after it.
    if (link.approve && l.status !== 'approved') void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>('[data-testid="letter-approve"]')?.focus({ preventScroll: false }));
  }

  private async load(): Promise<void> {
    const gen = this.gen;
    try {
      const [data, bullets, apps] = await Promise.all([lettersApi.overview(), this.bullets.length ? Promise.resolve(this.bullets) : lettersApi.bullets(), lettersApi.applications()]);
      if (gen !== this.gen) return;
      this.data = data;
      if (!this.bullets.length && bullets.length) this.openGroups = this.defaultOpenGroups(bullets, this.evidence);
      this.bullets = bullets;
      // In a tutorial the overview carries its demo applications: the real ones are never shown.
      this.apps = data.demo_apps ?? apps;
      this.loadError = null;
      if (!data.recommenders.some((r) => r.id === this.selRec)) this.selRec = data.recommenders[0]?.id ?? '';
      if (this.selApp && !apps.some((a) => a.id === this.selApp)) this.selApp = '';
      if (this.letterId && !data.letters.some((l) => l.id === this.letterId)) this.closeLetter();
      this.applyLink();
    } catch (e) {
      if (gen !== this.gen || isAbort(e)) return;
      this.loadError = e instanceof Error ? e : new Error(String(e));
    }
  }

  private get letter(): Letter | undefined {
    return this.letterId ? this.data?.letters.find((l) => l.id === this.letterId) : undefined;
  }

  private rec(id: string | undefined): Recommender | undefined {
    return id ? this.data?.recommenders.find((r) => r.id === id) : undefined;
  }

  private focusSel(sel: string): void {
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(sel)?.focus());
  }

  // ------------------------------------------------------------------ recommenders

  private fillForm(r: Recommender | null): void {
    this.form = r ? { name: r.name, email: r.email, title: r.title, org: r.org, relationship: r.relationship, known_since: r.known_since, notes: r.notes } : { ...EMPTY_FORM };
    this.evidence = new Set(r ? r.evidence : []);
    this.openGroups = this.defaultOpenGroups(this.bullets, this.evidence);
    this.editRec = r ? r.id : null;
    this.recErrors = {};
    this.recBusy.clear();
    if (r) this.focusSel('#rec-name');
  }

  /** The first role and every role with a ticked item start open (p4-7). */
  private defaultOpenGroups(bullets: readonly CatalogBullet[], ticked: ReadonlySet<string>): Set<string> {
    return new Set(
      evidenceGroups(bullets)
        .filter((g, i) => i === 0 || g.items.some((b) => ticked.has(b.id)))
        .map((g) => g.section),
    );
  }

  private saveRec(): void {
    const f = this.form;
    // The server's own rules, checked first: a refusal names its field, with no request and no Retry.
    const errors = validateRecommender(f);
    this.recErrors = errors;
    const first = Object.keys(errors)[0] as RecField | undefined;
    if (first) {
      this.recBusy.clear();
      this.focusSel(`#rec-${first}`);
      announce(`Can't save yet: ${Object.keys(errors).length} field${Object.keys(errors).length === 1 ? '' : 's'} to fix.`);
      return;
    }
    const body: RecommenderInput = { ...f, evidence: [...this.evidence] };
    const editing = this.editRec;
    void this.recBusy.run(async (signal) => {
      let r: Recommender;
      try {
        r = editing ? await lettersApi.updateRecommender(editing, body, { signal }) : await lettersApi.addRecommender(body, { signal });
      } catch (e) {
        // A field the server still refuses goes on that field (no Retry: retrying would fail the same way).
        const fe = e instanceof ApiError && e.status === 400 ? serverFieldError(e.message) : null;
        if (!fe) throw e;
        this.recErrors = { [fe.field]: `${fe.message.charAt(0).toUpperCase()}${fe.message.slice(1)}.` };
        this.focusSel(`#rec-${fe.field}`);
        announce(`Can't save yet: ${fe.message}`);
        return;
      }
      announce(`Saved ${r.name}. Selected for the next letter.`);
      this.fillForm(null);
      await this.load();
      this.selRec = r.id;
      await this.updateComplete;
      tutorialSignal('letters:recommender-saved');
    });
  }

  private removeRec(r: Recommender): void {
    void this.recRemoveBusy.run(async (signal) => {
      await lettersApi.removeRecommender(r.id, { signal });
      if (this.letter?.recommender_id === r.id) this.closeLetter();
      if (this.editRec === r.id) this.fillForm(null);
      await this.load();
      announce(`Deleted ${r.name} and their letters`);
    });
  }

  // ------------------------------------------------------------------ letters

  private generate(): void {
    const recId = this.selRec;
    if (!recId || !this.data) return;
    const appId = this.selApp || null;
    const existing = existingLetter(this.data.letters, recId, appId);
    if (existing) {
      this.openLetter(existing.id, 'heading');
      announce(`Opened the existing letter for this recommender and job (no duplicate created). ${statusSpeech(existing)}`);
      void this.updateComplete.then(() => tutorialSignal('letters:generated'));
      return;
    }
    void this.generateBusy.run(async (signal) => {
      const l = await lettersApi.generate({ recommender_id: recId, app_id: appId }, { signal });
      await this.load();
      this.openLetter(l.id, 'heading');
      announce(`Letter drafted. ${statusSpeech(l)}`);
      await this.updateComplete;
      tutorialSignal('letters:generated');
    });
  }

  /**
   * Open a letter in the editor. `heading` (round 13, b5-3: after Draft letter or Open draft): focus
   * the panel's heading, which carries the status pill, and scroll the panel to its top, so the
   * status is read first and in view (as the generator's a5-3 fix); otherwise focus the text.
   */
  private openLetter(id: string, focus: 'body' | 'heading' = 'body'): void {
    const l = this.data?.letters.find((x) => x.id === id);
    if (!l) return;
    this.letterId = id;
    this.edit = { addressee: l.addressee, body: l.body };
    this.editBase = l.updated_ms;
    this.conflict = false;
    this.armed = null;
    this.previewSrc = null;
    this.previewed = false;
    this.selRec = l.recommender_id;
    this.selApp = l.app_id ?? '';
    setAssistantItem({ kind: 'letter', id: l.id, label: letterTitle(l, this.data?.recommenders ?? [], this.apps) });
    this.stateText = l.status === 'approved' ? `Approved ${ago(l.approved_ms)}` : l.status === 'sent_for_review' ? `Sent for review ${ago(l.sent_for_review_ms)}` : 'Draft';
    for (const b of [this.saveBusy, this.renderBusy, this.approveBusy, this.sendBusy, this.deleteBusy]) b.clear();
    if (focus === 'body') {
      this.focusSel('#letter-body');
      return;
    }
    void this.updateComplete.then(() => {
      this.renderRoot.querySelector<HTMLElement>('#letter-panel')?.scrollIntoView?.({ block: 'start' });
      this.renderRoot.querySelector<HTMLElement>('#h-letter')?.focus({ preventScroll: true });
    });
  }

  private closeLetter(): void {
    if (this.letterId) setAssistantItem(null);
    this.letterId = null;
    this.armed = null;
    this.previewSrc = null;
    this.previewed = false;
  }

  private async saveNow(signal: AbortSignal): Promise<void> {
    const id = this.letterId;
    if (!id) return;
    let l: Letter;
    try {
      l = await lettersApi.edit(id, { ...this.edit, version: this.editBase ?? undefined }, { signal });
    } catch (e) {
      // Saved elsewhere since this text was opened (another tab, the assistant): never overwrite it
      // silently (harden-assistant H9). The text stays; Reload or Overwrite decides.
      if (e instanceof ApiError && e.status === 409) {
        this.conflict = true;
        await this.updateComplete;
        this.renderRoot.querySelector<HTMLElement>('[data-testid="letter-conflict"]')?.focus();
      }
      throw e;
    }
    this.conflict = false;
    this.editBase = l.updated_ms;
    await this.load();
    this.stateText = l.status === 'draft' ? 'Saved (draft)' : 'Saved';
  }

  private save(): void {
    void this.saveBusy.run(async (signal) => {
      try {
        await this.saveNow(signal);
      } catch (e) {
        // The conflict box says it, with its two ways on.
        if (this.conflict) return;
        throw e;
      }
      announce('Letter saved');
    });
  }

  /** Conflict: keep this text and save it over the version saved elsewhere. */
  private async overwrite(): Promise<void> {
    await this.load();
    const l = this.letter;
    if (!l) return;
    this.editBase = l.updated_ms;
    this.conflict = false;
    this.save();
  }

  /** Conflict: drop this text and show the saved version. */
  private async reloadSaved(): Promise<void> {
    await this.load();
    const l = this.letter;
    if (!l) return;
    this.edit = { addressee: l.addressee, body: l.body };
    this.editBase = l.updated_ms;
    this.conflict = false;
    this.saveBusy.clear();
    this.stateText = statusLabel(l.status);
    announce('Reloaded the saved letter; your edits were discarded.');
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>('#letter-body')?.focus();
  }

  private renderConflict() {
    if (!this.conflict) return nothing;
    return html`<div class="conflict" role="alert" tabindex="-1" data-testid="letter-conflict">
      <p><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon> This letter changed since you opened it (in another tab or with the assistant). Your text is still here, not saved.</p>
      <div class="actions">
        <button type="button" class="btn sm warning" data-testid="letter-conflict-overwrite" @click=${() => void this.overwrite()}><sl-icon name="floppy" aria-hidden="true"></sl-icon>Overwrite with my text</button>
        <button type="button" class="btn sm" data-testid="letter-conflict-reload" @click=${() => void this.reloadSaved()}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Discard my edits and reload</button>
      </div>
    </div>`;
  }

  private async renderNow(signal: AbortSignal): Promise<void> {
    const id = this.letterId;
    if (!id) return;
    this.stateText = 'Rendering PDF…';
    const r = await lettersApi.render(id, localLetterDate(), { signal });
    this.previewed = true;
    if (r.tutorial) {
      // A tutorial builds no PDF: say what the real preview would show instead of a broken frame.
      this.previewSrc = null;
      this.stateText = `${renderStateText(r.watermarked)} · tutorial: no PDF is built, the real one opens here`;
    } else {
      this.previewSrc = `/letters/${encodeURIComponent(id)}/pdf?v=${Date.now()}`;
      this.stateText = renderStateText(r.watermarked);
    }
    await this.load();
  }

  private preview(): void {
    void this.renderBusy.run(async (signal) => {
      await this.saveNow(signal);
      await this.renderNow(signal);
      announce(this.stateText);
      await this.updateComplete;
      tutorialSignal('letters:rendered');
    });
  }

  /** Arm one confirm (the other disarms): save the text first, so the confirm covers what is shown. */
  private arm(which: 'approve' | 'send'): void {
    this.armed = null;
    void this.saveBusy.run(async (signal) => {
      await this.saveNow(signal);
      this.armed = which;
      announce(which === 'approve' ? 'Confirm the approval' : 'Confirm to send');
      this.focusSel(`[data-testid="letter-${which}-confirm"]`);
    });
  }

  private disarm(): void {
    const which = this.armed;
    this.armed = null;
    this.approveBusy.clear();
    this.sendBusy.clear();
    if (which) this.focusSel(`[data-testid="letter-${which}"]`);
  }

  private approve(): void {
    const l = this.letter;
    if (!l) return;
    const version = l.updated_ms;
    void this.approveBusy.run(async (signal) => {
      const approved = await lettersApi.approve(l.id, version, { signal });
      this.armed = null;
      await this.load();
      if (approved.tutorial) {
        toasts.show({ message: 'Tutorial dry run: the demo letter shows Approved. Nothing was approved for real.', variant: 'ok', key: 'letter' });
        announce('Tutorial dry run: the demo letter shows Approved');
      } else {
        toasts.show({ message: 'Approved. The PDF is now final (no watermark)', variant: 'ok', key: 'letter' });
        announce('Letter approved');
      }
      await this.renderNow(signal);
      await this.updateComplete;
      tutorialSignal('letters:approved');
    });
  }

  private sendForReview(): void {
    const l = this.letter;
    if (!l) return;
    void this.sendBusy.run(async (signal) => {
      const sent = await lettersApi.sendForReview(l.id, localLetterDate(), { signal });
      this.armed = null;
      await this.load();
      if (sent.tutorial) {
        this.stateText = 'Sent for review (tutorial: nothing was sent)';
        announce('Tutorial dry run: the demo letter shows as sent for review. Nothing was sent.');
      } else {
        this.stateText = 'Sent for review just now';
        toasts.show({ message: 'Draft sent for review', variant: 'ok', key: 'letter' });
        announce('Draft sent for review');
      }
      await this.updateComplete;
      tutorialSignal('letters:sent');
    });
  }

  private deleteLetter(): void {
    const id = this.letterId;
    if (!id) return;
    void this.deleteBusy.run(async (signal) => {
      await lettersApi.remove(id, { signal });
      this.closeLetter();
      await this.load();
      announce('Letter deleted');
    });
  }

  // ------------------------------------------------------------------ render

  private renderRecommenders(d: LettersOverview) {
    return html`<section class="panel p-recs" aria-labelledby="h-recs">
      <header class="panel-head"><h2 class="panel-title" id="h-recs">Recommenders</h2></header>
      <div class="list rows" data-testid="recommenders">
        ${d.recommenders.length
          ? d.recommenders.map((r) => {
              const n = d.letters.filter((l) => l.recommender_id === r.id).length;
              const meta = recommenderMeta(r);
              return html`<div class="item split" data-rec-id=${r.id}>
                <div class="who">
                  <span class="grow"><b>${r.name}</b>${recommenderHeadline(r) ? ` · ${recommenderHeadline(r)}` : ''} ${tutorialChip(r, 'recommender')}</span>
                  <span class="grow muted">${meta ? html`${meta} · ` : nothing}${r.evidence.length} evidence · ${n} letter${n === 1 ? '' : 's'}</span>
                </div>
                <span class="row-acts">
                  <button type="button" class="btn sm" aria-label="Edit ${r.name}" @click=${() => this.fillForm(r)}><sl-icon name="pencil" aria-hidden="true"></sl-icon>Edit</button>
                  <hud-confirm-delete size="sm" icon-only item="${r.name} and their letters" @hud-confirm=${() => this.removeRec(r)}></hud-confirm-delete>
                </span>
              </div>`;
            })
          : d.letters.length
            ? html`<p class="empty">No recommenders yet. Add someone who saw your work first-hand with the Add recommender form.</p>`
            : html`<hud-state data-testid="letters-empty" heading=${EMPTY.letters.heading} message=${EMPTY.letters.message}>
                <button slot="action" type="button" class="btn" @click=${() => this.renderRoot.querySelector<HTMLInputElement>('#rec-name')?.focus()}>
                  <sl-icon name="person-plus" aria-hidden="true"></sl-icon>${EMPTY.letters.cta}
                </button>
              </hud-state>`}
      </div>
      ${this.recRemoveBusy.error ? html`<hud-error variant="banner" no-retry heading=${this.recRemoveBusy.error}></hud-error>` : nothing}
    </section>`;
  }

  private renderField(f: { key: RecField; label: string; placeholder: string; type?: string }) {
    const err = this.recErrors[f.key];
    return html`<div class="field">
      <label class="field-label" for="rec-${f.key}">${f.label} <span class="req" aria-hidden="true">*</span></label>
      <input
        id="rec-${f.key}"
        data-testid=${TESTID[f.key]}
        data-tutorial="letters-rec-${f.key}"
        type=${f.type ?? 'text'}
        placeholder=${f.placeholder}
        .value=${this.form[f.key]}
        aria-required="true"
        aria-invalid=${err ? 'true' : 'false'}
        aria-describedby=${err ? `rec-${f.key}-error` : nothing}
        @input=${(e: Event) => {
          this.form = { ...this.form, [f.key]: (e.target as HTMLInputElement).value };
          if (err) this.recErrors = { ...this.recErrors, [f.key]: '' };
        }}
      />
      ${err ? html`<p class="field-error" id="rec-${f.key}-error">${err}</p>` : nothing}
    </div>`;
  }

  private renderRecForm(d: LettersOverview) {
    const editing = this.rec(this.editRec ?? undefined);
    // One primary on the stage (p4-9): Save is the call to action only while there is no
    // recommender yet or one is being edited; otherwise Draft letter (or the editor's next step) is.
    const primary = !d.recommenders.length || !!editing;
    return html`<section class="panel p-recform" aria-labelledby="h-recform">
      <header class="panel-head"><h2 class="panel-title" id="h-recform">${editing ? `Edit ${editing.name}` : 'Add recommender'}</h2></header>
      <p class="hint" id="rec-required-hint"><span class="req" aria-hidden="true">*</span> Required. The server needs every field except your notes.</p>
      <form
        autocomplete="off"
        novalidate
        @submit=${(e: Event) => {
          e.preventDefault();
          this.saveRec();
        }}
      >
        <div class="row">${FIELDS.slice(0, 2).map((f) => this.renderField(f))}</div>
        <div class="row">${FIELDS.slice(2, 4).map((f) => this.renderField(f))}</div>
        <div class="row">${FIELDS.slice(4, 6).map((f) => this.renderField(f))}</div>
        <div class="field">
          <label class="field-label" for="rec-notes">Your notes <span class="opt">(optional)</span></label>
          <textarea
            id="rec-notes"
            data-size="sm"
            data-testid="rec-notes"
            .value=${this.form.notes}
            aria-invalid=${this.recErrors.notes ? 'true' : 'false'}
            aria-describedby=${this.recErrors.notes ? 'rec-notes-error rec-notes-help' : 'rec-notes-help'}
            @input=${(e: Event) => {
              this.form = { ...this.form, notes: (e.target as HTMLTextAreaElement).value };
              if (this.recErrors.notes) this.recErrors = { ...this.recErrors, notes: '' };
            }}
          ></textarea>
          ${this.recErrors.notes ? html`<p class="field-error" id="rec-notes-error">${this.recErrors.notes}</p>` : nothing}
          <p class="field-help" id="rec-notes-help">True things they saw; used verbatim.</p>
        </div>
        <fieldset>
          <legend>Work they witnessed first-hand</legend>
          <div class="evidence" data-testid="evidence">
            ${evidenceGroups(this.bullets).map((g) => {
              const picked = g.items.filter((b) => this.evidence.has(b.id)).length;
              return html`<details
                class="disclosure"
                .open=${this.openGroups.has(g.section)}
                @toggle=${(e: Event) => {
                  const open = (e.target as HTMLDetailsElement).open;
                  if (open === this.openGroups.has(g.section)) return;
                  const next = new Set(this.openGroups);
                  if (open) next.add(g.section);
                  else next.delete(g.section);
                  this.openGroups = next;
                }}
              >
                <summary>${g.section}<span class="count">${picked} of ${g.items.length}</span></summary>
                <div class="items">
                  ${g.items.map(
                    (b) => html`<label class="check-row">
                      <input
                        type="checkbox"
                        class="check"
                        data-tutorial=${b.id === this.bullets[0]?.id ? 'rec-evidence' : nothing}
                        .value=${b.id}
                        .checked=${this.evidence.has(b.id)}
                        @change=${(e: Event) => {
                          const next = new Set(this.evidence);
                          if ((e.target as HTMLInputElement).checked) next.add(b.id);
                          else next.delete(b.id);
                          this.evidence = next;
                        }}
                      />
                      <span>${b.text}</span>
                    </label>`,
                  )}
                </div>
              </details>`;
            })}
          </div>
        </fieldset>
        <div class="actions">
          ${busyButton(this.recBusy, { testid: 'rec-save', label: editing ? 'Save changes' : 'Save recommender', busyLabel: 'Saving…', variant: primary ? 'primary' : 'secondary', icon: 'person-plus', onRun: () => this.saveRec() })}
          ${editing ? html`<button type="button" class="btn ghost" data-testid="rec-cancel" @click=${() => this.fillForm(null)}>Cancel edit</button>` : nothing}
        </div>
        <button type="submit" hidden tabindex="-1" aria-hidden="true"></button>
      </form>
    </section>`;
  }

  private renderConfirm() {
    const l = this.letter!;
    const r = this.rec(l.recommender_id);
    const approving = this.armed === 'approve';
    return html`<div
      class="confirm-row"
      @keydown=${(e: KeyboardEvent) => {
        if (e.key === 'Escape' && !this.approveBusy.busy && !this.sendBusy.busy) {
          e.stopPropagation();
          this.disarm();
        }
      }}
    >
      <span class="confirm-q">${approving ? 'Approve this exact text?' : 'Send the draft for review?'}</span>
      <span class="confirm-acts">
      <button type="button" class="btn ghost" data-testid="letter-cancel" ?disabled=${this.approveBusy.busy || this.sendBusy.busy} @click=${() => this.disarm()}>Cancel</button>
      ${approving
        ? busyButton(this.approveBusy, { testid: 'letter-approve-confirm', label: confirmLabel(approveConfirmParts(r)), busyLabel: 'Approving…', variant: 'success solid', icon: 'patch-check', retry: false, onRun: () => this.approve() })
        : busyButton(this.sendBusy, { testid: 'letter-send-confirm', label: confirmLabel(reviewConfirmParts(r)), busyLabel: 'Sending…', variant: 'primary', icon: 'send-check', retry: false, onRun: () => this.sendForReview() })}
      </span>
    </div>`;
  }

  /** Unsaved edits: the assistant holds its cards for this letter until they are saved (add-assistant 6.2). */
  private get unsaved(): boolean {
    const l = this.letter;
    return !!l && (this.edit.body !== l.body || this.edit.addressee !== l.addressee);
  }

  private renderEditor(l: Letter) {
    const r = this.rec(l.recommender_id);
    const mail = this.mail.value.data?.settings;
    const canSend = !!mail?.configured;
    // One primary, the next step (p4-5): Preview PDF, then Send for review (or Mark approved), then Open PDF.
    const next: LetterStep = letterNextStep({ status: l.status, previewed: this.previewed, canSend });
    // While a confirm is armed, it is the primary.
    const v = (step: LetterStep) => (!this.armed && step === next ? 'primary' : '');
    return html`<div class="editor">
      <div class="field">
        <label class="field-label" for="letter-addressee">Addressee</label>
        <input
          id="letter-addressee"
          data-testid="letter-addressee"
          maxlength="200"
          .value=${this.edit.addressee}
          @input=${(e: Event) => {
            this.edit = { ...this.edit, addressee: (e.target as HTMLInputElement).value };
            this.armed = null;
          }}
        />
      </div>
      <div class="field">
        <label class="field-label" for="letter-body">Letter</label>
        <textarea
          id="letter-body"
          data-size="lg"
          data-testid="letter-body"
          data-tutorial="letters-body"
          .value=${this.edit.body}
          @input=${(e: Event) => {
            this.edit = { ...this.edit, body: (e.target as HTMLTextAreaElement).value };
            this.armed = null;
          }}
        ></textarea>
      </div>
      ${this.renderConflict()}
      <div class="actions">
        ${busyButton(this.saveBusy, { testid: 'letter-save', label: 'Save', busyLabel: 'Saving…', icon: 'floppy', onRun: () => this.save() })}
        ${busyButton(this.renderBusy, { testid: 'letter-render', label: 'Preview PDF', busyLabel: 'Rendering…', icon: 'file-earmark-pdf', variant: v('render') ? 'primary' : 'secondary', cancellable: true, onRun: () => this.preview() })}
        <hud-copy-button
          data-testid="letter-copy"
          item-title="Recommendation from ${r?.name || 'the recommender'}"
          draft=${l.status === 'approved' ? '' : 'approval'}
          suffix=${this.edit.body !== l.body ? COPY_TEXTS.unsavedSuffix : ''}
          select-target="#letter-body"
          .text=${this.edit.body}
        ></hud-copy-button>
        ${this.previewSrc
          ? html`<a class="btn ${v('download')}" data-testid="letter-download" href=${this.previewSrc} target="_blank" rel="noopener"><sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>Open PDF</a>`
          : nothing}
      </div>
      <div class="actions">
        ${l.status === 'approved'
          ? nothing
          : html`<button type="button" class="btn ${v('approve')}" data-testid="letter-approve" data-tutorial="letters-approve" ?hidden=${this.armed === 'approve'} @click=${() => this.arm('approve')}>
              <sl-icon name="patch-check" aria-hidden="true"></sl-icon>Mark approved…
            </button>`}
        <button
          type="button"
          class="btn ${v('send')}"
          data-testid="letter-send"
          data-tutorial="letters-send"
          ?hidden=${this.armed === 'send'}
          aria-disabled=${canSend ? 'false' : 'true'}
          aria-describedby=${canSend ? nothing : 'letter-send-help'}
          title=${canSend ? `Email a DRAFT copy to ${r?.email ?? 'the recommender'} for review (asks you to confirm first)` : 'Connect Gmail first (Settings → Connections)'}
          @click=${() => canSend && this.arm('send')}
        >
          <sl-icon name="send" aria-hidden="true"></sl-icon>Send for review…
        </button>
        <hud-confirm-delete class="push" variant="outline" data-testid="letter-delete" item="letter for ${r?.name ?? 'recommender'}" @hud-confirm=${() => this.deleteLetter()}></hud-confirm-delete>
        ${this.armed ? this.renderConfirm() : nothing}
        ${canSend
          ? nothing
          : html`<p class="send-help" id="letter-send-help" data-testid="letter-send-help">
              Connect Gmail first to send a draft for review: <a href="#settings-connections-gmail">Settings → Connections</a>.
            </p>`}
      </div>
      ${this.deleteBusy.error ? html`<hud-error variant="banner" no-retry heading=${this.deleteBusy.error}></hud-error>` : nothing}
      <p class="state" data-testid="letter-state" role="status">${this.stateText}</p>
      <iframe class="preview" data-testid="letter-preview" title="Letter PDF preview" src=${this.previewSrc ? `${this.previewSrc}#view=FitH&navpanes=0` : 'about:blank'} ?hidden=${!this.previewSrc}></iframe>
    </div>`;
  }

  private renderLetterPanel(d: LettersOverview) {
    const l = this.letter;
    const existing = this.selRec ? existingLetter(d.letters, this.selRec, this.selApp || null) : undefined;
    const g = generateAction({ hasRecommenders: d.recommenders.length > 0, existing, editorOpen: !!l });
    return html`<section class="panel p-letter" id="letter-panel" aria-labelledby="h-letter">
      <header class="panel-head">
        <h2 class="panel-title" id="h-letter" tabindex="-1">Letter ${l ? html`<sl-badge class="status-badge" data-testid="letter-status" variant=${statusVariant(l.status)} pill>${statusLabel(l.status)}</sl-badge>` : nothing}</h2>
      </header>
      <div class="row">
        <div class="field">
          <sl-select
            id="letter-rec"
            label="Recommender"
            data-testid="letter-rec"
            hoist
            placeholder="Add a recommender first"
            title=${this.rec(this.selRec)?.name || nothing}
            ?disabled=${!d.recommenders.length}
            .value=${this.selRec}
            @sl-change=${(e: Event) => (this.selRec = (e.target as HTMLElement & { value: string }).value)}
          >
            ${d.recommenders.map((r) => html`<sl-option value=${r.id}>${r.name}${r.org.trim() ? html`<span slot="suffix" class="opt-meta">${r.org}</span>` : nothing}</sl-option>`)}
          </sl-select>
        </div>
        <div class="field">
          <sl-select
            id="letter-app"
            label="For"
            data-testid="letter-app"
            hoist
            title=${(this.selApp ? this.apps.find((a) => a.id === this.selApp)?.job : GENERAL_LABEL) || nothing}
            .value=${this.selApp || GENERAL}
            @sl-change=${(e: Event) => {
              const v = (e.target as HTMLElement & { value: string }).value;
              this.selApp = v === GENERAL ? '' : v;
            }}
          >
            <sl-option value=${GENERAL}>${GENERAL_LABEL}</sl-option>
            ${this.apps.map((a) => html`<sl-option value=${a.id}>${a.job}<span slot="suffix" class="opt-meta">${a.status}</span></sl-option>`)}
          </sl-select>
        </div>
      </div>
      <div class="actions">
        ${busyButton(this.generateBusy, {
          testid: 'letter-generate',
          label: g.label,
          busyLabel: 'Drafting…',
          variant: g.primary ? 'primary' : 'secondary',
          icon: g.label === 'Open draft' ? 'pencil-square' : 'pencil',
          disabled: g.disabled,
          title: g.title,
          onRun: () => this.generate(),
        })}
      </div>
      ${l ? this.renderEditor(l) : nothing}
    </section>`;
  }

  private renderLetters(d: LettersOverview) {
    return html`<section class="panel p-letters" aria-labelledby="h-letters">
      <header class="panel-head"><h2 class="panel-title" id="h-letters">All letters</h2></header>
      <div class="list" data-testid="letters-list">
        ${d.letters.length
          ? d.letters.map(
              (l) => html`<button type="button" class="item letter-item" data-letter-id=${l.id} aria-current=${l.id === this.letterId ? 'true' : 'false'} @click=${() => this.openLetter(l.id)}>
                <span class="line"
                  ><span class="grow">${letterTitle(l, d.recommenders, this.apps)} ${tutorialChip(l, 'letter')}</span
                  ><sl-badge class="status-badge" variant=${statusVariant(l.status)} pill>${statusLabel(l.status)}</sl-badge></span
                >
                <span class="muted">updated ${ago(l.updated_ms)}${l.polished ? ' · polished' : ''}</span>
              </button>`,
            )
          : html`<p class="empty">No letters yet. Pick a recommender and press Draft letter.</p>`}
      </div>
    </section>`;
  }

  /**
   * One stable outer template: the heading, Learn this and the nudge are never re-created when the
   * body switches between loading, error and content (a tutorial's sandbox reloads the data), so
   * focus can return to Learn this when a tutorial ends.
   */
  override render() {
    return html`<div class="stage-head"><h1 tabindex="-1">Letters</h1><hud-learn-this area="letters"></hud-learn-this></div>
      <hud-tutorial-nudge area="letters"></hud-tutorial-nudge>
      ${this.renderBody()}`;
  }

  private renderBody() {
    const d = this.data;
    if (!d) {
      if (this.loadError) {
        const msg = this.loadError instanceof ApiError && this.loadError.status === 404 ? 'Letters are not enabled on this server.' : this.loadError.message;
        return html`<hud-error variant="block" heading="Couldn't load letters" message=${msg} @hud-retry=${() => void this.load()}></hud-error>`;
      }
      return html`<hud-state kind="loading" heading="Loading letters…"></hud-state>`;
    }
    return html`
      <p class="hint intro">
        Letters are drafts for your recommender to edit and sign.<hud-info-tip
          label="About letters"
          text="Letters are drafts for your recommender to edit and sign. PDFs say DRAFT until you confirm they approved the exact text. Signatures are never generated, and every sentence comes from your profile and their notes."
        ></hud-info-tip>
      </p>
      ${this.loadError
        ? html`<hud-error class="refresh-error" variant="banner" heading="Couldn't refresh letters" message=${this.loadError.message} note="Showing what was loaded before." @hud-retry=${() => void this.load()}></hud-error>`
        : nothing}
      <div class="cols">
        <div class="col">${this.renderRecommenders(d)} ${this.renderRecForm(d)}</div>
        <div class="col">${this.renderLetterPanel(d)} ${this.renderLetters(d)}</div>
      </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-stage-letters': HudStageLetters;
  }
}
