import { LitElement, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { SignalController } from '../../lib/signal-controller';
import { toasts } from '../../lib/toast';
import { account, saveAccount } from '../../lib/account';
import { emit, HUD_EVENTS } from '../../lib/events';
import { validateAccount, type AccountErrors } from '../../shell/onboarding-model';
import '../../components/hud-error';
import { onSandboxChange } from '../../lib/sandbox-events';
import { sandbox } from '../../tutorials/sandbox';
import { tutorialSignal } from '../../tutorials/signals';
import '../../components/hud-info-tip';
import '../../components/hud-state';
import { api, isAbort, type SetupStatus } from '../../api';
import { stageHref } from '../../router';
import type { ChecklistRow } from '../../shell/onboarding-model';
import { adoptSetupStyles } from '../../shell/setup-styles';
import '../../shell/hud-setup-checklist';

/**
 * Settings → Account: the name and email used across the app; Replay the tour; and Setup
 * (desktop-first-run): the same checklist as the Ready step, each row with one action, plus Run
 * setup again, which reopens the setup on real data from Your resume.
 */
@customElement('hud-settings-account')
export class HudSettingsAccount extends LitElement {
  @state() private errors: AccountErrors = {};
  @state() private saving = false;
  @state() private note = '';
  @state() private failed = '';
  private readonly acct = new SignalController(this, account);
  private filled = false;
  private offSandbox: (() => void) | null = null;
  private keptAside: { name: string; email: string } | null = null;
  @state() private setup: SetupStatus | null = null;
  @state() private setupError = '';
  private setupCtrl: AbortController | null = null;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    adoptSetupStyles(this);
    void this.loadSetup();
    // A tutorial's sandbox turned off: lib/account has put the real account back; show it again
    // (design D28). Turning on keeps what is shown (the real account is the starting point).
    this.offSandbox = onSandboxChange((on) => {
      this.errors = {};
      this.note = '';
      this.failed = '';
      const name = this.querySelector<HTMLInputElement>('#account-name');
      const email = this.querySelector<HTMLInputElement>('#account-email');
      if (on) {
        // What was in the fields (typed, maybe unsaved) is put back when the tutorial ends.
        if (name && email && !this.keptAside) this.keptAside = { name: name.value, email: email.value };
        return;
      }
      const back = this.keptAside;
      this.keptAside = null;
      if (back && name && email) {
        name.value = back.name;
        email.value = back.email;
      } else {
        this.filled = false;
        this.requestUpdate();
      }
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offSandbox?.();
    this.setupCtrl?.abort();
  }

  private async loadSetup(): Promise<void> {
    this.setupCtrl?.abort();
    const ctrl = (this.setupCtrl = new AbortController());
    this.setupError = '';
    try {
      const s = await api.setup.status({ signal: ctrl.signal });
      if (this.setupCtrl === ctrl) this.setup = s;
    } catch (e) {
      if (isAbort(e) || this.setupCtrl !== ctrl) return;
      this.setupError = e instanceof Error ? e.message : String(e);
    }
  }

  private onSetupAction(row: ChecklistRow): void {
    if (row.target === 'profile') location.hash = stageHref('settings', 'profile');
    else if (row.id === 'latex') void api.setup.warmup().catch(() => undefined).then(() => this.loadSetup());
    else if (row.target) emit(HUD_EVENTS.setupAgain, { step: row.target });
  }

  private setupSection() {
    const body = this.setupError
      ? html`<hud-error variant="block" data-testid="setup-status-error" heading="Couldn't read the setup status" message=${this.setupError} @hud-retry=${() => void this.loadSetup()}></hud-error>`
      : this.setup
        ? html`<hud-setup-checklist labelled-by="h-setup" .status=${this.setup} @hud-setup-action=${(e: CustomEvent<{ row: ChecklistRow }>) => this.onSetupAction(e.detail.row)}></hud-setup-checklist>`
        : html`<hud-state kind="loading" heading="Checking your setup…"></hud-state>`;
    return html`<section class="panel narrow" aria-labelledby="h-setup" data-testid="settings-setup">
      <h2 id="h-setup">Setup</h2>
      <p class="hint">
        What’s set up on this computer.<hud-info-tip
          label="About setup"
          text="The same list as the last step of the first-run setup. Each row has one action. Run setup again walks through the optional steps once more; nothing you already set up is lost."
        ></hud-info-tip>
      </p>
      ${body}
      <div class="actions">
        <button type="button" class="btn" data-testid="setup-again" @click=${() => emit(HUD_EVENTS.setupAgain, { step: 'resume' })}>
          <sl-icon name="arrow-repeat" aria-hidden="true"></sl-icon>Run setup again
        </button>
      </div>
    </section>`;
  }

  override updated(): void {
    // Fill once the account is known; never overwrite what is being typed.
    const a = this.acct.value;
    if (a && !this.filled) {
      this.filled = true;
      this.input('account-name').value = a.name;
      this.input('account-email').value = a.email;
    }
  }

  private input(id: string): HTMLInputElement {
    return this.querySelector<HTMLInputElement>(`#${id}`) as HTMLInputElement;
  }

  private async save(e?: Event): Promise<void> {
    e?.preventDefault();
    if (this.saving) return;
    const name = this.input('account-name').value;
    const email = this.input('account-email').value;
    this.errors = validateAccount(name, email);
    this.note = '';
    this.failed = '';
    if (this.errors.name || this.errors.email) {
      await this.updateComplete;
      this.input(this.errors.name ? 'account-name' : 'account-email').focus();
      return;
    }
    this.saving = true;
    try {
      const a = await saveAccount(name, email);
      this.input('account-name').value = a.name;
      this.input('account-email').value = a.email;
      const demo = sandbox.active.get();
      this.note = demo ? 'Saved (tutorial: nothing was stored).' : 'Saved.';
      toasts.show({ message: demo ? 'Tutorial: the account shows as saved. Your real name and email come back when the tutorial ends.' : 'Account saved', variant: 'ok', key: 'account' });
      await this.updateComplete;
      tutorialSignal('settings:account-saved');
    } catch (err) {
      this.failed = err instanceof Error ? err.message : String(err);
    } finally {
      this.saving = false;
    }
  }

  private field(id: 'account-name' | 'account-email', label: string, key: keyof AccountErrors, type: string, auto: string, max: number) {
    const err = this.errors[key];
    return html`<div class="field">
      <label class="field-label" for=${id}>${label}</label>
      <input
        id=${id}
        class="field-input"
        data-testid=${id}
        data-tutorial=${id}
        type=${type}
        maxlength=${max}
        autocomplete=${auto}
        required
        aria-invalid=${err ? 'true' : 'false'}
        aria-describedby=${err ? `${id}-error` : nothing}
        @input=${() => {
          if (this.errors[key]) this.errors = { ...this.errors, [key]: undefined };
          this.note = '';
        }}
      />
      ${err ? html`<p class="field-error" id="${id}-error"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${err}</p>` : nothing}
    </div>`;
  }

  override render() {
    return html`<section class="panel narrow" aria-labelledby="h-account">
      <h2 id="h-account">Account</h2>
      <p class="hint">
        Used across the app (Gmail sender, letters); stays on this computer.<hud-info-tip
          label="About your account"
          text="Your name and email are used as defaults across the app (Gmail sender, letters). They stay on this computer. Your resume header comes from the Profile tab."
        ></hud-info-tip>
      </p>
      <form class="account-form" novalidate autocomplete="on" @submit=${(e: Event) => void this.save(e)}>
        ${this.field('account-name', 'Name', 'name', 'text', 'name', 100)} ${this.field('account-email', 'Email', 'email', 'email', 'email', 254)}
        ${this.failed
          ? html`<hud-error class="panel-banner" variant="banner" no-dismiss data-testid="account-error" heading="Not saved" message=${this.failed} @hud-retry=${() => void this.save()}></hud-error>`
          : nothing}
        <div class="actions">
          <button type="submit" class="btn primary" data-testid="account-save" data-tutorial="account-save" aria-busy=${this.saving ? 'true' : 'false'} ?disabled=${this.saving}>
            ${this.saving ? html`<span class="spin" aria-hidden="true"></span>Saving…` : 'Save'}
          </button>
          <button type="button" class="btn ghost" data-testid="tour-replay" data-tutorial="account-tour-replay" @click=${() => emit(HUD_EVENTS.tourStart)}>
            <sl-icon name="question-circle" aria-hidden="true"></sl-icon>Replay the tour
          </button>
          <span class="note ok" data-testid="account-note" role="status">${this.note}</span>
        </div>
      </form>
    </section>
    ${this.setupSection()}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-settings-account': HudSettingsAccount;
  }
}
