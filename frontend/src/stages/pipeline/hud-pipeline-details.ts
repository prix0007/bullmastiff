import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { api, isAbort, type Application, type LibraryItem } from '../../api';
import { formStyles } from '../../components/form-styles';
import { controlStyles } from '../../components/styles';
import { plural } from '../../lib/format';
import { gotoItem } from '../../lib/goto';
import '../../components/hud-drawer';
import '../../components/hud-clamp';
import '../../components/hud-error';
import '@shoelace-style/shoelace/dist/components/badge/badge.js';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import { cardMailApi, dateFull, dateKindText, isPast, listingUrl, mailEntries, type MailDate, type MailEntry, type Related } from './card-mail';
import { COLUMNS, COLUMN_LABEL, isColumn, missionCompany, relAge, type Column } from './pipeline-model';

type Load<T> = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ok'; value: T };

/** History entries shown before "Show all". */
const HISTORY = 6;

/**
 * Everything about one application (pipeline-card-details), in a centred modal over the board: its
 * facts, the dates its emails name, the emails, contacts, documents, notes and history. It reads
 * only; moving the card is the board's own move (`details-move`). `details-close` asks the board to
 * close it and put focus back on the card.
 */
@customElement('hud-pipeline-details')
export class HudPipelineDetails extends LitElement {
  static override styles = [
    controlStyles,
    formStyles,
    css`
      :host {
        display: contents;
      }
      /* The shared modal as a centred dialog box instead of a panel on the right. */
      hud-drawer::part(dialog) {
        width: var(--dialog-w-lg);
        height: auto;
        max-height: 90dvh;
        margin: auto;
        border: var(--border);
        border-radius: var(--radius-lg);
      }
      hud-drawer::part(title) {
        font-size: var(--fs-lg);
        letter-spacing: normal;
        text-transform: none;
      }
      .all {
        display: grid;
        gap: var(--sp-4);
        min-width: 0;
        overflow-wrap: anywhere;
      }
      section {
        min-width: 0;
      }
      h3 {
        margin: 0 0 var(--sp-2);
        font-size: var(--fs-md);
        font-weight: var(--fw-strong);
      }
      h3:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      p {
        margin: 0;
        line-height: var(--lh);
      }
      .muted {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      /* One grid for every fact: the labels share a column, so the values line up. */
      dl {
        display: grid;
        grid-template-columns: repeat(2, max-content minmax(0, 1fr));
        gap: var(--sp-2) var(--sp-4);
        margin: 0;
        font-size: var(--fs-sm);
        line-height: var(--lh);
      }
      dt {
        color: var(--muted);
      }
      dd {
        margin: 0;
        min-width: 0;
        font-variant-numeric: tabular-nums;
      }
      .head h3 {
        margin: 0;
      }
      .head {
        margin-block-end: var(--sp-2);
      }
      ul + p {
        margin-block-start: var(--sp-2);
      }
      .move button[aria-disabled='true'] {
        opacity: 0.5;
        cursor: not-allowed;
      }
      ul {
        display: grid;
        gap: var(--sp-2);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      li.row {
        display: grid;
        gap: var(--sp-1);
        min-width: 0;
        padding: var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      li.unread {
        border-inline-start: 3px solid var(--accent);
      }
      .line {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-2);
        min-width: 0;
      }
      .line > .push {
        margin-inline-start: auto;
        font-variant-numeric: tabular-nums;
      }
      .line a {
        display: inline-flex;
        align-items: center;
        min-height: var(--target-min);
      }
      .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      .past {
        color: var(--muted);
      }
      .notes {
        white-space: pre-wrap;
      }
      .hist {
        display: grid;
        grid-template-columns: max-content minmax(0, 1fr);
        gap: var(--sp-1) var(--sp-4);
      }
      .move {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin-inline-end: auto;
      }
      .move select {
        width: auto;
      }
      @media (max-width: 599px) {
        dl {
          grid-template-columns: max-content minmax(0, 1fr);
        }
      }
    `,
  ];

  /** The open application, null when closed. */
  @property({ attribute: false }) app: Application | null = null;
  /** Where focus goes on opening: the emails (the card's emails button), else Close. */
  @property() section: 'top' | 'emails' = 'top';
  @property({ type: Boolean }) busy = false;
  /** A failed move of this application (the board's banner is behind the dialog). */
  @property({ attribute: false }) moveError = '';

