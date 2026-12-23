import { css, html, nothing, type PropertyValues } from 'lit';
import { serveGoto } from '../../lib/goto';
import { customElement, state } from 'lit/decorators.js';
import { StageElement } from '../stage-element';
import { controlStyles, panelStyles } from '../../components/styles';
import { formStyles } from '../../components/form-styles';
import { announce } from '../../lib/announce';
import { SignalController } from '../../lib/signal-controller';
import { toasts } from '../../lib/toast';
import '../../components/hud-state';
import { EMPTY } from '../../lib/empty-states';
import '../../components/hud-error';
import '../../components/hud-confirm-delete';
import '../../components/hud-info-tip';
import { outreachApi, type Contact, type EmailKind, type OutreachEmail, type OutreachOverview } from '../../lib/outreach-api';
import { BusyController, busyButton, confirmLabel } from '../../components/busy-controller';
import { outreachStore } from '../../lib/outreach-store';
import { outreachStyles } from '../../components/outreach-styles';
import { ago } from '../../lib/format';
import { markOnly } from '../../lib/assistant-unsaved';
import { trackAssistantItem } from '../../lib/assistant-item';
import { contactLine, contactsFor, draftState, dueFollowUps, emailStatusBadge, emailsOf, gmailNotice, openDraftFor, pickApp, sendConfirmParts, sendLog } from './logic';
import type { EmailStatus } from '../../lib/outreach-api';
import '../../tutorials/hud-learn-this';
import { tutorialSignal } from '../../tutorials/signals';
import { tutorialChip } from '../../lib/tutorial-chip';
import { onSandboxChange } from '../../lib/sandbox-events';
import { outreachRoute, replaceHash } from '../../lib/deep-links';
import '../../components/hud-copy-button';
import '../../components/hud-ai-needed';
import { aiOn, aiStatus, ensureAiStatus } from '../../lib/ai-state';

interface Edit {
  subject: string;
  body: string;
  attach_pdf: boolean;
}

type ContactField = 'name' | 'email';

/**
 * Outreach (p4 T2c): pick an application, add the contacts you found yourself, draft an email from
 * the profile (the server composes it; Polish is server-guarded), edit it, and send it with the
 * tailored resume attached, only after an explicit, named confirm. Follow-ups due, the send log and
 * the Gmail/mail settings live here too.
 */
@customElement('hud-stage-outreach')
export class HudStageOutreach extends StageElement {
  static override styles = [
    StageElement.styles,
    controlStyles,
    outreachStyles,
    formStyles,
    panelStyles,
    css`
      :host {
        container-type: inline-size;
      }
      .col > .panel + .panel {
        margin-top: 0;
      }
      .editor {
        display: grid;
        gap: var(--sp-3);
        container-type: inline-size;
      }
      .panel-head .to {
        color: var(--muted);
        font-size: var(--fs-sm);
        font-weight: var(--fw-regular);
        letter-spacing: var(--track-tight);
        text-transform: none;
        overflow-wrap: anywhere;
      }
      .panel-head .tag {
        flex-basis: 100%;
      }
      #mail-settings {
        margin-bottom: var(--sp-4);
      }
      .refresh-error {
        margin: 0 0 var(--sp-4);
      }
      .contacts {
        margin-top: var(--sp-3);
      }
      /* p4-11: in a narrow editor (390) Save and Polish share a row, Send spans the next one, and
         Delete sits at the right edge under it, never alone at the left. */
      @container (max-width: 440px) {
        .draft-acts {
          display: grid;
          grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        }
        .draft-acts > .busy,
        .draft-acts > .busy > .btn:first-child {
          width: 100%;
        }
        .draft-acts > .busy > .btn:first-child {
          flex: 1;
          white-space: normal;
        }
        .draft-acts > [data-testid='draft-send'],
        .draft-acts > .confirm-row {
          grid-column: 1 / -1;
        }
        .draft-acts > hud-confirm-delete {
          grid-column: 1 / -1;
          justify-self: end;
          margin-left: 0;
        }
      }
    `,
  ];

  private readonly store = new SignalController(this, outreachStore.state);
  /** Polish follows Settings → Connections → AI live (desktop-ai-provider D7). */
  private readonly ai = new SignalController(this, aiStatus);
  private off: (() => void) | null = null;

  @state() private appId: string | null = null;
  @state() private draftId: string | null = null;
  @state() private edit: Edit = { subject: '', body: '', attach_pdf: true };
  @state() private stateText = '';
  @state() private armed = false;
  @state() private contactErrors: Partial<Record<ContactField, string>> = {};

