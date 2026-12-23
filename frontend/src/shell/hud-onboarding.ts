import { LitElement, html, nothing, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { api, ApiError, isAbort, type Account, type ApplyResponse, type BasicsInput, type FieldError, type ImportDoc, type SourcesDoc, type SourcesInput } from '../api';
import { account, saveAccount } from '../lib/account';
import { onSandboxChange } from '../lib/sandbox-events';
import { announce } from '../lib/announce';
import { breakable, isTemplateValue, validateHeadline, validateLocation, validatePhone } from '../sources/basics-model';
import { acceptedIds, buildApplyRequest, defaultTicks, entriesText, entryCount, stepOneTyped } from '../sources/import-model';
import { KIND_LABELS, LINK_KINDS, changedLinkCount, cloneDraft, draftFromSources, emptyDraft, sameLinks, toLinksInput, typedLinkCount, type LinksDraft } from '../sources/links-model';
import { adoptSourcesStyles } from '../sources/styles';
import type { HudImportReview } from '../sources/hud-import-review';
import type { HudLinkFields } from '../sources/hud-link-fields';
import type { HudResumeDrop } from '../sources/hud-resume-drop';
import '../components/hud-error';
import '../components/hud-state';
import '../components/hud-chip';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';
import { DEMO_PERSON } from '../tutorials/demo-data/sources';
import { sandbox } from '../tutorials/sandbox';
import { tutorialSignal } from '../tutorials/signals';
import {
  STEPS,
  TOTAL_STEPS,
  canSkipDirect,
  clearSession,
  clearSkip,
  firstStep,
  loadSession,
  nextStep,
  prevStep,
  recordSkip,
  saveSession,
  skipQuestion,
  stepAnnouncement,
  stepNumber,
  stepTitle,
  validateAccount,
  type SkipId,
  type StepId,
  type WizardMode,
  type WizardSession,
} from './onboarding-model';
import { setupDismissed } from '../lib/account';
import { adoptSetupStyles } from './setup-styles';
import { emptyAiDraft, emptyBrowserDraft, emptyGmailDraft, type AiDraft, type BrowserDraft, type GmailDraft, type ReadyNext } from './onboarding-drafts';
import type { OnboardingStepAi } from './onboarding-step-ai';
import type { OnboardingStepGmail } from './onboarding-step-gmail';
import type { OnboardingStepBrowser } from './onboarding-step-browser';
import type { OnboardingStepReady } from './onboarding-step-ready';
import type { OnboardingStepWelcome } from './onboarding-step-welcome';
import type { OnboardingFolderImport } from './onboarding-folder-import';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '../components/hud-info-tip';

type AboutKey = 'name' | 'email' | 'phone' | 'location' | 'headline';
const ABOUT_ORDER: readonly AboutKey[] = ['name', 'email', 'phone', 'location', 'headline'];
const fieldsText = (n: number) => `${n} ${n === 1 ? 'field needs' : 'fields need'} attention`;
/** Names compare with spacing collapsed, emails without case (as the server writes them: `profile_sources::plan`). */
const normName = (v: string) => v.trim().replace(/\s+/g, ' ');
const normEmail = (v: string) => v.trim().toLowerCase();
/** The blank profile's stand-ins ("Your Name") are placeholders, not values (w2-3). */
const real = (v: string | null | undefined) => (v && !isTemplateValue(v) ? v : '');
/** Break chances after @ / . (w2-2): an email or a URL wraps between its parts. */
const wrap = (v: string) => breakable(v).map((p) => (p === null ? html`<wbr />` : p));

export type { WizardMode };

/** A step whose body is a step component with a primary of its own. */
type ComponentStep = 'ai' | 'gmail' | 'browser';

/**
 * The step components (Welcome, AI, Gmail, browser, Ready, folder import) are their own chunk,
 * loaded once, the first time the wizard opens. A failed load is retried on the next call.
 */
let stepsChunk: Promise<unknown> | null = null;
const loadStepsChunk = (): Promise<unknown> =>
  (stepsChunk ??= import('./onboarding-steps').catch((e: unknown) => {
    stepsChunk = null;
    throw e;
  }));

/**
 * The first-run setup (desktop-first-run D1; add-onboarding-sources D1-D4, D12, D14, D21): Welcome,
 * then About you → Your resume (with its Review) → Choose your AI → Gmail → Auto-apply browser →
 * Ready, in a native modal `<dialog>` that fills the window in first-run mode (the page behind is
 * inert and focus stays inside). Every step after About you has Skip for now, recorded for the
 * Ready checklist. The Welcome, AI, Gmail, browser and Ready bodies are their own components
 * (`onboarding-step-*`); the footer (Back, Skip for now, one primary) is this element's.
 * `replay-real` (Settings → Account → Run setup again) starts at Your resume and closes with Esc.
 *
 * The three-step core, unchanged:
 *
 * - Step 1's Next saves the account (the server's first-run gate opens); the optional details are
 *   written only by the final Save. Step 2 is optional (links, a resume read on this computer) with
 *   Skip for now. Step 3 lists "From you" and the proposals, and saves everything in one write with
 *   one backup (apply, or PUT /api/profile/sources); Finish when nothing would change.
 * - Every step change moves focus to its title and is announced. Enter in a field is Next.
 *   Esc does nothing in first-run mode (the account is required).
 * - The state survives a reload in this tab (`bm.onboarding.v1`, D3).
 * - Replay mode (D21) opens only in the tutorial sandbox, on the demo person, saves nothing, and
 *   closes with Esc, Close or Finish.
 *
 * Keeps the old surface: the tag, `data-testid="onboarding"`, `show()` and `hud-onboarded` { account }.
 */
@customElement('hud-onboarding')
export class HudOnboarding extends LitElement {
  @property({ attribute: false }) suggested: { name: string; email: string } | null = null;
  @state() private mode: WizardMode = 'first-run';
  @state() private opened = false;
  @state() private step: StepId = 'about';
  @state() private about: Record<AboutKey, string> = { name: '', email: '', phone: '', location: '', headline: '' };
  @state() private errors: Partial<Record<AboutKey, string>> = {};
  @state() private formError = '';
  @state() private savingAccount = false;
  @state() private links: LinksDraft = emptyDraft();
  @state() private initialLinks: LinksDraft = emptyDraft();
  @state() private needsHttps: ReadonlySet<string> = new Set();
  @state() private sources: SourcesDoc | null = null;
  /** Reading the stored links failed: the link fields wait for them, so a save never drops a link it did not know. */
  @state() private sourcesError = '';
  private linksTouched = false;
  private offSandbox: (() => void) | null = null;
  @state() private importDoc: ImportDoc | null = null;
  @state() private importLoad: { id: string; error: string } | null = null;
  @state() private importLoading = false;
  @state() private ticked: ReadonlySet<string> = new Set();
  /** Roles whose title and company the user swapped in the review. */
  @state() private swapped: ReadonlySet<string> = new Set();
  @state() private uploadBusy = false;
  @state() private stepNote = '';
  @state() private asking = false;
  @state() private skipError = '';
  @state() private discarding = false;
  @state() private saving = false;
  @state() private elapsed = 0;
  @state() private saveError: { message: string; details: string[] } | null = null;
  /** The Review's save, with Undo, shown in the dialog until it closes. */
  @state() private saved: { text: string; undo: boolean; error: boolean } | null = null;
  @state() private undoing = false;
  /** The folded links on Your resume were opened (they stay open across Back and Next). */
  @state() private linksOpen = false;
  /** Steps skipped with Skip for now (D1), shown unchecked on Ready. */
  @state() private skipped: SkipId[] = [];
  /** A step component's primary is running (its footer button shows it). */
  @state() private stepBusy = false;
  @state() private finishError = '';
  /** Re-render the footer when a step component's primary changes. */
  @state() private stepTick = 0;
  /** The step components' chunk: loading (a loader in the body), failed (an error with Retry), or in. */
  @state() private steps: 'loading' | 'error' | 'ready' = 'loading';
  private aiDraft: AiDraft = emptyAiDraft();
  private gmailDraft: GmailDraft = emptyGmailDraft();
  private browserDraft: BrowserDraft = emptyBrowserDraft();
  private stepCtrl: AbortController | null = null;
  private savedAccount: { name: string; email: string } | null = null;
  private touched = new Set<AboutKey>();
  private saveTimer: ReturnType<typeof setInterval> | null = null;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    adoptSourcesStyles(this);
    adoptSetupStyles(this);
    // The replay belongs to its tutorial: when the sandbox stops (Exit, Esc, Done), it closes, so its
    // drop zone never turns into a real upload.
    this.offSandbox = onSandboxChange((on) => {
      if (!on && this.replay && this.opened) this.closeReplay();
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.stopTimer();
    this.offSandbox?.();
  }

  private get replay(): boolean {
    return this.mode === 'replay';
  }

  /** Run setup again from Settings: real data, Esc closes. */
  private get real(): boolean {
    return this.mode === 'replay-real';
  }

  private get dialog(): HTMLDialogElement | null {
    return this.querySelector('dialog');
  }

  /**
   * Open the wizard. First-run: prefilled from the account or the profile, and resumed from this
   * tab's session. Replay (the tutorial): only while the sandbox is on, on the demo person.
   * Resolves to whether it opened.
   */
  async show(opts: { mode?: WizardMode; step?: StepId } = {}): Promise<boolean> {
    const mode = opts.mode ?? 'first-run';
    if (mode === 'replay' && !sandbox.active.get()) return false;
    if (mode === 'replay-real' && !account.get()) return false;
    this.reset(mode);
    adoptSourcesStyles(this);
    adoptSetupStyles(this);
    const session = mode === 'first-run' ? loadSession() : null;
    if (mode === 'replay') {
      this.about = { ...this.about, name: DEMO_PERSON.name, email: DEMO_PERSON.email };
    } else {
      const acc = account.get();
      if (acc) this.savedAccount = { name: acc.name, email: acc.email };
      this.about = { ...this.about, name: real(acc?.name ?? this.suggested?.name), email: real(acc?.email ?? this.suggested?.email) };
    }
    this.step = mode === 'replay' ? 'about' : firstStep(mode, !!this.savedAccount);
    if (mode === 'replay-real' && opts.step && opts.step !== 'welcome' && opts.step !== 'about') this.step = opts.step;
    if (session) {
      // Without an account only Welcome and About you can show (the gate is still closed).
      this.step = this.savedAccount || session.step === 'welcome' ? session.step : 'welcome';
      this.skipped = [...session.skipped];
      this.about = { ...this.about, ...session.about };
      for (const k of ['phone', 'location', 'headline'] as const) if (session.about[k]) this.touched.add(k);
      this.links = cloneDraft(session.links);
      this.linksTouched = true;
      this.ticked = new Set(session.ticked);
      this.swapped = new Set(session.swapped ?? []);
    }
    this.hidden = false;
    this.opened = true;
    await this.updateComplete;
    this.openDialog();
    void this.loadSources();
    if (session?.import_id) void this.loadImport(session.import_id, new Set(session.ticked));
    await this.loadSteps();
    await this.updateComplete;
    if (this.step === 'about') this.querySelector<HTMLInputElement>('#onboard-name')?.focus();
    else this.focusTitle();
    if (this.step !== 'about') announce(stepAnnouncement(this.step), { from: 'chrome' });
    return true;
  }

  /** Load the step components (the wizard shows a loader meanwhile, and Retry when it fails). */
  private async loadSteps(): Promise<void> {
    if (this.steps === 'ready') return;
    this.steps = 'loading';
    try {
      await loadStepsChunk();
      this.steps = 'ready';
    } catch {
      this.steps = 'error';
      announce("Couldn't load this setup step.", { from: 'chrome' });
    }
  }

  private async retrySteps(): Promise<void> {
    await this.loadSteps();
    await this.updateComplete;
    if (this.steps === 'ready') this.focusTitle();
  }

  private reset(mode: WizardMode): void {
    this.mode = mode;
    this.step = 'about';
    this.skipped = [];
    this.saved = null;
    this.linksOpen = false;
    this.stepBusy = false;
    this.finishError = '';
    this.aiDraft = emptyAiDraft();
    this.gmailDraft = emptyGmailDraft();
    this.browserDraft = emptyBrowserDraft();
    this.about = { name: '', email: '', phone: '', location: '', headline: '' };
    this.errors = {};
    this.formError = '';
    this.links = emptyDraft();
    this.initialLinks = emptyDraft();
    this.needsHttps = new Set();
    this.sources = null;
    this.sourcesError = '';
    this.linksTouched = false;
    this.importDoc = null;
    this.importLoad = null;
    this.ticked = new Set();
    this.swapped = new Set();
    this.uploadBusy = false;
    this.stepNote = '';
    this.asking = false;
    this.skipError = '';
    this.saveError = null;
    this.savedAccount = null;
    this.touched = new Set();
  }

  private openDialog(): void {
    const d = this.dialog;
    if (!d || d.open) return;
    try {
      d.showModal();
    } catch {
      d.setAttribute('open', '');
    }
  }

  private closeDialog(): void {
    // Not open any more first: the dialog's `close` event (sync in some engines) must not reopen it.
    this.opened = false;
    this.stepCtrl?.abort();
    this.dialog?.close();
    this.hidden = true;
    this.stopTimer();
  }

  // ------------------------------------------------------------------ loading

  private async loadSources(): Promise<boolean> {
    this.sourcesError = '';
    try {
      const doc = await api.sources.get();
      this.sources = doc;
      const stored = draftFromSources(doc.links);
      // Prefill only what the user has not typed (a resumed session keeps its own draft).
      if (!this.linksTouched) this.links = cloneDraft(stored);
      this.initialLinks = stored;
      const bad = [doc.links.linkedin, doc.links.github, doc.links.x, doc.links.portfolio, ...doc.links.other].filter((l) => l && !l.valid).map((l) => l!.url);
      this.needsHttps = new Set(bad);
      if (!this.replay) {
        const next = { ...this.about };
        if (!this.touched.has('phone')) next.phone = doc.basics.phone ?? '';
        if (!this.touched.has('location')) next.location = doc.basics.location ?? '';
        this.about = next;
      }
      return true;
    } catch (e) {
      // Not fatal: step 1 works without it. Step 2 shows it with Retry; Save reads it again first.
      if (!isAbort(e)) {
        this.sources = null;
        this.sourcesError = e instanceof Error ? e.message : String(e);
      }
      return false;
    }
  }

  private async loadImport(id: string, keep: ReadonlySet<string>): Promise<boolean> {
    this.importLoading = true;
    this.importLoad = null;
    try {
      const doc = await api.sources.importGet(id);
      this.importDoc = doc;
      const ids = new Set(doc.proposals.map((p) => p.id));
      this.ticked = new Set([...keep].filter((t) => ids.has(t)));
      this.swapped = new Set([...this.swapped].filter((t) => ids.has(t)));
      this.persist();
      return true;
    } catch (e) {
      if (isAbort(e)) return false;
      const err = e as ApiError;
      if (err instanceof ApiError && err.status === 404) {
        // The upload is no longer stored (removed in another tab, or past the keep-5 limit).
        this.importDoc = null;
        this.ticked = new Set();
        this.swapped = new Set();
        this.persist();
        this.stepNote = err.message;
        return false;
      }
      this.importLoad = { id, error: err instanceof Error ? err.message : String(e) };
      return false;
    } finally {
      this.importLoading = false;
    }
  }

  // ------------------------------------------------------------------ session (D3)

  private persist(): void {
    if (this.mode !== 'first-run' || !this.opened) return;
    const s: WizardSession = {
      v: 2,
      mode: 'first-run',
      skipped: this.skipped,
      step: this.step,
      about: { phone: this.about.phone, location: this.about.location, headline: this.about.headline },
      links: this.links,
      import_id: this.importDoc?.import.id ?? this.importLoad?.id ?? null,
      ticked: [...this.ticked],
      swapped: [...this.swapped],
    };
    saveSession(s);
  }

  // ------------------------------------------------------------------ navigation

  private focusTitle(): void {
    this.querySelector<HTMLElement>('[data-testid="onboard-step-title"]')?.focus();
  }

  private async go(step: StepId): Promise<void> {
    this.stepCtrl?.abort();
    this.step = step;
    this.asking = false;
    this.stepNote = '';
    this.skipError = '';
    this.saveError = null;
    this.finishError = '';
    this.stepBusy = false;
    this.persist();
    await this.updateComplete;
    this.focusTitle();
    announce(stepAnnouncement(step), { from: 'chrome' });
    tutorialSignal('onboarding:step');
  }

  private back(): void {
    if (this.saving || this.stepBusy) return;
    if (this.uploadBusy) this.querySelector<HudResumeDrop>('hud-resume-drop')?.cancel(false);
    this.querySelector<OnboardingFolderImport>('onboarding-folder-import')?.cancel();
    void this.go(prevStep(this.step));
  }

  private onSubmit(e: Event): void {
    e.preventDefault();
    // Every step but About you (and Welcome's Get started) needs the step components' chunk.
    if (this.steps !== 'ready' && this.step !== 'about' && this.step !== 'welcome') return;
    switch (this.step) {
      case 'welcome':
        if (!this.querySelector<OnboardingStepWelcome>('onboarding-step-welcome')?.restoring) void this.go('about');
        return;
      case 'about':
        return void this.nextFromAbout();
      case 'resume':
        if (!this.asking) void this.nextFromSources();
        return;
      case 'review':
        return void this.save();
      case 'ai':
      case 'gmail':
      case 'browser':
        return void this.submitStep(this.step);
      case 'ready':
        return void this.finishSetup(this.querySelector<OnboardingStepReady>('onboarding-step-ready')?.primaryId ?? 'jobs');
    }
  }

  private stepElement(step: ComponentStep): OnboardingStepAi | OnboardingStepGmail | OnboardingStepBrowser | null {
    return this.querySelector(`onboarding-step-${step}`);
  }

  /** A component step's primary: it saves; the wizard moves on when it says so. */
  private async submitStep(step: ComponentStep): Promise<void> {
    const el = this.stepElement(step);
    if (!el || this.stepBusy) return;
    const ctrl = (this.stepCtrl = new AbortController());
    this.stepBusy = true;
    this.startTimer();
    let ok = false;
    try {
      ok = await el.submit(ctrl.signal);
    } finally {
      this.stopTimer();
      if (this.stepCtrl === ctrl) this.stepBusy = false;
    }
    if (ok && this.step === step) {
      this.skipped = clearSkip(this.skipped, step);
      await this.go(nextStep(step));
    }
  }

  /** The Ready step's actions: setup is done, the dialog closes, and the shell goes where asked. */
  private async finishSetup(next: ReadyNext): Promise<void> {
    if (this.stepBusy) return;
    this.stepBusy = true;
    this.finishError = '';
    try {
      const r = await api.account.setupDone(true);
      account.set(r.account);
    } catch (e) {
      if (isAbort(e)) return;
      this.finishError = e instanceof Error ? e.message : String(e);
      announce(this.finishError, { from: 'chrome' });
      return;
    } finally {
      this.stepBusy = false;
    }
    clearSession();
    setupDismissed.set(true);
    this.closeDialog();
    this.dispatchEvent(new CustomEvent('hud-onboarded', { detail: { account: account.get(), next }, bubbles: true }));
  }

  /** Run setup again: Esc and Close leave without a change. */
  private closeReal(): void {
    this.querySelector<HudResumeDrop>('hud-resume-drop')?.cancel(false);
    this.closeDialog();
    this.dispatchEvent(new CustomEvent('hud-onboarding-closed', { bubbles: true }));
  }

  /** A backup was restored on Welcome: its account is in; Ready (or About you without one). */
  private async onRestored(result: { account: Account | null }): Promise<void> {
    account.set(result.account);
    if (result.account) this.savedAccount = { name: result.account.name, email: result.account.email };
    this.about = { ...this.about, name: real(result.account?.name), email: real(result.account?.email) };
    this.saved = { text: 'Backup restored.', undo: false, error: false };
    await this.go(result.account ? 'ready' : 'about');
  }

  /** Another Bullmastiff folder was imported on Your resume: its data replaces the blank start. */
  private async onFolderImported(): Promise<void> {
    try {
      const r = await api.account.get();
      account.set(r.account);
      if (r.account) this.savedAccount = { name: r.account.name, email: r.account.email };
    } catch {
      // The account shows after the next reload.
    }
    this.saved = { text: 'Folder imported. Your profile and applications are here.', undo: false, error: false };
    this.skipped = clearSkip(this.skipped, 'resume');
    await this.go('ai');
  }

  /** Start from scratch: no resume, so no review (D1); what About you typed is still saved. */
  private async scratch(): Promise<void> {
    if (this.saving) return;
    if (this.uploadBusy) this.querySelector<HudResumeDrop>('hud-resume-drop')?.cancel(false);
    if (this.importDoc) {
      try {
        await api.sources.importDelete(this.importDoc.import.id);
      } catch {
        // Kept on the server until the keep-5 limit; nothing reads it.
      }
      this.importDoc = null;
      this.ticked = new Set();
      this.swapped = new Set();
    }
    await this.save();
  }

  private async nextFromAbout(): Promise<void> {
    if (this.savingAccount) return;
    const a = this.about;
    const acc = validateAccount(a.name, a.email);
    const errs: Partial<Record<AboutKey, string>> = {
      name: acc.name,
      email: acc.email,
      phone: validatePhone(a.phone)?.message,
      location: validateLocation(a.location)?.message,
      headline: validateHeadline(a.headline)?.message,
    };
    for (const k of ABOUT_ORDER) if (!errs[k]) delete errs[k];
    this.errors = errs;
    this.formError = '';
    const bad = ABOUT_ORDER.filter((k) => errs[k]);
    if (bad.length) {
      await this.updateComplete;
      this.querySelector<HTMLInputElement>(`#onboard-${bad[0]}`)?.focus();
      announce(fieldsText(bad.length), { from: 'chrome' });
      return;
    }
    if (!this.replay && (!this.savedAccount || this.savedAccount.name !== a.name || this.savedAccount.email !== a.email)) {
      this.savingAccount = true;
      const first = !this.savedAccount;
      try {
        const saved = await saveAccount(a.name, a.email);
        this.savedAccount = { name: a.name, email: a.email };
        void saved;
        // The PDF engine downloads in the background from now on (D7); nothing waits for it.
        if (first) void api.setup.warmup().catch(() => undefined);
      } catch (e) {
        if (isAbort(e)) return;
        const err = e as ApiError;
        if (err instanceof ApiError && err.field && (err.field === 'name' || err.field === 'email')) {
          this.errors = { [err.field]: err.message };
          await this.updateComplete;
          this.querySelector<HTMLInputElement>(`#onboard-${err.field}`)?.focus();
        } else {
          this.formError = err instanceof Error ? err.message : String(e);
          announce(this.formError, { from: 'chrome' });
        }
        return;
      } finally {
        this.savingAccount = false;
      }
    }
    await this.go('resume');
  }

  private linkFields(): HudLinkFields | null {
    return this.querySelector('hud-link-fields');
  }

  private async nextFromSources(): Promise<void> {
    if (this.uploadBusy) {
      this.stepNote = 'Wait for the upload to finish, or cancel it.';
      await this.updateComplete;
      this.querySelector<HTMLElement>('[data-testid="resume-cancel"]')?.focus();
      return;
    }
    const fields = this.linkFields();
    const errs = fields?.validate() ?? {};
    const n = Object.keys(errs).length;
    if (n) {
      await fields?.updateComplete;
      fields?.focusFirstError();
      announce(fieldsText(n), { from: 'chrome' });
      return;
    }
    await this.go('review');
  }

  private async skip(): Promise<void> {
    if (this.step === 'ai' || this.step === 'gmail' || this.step === 'browser') {
      if (this.stepBusy) return;
      this.skipped = recordSkip(this.skipped, this.step);
      await this.go(nextStep(this.step));
      return;
    }
    if (this.uploadBusy) this.querySelector<HudResumeDrop>('hud-resume-drop')?.cancel(false);
    if (canSkipDirect(this.links, this.initialLinks, this.importDoc?.import.id ?? null)) {
      this.links = cloneDraft(this.initialLinks);
      this.linkFields()?.clearErrors();
      await this.go('review');
      return;
    }
    this.asking = true;
    this.skipError = '';
    await this.updateComplete;
    this.querySelector<HTMLElement>('[data-testid="onboard-skip-keep"]')?.focus();
  }

  private async keep(): Promise<void> {
    this.asking = false;
    await this.updateComplete;
    this.querySelector<HTMLElement>('[data-testid="onboard-skip"]')?.focus();
  }

  private async discard(): Promise<void> {
    if (this.discarding) return;
    const doc = this.importDoc;
    if (doc && !this.replay) {
      this.discarding = true;
      this.skipError = '';
      try {
        await api.sources.importDelete(doc.import.id);
      } catch (e) {
        if (isAbort(e)) return;
        // Already gone is fine; anything else is shown with Retry (the file would stay stored).
        if (!(e instanceof ApiError && e.status === 404)) {
          this.skipError = e instanceof Error ? e.message : String(e);
          return;
        }
      } finally {
        this.discarding = false;
      }
    }
    this.importDoc = null;
    this.ticked = new Set();
    this.swapped = new Set();
    this.links = cloneDraft(this.initialLinks);
    this.linkFields()?.clearErrors();
    await this.go('review');
  }

  // ------------------------------------------------------------------ review and save (D12, D14)

  /**
   * The typed details and links to write: only what differs from the profile (D14 "From you").
   * The name and email from step 1 are written here too (wizard-w2, d10-2: step 1 saves only the
   * account). Until the profile is read they are compared with the account's suggestion, which is
   * read from the same profile; Save reads the profile first whenever they differ.
   */
  private sourcesInput(): SourcesInput | undefined {
    if (this.replay) return undefined;
    const base = this.sources?.basics;
    const basics: BasicsInput = {};
    const known = base ?? this.suggested;
    const name = normName(this.about.name);
    if (name && name !== normName(known?.name ?? '')) basics.name = name;
    const email = this.about.email.trim();
    if (email && normEmail(email) !== normEmail(known?.email ?? '')) basics.email = email;
    const phone = this.about.phone.trim();
    if (phone !== (base?.phone ?? '').trim()) basics.phone = phone || null;
    const location = this.about.location.trim();
    if (location !== (base?.location ?? '').trim()) basics.location = location || null;
    const headline = this.about.headline.trim();
    if (headline) basics.headline = headline;
    const out: SourcesInput = {};
    if (Object.keys(basics).length) out.basics = basics;
    if (!sameLinks(this.links, this.initialLinks)) out.links = toLinksInput(this.links);
    return out.basics || out.links ? out : undefined;
  }

  /** What the review counts as typed: the sources plus the step-1 name and email (never the resume's). */
  private reviewTyped(input = this.sourcesInput()): SourcesInput | undefined {
    return this.replay ? input : stepOneTyped(input, this.about);
  }

  private accepted(): string[] {
    const input = this.sourcesInput();
    return this.importDoc ? acceptedIds(this.importDoc, this.ticked, input, this.reviewTyped(input)) : [];
  }

  private get hasWork(): boolean {
    return !this.replay && (!!this.sourcesInput() || this.accepted().length > 0);
  }

  private startTimer(): void {
    this.stopTimer();
    const start = Date.now();
    this.elapsed = 0;
    this.saveTimer = setInterval(() => (this.elapsed = Math.floor((Date.now() - start) / 1000)), 1000);
  }

  private stopTimer(): void {
    if (this.saveTimer) clearInterval(this.saveTimer);
    this.saveTimer = null;
  }

  private async save(): Promise<void> {
    if (this.saving || this.importLoading || this.importLoad) return;
    // Never compare with (or overwrite) a profile that was not read: read it first.
    // (With nothing typed and nothing ticked there is nothing to compare: Finish needs no read.)
    const pending = this.sourcesInput()?.basics;
    const typed = (['phone', 'location', 'headline'] as const).some((k) => this.about[k].trim()) || !!pending?.name || !!pending?.email || this.linksTouched || !!this.importDoc;
    if (!this.replay && !this.sources && typed) {
      this.saving = true;
      const ok = await this.loadSources();
      this.saving = false;
      if (!ok) {
        this.saveError = { message: this.sourcesError, details: [] };
        return;
      }
    }
    if (!this.hasWork) return this.finish(null);
    const review = this.querySelector<HudImportReview>('hud-import-review');
    if (review && !review.checkRoles()) return;
    const input = this.sourcesInput();
    const accepted = this.accepted();
    this.saving = true;
    this.saveError = null;
    this.startTimer();
    try {
      let n: number;
      let skipped: ApplyResponse['skipped'] = [];
      if (this.importDoc && accepted.length) {
        const r = await api.sources.apply(this.importDoc.import.id, buildApplyRequest(this.importDoc, this.ticked, input, this.reviewTyped(input), this.swapped));
        n = entryCount(r.applied);
        skipped = r.skipped;
      } else {
        if (!this.sources) this.sources = await api.sources.get();
        await api.sources.save({ ...(input ?? {}), profile_rev: this.sources.profile_rev });
        n = Object.keys(input?.basics ?? {}).length + (input?.links ? typedLinkCount(this.links) : 0);
      }
      this.finish({ n, skipped });
    } catch (e) {
      if (isAbort(e)) return;
      await this.saveFailed(e);
    } finally {
      this.saving = false;
      this.stopTimer();
    }
  }

  private async saveFailed(e: unknown): Promise<void> {
    const err = e instanceof ApiError ? e : null;
    const message = e instanceof Error ? e.message : String(e);
    const details: string[] = [];
    if (err?.code === 'profile_changed') {
      // Re-read, keep the ticks that still exist, and ask to check and save again.
      if (this.importDoc) await this.loadImport(this.importDoc.import.id, this.ticked);
      try {
        this.sources = await api.sources.get();
      } catch {
        // The next Save reads it again.
      }
    } else if (err?.code === 'role_without_bullets' && err.field) {
      this.querySelector<HudImportReview>('hud-import-review')?.showRoleError(err.field);
    } else if (err?.code === 'invalid_input') {
      const list = Array.isArray(err.body?.errors) ? (err.body.errors as FieldError[]) : [];
      for (const f of list) details.push(f.message);
    }
    this.saveError = { message, details };
    announce(message, { from: 'chrome' });
  }

  private finish(result: { n: number; skipped: ApplyResponse['skipped'] } | null): void {
    if (this.replay) return this.closeReplay();
    if (result && result.n > 0) {
      const same = result.skipped.filter((s) => s.code === 'same').length;
      const blocked = result.skipped.length - same;
      const notes = [same ? `${same} ${same === 1 ? 'was' : 'were'} already there` : '', blocked ? `${blocked} could not be checked against your resume and ${blocked === 1 ? 'was' : 'were'} not saved` : ''].filter(Boolean);
      // In the dialog, not a toast: the modal makes everything behind it inert, Undo included.
      this.saved = { text: `Saved to your profile: ${entriesText(result.n)}${notes.length ? `. ${notes.join('. ')}` : ''}`, undo: true, error: false };
    }
    // The review is part of step 2: setup goes on to Choose your AI (D1).
    if (!this.importDoc && !result?.n) this.skipped = recordSkip(this.skipped, 'resume');
    else this.skipped = clearSkip(this.skipped, 'resume');
    void this.go('ai');
  }

  private async undo(): Promise<void> {
    if (this.undoing) return;
    this.undoing = true;
    try {
      const r = await api.profile.undo();
      this.saved = { text: r.undone ? 'Undone: your profile is as it was before setup.' : 'Nothing to undo', undo: false, error: false };
    } catch (e) {
      this.saved = { text: `Not undone: ${e instanceof Error ? e.message : String(e)}`, undo: true, error: true };
    } finally {
      this.undoing = false;
    }
    await this.updateComplete;
    this.querySelector<HTMLElement>('[data-testid="onboard-step-title"]')?.focus();
  }

  /** "Saved to your profile" with Undo, inside the dialog for the rest of the setup (a live region). */
  private savedNote(): TemplateResult {
    const n = this.saved;
    return html`<div class="wiz-saved ${n ? 'has' : ''} ${n?.error ? 'bad' : ''}" role="status" data-testid="onboard-saved">
      ${n
        ? html`<span>${n.text}</span>${n.undo
              ? html`<button type="button" class="btn ghost sm" data-testid="onboard-undo" aria-busy=${this.undoing ? 'true' : 'false'} ?disabled=${this.undoing} @click=${() => void this.undo()}>
                  ${n.error ? 'Retry' : 'Undo'}
                </button>`
              : nothing}`
        : nothing}
    </div>`;
  }

  private closeReplay(): void {
    this.querySelector<HudResumeDrop>('hud-resume-drop')?.cancel(false);
    this.closeDialog();
    this.dispatchEvent(new CustomEvent('hud-onboarding-closed', { bubbles: true }));
    tutorialSignal('onboarding:replay-closed');
    document.querySelector<HTMLElement>('[data-testid="help-menu"]')?.focus();
  }

  // ------------------------------------------------------------------ dialog events

  private onCancel(e: Event): void {
    // Esc: never in first-run mode (the account is required); the replays close.
    e.preventDefault();
    if (this.replay) this.closeReplay();
    else if (this.real) this.closeReal();
  }

  private onClose(): void {
    // A browser may close a modal after repeated Esc presses anyway: first-run opens it again.
    if (this.opened && this.mode === 'first-run') this.openDialog();
    else if (this.opened && this.real) this.closeReal();
  }

  // ------------------------------------------------------------------ render

  private field(key: AboutKey, label: string, type: string, auto: string, max: number, required: boolean, help?: string, more?: string): TemplateResult {
    const id = `onboard-${key}`;
    const err = this.errors[key];
    const described = [help ? `${id}-help` : '', err ? `${id}-error` : ''].filter(Boolean).join(' ');
    return html`<div class="field">
      <label class="field-label" for=${id}>${label}${required ? nothing : html` <span class="opt">(optional)</span>`}</label>
      <input
        id=${id}
        data-testid=${id}
        type=${type}
        maxlength=${max}
        autocomplete=${auto}
        ?required=${required}
        .value=${this.about[key]}
        aria-invalid=${err ? 'true' : 'false'}
        aria-describedby=${described || nothing}
        @input=${(e: Event) => {
          this.about = { ...this.about, [key]: (e.target as HTMLInputElement).value };
          this.touched.add(key);
          if (this.errors[key]) {
            const next = { ...this.errors };
            delete next[key];
            this.errors = next;
          }
          this.persist();
        }}
      />
      ${help
        ? html`<p class="field-help" id="${id}-help">
            ${help}${more ? html`<hud-info-tip in-modal label="About ${label}" text=${more}></hud-info-tip>` : nothing}
          </p>`
        : nothing}
      ${err ? html`<div class="field-error" id="${id}-error">${err}</div>` : nothing}
    </div>`;
  }

  private stepAbout(): TemplateResult {
    return html`<div class="wiz-step" data-tutorial="wizard-step-1">
      <p class="wiz-hint">
        Your name and email set up the app. Everything stays on this computer.<hud-info-tip
          in-modal
          label="About this step"
          text="Your name and email set up the app (Gmail sender, letters). Everything stays on this computer, and you can change it later in Settings."
        ></hud-info-tip>
      </p>
      <div class="wiz-fields">
        ${this.field('name', 'Name', 'text', 'name', 100, true)} ${this.field('email', 'Email', 'email', 'email', 254, true)}
        ${this.field('phone', 'Phone', 'tel', 'tel', 30, false)} ${this.field(
          'location',
          'Location',
          'text',
          'address-level2',
          100,
          false,
          'Jobs uses it to hide listings you can’t apply to.',
          'Jobs uses it to hide listings you can’t apply to, until you choose where you can work in Preferences.',
        )}
        ${this.field('headline', 'Headline or target role', 'text', 'organization-title', 120, false)}
      </div>
      <div class="form-error" data-testid="onboard-error" role="alert">${this.formError}</div>
      ${this.formError
        ? html`<div><button type="button" class="btn sm" data-testid="onboard-retry" @click=${() => void this.nextFromAbout()}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button></div>`
        : nothing}
    </div>`;
  }

  private stepSources(): TemplateResult {
    const links = this.replay || this.sources
      ? html`<hud-link-fields
          .value=${this.links}
          .needsHttps=${this.needsHttps}
          @hud-links-change=${(e: CustomEvent<{ value: LinksDraft }>) => {
            this.links = e.detail.value;
            this.linksTouched = true;
            this.persist();
          }}
        ></hud-link-fields>`
      : this.sourcesError
        ? html`<hud-error variant="block" data-testid="sources-load-error" heading="Couldn't read the links in your profile" message=${this.sourcesError} note="You can add links later in Settings, or skip them." @hud-retry=${() => void this.loadSources()}></hud-error>`
        : html`<hud-state kind="loading" heading="Reading the links in your profile…"></hud-state>`;
    return html`<div class="wiz-step" data-tutorial="wizard-step-2">
      <p class="wiz-hint">
        Import your resume, or start from scratch.<hud-info-tip
          in-modal
          label="About this step"
          text="Everything here is optional. A resume is read on this computer, word for word, and you choose what goes into your profile. Links are stored as text: Bullmastiff never opens them."
        ></hud-info-tip>
      </p>
      <hud-resume-drop
        .importDoc=${this.importDoc}
        @hud-upload-busy=${(e: CustomEvent<{ busy: boolean }>) => {
          this.uploadBusy = e.detail.busy;
          if (!e.detail.busy) this.stepNote = '';
        }}
        @hud-import-ready=${(e: CustomEvent<{ doc: ImportDoc }>) => {
          this.importDoc = e.detail.doc;
          this.ticked = defaultTicks(e.detail.doc.proposals);
          this.swapped = new Set();
          this.persist();
        }}
        @hud-import-removed=${() => {
          this.importDoc = null;
          this.ticked = new Set();
          this.swapped = new Set();
          this.persist();
        }}
      ></hud-resume-drop>
      ${this.stepNote ? html`<div class="field-error" role="alert" data-testid="onboard-step-note">${this.stepNote}</div>` : nothing}
      ${this.replay
        ? html`<h3 class="wiz-section-title">Links</h3>${links}`
        : html`<div class="setup-actions">
              <button type="button" class="btn" data-testid="onboard-scratch" ?disabled=${this.saving || this.uploadBusy} @click=${() => void this.scratch()}>Start from scratch</button>
            </div>
            <details
              class="setup-folder"
              data-testid="onboard-links"
              ?open=${this.linksOpen || (this.linksTouched && changedLinkCount(this.links, this.initialLinks) > 0)}
              @toggle=${(e: Event) => (this.linksOpen = (e.target as HTMLDetailsElement).open)}
            >
              <summary>Add your links (optional)</summary>
              ${links}
            </details>
            <onboarding-folder-import @hud-folder-imported=${() => void this.onFolderImported()}></onboarding-folder-import>`}
    </div>`;
  }

  private typedList(): TemplateResult {
    const input = this.sourcesInput();
    /** [label, value, what it replaces in the profile ('' for nothing)]. */
    const rows: Array<[string, string, string?]> = [];
    const b = input?.basics;
    const known = this.sources?.basics ?? this.suggested;
    const replaced = (v: string | null | undefined, was: string | null | undefined) => (v && was?.trim() && v !== was && !isTemplateValue(was) ? was.trim() : '');
    if (b?.name) rows.push(['Name', b.name, replaced(b.name, known?.name)]);
    if (b?.email) rows.push(['Email', b.email, replaced(b.email, known?.email)]);
    if (b?.phone !== undefined) rows.push(['Phone', b.phone || '(cleared)', replaced(b.phone, this.sources?.basics.phone)]);
    if (b?.location !== undefined) rows.push(['Location', b.location || '(cleared)', replaced(b.location, this.sources?.basics.location)]);
    if (b?.headline) rows.push(['Headline (added to your headlines)', b.headline]);
    if (input?.links) {
      for (const k of LINK_KINDS) if (this.links[k].trim()) rows.push([KIND_LABELS[k], this.links[k].trim()]);
      for (const r of this.links.other) if (r.url.trim()) rows.push([r.label.trim() || 'Link', r.url.trim()]);
      const removed = changedLinkCount(this.initialLinks, this.links);
      if (removed) rows.push(['Removed', `${removed} ${removed === 1 ? 'link' : 'links'} from your profile`]);
    }
    return html`<section aria-labelledby="review-typed-h">
      <h3 class="wiz-section-title" id="review-typed-h">From you</h3>
      ${rows.length
        ? html`<dl class="wiz-typed" data-testid="review-typed">
            ${rows.map(([k, v, was]) => html`<dt>${k}</dt><dd>${wrap(v)}${was ? html`<span class="ir-note wiz-replaces">Replaces: ${wrap(was)}</span>` : nothing}</dd>`)}
          </dl>`
        : html`<p class="wiz-hint" data-testid="review-typed">${this.replay ? 'In the tutorial, nothing is saved.' : 'Nothing new from steps 1 and 2.'}</p>`}
    </section>`;
  }

  private stepReview(): TemplateResult {
    let found: TemplateResult | typeof nothing = nothing;
    if (this.importLoading) found = html`<hud-state kind="loading" heading="Loading what was found in your resume…"></hud-state>`;
    else if (this.importLoad) {
      const { id } = this.importLoad;
      found = html`<hud-error variant="block" data-testid="review-load-error" heading="Couldn't load your resume's entries" message=${this.importLoad.error} @hud-retry=${() => void this.loadImport(id, this.ticked)}></hud-error>`;
    } else if (this.importDoc) {
      found = html`<section aria-labelledby="review-found-h">
        <h3 class="wiz-section-title" id="review-found-h">From your resume (${this.importDoc.import.file_name})</h3>
        <p class="wiz-hint">
          Each entry is text from the file, word for word.<hud-info-tip
            in-modal
            label="About the entries found"
            text="Each entry is text from the file, word for word. New roles and projects start ticked with their bullets: untick what to leave out, and check any role marked Check before you save."
          ></hud-info-tip>
        </p>
        <hud-import-review
          .proposals=${this.importDoc.proposals}
          .ticked=${this.ticked}
          .typed=${this.reviewTyped()}
          .notes=${this.importDoc.notes}
          .swapped=${this.swapped}
          .dropped=${this.importDoc.dropped}
          ?disabled=${this.saving}
          @hud-ticks-change=${(e: CustomEvent<{ ticked: Set<string> }>) => {
            this.ticked = e.detail.ticked;
            this.persist();
          }}
          @hud-swap-change=${(e: CustomEvent<{ swapped: Set<string> }>) => {
            this.swapped = e.detail.swapped;
            this.persist();
          }}
        ></hud-import-review>
      </section>`;
    } else found = html`<p class="wiz-hint" data-testid="review-none">No resume added. You can import one later in Settings → Profile → Your links and resume.</p>`;
    return html`<div class="wiz-step" data-tutorial="wizard-step-3">${this.typedList()} ${found} ${this.stepNote ? html`<div class="field-error" role="alert">${this.stepNote}</div>` : nothing}</div>`;
  }

  private footer(): TemplateResult {
    if (this.step === 'about') {
      return html`${this.mode === 'first-run' ? html`<button type="button" class="btn ghost" data-testid="onboard-back" ?disabled=${this.savingAccount} @click=${() => this.back()}><sl-icon name="arrow-left" aria-hidden="true"></sl-icon>Back</button>` : nothing}
        <span class="spacer"></span>
        <button type="submit" class="btn primary" data-testid="onboard-save" data-tutorial="wizard-next" aria-busy=${this.savingAccount ? 'true' : 'false'} ?disabled=${this.savingAccount}>
          ${this.savingAccount ? 'Saving…' : 'Next'}<sl-icon name="arrow-right" aria-hidden="true"></sl-icon>
        </button>`;
    }
    if (this.step === 'welcome') {
      return html`<span class="spacer"></span>
        <button type="submit" class="btn primary" data-testid="onboard-start">Get started</button>`;
    }
    if (this.step === 'ai' || this.step === 'gmail' || this.step === 'browser') {
      void this.stepTick;
      const label = this.stepElement(this.step)?.primaryLabel ?? 'Continue';
      return html`<button type="button" class="btn ghost" data-testid="onboard-back" ?disabled=${this.stepBusy} @click=${() => this.back()}><sl-icon name="arrow-left" aria-hidden="true"></sl-icon>Back</button>
        <span class="spacer"></span>
        <button type="button" class="btn" data-testid="onboard-skip" ?disabled=${this.stepBusy} @click=${() => void this.skip()}>Skip for now</button>
        <button type="submit" class="btn primary" data-testid="onboard-next" aria-busy=${this.stepBusy ? 'true' : 'false'} ?disabled=${this.stepBusy || this.steps !== 'ready'}>
          ${this.stepBusy ? html`<span class="spin" aria-hidden="true"></span>Saving…${this.elapsed >= 1 ? ` ${this.elapsed} s` : ''}` : label}
        </button>`;
    }
    if (this.step === 'ready') {
      void this.stepTick;
      const label = this.querySelector<OnboardingStepReady>('onboarding-step-ready')?.primaryLabel ?? 'Find jobs';
      return html`<span class="field-error" role="alert" data-testid="onboard-done-error">${this.finishError}</span>
        <span class="spacer"></span>
        <button type="submit" class="btn primary" data-testid="onboard-done" aria-busy=${this.stepBusy ? 'true' : 'false'} ?disabled=${this.stepBusy || this.steps !== 'ready'}>
          ${this.stepBusy ? html`<span class="spin" aria-hidden="true"></span>Finishing…` : html`${label}<sl-icon name="arrow-right" aria-hidden="true"></sl-icon>`}
        </button>`;
    }
    if (this.step === 'resume') {
      if (this.asking) {
        const n = changedLinkCount(this.links, this.initialLinks);
        // d10-7: the Keep button agrees with the question: one link or the resume alone is "it".
        const items = n + (this.importDoc ? 1 : 0);
        return html`<div class="wiz-ask" role="group" aria-labelledby="onboard-ask-text" data-testid="onboard-skip-ask">
          <p id="onboard-ask-text">${skipQuestion(n, !!this.importDoc)}</p>
          ${this.skipError ? html`<div class="field-error" role="alert">${this.skipError}</div>` : nothing}
          <div class="row">
            <button type="button" class="btn ghost" data-testid="onboard-skip-keep" @click=${() => void this.keep()}>${items === 1 ? 'Keep it' : 'Keep them'}</button>
            <button type="button" class="btn danger solid" data-testid="onboard-skip-confirm" aria-busy=${this.discarding ? 'true' : 'false'} ?disabled=${this.discarding} @click=${() => void this.discard()}>
              ${this.discarding ? 'Discarding…' : this.skipError ? 'Retry: discard and skip' : 'Discard and skip'}
            </button>
          </div>
        </div>`;
      }
      return html`<button type="button" class="btn ghost" data-testid="onboard-back" @click=${() => this.back()}><sl-icon name="arrow-left" aria-hidden="true"></sl-icon>Back</button>
        <span class="spacer"></span>
        <button type="button" class="btn" data-testid="onboard-skip" @click=${() => void this.skip()}>Skip for now</button>
        <button type="submit" class="btn primary" data-testid="onboard-next" data-tutorial="wizard-next">Next<sl-icon name="arrow-right" aria-hidden="true"></sl-icon></button>`;
    }
    const work = this.hasWork;
    return html`<button type="button" class="btn ghost" data-testid="onboard-back" ?disabled=${this.saving} @click=${() => this.back()}><sl-icon name="arrow-left" aria-hidden="true"></sl-icon>Back</button>
      <span class="spacer"></span>
      <button
        type="submit"
        class="btn primary"
        data-testid="onboard-finish"
        data-tutorial="onboard-finish"
        aria-busy=${this.saving ? 'true' : 'false'}
        aria-disabled=${this.importLoading || this.importLoad ? 'true' : 'false'}
        ?disabled=${this.saving}
      >
        ${this.saving ? html`<span class="spin" aria-hidden="true"></span>Saving…${this.elapsed >= 1 ? ` ${this.elapsed} s` : ''}` : this.replay ? (work ? 'Save to profile' : 'Finish') : work ? 'Save and continue' : 'Continue'}
      </button>`;
  }

  /** The body of a step whose component is still loading (or failed to load). */
  private stepsPending(): TemplateResult {
    return this.steps === 'error'
      ? html`<hud-error variant="block" data-testid="onboard-steps-error" heading="Couldn't load this step" message="Check the app is still running, then retry." @hud-retry=${() => void this.retrySteps()}></hud-error>`
      : html`<hud-state kind="loading" data-testid="onboard-steps-loading" heading="Loading setup…"></hud-state>`;
  }

  private body(): TemplateResult {
    if (this.steps !== 'ready' && this.step !== 'about') return this.stepsPending();
    switch (this.step) {
      case 'welcome':
        return html`<onboarding-step-welcome @hud-restored=${(e: CustomEvent<{ result: { account: Account | null } }>) => void this.onRestored(e.detail.result)}></onboarding-step-welcome>`;
      case 'about':
        return this.stepAbout();
      case 'resume':
        return this.stepSources();
      case 'review':
        return this.stepReview();
      case 'ai':
        return html`<onboarding-step-ai .draft=${this.aiDraft}></onboarding-step-ai>`;
      case 'gmail':
        return html`<onboarding-step-gmail .draft=${this.gmailDraft} .aboutEmail=${this.about.email} .aboutName=${this.about.name}></onboarding-step-gmail>`;
      case 'browser':
        return html`<onboarding-step-browser .draft=${this.browserDraft}></onboarding-step-browser>`;
      case 'ready':
        return html`<onboarding-step-ready
          .skipped=${this.skipped}
          @hud-ready-finish=${(e: CustomEvent<{ next: ReadyNext }>) => void this.finishSetup(e.detail.next)}
          @hud-step-goto=${(e: CustomEvent<{ step: StepId }>) => void this.go(e.detail.step)}
        ></onboarding-step-ready>`;
    }
  }

  override render() {
    // One dialog element, kept in the page when closed (only its content goes): the replay
    // tutorial's coach mark lives inside the open modal (modal-host.ts) and must not be removed with it.
    return html`<dialog
      class="dlg lg wiz ${this.replay ? 'replay' : ''} ${this.mode === 'first-run' ? 'first-run' : ''}"
      data-testid="onboarding"
      aria-labelledby="onboard-step-title"
      @cancel=${(e: Event) => this.onCancel(e)}
      @close=${() => this.onClose()}
      @keydown=${(e: KeyboardEvent) => {
        if (e.key === 'Escape' && this.mode === 'first-run') e.preventDefault();
      }}
    >
      ${this.opened ? this.content() : nothing}
    </dialog>`;
  }

  private content(): TemplateResult {
    const n = stepNumber(this.step);
    return html`<form novalidate autocomplete="on" @submit=${(e: Event) => this.onSubmit(e)}>
        <header class="dlg-head wiz-head">
          <div class="wiz-top">
            <span class="wiz-eyebrow">Bullmastiff</span>
            ${this.replay ? html`<hud-chip tone="accent" data-testid="onboard-demo-chip">Tutorial · demo data</hud-chip>` : nothing}
            ${this.replay || this.real
              ? html`<button
                  type="button"
                  class="btn ghost icon-only sm dlg-close"
                  data-testid="onboard-close"
                  aria-label=${this.real ? 'Close setup' : 'Close the setup replay'}
                  title=${this.real ? 'Close setup' : 'Close the setup replay'}
                  @click=${() => (this.real ? this.closeReal() : this.closeReplay())}
                >
                  <sl-icon name="x-lg" aria-hidden="true"></sl-icon>
                </button>`
              : nothing}
          </div>
          <h2 class="dlg-title wiz-title" id="onboard-step-title" data-testid="onboard-step-title" tabindex="-1">${stepTitle(this.step)}</h2>
          <div class="wiz-progress">
          <ol class="wiz-steps" data-testid="onboard-steps" aria-label="Setup progress">
            ${STEPS.map(
              // d10-8: a done step shows a muted check; only the current step is amber and bold.
              (_s, i) => html`<li class=${i + 1 < n ? 'done' : ''} aria-current=${i + 1 === n ? 'step' : nothing}>
                ${i + 1 < n ? html`<sl-icon class="tick" name="check2" aria-hidden="true"></sl-icon>` : html`<span class="dot" aria-hidden="true"></span>`}<span class="label">${_s.title}</span>${i + 1 < n
                  ? html`<span class="sr-only"> (done)</span>`
                  : nothing}
              </li>`,
            )}
          </ol>
          ${n ? html`<p class="wiz-count" aria-hidden="true">Step ${n} of ${TOTAL_STEPS}</p>` : nothing}
          </div>
        </header>
        <div class="dlg-body wiz-body" @hud-step-change=${() => this.stepTick++}>${this.mode === 'replay' ? nothing : this.savedNote()}${this.body()}</div>
        ${this.saveError && this.step === 'review'
          ? html`<div class="wiz-error">
              <hud-error variant="banner" no-dismiss data-testid="review-error" retry-testid="review-retry" heading="Not saved" message=${this.saveError.message} note=${this.saveError.details.join(' ')} @hud-retry=${() => void this.save()}></hud-error>
            </div>`
          : nothing}
        <footer class="dlg-foot wiz-foot">${this.footer()}</footer>
      </form>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-onboarding': HudOnboarding;
  }
}
