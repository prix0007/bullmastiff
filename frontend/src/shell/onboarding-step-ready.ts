import { LitElement, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { api, isAbort, type SetupStatus } from '../api';
import { readyPrimary, type ChecklistRow, type SkipId } from './onboarding-model';
import { adoptSetupStyles } from './setup-styles';
import type { ReadyNext } from './onboarding-drafts';
import './hud-setup-checklist';
import '../components/hud-state';
import '../components/hud-error';
import '../components/hud-info-tip';

/** How often the PDF engine's download is polled while it runs (D7). */
export const LATEX_POLL_MS = 1000;

export type { ReadyNext };

/**
 * S6 Ready (desktop-first-run D7): the setup checklist (with the PDF engine's progress, which never
 * blocks), one primary action (Complete your profile while the profile has no experience, else Find
 * jobs) and the tour as an option. The wizard's footer shows the primary ({@link primaryLabel},
 * {@link primaryId}); this body fires `hud-ready-finish` { next } for its secondary actions and
 * `hud-step-goto` { step } for a checklist row's Set up.
 */
@customElement('onboarding-step-ready')
export class OnboardingStepReady extends LitElement {
  @property({ attribute: false }) skipped: readonly SkipId[] = [];
  @state() status: SetupStatus | null = null;
  @state() private loadError = '';
  private ctrl: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    adoptSetupStyles(this);
    void this.load();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.ctrl?.abort();
    if (this.timer) clearTimeout(this.timer);
  }

  get primaryId(): 'jobs' | 'profile' {
    return this.status ? readyPrimary(this.status).id : 'jobs';
  }

  get primaryLabel(): string {
    return this.status ? readyPrimary(this.status).label : 'Find jobs';
  }

  async load(): Promise<void> {
    this.ctrl?.abort();
    const ctrl = (this.ctrl = new AbortController());
    this.loadError = '';
    try {
      const s = await api.setup.status({ signal: ctrl.signal });
      if (this.ctrl !== ctrl) return;
      this.status = s;
      this.dispatchEvent(new CustomEvent('hud-step-change', { bubbles: true }));
      if (this.timer) clearTimeout(this.timer);
      if (s.tools.latex.state === 'downloading') this.timer = setTimeout(() => void this.load(), LATEX_POLL_MS);
    } catch (e) {
      if (isAbort(e) || this.ctrl !== ctrl) return;
      this.loadError = e instanceof Error ? e.message : String(e);
    }
  }

  private finish(next: ReadyNext): void {
    this.dispatchEvent(new CustomEvent('hud-ready-finish', { detail: { next }, bubbles: true }));
  }

  private onAction(row: ChecklistRow): void {
    if (row.target === 'profile') return this.finish('profile');
    if (row.id === 'latex') {
      void api.setup.warmup().catch(() => undefined);
      void this.load();
      return;
    }
    if (row.target) this.dispatchEvent(new CustomEvent('hud-step-goto', { detail: { step: row.target }, bubbles: true }));
  }

  override render() {
    let body;
    if (this.loadError)
      body = html`<hud-error variant="block" data-testid="setup-ready-error" heading="Couldn't read the setup status" message=${this.loadError} @hud-retry=${() => void this.load()}></hud-error>`;
    else if (!this.status) body = html`<hud-state kind="loading" heading="Checking your setup…"></hud-state>`;
    else
      body = html`<h3 class="wiz-section-title" id="setup-ready-h">Your setup</h3>
        <hud-setup-checklist labelled-by="setup-ready-h" .status=${this.status} .skipped=${this.skipped} @hud-setup-action=${(e: CustomEvent<{ row: ChecklistRow }>) => this.onAction(e.detail.row)}></hud-setup-checklist>`;
    const profileFirst = this.status?.profile.empty ?? false;
    return html`<div class="wiz-step" data-testid="setup-ready">
      <p class="wiz-hint">
        You're set. Anything skipped can be set up later.<hud-info-tip
          in-modal
          label="About this step"
          text="Anything you skipped stays here, and in Settings → Account → Setup, with a Set up button. The PDF engine downloads in the background the first time; nothing waits for it."
        ></hud-info-tip>
      </p>
      ${body}
      <div class="setup-more">
        ${profileFirst ? html`<button type="button" class="btn" data-testid="setup-ready-jobs" @click=${() => this.finish('jobs')}>Find jobs</button>` : nothing}
        <button type="button" class="btn ghost" data-testid="setup-ready-tour" @click=${() => this.finish('tour')}>Take the 1-minute tour</button>
      </div>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'onboarding-step-ready': OnboardingStepReady;
  }
}