  @state() private related: Load<Related> = { kind: 'loading' };
  @state() private docs: Load<LibraryItem[]> = { kind: 'loading' };
  @state() private to: Column | '' = '';
  /** Said inside the dialog: the page's own live region is inert behind a modal. */
  @state() private said = '';
  @state() private allHistory = false;
  private ctrl: AbortController | null = null;

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.get('busy') === true && !this.busy && this.app && changed.get('app') !== null) this.moved();
    if (!changed.has('app')) return;
    const was = changed.get('app') as Application | null | undefined;
    if (was?.id === this.app?.id) {
      return;
    }
    this.ctrl?.abort();
    this.to = '';
    this.said = '';
    this.allHistory = false;
    if (!this.app) return;
    this.ctrl = new AbortController();
    void this.loadRelated();
    void this.loadDocs();
  }

  protected override updated(changed: PropertyValues<this>): void {
    const was = changed.get('app') as Application | null | undefined;
    if (changed.has('app') && this.app && was?.id !== this.app.id && this.section === 'emails') void this.focusEmails();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.ctrl?.abort();
  }

  /** The drawer opens in its own update, and opening a modal moves focus: go to Emails after it. */
  private async focusEmails(): Promise<void> {
    const drawer = this.renderRoot.querySelector('hud-drawer');
    await drawer?.updateComplete;
    const h = this.renderRoot.querySelector<HTMLElement>('#emails-h');
    h?.focus();
    h?.scrollIntoView?.({ block: 'start' });
  }

  /** Resolves once the modal has closed: until then the board behind it is inert and refuses focus. */
  async closed(): Promise<void> {
    await this.updateComplete;
    await this.renderRoot.querySelector('hud-drawer')?.updateComplete;
  }

  private async load<T>(run: (signal: AbortSignal) => Promise<T>, set: (l: Load<T>) => void): Promise<void> {
    const ctrl = this.ctrl;
    if (!ctrl) return;
    set({ kind: 'loading' });
    try {
      const value = await run(ctrl.signal);
      if (ctrl === this.ctrl) set({ kind: 'ok', value });
    } catch (e) {
      if (ctrl !== this.ctrl || isAbort(e)) return;
      set({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  }

  private loadRelated(): Promise<void> {
    const id = this.app!.id;
    return this.load(
      (signal) => cardMailApi.related(id, { signal }),
      (l) => {
        this.related = l;
        // The dates came in above Emails: keep the heading the user was sent to in view.
        const h = this.renderRoot.querySelector<HTMLElement>('#emails-h');
        if (l.kind === 'ok' && h && (this.renderRoot as ShadowRoot).activeElement === h) void this.updateComplete.then(() => h.scrollIntoView?.({ block: 'start' }));
      },
    );
  }

  private loadDocs(): Promise<void> {
    const id = this.app!.id;
    // Outreach emails are listed under Emails.
    return this.load(
      async (signal) => (await api.library.list({ mission_id: id, kind: ['cover_letter', 'answers', 'interview_prep', 'recommendation_letter'] }, { signal })).items,
      (l) => (this.docs = l),
    );
  }

  /** A move ended. Which dates stand follows the status, so they are read again, quietly. */
  private moved(): void {
    const a = this.app!;
    if (this.moveError) return;
    this.to = '';
    this.said = `Moved to ${isColumn(a.status) ? COLUMN_LABEL[a.status] : a.status}.`;
    const ctrl = this.ctrl;
    if (this.related.kind !== 'ok' || !ctrl) return;
    cardMailApi.related(a.id, { signal: ctrl.signal }).then(
      (value) => {
        if (ctrl === this.ctrl) this.related = { kind: 'ok', value };
      },
      () => undefined, // What is shown stays.
    );
  }

  /** Retry replaces its own button: focus goes to the part's heading, not to nowhere. */
  private retry(heading: string, run: () => Promise<void>): void {
    this.renderRoot.querySelector<HTMLElement>(heading)?.focus();
    void run();
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent('details-close', { bubbles: true, composed: true }));
  }

  private move(): void {
    if (this.busy) return;
    this.said = this.to ? '' : 'Choose where to move it first.';
    if (this.to) this.dispatchEvent(new CustomEvent('details-move', { detail: { to: this.to }, bubbles: true, composed: true }));
  }

  // ---------------------------------------------------------------- render
  private loaded<T>(l: Load<T>, what: string, retry: () => void, show: (v: T) => TemplateResult) {
    if (l.kind === 'loading') return html`<p class="muted" role="status"><span class="spin" aria-hidden="true"></span> Loading ${what}…</p>`;
    if (l.kind === 'error') return html`<hud-error variant="banner" heading="Couldn't load ${what}" message=${l.message} @hud-retry=${retry} @hud-dismiss=${(e: Event) => e.preventDefault()}></hud-error>`;
    return show(l.value);
  }

  private renderFacts(a: Application) {
    const company = missionCompany(a);
    const guess = !company && a.company_by === 'guess' ? a.company?.trim() : '';
    const url = listingUrl(a);
    const when = (ms: number) => html`<time datetime=${new Date(ms).toISOString()} title=${new Date(ms).toLocaleString()}>${relAge(ms)}</time>`;
    const facts: Array<[string, unknown]> = [
      ['Company', company || (guess ? `${guess} (guess)` : 'Not known')],
      ['Role', a.role?.trim() || 'Not known'],
      ['Status', isColumn(a.status) ? COLUMN_LABEL[a.status] : a.status],
      ['ATS match', `${Math.round(a.report?.match_pct ?? 0)}%`],
      ['Added', when(a.created_ms)],
      ['Last change', when(a.updated_ms)],
      ['Resume builds', a.builds],
      ['Downloads', a.downloads],
      ...(url ? [['Listing', html`<a href=${url} target="_blank" rel="noopener noreferrer">${new URL(url).hostname}<span class="sr"> (opens in a new tab)</span></a>`] as [string, unknown]] : []),
    ];
    return html`<section aria-labelledby="facts-h"><h3 id="facts-h">Facts</h3><dl data-testid="details-facts">${facts.map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl></section>`;
  }

  private renderDate(d: MailDate) {
    const past = isPast(d);
    return html`<li class="row ${past ? 'past' : ''}">
      <span class="line"><strong>${dateKindText(d)}</strong><time datetime=${d.time ? `${d.day}T${d.time}` : d.day}>${dateFull(d)}</time>${past ? html`<span class="muted push">Past</span>` : nothing}</span>
      <p class="muted">“${d.quote}”</p>
    </li>`;
  }

  private renderEmail(m: MailEntry) {
    const icon = html`<sl-icon name="${m.way === 'out' ? 'send' : 'envelope'}" aria-hidden="true"></sl-icon>`;
    return html`<li class="row ${m.unread ? 'unread' : ''}" data-testid="details-email">
      <span class="line">
        ${icon}<strong>${m.subject}</strong>
        <sl-badge pill variant=${m.tone}>${m.tag}</sl-badge>${m.unread ? html`<sl-badge pill variant="primary">Unread</sl-badge>` : nothing}
      </span>
      <span class="line muted">${m.who}<time class="push" datetime=${new Date(m.at).toISOString()} title=${new Date(m.at).toLocaleString()}>${relAge(m.at)}</time></span>
      ${m.text ? html`<hud-clamp lines="3">${m.text}</hud-clamp>` : nothing}
      <span class="line">
        ${m.links.map((l) =>
          l.external
            ? html`<a href=${l.href} target="_blank" rel="noopener noreferrer" aria-label="${l.text}: ${m.subject} (opens in a new tab)">${l.text}</a>`
            : html`<a href=${l.href} aria-label="Open in ${l.text}: ${m.subject}" @click=${() => this.close()}>Open in ${l.text}</a>`,
        )}
      </span>
    </li>`;
  }

  /** Dates first (what needs the user), then the emails. The Emails heading is there from the start: the card's emails button focuses it. */
  private renderRelated() {
    const l = this.related;
    const r = l.kind === 'ok' ? l.value : null;
    const mail = r ? mailEntries(r) : [];
    return html`
      ${r?.dates.length
        ? html`<section aria-labelledby="dates-h"><h3 id="dates-h">Dates from emails</h3><ul data-testid="details-dates">${r.dates.map((d) => this.renderDate(d))}</ul>
            <p class="muted">In the email's own time zone. Check the email before you rely on one.</p></section>`
        : nothing}
      <section aria-labelledby="emails-h">
        <div class="line head"><h3 id="emails-h" tabindex="-1">Emails</h3>${mail.length ? html`<span class="muted" data-testid="details-count">${mail.length}</span>` : nothing}</div>
        ${this.loaded(l, 'emails', () => this.retry('#emails-h', () => this.loadRelated()), () =>
          mail.length ? html`<ul>${mail.map((m) => this.renderEmail(m))}</ul>` : html`<p class="muted" data-testid="details-no-emails">No emails yet. Gmail and Outreach emails about this job show here.</p>`,
        )}
      </section>
      ${r?.contacts.length ? this.renderContacts(r.contacts) : nothing}
    `;
  }

  private renderContacts(contacts: Related['contacts']) {
    return html`<section aria-labelledby="contacts-h"><h3 id="contacts-h">Contacts</h3><ul>${contacts.map(
      (c) => html`<li class="row"><span class="line"><strong>${c.name}</strong>${c.role ? html`<span class="muted">${c.role}</span>` : nothing}
        <button type="button" class="btn ghost sm push" aria-label="Open ${c.name} in Outreach" @click=${() => {
          this.close();
          gotoItem({ kind: 'contact', id: c.id });
        }}>Open in Outreach</button></span><span class="muted">${c.email}</span></li>`,
    )}</ul></section>`;
  }

  private renderDocs(items: LibraryItem[]) {
    if (!items.length) return html`<p class="muted">No cover letter, answers or interview prep yet.</p>`;
    return html`<ul>${items.map(
      (d) => html`<li class="row"><span class="line"><strong>${d.title}</strong><sl-badge pill variant="neutral">${d.status_label}</sl-badge>
        ${d.source_link ? html`<a class="push" href=${d.source_link} aria-label="Open ${d.title}" @click=${() => this.close()}>Open</a>` : nothing}</span>
        <span class="muted">${d.kind_label} · ${relAge(d.updated_ms)}</span></li>`,
    )}</ul>`;
  }

  private renderHistory(a: Application) {
    const all = [...(a.events ?? [])].sort((x, y) => y.at_ms - x.at_ms);
    if (!all.length) return html`<p class="muted">Nothing recorded yet.</p>`;
    const shown = this.allHistory ? all : all.slice(0, HISTORY);
    return html`<dl class="hist" data-testid="details-history">${shown.map(
        (e) => html`<dt><time datetime=${new Date(e.at_ms).toISOString()} title=${new Date(e.at_ms).toLocaleString()}>${relAge(e.at_ms)}</time></dt>
          <dd>${e.kind.charAt(0).toUpperCase()}${e.kind.slice(1)}${e.detail ? `: ${e.detail}` : ''}</dd>`,
      )}</dl>
      ${all.length > HISTORY
        ? html`<button type="button" class="btn ghost sm" aria-expanded=${this.allHistory ? 'true' : 'false'} @click=${() => (this.allHistory = !this.allHistory)}>${this.allHistory ? 'Show fewer' : `Show all ${plural(all.length, 'event')}`}</button>`
        : nothing}`;
  }

  override render() {
    const a = this.app;
    return html`<hud-drawer ?open=${!!a} .label=${a?.job ?? ''} data-testid="pipeline-details" @hud-drawer-close=${(e: Event) => {
      e.stopPropagation();
      this.close();
    }}>
      ${a
        ? html`<div class="all">
              ${this.renderFacts(a)}
              ${this.renderRelated()}
              <section aria-labelledby="docs-h"><h3 id="docs-h" tabindex="-1">Documents</h3>${this.loaded(this.docs, 'documents', () => this.retry('#docs-h', () => this.loadDocs()), (d) => this.renderDocs(d))}</section>
              <section aria-labelledby="notes-h"><h3 id="notes-h">Notes</h3>${a.notes?.trim() ? html`<p class="notes">${a.notes}</p>` : html`<p class="muted">No notes. Add them on the job in Resumes.</p>`}</section>
              <section aria-labelledby="hist-h"><h3 id="hist-h">History</h3>${this.renderHistory(a)}</section>
            </div>
            <span slot="footer" class="move">
              <label for="details-to">Move to</label>
              <select id="details-to" class="field-input" data-testid="details-to" ?disabled=${this.busy} .value=${this.to} @change=${(e: Event) => (this.to = (e.target as HTMLSelectElement).value as Column | '')}>
                <option value="">Choose…</option>
                ${COLUMNS.map((c) => html`<option value=${c} ?disabled=${c === a.status}>${COLUMN_LABEL[c]}${c === a.status ? ' (now)' : ''}</option>`)}
              </select>
              <button type="button" class="btn" data-testid="details-move" aria-disabled=${!this.to || this.busy ? 'true' : 'false'} @click=${() => this.move()}>${this.busy ? 'Moving…' : 'Move'}</button>
              <span role="status" data-testid="details-said">${this.said}</span>
              <span role="alert" data-testid="details-move-error">${this.moveError ? `Couldn't move it: ${this.moveError}` : ''}</span>
            </span>
            <button slot="footer" type="button" class="btn primary" data-testid="details-open" @click=${() => this.dispatchEvent(new CustomEvent('details-open', { bubbles: true, composed: true }))}>Open in Resumes</button>`
        : nothing}
    </hud-drawer>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-pipeline-details': HudPipelineDetails;
  }
}