  private readonly addBusy = new BusyController(this, 'Add contact');
  private readonly removeBusy = new BusyController(this, 'Delete contact');
  private readonly saveBusy = new BusyController(this, 'Save draft');
  private readonly polishBusy = new BusyController(this, 'Polish with Claude');
  private readonly sendBusy = new BusyController(this, 'Send');
  private readonly deleteBusy = new BusyController(this, 'Delete draft');
  private readonly draftBusy = new Map<string, BusyController>();

  private readonly onAppsChanged = () => void outreachStore.refresh();
  private offSandbox: (() => void) | null = null;
  /** The assistant's selected item (add-assistant 6.4): the open draft's contact, else the application. */
  private readonly assistantItem = trackAssistantItem('outreach', () => {
    const c = this.draft ? this.contact(this.draft.contact_id) : undefined;
    if (c) return { kind: 'contact', id: c.id, label: c.name };
    const a = this.appId ? this.store.value.apps.find((x) => x.id === this.appId) : undefined;
    return a ? { kind: 'application', id: a.id, label: a.job } : null;
  });

  override connectedCallback(): void {
    super.connectedCallback();
    void ensureAiStatus();
    this.setAttribute('data-testid', 'view-outreach');
    this.off = outreachStore.subscribe();
    window.addEventListener('hud-applications-changed', this.onAppsChanged);
    this.offSandbox = onSandboxChange((on) => this.sandboxChanged(on));
    // Go to item (lib/goto): a contact card scrolls to the contact and focuses its first control.
    this.offGoto = serveGoto(this, ['contact'], () => !!outreachStore.state.get().data, async (t) => {
      await this.updateComplete;
      const row = t.id ? this.renderRoot.querySelector<HTMLElement>(`[data-contact-id="${CSS.escape(t.id)}"]`) : null;
      if (!row) return false;
      row.scrollIntoView?.({ block: 'center' });
      (row.querySelector<HTMLElement>('button, a, [tabindex]') ?? row).focus({ preventScroll: true });
      return true;
    });
    void outreachStore.refresh();
  }

