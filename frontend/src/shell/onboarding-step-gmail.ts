import { LitElement, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { api, ApiError, isAbort } from '../api';
import { announce } from '../lib/announce';
import { MAIL_TEST_STEP_LABEL, testMailConnection, type MailTestStep } from '../lib/mail-test';
import { adoptSetupStyles } from './setup-styles';
import { emptyGmailDraft, type GmailDraft } from './onboarding-drafts';
import '../components/hud-info-tip';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

/** Google's own pages, opened in the user's browser (links only: nothing loads from them). */
const GOOGLE_2SV_URL = 'https://myaccount.google.com/signinoptions/twosv';
const GOOGLE_APP_PASSWORDS_URL = 'https://myaccount.google.com/apppasswords';

export { emptyGmailDraft, type GmailDraft };

const GMAIL = /@(gmail|googlemail)\.com$/i;

/**
 * Plain copy for each mail error code (desktop-first-run D5; the server maps transport errors to
 * these in `classify_mail_error`). Never the raw server text.
 */
export const MAIL_ERROR_COPY: Record<string, string> = {
  // The same words as the server's `MailErrorCode::message` (src/mail/transport.rs), used when an
  // answer carries only the code.
  auth_failed: 'Google rejected the password. Make a new app password and paste it.',
  two_step_off: 'Turn on 2-Step Verification in your Google Account, then make an app password.',
  app_passwords_blocked: "This account can't use app passwords. Ask your Google Workspace admin, or use another Gmail.",
  imap_disabled: 'IMAP is off for this Gmail. Turn it on in Gmail settings, then try again.',
  offline: "Can't reach Gmail. Check your internet connection, then try again.",
  timeout: "Gmail didn't answer in time. Try again.",
  unknown: "Couldn't sign in to Gmail. Try again, or make a new app password.",
};

export function mailErrorText(code: string | undefined | null): string {
  return MAIL_ERROR_COPY[code ?? ''] ?? MAIL_ERROR_COPY.unknown!;
}

/**
 * S4 Gmail (desktop-first-run D5): a three-item walkthrough (links open in the system browser), the
 * address and name prefilled from About you when it is a Gmail address, Test connection (signs in,
 * saves nothing; `POST /api/mail/test` from the mail stream) and Connect Gmail as the primary
 * (`PUT /api/mail/account`). Errors are the mapped plain copy, never raw transport text.
 */
@customElement('onboarding-step-gmail')
export class OnboardingStepGmail extends LitElement {
  @property({ attribute: false }) draft: GmailDraft = emptyGmailDraft();
  @property({ attribute: false }) aboutEmail = '';
  @property({ attribute: false }) aboutName = '';
  @state() private result: { ok: boolean; text: string; code: string } | null = null;
  @state() private testing = false;
  @state() private step: MailTestStep | null = null;
  @state() private errors: { email?: string; password?: string } = {};
  private ctrl: AbortController | null = null;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    adoptSetupStyles(this);
    if ((!this.draft.email || this.draft.prefilled) && GMAIL.test(this.aboutEmail.trim())) {
      this.draft.email = this.aboutEmail.trim();
      this.draft.prefilled = true;
    }
    if (!this.draft.from_name) this.draft.from_name = this.aboutName.trim();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.ctrl?.abort();
  }

  get primaryLabel(): string {
    return 'Connect Gmail';
  }

  private validate(): boolean {
    const errors: { email?: string; password?: string } = {};
    if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(this.draft.email.trim())) errors.email = 'Enter the Gmail address you send from.';
    if (!this.draft.password.replace(/\s+/g, '')) errors.password = 'Paste the 16-character app password.';
    this.errors = errors;
    const first = errors.email ? 'setup-gmail-email' : errors.password ? 'setup-gmail-password' : '';
    if (first) void this.updateComplete.then(() => this.querySelector<HTMLInputElement>(`#${first}`)?.focus());
    return !first;
  }

  private fail(e: unknown): void {
    const code = e instanceof ApiError ? e.code : '';
    const text =
      e instanceof ApiError && (e.status === 404 || e.status === 405)
        ? 'Test isn’t available in this version. Connect Gmail checks the password too.'
        : mailErrorText(code || (e instanceof ApiError && e.kind === 'network' ? 'offline' : 'unknown'));
    this.show(false, text, code);
  }

  private show(ok: boolean, text: string, code: string): void {
    this.result = { ok, text, code };
    announce(text, { from: 'chrome' });
  }

  /** Test connection (fr-mail's `POST /api/mail/test`): signs in and checks sending, saves nothing. */
  private async test(): Promise<void> {
    if (this.testing || !this.validate()) return;
    this.ctrl?.abort();
    const ctrl = (this.ctrl = new AbortController());
    this.testing = true;
    this.step = null;
    this.result = null;
    try {
      const r = await testMailConnection({ email: this.draft.email.trim(), app_password: this.draft.password }, { signal: ctrl.signal, onStep: (s) => (this.step = s) });
      if (r.ok) this.show(true, 'Signed in. Gmail works.', 'ok');
      else this.show(false, r.message || mailErrorText(r.code), r.code ?? 'unknown');
    } catch (e) {
      if (!isAbort(e)) this.fail(e);
    } finally {
      if (this.ctrl === ctrl) {
        this.testing = false;
        this.step = null;
      }
    }
  }

  /** The primary: connect (the server signs in first). True when the wizard may go on. */
  async submit(signal?: AbortSignal): Promise<boolean> {
    if (!this.validate()) return false;
    try {
      await api.outreach.connectMail({ email: this.draft.email.trim(), app_password: this.draft.password, from_name: this.draft.from_name.trim() || undefined }, { signal });
      this.draft.password = '';
      return true;
    } catch (e) {
      if (!isAbort(e)) this.fail(e);
      return false;
    }
  }

  private field(id: 'setup-gmail-email' | 'setup-gmail-name' | 'setup-gmail-password', label: string, key: 'email' | 'from_name' | 'password', type: string, auto: string, err?: string, optional = false) {
    return html`<div class="field">
      <label class="field-label" for=${id}>${label}${optional ? html` <span class="opt">(optional)</span>` : nothing}</label>
      <input
        id=${id}
        data-testid=${id}
        class="field-input"
        type=${type}
        autocomplete=${auto}
        spellcheck="false"
        .value=${this.draft[key]}
        aria-invalid=${err ? 'true' : 'false'}
        aria-describedby=${err ? `${id}-error` : nothing}
        @input=${(e: Event) => {
          this.draft[key] = (e.target as HTMLInputElement).value;
          if (key === 'email') this.draft.prefilled = false;
          if (err) this.errors = {};
        }}
      />
      ${err ? html`<p class="field-error" id="${id}-error">${err}</p>` : nothing}
    </div>`;
  }

  override render() {
    const r = this.result;
    return html`<div class="wiz-step" data-testid="setup-gmail">
      <p class="wiz-hint">
        Send follow-ups and see replies from your Gmail.<hud-info-tip
          in-modal
          label="About Gmail"
          text="Bullmastiff signs in with an app password, a separate password Google makes for one app. It needs 2-Step Verification on. Work and school (Workspace) accounts may have app passwords turned off by their admin. The password is kept in your system keychain."
        ></hud-info-tip>
      </p>
      <ol class="setup-walk" data-testid="setup-gmail-walkthrough">
        <li id="setup-gmail-2sv">Turn on 2-Step Verification: <a href=${GOOGLE_2SV_URL} target="_blank" rel="noopener noreferrer">Google security (opens in your browser)</a></li>
        <li>Create an app password: <a href=${GOOGLE_APP_PASSWORDS_URL} target="_blank" rel="noopener noreferrer">App passwords (opens in your browser)</a></li>
        <li>Paste it below.</li>
      </ol>
      <div class="wiz-fields">
        ${this.field('setup-gmail-email', 'Gmail address', 'email', 'email', 'email', this.errors.email)}
        ${this.field('setup-gmail-name', 'Name on your emails', 'from_name', 'text', 'name', undefined, true)}
        ${this.field('setup-gmail-password', 'App password', 'password', 'password', 'off', this.errors.password)}
      </div>
      <div class="setup-actions">
        <button type="button" class="btn" data-testid="setup-gmail-test" aria-busy=${this.testing ? 'true' : 'false'} ?disabled=${this.testing} @click=${() => void this.test()}>
          ${this.testing ? html`<span class="spin" aria-hidden="true"></span>${this.step ? MAIL_TEST_STEP_LABEL[this.step] : 'Testing…'}` : 'Test connection'}
        </button>
      </div>
      <p class="setup-result ${r ? (r.ok ? 'ok' : 'bad') : ''}" role="status" data-testid="setup-gmail-result">
        ${r ? html`<sl-icon name=${r.ok ? 'check2-circle' : 'exclamation-circle'} aria-hidden="true"></sl-icon><span>${r.text}${r.code === 'two_step_off' ? html` <a href="#setup-gmail-2sv">See step 1</a>` : nothing}</span>` : nothing}
      </p>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'onboarding-step-gmail': OnboardingStepGmail;
  }
}
