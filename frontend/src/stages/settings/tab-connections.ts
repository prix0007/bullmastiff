import { LitElement, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { ApiError, api, isAbort, type MailSettings, type MailTestRecord } from '../../api';
import { announce } from '../../lib/announce';
import { SignalController } from '../../lib/signal-controller';
import { toasts } from '../../lib/toast';
import { account } from '../../lib/account';
import { emit, HUD_EVENTS } from '../../lib/events';
import { ago } from '../../lib/format';
import '../../components/hud-state';
import '../../components/hud-error';
import { onSandboxChange } from '../../lib/sandbox-events';
import { sandbox } from '../../tutorials/sandbox';
import { tutorialSignal } from '../../tutorials/signals';
import '../../components/hud-info-tip';
import '../../components/hud-gmail-tracking';
import '../../components/hud-busy-button';
import { lastTestText, newerTest, testMailConnection, MAIL_TEST_STEP_LABEL, type MailTestResult, type MailTestStep } from '../../lib/mail-test';
import './hud-settings-ai';

/** A connect control in a tutorial: shown, explained, never usable (spec: No connection is made). */
const TUTORIAL_OFF = '(tutorial: disabled)';

interface Outreach {
  settings: MailSettings & { configured: boolean };
  sent_today: number;
}

const DISARM_MS = 8_000;

/** Typing or arrow-stepping a number waits this long before it is saved (polish G7, p5-10). */
export const MAIL_SETTING_DEBOUNCE_MS = 700;

type MailKey = 'daily_cap' | 'follow_up_days';
const MAIL_RANGE: Record<MailKey, { min: number; max: number; id: string; what: string }> = {
  daily_cap: { min: 1, max: 100, id: 'cap', what: 'The daily send cap' },
  follow_up_days: { min: 0, max: 30, id: 'fdays', what: 'The follow-up delay' },
};

/** What is wrong with a typed cap or delay, or '' when it can be saved. */
export function mailSettingError(key: MailKey, raw: string): string {
  const { min, max, what } = MAIL_RANGE[key];
  const v = Number(raw);
  if (raw.trim() === '' || !Number.isInteger(v) || v < min || v > max) return `${what} is a whole number from ${min} to ${max}.`;
  return '';
}

/**
 * Settings → Connections: AI (`hud-settings-ai`: an API key in your keychain, your own Claude Code,
 * or Off) and Gmail (an app password kept in your system keychain, never shown again). Nothing is
 * ever sent from here.
 */
@customElement('hud-settings-connections')
export class HudSettingsConnections extends LitElement {
  @property({ type: Boolean }) active = false;
  /** Opened from Outreach or Inbox (`#settings-connections-gmail`): offer the way back. */
  @property({ type: Boolean }) fromOutreach = false;
  @state() private mail: Outreach | null = null;
  @state() private mailError = '';
  @state() private mailBusy = '';
  @state() private mailFailed: { message: string; retry: () => void } | null = null;
  @state() private armed = false;
  /** The Gmail test's running step (its busy label) and the result of this tab's last test. */
  @state() private testStep: MailTestStep = 'signing_in';
  @state() private testResult: MailTestResult | null = null;
  /** The longer help for the last Connect failure (behind an info tip next to the field error). */
  @state() private connectHelp = '';
  /** Inline field errors (polish G7): the cap and delay ranges, the Gmail form's missing fields. */
  @state() private fieldErr: Partial<Record<MailKey | 'gmail-email' | 'gmail-password', string>> = {};
  private mailTimers: Partial<Record<MailKey, ReturnType<typeof setTimeout>>> = {};
  private disarmTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly acct = new SignalController(this, account);
  private readonly tutorial = new SignalController(this, sandbox.active);
  private offSandbox: (() => void) | null = null;
  private keptAside: Record<string, string> | null = null;
  /** Fields to put back once the Gmail form is on screen again (after a tutorial). */
  private pendingFields: Record<string, string> | null = null;
  /**
   * Round 12 (a8-1, SAFETY): bumped whenever the sandbox turns on or off. A load that started in an
   * earlier one is dropped, so a demo answer never replaces (or outlives) the real one.
   */
  private epoch = 0;
  /** Whether `mail` is the real connection (loaded with the sandbox off, in this epoch). */
  private mailIsReal = false;

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    // A tutorial's sandbox turned on or off (design D28): show the demo Gmail, or the real one again.
    this.offSandbox = onSandboxChange((on) => {
      const ids = ['gmail-email', 'gmail-name', 'gmail-password'];
      // Typed Gmail fields are kept aside during the tutorial and put back when the form shows again.
      if (on && !this.keptAside && this.querySelector('#gmail-email')) {
        this.keptAside = Object.fromEntries(ids.map((id) => [id, this.querySelector<HTMLInputElement>(`#${id}`)?.value ?? '']));
      }
      if (!on) {
        this.pendingFields = this.keptAside;
        this.keptAside = null;
      }
      this.disarm();
      this.mailFailed = null;
      this.fieldErr = {};
      for (const t of Object.values(this.mailTimers)) clearTimeout(t);
      this.mailTimers = {};
      // The Gmail card is dropped (round 12, a8-1): the demo Gmail never stays (the AI card drops its own).
      this.epoch++;
      this.mail = null;
      this.mailIsReal = false;
      this.mailError = '';
      this.mailBusy = '';
      for (const id of ids) {
        const el = this.querySelector<HTMLInputElement>(`#${id}`);
        if (el) el.value = '';
      }
      if (this.active) void this.loadMail();
    });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offSandbox?.();
    this.disarm();
    for (const t of Object.values(this.mailTimers)) clearTimeout(t);
    this.mailTimers = {};
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('active') && this.active) void this.loadMail();
  }

  override updated(): void {
    const email = this.querySelector<HTMLInputElement>('#gmail-email');
    const name = this.querySelector<HTMLInputElement>('#gmail-name');
    if (this.pendingFields && email && !sandbox.active.get()) {
      for (const [id, v] of Object.entries(this.pendingFields)) {
        const el = this.querySelector<HTMLInputElement>(`#${id}`);
        if (el) el.value = v;
      }
      this.pendingFields = null;
    }
    // Gmail defaults come from the account (only while the fields are empty).
    const a = this.acct.value;
    if (a && email && !email.value) email.value = a.email;
    if (a && name && !name.value) name.value = a.name;
  }

  /** Answers to a load that started before the sandbox last turned on or off are ignored (a8-1). */
  private async loadMail(): Promise<void> {
    const epoch = this.epoch;
    const inTutorial = sandbox.active.get();
    try {
      const mail = (await api.outreach.overview()) as unknown as Outreach;
      if (epoch !== this.epoch || inTutorial !== sandbox.active.get()) return;
      this.mail = mail;
      this.mailIsReal = !inTutorial;
      this.mailError = '';
    } catch (e) {
      if (epoch !== this.epoch || isAbort(e)) return;
      this.mailError = e instanceof Error ? e.message : String(e);
    }
  }

  /**
   * Whether Disconnect may act (round 12, a8-1, SAFETY): in a tutorial only on the demo card (the
   * sandbox mocks it), and otherwise only on a real connection loaded with the sandbox off. A demo
   * card left on screen can never send the real DELETE /api/mail/account.
   */
  private canDisconnect(): boolean {
    if (!this.mail?.settings.configured) return false;
    return sandbox.active.get() ? !this.mailIsReal : this.mailIsReal;
  }

  /**
   * Focus the Gmail form (or Disconnect when connected) once the mail settings are loaded, so
   * "Connect Gmail" in Outreach or Inbox lands where the user types.
   */
  async focusGmail(): Promise<void> {
    for (let i = 0; i < 50; i++) {
      await this.updateComplete;
      const el = this.querySelector<HTMLElement>('#gmail-email, [data-testid="gmail-disconnect"]');
      if (el) {
        el.scrollIntoView({ block: 'nearest' });
        el.focus();
        // The address is prefilled from the account as a suggestion: selected, so typing replaces it.
        if (el instanceof HTMLInputElement) el.select();
        return;
      }
      if (this.mailError) return;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  private val(id: string): string {
    return this.querySelector<HTMLInputElement>(`#${id}`)?.value ?? '';
  }

  private async connectMail(e?: Event): Promise<void> {
    e?.preventDefault();
    if (this.mailBusy || sandbox.active.get()) return;
    const email = this.val('gmail-email').trim();
    const password = this.val('gmail-password').replace(/\s+/g, '');
    const errs: typeof this.fieldErr = {};
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) errs['gmail-email'] = 'Enter the Gmail address you send from.';
    if (!password) errs['gmail-password'] = 'Paste the 16-character Google app password.';
    this.fieldErr = errs;
    if (errs['gmail-email'] || errs['gmail-password']) {
      await this.updateComplete;
      this.querySelector<HTMLInputElement>(errs['gmail-email'] ? '#gmail-email' : '#gmail-password')?.focus();
      return;
    }
    this.mailBusy = 'Connecting…';
    this.mailFailed = null;
    try {
      await api.outreach.connectMail({ email, from_name: this.val('gmail-name').trim(), app_password: this.val('gmail-password') });
      toasts.show({ message: 'Gmail connected', variant: 'ok', key: 'gmail' });
      this.testResult = null;
      await this.loadMail();
      emit(HUD_EVENTS.refresh);
    } catch (err) {
      // Google or the server said no (a wrong address or password): that is about the field. The
      // banner, with Retry, is for a request that never got an answer (p5-13).
      if (err instanceof ApiError && err.kind === 'http' && err.status >= 400 && err.status < 500) {
        this.connectHelp = typeof err.body?.help === 'string' ? err.body.help : '';
        this.fieldErr = { 'gmail-password': err.message };
        await this.updateComplete;
        this.querySelector<HTMLInputElement>('#gmail-password')?.focus();
      } else {
        this.mailFailed = { message: `Gmail is not connected: ${err instanceof Error ? err.message : String(err)}`, retry: () => void this.connectMail() };
      }
    } finally {
      this.mailBusy = '';
    }
  }

  /** Test the saved account: sign in and check sending, nothing sent or saved (desktop-first-run D5). */
  private readonly runTest = async (signal: AbortSignal): Promise<MailTestResult> => {
    this.testStep = 'signing_in';
    const r = await testMailConnection({}, { signal, onStep: (s) => (this.testStep = s) });
    this.testResult = r;
    return r;
  };

  private renderTest(tut: boolean) {
    const last = newerTest<MailTestRecord>(this.testResult, this.mail?.settings.last_test);
    const text = lastTestText(last);
    return html`<div class="gmail-test">
      <hud-busy-button
        data-testid="gmail-test"
        size="sm"
        icon="plug"
        label="Test connection"
        busy-label=${MAIL_TEST_STEP_LABEL[this.testStep]}
        cancellable
        ?disabled=${tut || !this.mailIsReal || !!this.mailBusy}
        .action=${this.runTest}
      ></hud-busy-button>
      <hud-info-tip label="About the test" text="Signs in to Gmail and checks that sending would work. Nothing is sent and nothing is saved."></hud-info-tip>
      <p class="state-sub ${last && !last.ok ? 'fail' : ''}" data-testid="gmail-test-status" role="status">${text
        ? html`<sl-icon name=${last?.ok ? 'check-circle' : 'exclamation-triangle'} aria-hidden="true"></sl-icon>${text}${last && !last.ok && last.help
              ? html`<hud-info-tip data-testid="gmail-test-help" label="How to fix it" text=${last.help}></hud-info-tip>`
              : nothing}`
        : nothing}</p>
    </div>`;
  }

  private disarm(): void {
    if (this.disarmTimer) clearTimeout(this.disarmTimer);
    this.disarmTimer = null;
    this.armed = false;
  }

  /** Two steps, like every destructive action: the first arms ("Confirm disconnect"), the second acts. */
  private async disconnectMail(): Promise<void> {
    if (this.mailBusy) return;
    if (!this.canDisconnect()) {
      this.disarm();
      void this.loadMail();
      return;
    }
    if (!this.armed) {
      this.armed = true;
      announce('Press again to disconnect Gmail');
      this.disarmTimer = setTimeout(() => this.disarm(), DISARM_MS);
      return;
    }
    this.disarm();
    const epoch = this.epoch;
    this.mailBusy = 'Disconnecting…';
    this.mailFailed = null;
    try {
      await api.outreach.disconnectMail();
      if (epoch !== this.epoch) return;
      this.testResult = null;
      toasts.show({
        message: sandbox.active.get() ? 'Tutorial: the demo Gmail is disconnected. Your real connection is untouched.' : 'Gmail disconnected; the app password was removed from your system keychain',
        variant: 'ok',
        key: 'gmail',
      });
      await this.loadMail();
      emit(HUD_EVENTS.refresh);
      await this.updateComplete;
      tutorialSignal('settings:gmail-disconnected');
    } catch (err) {
      if (epoch !== this.epoch || isAbort(err)) return;
      this.mailFailed = { message: `Gmail is still connected: ${err instanceof Error ? err.message : String(err)}`, retry: () => void this.disconnectMail() };
    } finally {
      this.mailBusy = '';
    }
  }

  /** Typing or an arrow step: check now, save once the field has been still for a moment. */
  private onMailInput(key: MailKey, input: HTMLInputElement): void {
    clearTimeout(this.mailTimers[key]);
    const err = mailSettingError(key, input.value);
    this.fieldErr = { ...this.fieldErr, [key]: err || undefined };
    if (err) return;
    this.mailTimers[key] = setTimeout(() => this.commitMail(key, input), MAIL_SETTING_DEBOUNCE_MS);
  }

  /** Leaving the field or Enter saves at once (when it is valid and changed). */
  private commitMail(key: MailKey, input: HTMLInputElement): void {
    clearTimeout(this.mailTimers[key]);
    delete this.mailTimers[key];
    const err = mailSettingError(key, input.value);
    this.fieldErr = { ...this.fieldErr, [key]: err || undefined };
    const saved = this.mail?.settings[key];
    if (err || Number(input.value) === saved) return;
    void this.saveMailSetting(key, Number(input.value));
  }

  /** Escape puts back the saved value and drops the error. */
  private revertMail(key: MailKey, input: HTMLInputElement): void {
    clearTimeout(this.mailTimers[key]);
    delete this.mailTimers[key];
    const saved = this.mail?.settings[key];
    if (saved !== undefined) input.value = String(saved);
    this.fieldErr = { ...this.fieldErr, [key]: undefined };
  }

  private mailField(key: MailKey, label: string, help: string, tutorial: string, value: number) {
    const { min, max, id } = MAIL_RANGE[key];
    const err = this.fieldErr[key];
    return html`<div class="field">
      <label class="field-label" for=${id}>${label}</label>
      <input
        id=${id}
        class="field-input"
        data-tutorial=${tutorial}
        type="number"
        inputmode="numeric"
        min=${min}
        max=${max}
        step="1"
        .value=${String(value)}
        aria-invalid=${err ? 'true' : 'false'}
        aria-describedby="${id}-help${err ? ` ${id}-err` : ''}"
        @input=${(e: Event) => this.onMailInput(key, e.target as HTMLInputElement)}
        @blur=${(e: Event) => this.commitMail(key, e.target as HTMLInputElement)}
        @keydown=${(e: KeyboardEvent) => {
          const el = e.target as HTMLInputElement;
          if (e.key === 'Enter') {
            e.preventDefault();
            this.commitMail(key, el);
          } else if (e.key === 'Escape' && (err || this.mailTimers[key])) {
            e.stopPropagation();
            this.revertMail(key, el);
          }
        }}
      />
      <p class="field-help" id="${id}-help">${help}</p>
      ${err ? html`<p class="field-error" id="${id}-err" data-testid="${id}-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${err} Esc puts back ${this.mail?.settings[key]}.</p>` : nothing}
    </div>`;
  }

  private clearField(id: 'gmail-email' | 'gmail-password'): void {
    if (id === 'gmail-password') this.connectHelp = '';
    if (this.fieldErr[id]) this.fieldErr = { ...this.fieldErr, [id]: undefined };
  }

  private gmailField(id: 'gmail-email' | 'gmail-password', label: string, control: unknown) {
    const err = this.fieldErr[id];
    return html`<div class="field">
      <label class="field-label" for=${id}>${label}</label>
      ${control}
      ${err
        ? html`<p class="field-error" id="${id}-err" data-testid="${id}-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${err}${id === 'gmail-password' && this.connectHelp
            ? html`<hud-info-tip data-testid="gmail-connect-help" label="How to fix it" text=${this.connectHelp}></hud-info-tip>`
            : nothing}</p>`
        : nothing}
    </div>`;
  }

  private async saveMailSetting(key: MailKey, value: number): Promise<void> {
    this.mailFailed = null;
    try {
      await api.outreach.mailSettings({ [key]: value });
      toasts.show({ message: key === 'daily_cap' ? 'Daily send cap saved' : 'Follow-up delay saved', variant: 'ok', key: 'gmail' });
      await this.loadMail();
      await this.updateComplete;
      tutorialSignal('settings:mail-saved');
    } catch (err) {
      if (isAbort(err)) return;
      this.mailFailed = { message: `Not saved: ${err instanceof Error ? err.message : String(err)}`, retry: () => void this.saveMailSetting(key, value) };
    }
  }

  private renderGmail() {
    const tut = this.tutorial.value;
    const m = this.mail;
    const st = m?.settings;
    return html`<section class="panel" aria-labelledby="h-gmail">
      <h2 id="h-gmail">Gmail <span class="tag" id="sent-today">${st ? (st.configured ? `${m?.sent_today ?? 0}/${st.daily_cap} sent in 24h` : 'not connected') : ''}</span></h2>
      ${this.fromOutreach
        ? html`<p class="hint">Outreach and Inbox send and read mail through this connection. <a class="btn sm" data-testid="gmail-back-outreach" href="#outreach"><sl-icon name="arrow-left" aria-hidden="true"></sl-icon>Back to Outreach</a></p>`
        : nothing}
      ${this.mailError && !m
        ? html`<hud-error variant="block" heading="Couldn't load the Gmail settings" message=${this.mailError} @hud-retry=${() => void this.loadMail()}></hud-error>`
        : nothing}
      ${st?.configured
        ? html`<div class="state-row">
              <div class="state">
                <span class="dot on" aria-hidden="true"></span>
                <div class="state-text">
                  <span data-testid="gmail-status">Connected as ${st.email}${st.from_name ? ` (sending as ${st.from_name})` : ''}</span>
                  <span class="state-sub ${st.last_error ? 'fail' : ''}" data-testid="gmail-inbox-status">${st.last_error ? `Last inbox check failed: ${st.last_error}` : st.last_check_ms ? `Inbox last checked ${ago(st.last_check_ms)}.` : 'Inbox not checked yet.'}</span>
                </div>
              </div>
              <button
                type="button"
                class="btn sm danger ${this.armed ? 'armed' : ''}"
                data-testid="gmail-disconnect"
                data-tutorial="connections-disconnect"
                aria-label=${this.armed ? 'Confirm: disconnect Gmail' : 'Disconnect Gmail'}
                aria-busy=${this.mailBusy ? 'true' : 'false'}
                ?disabled=${!!this.mailBusy}
                @click=${() => void this.disconnectMail()}
                @blur=${() => this.disarm()}
                @keydown=${(e: KeyboardEvent) => {
                  if (e.key === 'Escape' && this.armed) {
                    e.stopPropagation();
                    this.disarm();
                    announce('Disconnect cancelled');
                  }
                }}
              >
                ${this.mailBusy ? html`<span class="spin" aria-hidden="true"></span>${this.mailBusy}` : this.armed ? 'Disconnect?' : 'Disconnect'}
              </button>
            </div>
            ${this.renderTest(tut)}
            <div class="field-row mail-fields">
              ${this.mailField('daily_cap', 'Daily send cap', 'Emails a day, 1 to 100. Saved as you change it.', 'connections-cap', st.daily_cap)}
              ${this.mailField('follow_up_days', 'Follow up after (days)', 'Days without a reply, 0 to 30 (0: never suggest). Saved as you change it.', 'connections-follow-up', st.follow_up_days)}
            </div>
            ${this.mailIsReal && !tut ? html`<hud-gmail-tracking></hud-gmail-tracking>` : nothing}`
        : m
          ? html`<form autocomplete="off" novalidate @submit=${(e: Event) => void this.connectMail(e)}>
              <p class="hint" data-testid="gmail-hint">
                Use a Google <b>app password</b> (Security → 2-Step Verification → App passwords).<hud-info-tip
                  label="About app passwords"
                  text="Use a Google app password (Google Account → Security → 2-Step Verification → App passwords). It is kept in your system keychain and never shown again. Nothing is sent without your confirmation."
                ></hud-info-tip>
              </p>
              <p class="hint">Nothing is sent without your confirmation.</p>
              ${this.gmailField('gmail-email', 'Gmail address', html`<input id="gmail-email" class="field-input" type="email" data-testid="gmail-email" data-tutorial="connections-gmail-email" placeholder="you@gmail.com" autocomplete="username" aria-invalid=${this.fieldErr['gmail-email'] ? 'true' : 'false'} aria-describedby=${this.fieldErr['gmail-email'] ? 'gmail-email-err' : nothing} @input=${() => this.clearField('gmail-email')} />`)}
              <div class="field">
                <label class="field-label" for="gmail-name">Send as (name) <span class="opt">(optional)</span></label>
                <input id="gmail-name" class="field-input" data-testid="gmail-name" placeholder="Your name" />
              </div>
              ${this.gmailField(
                'gmail-password',
                'App password',
                html`<input id="gmail-password" class="field-input" type="password" data-testid="gmail-password" placeholder="xxxx xxxx xxxx xxxx" autocomplete="current-password" aria-invalid=${this.fieldErr['gmail-password'] ? 'true' : 'false'} aria-describedby="gmail-password-help${this.fieldErr['gmail-password'] ? ' gmail-password-err' : ''}" @input=${() => this.clearField('gmail-password')} />
                  <p class="field-help" id="gmail-password-help">16 letters from Google; spaces are fine.</p>`,
              )}
              <div class="actions">
                <button
                  type="submit"
                  class="btn primary"
                  data-testid="gmail-connect"
                  data-tutorial="connections-gmail-connect"
                  aria-describedby=${tut ? 'gmail-tutorial-note' : nothing}
                  aria-busy=${this.mailBusy ? 'true' : 'false'}
                  ?disabled=${!!this.mailBusy || tut}
                >
                  ${this.mailBusy ? html`<span class="spin" aria-hidden="true"></span>${this.mailBusy}` : tut ? `Connect Gmail ${TUTORIAL_OFF}` : 'Connect Gmail'}
                </button>
              </div>
              ${tut
                ? html`<p class="hint" id="gmail-tutorial-note" data-testid="gmail-tutorial-note">In a tutorial Gmail is never connected: nothing is checked with Google and no password is stored.</p>`
                : nothing}
            </form>`
          : !this.mailError
            ? html`<hud-state kind="loading" heading="Loading the Gmail settings…"></hud-state>`
            : nothing}
      ${this.mailFailed
        ? html`<hud-error class="panel-banner" variant="banner" no-dismiss data-testid="gmail-error" heading=${this.mailFailed.message} @hud-retry=${() => this.mailFailed?.retry()}></hud-error>`
        : nothing}
    </section>`;
  }

  override render() {
    return html`<div class="two">
      <div class="col"><hud-settings-ai .active=${this.active}></hud-settings-ai></div>
      <div class="col">${this.renderGmail()}</div>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-settings-connections': HudSettingsConnections;
  }
}