  private offGoto: (() => void) | null = null;

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.off?.();
    this.offSandbox?.();
    window.removeEventListener('hud-applications-changed', this.onAppsChanged);
    this.assistantItem.off();
    this.offGoto?.();
    markOnly('email', null);
  }

  /** What was on screen before a tutorial (an unsaved draft, typed contact fields), put back after it. */
  private keptAside: { appId: string | null; draftId: string | null; edit: Edit; fields: Record<string, string> } | null = null;

  /**
   * A tutorial's sandbox turned on or off (design D28): the store reloads (demo or real data); this
   * view forgets what it showed of the other side: the open draft, the picked application and typed
   * contact fields. Your own unsaved draft and typed fields are kept aside and come back after.
   */
  private sandboxChanged(on: boolean): void {
    const fieldIds = ['#contact-name', '#contact-email', '#contact-role'];
    if (on && !this.keptAside) {
      this.keptAside = { appId: this.appId, draftId: this.draftId, edit: { ...this.edit }, fields: Object.fromEntries(fieldIds.map((id) => [id, this.q<HTMLInputElement>(id)?.value ?? ''])) };
    }
    const back = on ? null : this.keptAside;
    if (!on) this.keptAside = null;
    this.closeEditor();
    this.appId = null;
    this.contactErrors = {};
    this.stateText = '';
    for (const b of [this.addBusy, this.removeBusy, this.saveBusy, this.polishBusy, this.sendBusy, this.deleteBusy, ...this.draftBusy.values()]) b.clear();
    for (const id of fieldIds) {
      const input = this.q<HTMLInputElement>(id);
      if (input) input.value = '';
    }
    if (back) void outreachStore.refresh().then(() => this.putBack(back));
  }

  private async putBack(back: NonNullable<HudStageOutreach['keptAside']>): Promise<void> {
    const data = this.data;
    if (!data) return;
    if (back.appId && this.store.value.apps.some((a) => a.id === back.appId)) this.appId = back.appId;
    const m = back.draftId ? data.emails.find((x) => x.id === back.draftId) : undefined;
    if (m) {
      this.appId = m.app_id;
      this.draftId = m.id;
      this.edit = back.edit;
      this.stateText = draftState(m);
    }
    await this.updateComplete;
    for (const [id, v] of Object.entries(back.fields)) {
      const input = this.q<HTMLInputElement>(id);
      if (input && v) input.value = v;
    }
  }

  /** The shell sets `route` on every visit: refresh then (the old HUD did the same). */
  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('route') && changed.get('route') !== undefined) void outreachStore.refresh();
    // #outreach-mail (the old Inbox "Connect Gmail" link): the Gmail form lives in Settings.
    if (changed.has('route') && this.route[0] === 'mail') this.openMail(true);
    if (changed.has('route')) this.pendingEmail = outreachRoute(this.route)?.id ?? this.pendingEmail;
    const st = this.store.value;
    const next = pickApp(st.apps, this.appId);
    if (next !== this.appId) this.appId = next;
  }

  private get data(): OutreachOverview | null {
    return this.store.value.data;
  }

  private busyFor(key: string, label: string): BusyController {
    let b = this.draftBusy.get(key);
    if (!b) {
      b = new BusyController(this, label);
      this.draftBusy.set(key, b);
    }
    return b;
  }

  private contact(id: string): Contact | undefined {
    return this.data?.contacts.find((c) => c.id === id);
  }

  private get draft(): OutreachEmail | undefined {
    return this.draftId ? this.data?.emails.find((m) => m.id === this.draftId) : undefined;
  }

  private q<T extends HTMLElement>(sel: string): T | null {
    return this.renderRoot.querySelector<T>(sel);
  }

  // ------------------------------------------------------------------ contacts

  private addContact(): void {
    const name = this.q<HTMLInputElement>('#contact-name')?.value.trim() ?? '';
    const email = this.q<HTMLInputElement>('#contact-email')?.value.trim() ?? '';
    const role = this.q<HTMLInputElement>('#contact-role')?.value.trim() ?? '';
    const errors: Partial<Record<ContactField, string>> = {};
    if (!name) errors.name = 'Enter their name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Enter their email address (one you know, never a guess).';
    this.contactErrors = errors;
    if (Object.keys(errors).length) {
      void this.updateComplete.then(() => this.q<HTMLElement>(errors.name ? '#contact-name' : '#contact-email')?.focus());
      return;
    }
    const appId = this.appId;
    if (!appId) return;
    void this.addBusy.run(async (signal) => {
      const c = await outreachApi.addContact({ app_id: appId, name, email, role }, { signal });
      for (const id of ['#contact-name', '#contact-email', '#contact-role']) {
        const input = this.q<HTMLInputElement>(id);
        if (input) input.value = '';
      }
      await outreachStore.refresh();
      announce(`Added ${c.name}`);
      this.q<HTMLElement>('#contact-name')?.focus();
      await this.updateComplete;
      tutorialSignal('outreach:contact-added');
    });
  }

  private removeContact(c: Contact): void {
    void this.removeBusy.run(async (signal) => {
      await outreachApi.removeContact(c.id, { signal });
      if (this.draft?.contact_id === c.id) this.closeEditor();
      await outreachStore.refresh();
      announce(`Deleted ${c.name}`);
    });
  }

  // ------------------------------------------------------------------ drafts

  /** Open the contact's unsent draft of this kind, or ask the server to compose one. */
  private draftFor(c: Contact, kind: EmailKind = 'initial'): void {
    const data = this.data;
    if (!data) return;
    const open = openDraftFor(data, c.id, kind);
    if (open) {
      this.openDraft(open.id, true);
      void this.updateComplete.then(() => tutorialSignal('outreach:drafted'));
      return;
    }
    void this.busyFor(`${kind}:${c.id}`, kind === 'initial' ? `Draft email to ${c.name}` : `Draft follow-up to ${c.name}`).run(async (signal) => {
      const d = await outreachApi.draft({ app_id: c.app_id, contact_id: c.id, kind }, { signal });
      await outreachStore.refresh();
      this.openDraft(d.id, true);
      await this.updateComplete;
      tutorialSignal('outreach:drafted');
    });
  }

  private openDraft(id: string, focus = false, fromLink = false): void {
    const m = this.data?.emails.find((x) => x.id === id);
    if (!m) return;
    if (m.app_id !== this.appId) this.appId = m.app_id;
    this.draftId = id;
    this.edit = { subject: m.subject, body: m.body, attach_pdf: m.attach_pdf };
    this.armed = false;
    this.stateText = draftState(m);
    for (const b of [this.saveBusy, this.polishBusy, this.sendBusy, this.deleteBusy]) b.clear();
    const c = this.contact(m.contact_id);
    announce(`${m.status === 'sent' ? 'Sent email' : 'Draft'} to ${c?.name ?? 'contact'} opened`);
    if (focus)
      void this.updateComplete.then(() => {
        // A deep link on a phone lands on the contacts: bring the editor into view first.
        if (fromLink) this.q<HTMLElement>('[data-testid="draft-editor"]')?.scrollIntoView?.({ block: 'nearest' });
        this.q<HTMLElement>('#draft-subject')?.focus({ preventScroll: fromLink });
      });
  }

  private closeEditor(): void {
    this.draftId = null;
    this.armed = false;
  }

  private async saveNow(signal: AbortSignal): Promise<void> {
    const id = this.draftId;
    if (!id) return;
    await outreachApi.editEmail(id, { ...this.edit }, { signal });
    this.stateText = 'Saved · not sent';
    await outreachStore.refresh();
  }

  private save(): void {
    void this.saveBusy.run(async (signal) => {
      await this.saveNow(signal);
      announce('Draft saved, not sent');
    });
  }

  private polish(): void {
    const id = this.draftId;
    if (!id) return;
    void this.polishBusy.run(async (signal) => {
      await this.saveNow(signal);
      this.stateText = 'Polishing with Claude…';
      try {
        const m = await outreachApi.polish(id, { signal });
        this.edit = { subject: m.subject, body: m.body, attach_pdf: m.attach_pdf };
        this.stateText = draftState(m);
        await outreachStore.refresh();
        toasts.show({ message: 'Polished. No new numbers, links or addresses were added; review the wording before sending.', variant: 'ok', key: 'polish' });
        await this.updateComplete;
        tutorialSignal('outreach:polished');
      } catch (e) {
        this.stateText = 'Kept your draft';
        throw e;
      }
    });
  }

  /** Step 1 of sending: save, then arm the named confirm (nothing is sent yet). */
  private armSend(): void {
    if (this.polishBusy.busy || this.sendBusy.busy || this.deleteBusy.busy) return;
    void this.saveBusy.run(async (signal) => {
      await this.saveNow(signal);
      this.armed = true;
      announce('Confirm to send');
      await this.updateComplete;
      this.q<HTMLElement>('[data-testid="draft-send-confirm"]')?.focus();
    });
  }

  private disarm(focusSend = true): void {
    this.armed = false;
    this.sendBusy.clear();
    if (focusSend) void this.updateComplete.then(() => this.q<HTMLElement>('[data-testid="draft-send"]')?.focus());
  }

  /** Step 2: the only place mail is sent from (POST /send with confirm: true). Not cancellable. */
  private send(): void {
    const id = this.draftId;
    if (!id) return;
    void this.sendBusy.run(async (signal) => {
      this.stateText = 'Sending…';
      let sent: OutreachEmail;
      try {
        sent = await outreachApi.send(id, { signal });
      } catch (e) {
        this.stateText = `Not sent: ${e instanceof Error ? e.message : 'error'}`;
        throw e;
      }
      this.armed = false;
      await outreachStore.refresh();
      outreachStore.applicationsChanged();
      const m = this.draft;
      if (m) this.openDraft(m.id);
      // No toast: it would cover the Send log row that confirms it (round 6 T12). Said here and announced.
      if (sent.tutorial) {
        // A tutorial dry run: the demo email shows as sent, and nothing left this computer.
        this.stateText = 'Sent (tutorial: nothing was sent)';
        announce('Tutorial dry run: the demo email shows as sent. Nothing was sent.');
      } else {
        this.stateText = 'Sent · it is in the Send log';
        announce('Email sent. It is in the Send log.');
      }
      await this.updateComplete;
      tutorialSignal('outreach:sent');
    });
  }

  private deleteDraft(): void {
    const id = this.draftId;
    if (!id) return;
    void this.deleteBusy.run(async (signal) => {
      await outreachApi.deleteEmail(id, { signal });
      this.closeEditor();
      await outreachStore.refresh();
      announce('Draft deleted');
    });
  }

  /**
   * The Gmail connection and mail settings have one home, Settings → Connections (design.md D14).
   * `#settings-connections-gmail` opens that tab with focus in the Gmail form and a "Back to
   * Outreach" link, so connecting from here is one step away and one step back.
   */
  private openMail(replace = false): void {
    const to = `${location.pathname}${location.search}#settings-connections-gmail`;
    if (replace) location.replace(to);
    else location.hash = '#settings-connections-gmail';
  }

  // ------------------------------------------------------------------ render

  private renderNotice(data: OutreachOverview) {
    const n = gmailNotice(data);
    return html`<div id="gmail-note" class="notice" data-testid="outreach-gmail-note" role="note">
        <sl-icon name=${n.connected ? 'envelope-check' : 'envelope-exclamation'} aria-hidden="true"></sl-icon>
        <span class="grow">${n.text}</span>
        <button type="button" class="btn sm" data-tutorial="outreach-mail-settings" title="Opens Settings → Connections" @click=${() => this.openMail()}>
          <sl-icon name=${n.connected ? 'gear' : 'plug'} aria-hidden="true"></sl-icon>${n.connected ? 'Mail settings' : 'Connect Gmail'}
        </button>
      </div>`;
  }

  private renderContact(c: Contact, data: OutreachOverview) {
    const mails = emailsOf(data, c.id);
    const last = mails[0];
    const open = openDraftFor(data, c.id, 'initial');
    const b = this.busyFor(`initial:${c.id}`, `Draft email to ${c.name}`);
    const badge = last ? this.statusBadge(last.status) : nothing;
    return html`<div class="item split" data-contact-id=${c.id}>
      <div class="who">
        <span class="line"><span class="grow"><b>${c.name}</b> · ${contactLine(c)} ${tutorialChip(c, 'contact')}</span>${badge}</span>
        <span class="grow muted email">${c.email}</span>
      </div>
      <span class="row-acts">
        ${busyButton(b, { testid: 'draft-btn', label: open ? 'Open draft' : 'Draft email', busyLabel: 'Drafting…', size: 'sm', icon: 'pencil', ariaLabel: `${open ? 'Open draft to' : 'Draft email to'} ${c.name}`, onRun: () => this.draftFor(c) })}
        <hud-confirm-delete size="sm" icon-only item="contact ${c.name}" @hud-confirm=${() => this.removeContact(c)}></hud-confirm-delete>
      </span>
    </div>`;
  }

  /** An email status as an sl-badge (p4-8): one style, sentence case. */
  private statusBadge(status: EmailStatus, title?: string | null) {
    const b = emailStatusBadge(status);
    return html`<sl-badge class="status-badge" data-status=${status} variant=${b.variant} pill title=${title || nothing}>${b.label}</sl-badge>`;
  }

  private renderContacts(data: OutreachOverview) {
    const apps = this.store.value.apps;
    const list = contactsFor(data, this.appId);
    const err = this.contactErrors;
    return html`<section class="panel" aria-labelledby="h-contacts">
      <header class="panel-head"><h2 class="panel-title" id="h-contacts">Contacts</h2></header>
      <div class="field">
        <sl-select
          id="outreach-app"
          label="Application"
          data-testid="outreach-app"
          data-tutorial="outreach-app"
          hoist
          placeholder="Pick an application"
          title=${apps.find((a) => a.id === this.appId)?.job || nothing}
          .value=${this.appId ?? ''}
          @sl-change=${(e: Event) => {
            this.appId = (e.target as HTMLElement & { value: string }).value || null;
          }}
        >
          ${apps.map((a) => html`<sl-option value=${a.id}>${a.job}<span slot="suffix" class="opt-meta">${a.status}</span></sl-option>`)}
        </sl-select>
      </div>
      <div class="list rows contacts" data-testid="contacts">
        ${list.length ? list.map((c) => this.renderContact(c, data)) : html`<p class="empty">No contacts for this application yet. Add the people you found yourself below.</p>`}
      </div>
      ${this.removeBusy.error ? html`<hud-error variant="banner" no-retry heading=${this.removeBusy.error}></hud-error>` : nothing}
      <form
        autocomplete="off"
        @submit=${(e: Event) => {
          e.preventDefault();
          this.addContact();
        }}
      >
        <div class="row">
          <div class="field">
            <label class="field-label" for="contact-name">Name</label>
            <input
              id="contact-name"
              data-testid="contact-name"
              data-tutorial="outreach-contact-name"
              placeholder="Jane Doe"
              aria-invalid=${err.name ? 'true' : 'false'}
              aria-describedby=${err.name ? 'contact-name-error' : nothing}
              @input=${() => (this.contactErrors = { ...this.contactErrors, name: '' })}
            />
            ${err.name ? html`<p class="field-error" id="contact-name-error">${err.name}</p>` : nothing}
          </div>
          <div class="field">
            <label class="field-label" for="contact-role">Role <span class="opt">(optional)</span></label>
            <input id="contact-role" data-testid="contact-role" placeholder="Recruiter" />
          </div>
        </div>
        <div class="field">
          <label class="field-label" for="contact-email">Email</label>
          <input
            id="contact-email"
            type="email"
            data-testid="contact-email"
            data-tutorial="outreach-contact-email"
            placeholder="jane@company.com"
            aria-invalid=${err.email ? 'true' : 'false'}
            aria-describedby=${err.email ? 'contact-email-error contact-hint' : 'contact-hint'}
            @input=${() => (this.contactErrors = { ...this.contactErrors, email: '' })}
          />
          ${err.email ? html`<p class="field-error" id="contact-email-error">${err.email}</p>` : nothing}
          <p class="field-help" id="contact-hint">Only people you know or found yourself. No guessing addresses.</p>
        </div>
        <div class="actions">
          ${busyButton(this.addBusy, { testid: 'contact-add', label: 'Add contact', busyLabel: 'Adding…', variant: list.length ? 'secondary' : 'primary', icon: 'plus-lg', onRun: () => this.addContact() })}
        </div>
        <button type="submit" hidden tabindex="-1" aria-hidden="true"></button>
      </form>
    </section>`;
  }

  private renderFollowUps(data: OutreachOverview) {
    const due = dueFollowUps(data);
    return html`<section class="panel" aria-labelledby="h-follow">
      <header class="panel-head">
        <h2 class="panel-title" id="h-follow">Follow-ups due</h2>
        <span class="tag">after ${data.settings.follow_up_days} days without a reply</span>
      </header>
      <div class="list rows" data-testid="followups" data-tutorial="outreach-followups">
        ${due.length
          ? due.map((m) => {
              const c = this.contact(m.contact_id);
              const job = this.store.value.apps.find((a) => a.id === m.app_id)?.job ?? m.app_id;
              const b = this.busyFor(`follow_up:${m.contact_id}`, `Draft follow-up to ${c?.name ?? 'contact'}`);
              return html`<div class="item split">
                <div class="who">
                  <span class="line"><span class="grow">${c?.name ?? 'Unknown contact'} · ${job} ${tutorialChip(m, 'email')}</span><span class="muted">sent ${ago(m.sent_ms)}</span></span>
                  <span class="grow muted">${m.subject}</span>
                </div>
                <span class="row-acts">${c ? busyButton(b, { testid: 'followup-btn', label: 'Draft follow-up', busyLabel: 'Drafting…', size: 'sm', icon: 'reply', onRun: () => this.draftFor(c, 'follow_up') }) : nothing}</span>
              </div>`;
            })
          : html`<p class="empty">Nothing due. A follow-up is suggested ${data.settings.follow_up_days} days after a sent email gets no reply.</p>`}
      </div>
    </section>`;
  }

  private renderEditor(m: OutreachEmail, data: OutreachOverview) {
    const c = this.contact(m.contact_id);
    const locked = m.status === 'sent';
    const s = data.settings;
    return html`<div class="editor" data-testid="draft-editor">
      <div class="field">
        <label class="field-label" for="draft-subject">Subject</label>
        <input
          id="draft-subject"
          data-testid="draft-subject"
          maxlength="200"
          .value=${this.edit.subject}
          ?disabled=${locked}
          @input=${(e: Event) => {
            this.edit = { ...this.edit, subject: (e.target as HTMLInputElement).value };
            if (this.armed) this.disarm(false);
          }}
        />
      </div>
      <div class="field">
        <label class="field-label" for="draft-body">Message</label>
        <textarea
          id="draft-body"
          data-size="lg"
          data-testid="draft-body"
          .value=${this.edit.body}
          ?disabled=${locked}
          @input=${(e: Event) => {
            this.edit = { ...this.edit, body: (e.target as HTMLTextAreaElement).value };
            if (this.armed) this.disarm(false);
          }}
        ></textarea>
      </div>
      <label class="check-row">
        <input
          type="checkbox"
          class="check"
          id="draft-attach"
          data-testid="draft-attach"
          data-tutorial="outreach-attach"
          .checked=${this.edit.attach_pdf}
          ?disabled=${locked}
          @change=${(e: Event) => {
            this.edit = { ...this.edit, attach_pdf: (e.target as HTMLInputElement).checked };
            if (this.armed) this.disarm(false);
          }}
        />
        Attach the tailored resume PDF
      </label>
      ${this.renderCopy(m, locked)}
      ${locked
        ? nothing
        : html`<div class="actions draft-acts">
            ${busyButton(this.saveBusy, { testid: 'draft-save', label: 'Save', busyLabel: 'Saving…', icon: 'floppy', onRun: () => this.save() })}
            ${s.polish_available && aiOn(this.ai.value) !== false
              ? busyButton(this.polishBusy, {
                  testid: 'draft-polish',
                  label: 'Polish with Claude',
                  busyLabel: 'Polishing…',
                  icon: 'stars',
                  cancellable: true,
                  title: 'Rewrites for clarity and warmth; rejected if it adds any fact',
                  onRun: () => this.polish(),
                })
              : // Polish runs on whichever provider is chosen (API key or Claude Code), so the
                // only missing piece is AI itself.
                html`<hud-ai-needed class="busy" label="Polish with Claude" icon="stars" button-testid="draft-polish"></hud-ai-needed>`}
            <button
              type="button"
              class="btn primary"
              data-testid="draft-send"
              data-tutorial="outreach-send"
              ?hidden=${this.armed}
              ?disabled=${!s.configured}
              title=${s.configured ? 'Send this email (asks you to confirm first)' : 'Connect Gmail first'}
              aria-describedby="gmail-note"
              @click=${() => this.armSend()}
            >
              <sl-icon name="send" aria-hidden="true"></sl-icon>Send…
            </button>
            <hud-confirm-delete class="push" variant="outline" data-testid="draft-delete" item="draft to ${c?.name ?? 'contact'}" @hud-confirm=${() => this.deleteDraft()}></hud-confirm-delete>
            ${this.armed ? this.renderConfirm(m, c) : nothing}
          </div>`}
      ${this.deleteBusy.error ? html`<hud-error variant="banner" no-retry heading=${this.deleteBusy.error}></hud-error>` : nothing}
      <p class="state" data-testid="draft-state" role="status">${this.stateText}</p>
    </div>`;
  }

  /** add-documents-library D14: copy the body or the subject, for a draft (its current edit) or a sent email. */
  private renderCopy(m: OutreachEmail, locked: boolean) {
    const subject = (locked ? m.subject : this.edit.subject).replace(/\s+/g, ' ').trim() || '(no subject)';
    const draft = m.status === 'sent' ? '' : 'send';
    return html`<div class="actions copy-acts" role="group" aria-label="Copy">
      <hud-copy-button data-testid="email-copy" item-title=${subject} draft=${draft} select-target="#draft-body" .text=${locked ? m.body : this.edit.body}></hud-copy-button>
      <hud-copy-button
        data-testid="email-copy-subject"
        size="sm"
        label="Copy subject"
        tooltip="Copy the subject line"
        item-title=${subject}
        draft=${draft}
        select-target="#draft-subject"
        .text=${locked ? m.subject : this.edit.subject}
      ></hud-copy-button>
    </div>`;
  }

  private renderConfirm(m: OutreachEmail, c: Contact | undefined) {
    return html`<div
      class="confirm-row"
      @keydown=${(e: KeyboardEvent) => {
        if (e.key === 'Escape' && !this.sendBusy.busy) {
          e.stopPropagation();
          this.disarm();
        }
      }}
    >
      <span class="confirm-q">Send this email?</span>
      <span class="confirm-acts">
      <button type="button" class="btn ghost" data-testid="draft-cancel" ?disabled=${this.sendBusy.busy} @click=${() => this.disarm()}>Cancel</button>
      ${busyButton(this.sendBusy, { testid: 'draft-send-confirm', label: confirmLabel(sendConfirmParts(c, m)), busyLabel: 'Sending…', variant: 'primary', icon: 'send-check', retry: false, onRun: () => this.send() })}
      </span>
    </div>`;
  }

  private renderDraftPanel(data: OutreachOverview) {
    const m = this.draft;
    const c = m ? this.contact(m.contact_id) : undefined;
    const first = contactsFor(data, this.appId)[0];
    const firstBusy = first ? this.busyFor(`initial:${first.id}`, `Draft email to ${first.name}`) : null;
    return html`<section class="panel" aria-labelledby="h-draft">
      <header class="panel-head">
        <h2 class="panel-title" id="h-draft">Draft ${c ? html`<span class="to">to ${c.name} &lt;${c.email}&gt;${m?.kind === 'follow_up' ? ' · follow-up' : ''}</span>` : nothing}</h2>
      </header>
      ${m
        ? this.renderEditor(m, data)
        : html`<div class="empty" data-testid="draft-empty">
            <p class="empty-text">
              <span class="empty-title">No draft open</span>
              <span>Add a contact, then draft an email. Drafts use your strongest matching bullets, and nothing is sent until you confirm.</span>
            </p>
            ${first && firstBusy
              ? html`<button type="button" class="btn primary" aria-busy=${firstBusy.busy ? 'true' : 'false'} @click=${() => this.draftFor(first)}>
                  <sl-icon name="pencil" aria-hidden="true"></sl-icon>${firstBusy.busy ? 'Drafting…' : `Draft email to ${first.name}`}
                </button>`
              : html`<button type="button" class="btn" @click=${() => this.q<HTMLElement>('#contact-name')?.focus()}>
                  <sl-icon name="person-plus" aria-hidden="true"></sl-icon>Add a contact
                </button>`}
          </div>`}
    </section>`;
  }

  private renderSendLog(data: OutreachOverview) {
    const rows = sendLog(data);
    return html`<section class="panel" aria-labelledby="h-sendlog">
      <header class="panel-head"><h2 class="panel-title" id="h-sendlog">Send log</h2></header>
      <div class="table-wrap" data-testid="send-log">
        ${rows.length
          ? html`<table role="table">
              <thead role="rowgroup">
                <tr role="row">
                  <th scope="col" role="columnheader">When</th>
                  <th scope="col" role="columnheader">To</th>
                  <th scope="col" role="columnheader">Subject</th>
                  <th scope="col" role="columnheader">Status</th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                ${rows.map((m) => {
                  const c = this.contact(m.contact_id);
                  return html`<tr role="row">
                    <td role="cell" class="when">${m.sent_ms ? ago(m.sent_ms) : '—'}</td>
                    <td role="cell" class="to">${c?.email ?? 'unknown'}</td>
                    <td role="cell" class="subject"><button type="button" class="linkish" @click=${() => this.openDraft(m.id, true)}>${m.subject}</button></td>
                    <td role="cell" class="status">${this.statusBadge(m.status, m.error)}</td>
                  </tr>`;
                })}
              </tbody>
            </table>`
          : html`<p class="empty">Nothing sent yet.</p>`}
      </div>
    </section>`;
  }

  /**
   * One stable outer template: the heading, Learn this and the nudge are never re-created when the
   * body switches between loading, error and content (a tutorial's sandbox reloads the data), so
   * focus can return to Learn this when a tutorial ends.
   */
  override render() {
    return html`<div class="stage-head"><h1 tabindex="-1">Outreach</h1><hud-learn-this area="outreach"></hud-learn-this></div>
      <hud-tutorial-nudge area="outreach"></hud-tutorial-nudge>
      ${this.renderBody()}`;
  }

  private renderBody() {
    const st = this.store.value;
    if (!st.data) {
      if (st.error) {
        return html`<hud-error variant="block" heading="Couldn't load outreach" message=${st.error.message} @hud-retry=${() => void outreachStore.refresh()}></hud-error>`;
      }
      return html`<hud-state kind="loading" heading="Loading outreach…"></hud-state>`;
    }
    const data = st.data;
    const refreshError = st.error
      ? html`<hud-error class="refresh-error" variant="banner" heading="Couldn't refresh outreach" message=${st.error.message} note="Showing what was loaded before." @hud-retry=${() => void outreachStore.refresh()}></hud-error>`
      : nothing;
    if (!st.apps.length) {
      // desktop-first-run D9: one card, plus the Gmail status as one line (its action waits for a resume).
      const n = gmailNotice(data);
      return html`${refreshError}
        <hud-state data-testid="outreach-empty" heading=${EMPTY.outreach.heading} message=${EMPTY.outreach.message}>
          <span slot="action" class="empty-acts">
            <a class="btn primary" href="#resumes"><sl-icon name="hammer" aria-hidden="true"></sl-icon>${EMPTY.outreach.cta}</a>
            <hud-info-tip label="About Outreach without a resume" text=${EMPTY.outreach.tip}></hud-info-tip>
          </span>
        </hud-state>
        <p id="gmail-note" class="gmail-line hint" data-testid="outreach-gmail-note">
          <sl-icon name=${n.connected ? 'envelope-check' : 'envelope-exclamation'} aria-hidden="true"></sl-icon>${n.text}
        </p>`;
    }
    return html`${refreshError}${this.renderNotice(data)}
      <div class="cols">
        <div class="col">${this.renderContacts(data)} ${this.renderFollowUps(data)}</div>
        <div class="col">${this.renderDraftPanel(data)} ${this.renderSendLog(data)}</div>
      </div>`;
  }

  /** A deep link `#/outreach/email/{id}` waiting for the overview (add-documents-library D8). */
  private pendingEmail: string | null = null;

  /** Keep the editor in step when the store refreshes (e.g. the draft was deleted elsewhere). */
  protected override updated(): void {
    if (this.draftId && this.data && !this.data.emails.some((m) => m.id === this.draftId)) this.closeEditor();
    this.applyLink();
    this.assistantItem.sync();
    // assistant-full-coverage: unsaved edits to the open draft hold the assistant's rewrite of it.
    markOnly('email', this.draftDirty ? this.draftId : null);
  }

  /** The open draft's editor differs from the saved draft. */
  private get draftDirty(): boolean {
    const m = this.draft;
    return !!m && m.status !== 'sent' && (m.subject !== this.edit.subject || m.body !== this.edit.body || m.attach_pdf !== this.edit.attach_pdf);
  }

  /**
   * Open the linked email, draft or sent, as choosing it from the contact or the send log does. An
   * unknown id is said once the overview is fresh. The hash goes back to `#outreach`.
   */
  private applyLink(): void {
    const id = this.pendingEmail;
    const st = this.store.value;
    if (!id || !st.data) return;
    const found = st.data.emails.some((m) => m.id === id);
    // Not found in data that may be stale (loading, or the refresh failed): never claim it is gone.
    if (!found && (st.loading || st.error)) return;
    this.pendingEmail = null;
    replaceHash('#outreach');
    if (found) queueMicrotask(() => this.openDraft(id, true, true));
    else toasts.show({ message: 'That email no longer exists', variant: 'error', key: 'deep-link' });
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-stage-outreach': HudStageOutreach;
  }
}
