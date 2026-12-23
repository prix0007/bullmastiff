import { LitElement, html, nothing } from 'lit';
import { demoChip } from '../lib/tutorial-chip';
import { customElement, query, state } from 'lit/decorators.js';
import { api, ApiError } from '../api';
import { toasts } from '../lib/toast';
import { HUD_EVENTS } from '../lib/events';
import { tutorialSignal } from '../tutorials/signals';
import '../components/hud-chip';
import '../tutorials/hud-coach-inline';
import { groupByDay, notifGo, notifSub, notifText, unreadSummary, type BellItem } from './bell-model';
import '../components/hud-drawer';
import '../components/hud-error';
import { trackingApi, type AppMailItem } from '../lib/tracking-api';
import { aiChip, aiTip, bellGroups, bellItems, bellText, needsYouText, notifGmailSub, openGmailLabel } from '../lib/tracking-model';
import { emit } from '../lib/events';

const POLL_MS = 30_000;

/**
 * The bell (Phase 3 saved searches; the panel since p4 T4a): unread count, a drawer of new-match
 * notifications grouped Today / Yesterday / Earlier, Mark all read, and per item "Open in Jobs"
 * (`#/jobs/run/<id>`) and Mark read. New notifications are announced politely in `notif-live` and
 * never take focus. Esc, Close or the backdrop close the drawer and return focus to the bell. The
 * empty state's call to action, "Save a search", opens Jobs ready to save the current search.
 */
@customElement('hud-bell')
export class HudBell extends LitElement {
  @state() private items: BellItem[] = [];
  @state() private unread: number | null = null;
  @state() private open = false;
  @state() private loading = false;
  @state() private error = '';
  @state() private marking = false;
  @state() private live = '';
  @state() private disabled = false;
  /** The saved searches, for the empty state (null: not known, e.g. the list failed). */
  @state() private saved: Array<{ interval_hours: number }> | null = null;
  /** Unread application-email notifications (track-applications-from-gmail D10). */
  @state() private gmail: AppMailItem[] = [];
  @state() private gmailBusy = new Set<string>();

  @query('#notif-bell') private bell!: HTMLButtonElement;

  private again = false;
  /** Every notification id this tab has listed: an unread one not in it is new (announced once). */
  private seen = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly reload = () => void this.load();

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(HUD_EVENTS.notificationsRefresh, this.reload);
    // A tutorial's sandbox on: the demo notifications; off: the real ones again.
    window.addEventListener(HUD_EVENTS.sandbox, this.reload);
    window.addEventListener('focus', this.reload);
    this.timer = setInterval(() => {
      if (document.visibilityState === 'visible') void this.load();
    }, POLL_MS);
    void this.load();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener(HUD_EVENTS.notificationsRefresh, this.reload);
    window.removeEventListener(HUD_EVENTS.sandbox, this.reload);
    window.removeEventListener('focus', this.reload);
    if (this.timer) clearInterval(this.timer);
  }

  /** One load at a time; a call meanwhile loads once more afterwards (a run just finished). */
  async load(): Promise<void> {
    if (this.loading) {
      this.again = true;
      return;
    }
    this.loading = true;
    // Best effort: only the empty state's words depend on it (audit round 8, V7).
    void api.savedSearches.list().then(
      (s) => (this.saved = (s.items ?? []).filter((x) => x.enabled !== false)),
      () => undefined,
    );
    try {
      const r = await api.notifications.list();
      // Best effort: a server without Gmail tracking (or a failure) leaves only saved searches.
      let gmail: AppMailItem[] = [];
      try {
        gmail = bellItems((await trackingApi.overview()).items ?? []);
      } catch {
        gmail = [];
      }
      const first = this.unread === null;
      const was = this.unread ?? 0;
      const items = (r.items ?? []) as unknown as BellItem[];
      this.items = items;
      this.gmail = gmail;
      this.unread = r.unread ?? 0;
      this.error = '';
      if (this.unread > was) void this.updateComplete.then(() => tutorialSignal('bell:updated'));
      if (!first) {
        const fresh = items.filter((n) => !n.read && !this.seen.has(String(n.id)));
        const freshMail = gmail.filter((g) => !this.seen.has(`gmail:${g.id}`));
        const words = [...fresh.map(notifText), ...freshMail.map(bellText)];
        if (words.length) this.say(words.join('. '));
      }
      for (const n of items) this.seen.add(String(n.id));
      for (const g of gmail) this.seen.add(`gmail:${g.id}`);
    } catch (e) {
      // A server without saved searches has no bell.
      if (e instanceof ApiError && e.status === 404) this.disabled = true;
      else this.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.loading = false;
      if (this.again) {
        this.again = false;
        void this.load();
      }
    }
  }

  /** Polite, and read again when the same text repeats. */
  private say(text: string): void {
    this.live = '';
    setTimeout(() => {
      this.live = text;
    }, 30);
  }

  private async toggle(): Promise<void> {
    if (this.open) {
      this.close(true);
      return;
    }
    this.open = true;
    await this.updateComplete;
    // showModal() runs in the drawer's own update and focuses its first control: wait for it.
    await this.querySelector('hud-drawer')?.updateComplete;
    const first = this.querySelector<HTMLElement>('.item') ?? this.querySelector<HTMLElement>('[data-testid="notif-empty-cta"], [data-testid="notif-manage"]');
    if (first) first.focus();
    else this.querySelector<HTMLElement & { focusRetry: () => void }>('[data-testid="notif-error"]')?.focusRetry();
    tutorialSignal('bell:opened');
    void this.load();
  }

  close(focusBell: boolean): void {
    if (!this.open) return;
    this.open = false;
    if (focusBell) this.bell?.focus();
  }

  /** Mark one read at once (optimistic); the server's count wins, a failure reloads the list. */
  private markRead(n: BellItem): void {
    if (n.read) return;
    this.items = this.items.map((x) => (x.id === n.id ? { ...x, read: true } : x));
    this.unread = Math.max(0, (this.unread ?? 0) - 1);
    api.notifications.read(String(n.id)).then(
      (r) => (this.unread = r.unread),
      () => void this.load(),
    );
  }

  private async markOne(n: BellItem): Promise<void> {
    this.markRead(n);
    this.say(`Marked read: ${notifText(n)}`);
    await this.updateComplete;
    // The Mark read button is gone: focus stays on that notification.
    this.querySelector<HTMLElement>(`[data-testid="notif-item"][data-id="${CSS.escape(String(n.id))}"]`)?.focus();
    tutorialSignal('bell:read-one');
  }

  /** The empty state's call to action: Jobs saves the search being typed (or asks for one). */
  private saveASearch(): void {
    this.close(false);
    location.hash = '#/jobs/save-search';
  }

  private manageSaved(): void {
    this.close(false);
    location.hash = '#settings-saved';
  }

  private openItem(n: BellItem): void {
    this.close(false);
    this.markRead(n);
    location.hash = notifGo(n).hash;
  }

  private async readAll(): Promise<void> {
    if (this.marking) return;
    this.marking = true;
    try {
      const r = await api.notifications.readAll();
      if (this.gmail.length) await trackingApi.readAll();
      this.items = this.items.map((n) => ({ ...n, read: true }));
      this.gmail = [];
      this.unread = r.unread ?? 0;
      this.say('All notifications marked read.');
      void this.updateComplete.then(() => tutorialSignal('bell:read-all'));
    } catch (e) {
      toasts.show({ message: `Not marked read: ${e instanceof Error ? e.message : String(e)}`, variant: 'error', action: { label: 'Retry', run: () => void this.readAll() } });
    } finally {
      this.marking = false;
    }
    await this.updateComplete;
    // The button is disabled once nothing is unread: focus the first notification instead.
    const b = this.querySelector<HTMLButtonElement>('[data-testid="notif-read-all"]');
    (b && !b.disabled ? b : this.querySelector<HTMLElement>('.item') ?? this.bell)?.focus();
  }

  private renderItem(n: BellItem) {
    const go = notifGo(n);
    return html`<li class="nrow">
      <button type="button" class="item ${n.read ? '' : 'unread'}" data-testid="notif-item" data-tutorial="notif-item" data-id=${String(n.id)} aria-describedby="notif-sub-${n.id}" @click=${() => this.openItem(n)}>
        <span class="ndot" aria-hidden="true"></span>
        <span class="title">${notifText(n)}${n.tutorial ? html` ${demoChip('Demo notification from the tutorial', 'notif-tutorial-chip')}` : nothing}</span>
        <span class="sub" id="notif-sub-${n.id}">${notifSub(n)}</span>
        <span class="go"><sl-icon name=${go.icon} aria-hidden="true"></sl-icon>${go.label}</span>
      </button>
      ${n.read
        ? html`<span class="nact" aria-hidden="true"></span>`
        : html`<button type="button" class="btn ghost sm icon-only" data-testid="notif-item-read" data-tutorial="notif-item-read" aria-label="Mark read: ${notifText(n)}" title="Mark read" @click=${() => void this.markOne(n)}>
            <sl-icon name="check2" aria-hidden="true"></sl-icon>
          </button>`}
    </li>`;
  }

  /** A From Gmail notification: Mark read, Undo, and a link to Inbox. */
  private async gmailAct(g: AppMailItem, run: () => Promise<unknown>, done: string): Promise<void> {
    if (this.gmailBusy.has(g.id)) return;
    this.gmailBusy = new Set(this.gmailBusy).add(g.id);
    try {
      await run();
      this.say(done);
      toasts.show({ message: done, variant: 'ok', key: `bell-gmail-${g.id}` });
      emit(HUD_EVENTS.appsChanged);
      // Inbox → Application emails reloads too (the bell reloads itself below).
      window.dispatchEvent(new CustomEvent('hud-app-emails-changed'));
    } catch (e) {
      toasts.show({ message: e instanceof Error ? e.message : String(e), variant: 'error', key: `bell-gmail-${g.id}` });
    } finally {
      const b = new Set(this.gmailBusy);
      b.delete(g.id);
      this.gmailBusy = b;
      await this.load();
      await this.updateComplete;
      this.keepFocus(g.id);
    }
  }

  /** After a From Gmail action: focus the item's next control (it says Undone now), else the
   * group heading, never the page (WCAG 2.4.3). */
  private keepFocus(id: string): void {
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const row = this.querySelector<HTMLElement>(`[data-testid="notif-gmail-item"][data-id="${CSS.escape(id)}"]`);
    const target =
      row?.querySelector<HTMLElement>('button:not([disabled]), a[href]') ??
      this.querySelector<HTMLElement>('#notif-g-gmail') ??
      this.querySelector<HTMLElement>('button:not([disabled]), a[href]');
    target?.focus();
  }

  private renderGmail() {
    if (!this.gmail.length) return nothing;
    // gmail-ack-flow: emails that need you are one grouped row, not one row each.
    const { needs, rest } = bellGroups(this.gmail);
    return html`<section class="ngroup" aria-labelledby="notif-g-gmail" data-testid="notif-gmail">
      <h3 id="notif-g-gmail" data-testid="notif-group-heading" tabindex="-1">From Gmail</h3>
      <ul>
        ${needs
          ? html`<li class="nrow gmail" data-testid="notif-gmail-needs">
              <div class="item unread gmail-body">
                <span class="ndot" aria-hidden="true"></span>
                <span class="title">${needsYouText(needs)}</span>
                <span class="sub">Pick a mission, or skip ${needs === 1 ? 'it' : 'them'}.</span>
                <span class="gacts">
                  <a class="btn sm" data-testid="notif-gmail-needs-open" href="#inbox-needs-you" aria-label="Review ${needsYouText(needs)} in Inbox" @click=${() => this.close(false)}>Review</a>
                </span>
              </div>
            </li>`
          : nothing}
        ${rest.map((g) => {
          const busy = this.gmailBusy.has(g.id);
          return html`<li class="nrow gmail" data-testid="notif-gmail-item" data-id=${g.id}>
            <div class="item unread gmail-body">
              <span class="ndot" aria-hidden="true"></span>
              <span class="title">${bellText(g)}${aiChip(g) ? html` <span class="ai-chip" data-testid="notif-gmail-ai" title=${aiTip(g)}>${aiChip(g)}</span>` : nothing}</span>
              <span class="sub">${notifGmailSub(g)}</span>
              <span class="gacts">
                ${g.state === 'moved' && g.can_undo
                  ? html`<button type="button" class="btn sm" data-testid="notif-gmail-undo" aria-label="Undo: ${bellText(g)}" aria-busy=${busy ? 'true' : 'false'} ?disabled=${busy} @click=${() => void this.gmailAct(g, () => trackingApi.undo(g.id, { expect: g.updated_ms }), `Undone: ${g.job ?? 'the mission'}`)}>Undo</button>`
                  : nothing}
                ${g.gmail_url
                  ? html`<a class="btn sm ghost" data-testid="notif-gmail-gmail" href=${g.gmail_url} target="_blank" rel="noopener noreferrer" aria-label=${openGmailLabel(g)}
                      ><sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>Open in Gmail</a
                    >`
                  : nothing}
                <a class="btn sm ghost" data-testid="notif-gmail-open" href="#inbox" aria-label="Review in Inbox: ${bellText(g)}" @click=${() => this.close(false)}>Review in Inbox</a>
              </span>
            </div>
            <button type="button" class="btn ghost sm icon-only" data-testid="notif-gmail-read" aria-label="Mark read: ${bellText(g)}" title="Mark read" ?disabled=${busy} @click=${() => void this.gmailAct(g, () => trackingApi.read(g.id), 'Marked read')}>
              <sl-icon name="check2" aria-hidden="true"></sl-icon>
            </button>
          </li>`;
        })}
      </ul>
    </section>`;
  }

  private renderList() {
    if (this.unread === null && this.loading) return html`<p class="empty" role="status">Loading…</p>`;
    if (!this.items.length && this.gmail.length) return this.renderGmail();
    if (!this.items.length && this.saved?.length) {
      const n = this.saved.length;
      const hours = [...new Set(this.saved.map((s) => s.interval_hours))];
      const every = hours.length === 1 ? ` ${n === 1 ? 'It runs' : 'They run'} every ${hours[0] === 1 ? 'hour' : `${hours[0]} hours`}.` : '';
      return html`<div class="empty" data-testid="notif-empty">
        <p><b>Nothing new.</b> Your ${n === 1 ? '1 saved search' : `${n} saved searches`} found nothing new yet.${every} New matches show up here.</p>
        <button type="button" class="btn" data-testid="notif-manage" @click=${() => this.manageSaved()}><sl-icon name="sliders" aria-hidden="true"></sl-icon>Manage saved searches</button>
      </div>`;
    }
    if (!this.items.length) {
      return html`<div class="empty" data-testid="notif-empty">
        <p><b>No notifications yet.</b> Save a search in Jobs (<b>Save this search</b>): it runs on its own, and new listings that match show up here.</p>
        <button type="button" class="btn primary" data-testid="notif-empty-cta" @click=${() => this.saveASearch()}><sl-icon name="bookmark" aria-hidden="true"></sl-icon>Save a search</button>
      </div>`;
    }
    return html`<div data-testid="notif-list">
      ${this.renderGmail()}
      ${groupByDay(this.items).map(
        (g) => html`<section class="ngroup" aria-labelledby="notif-g-${g.label}">
          <h3 id="notif-g-${g.label}" data-testid="notif-group-heading">${g.label}</h3>
          <ul>
            ${g.items.map((n) => this.renderItem(n))}
          </ul>
        </section>`,
      )}
    </div>`;
  }

  override render() {
    if (this.disabled) return nothing;
    const n = (this.unread ?? 0) + this.gmail.length;
    // Nothing loaded yet: an error is shown alone, not next to the empty state (audit round 4, S3).
    const neverLoaded = this.unread === null;
    return html`
      <sl-tooltip content="Notifications: new matches and Gmail updates"
        ><button
          type="button"
          class="btn ghost sm icon-only bell"
          id="notif-bell"
          data-testid="notif-bell"
          data-tutorial="notif-bell"
          aria-haspopup="dialog"
          aria-expanded=${this.open ? 'true' : 'false'}
          aria-controls="notif-panel"
          aria-label="Notifications, ${n} unread"
          @click=${() => void this.toggle()}
        >
          <sl-icon name="bell" aria-hidden="true"></sl-icon>
          <sl-badge class="count" variant="primary" pill data-testid="notif-count" aria-hidden="true" ?hidden=${!n}>${n}</sl-badge>
        </button></sl-tooltip
      >
      <hud-drawer label="Notifications" .open=${this.open} @hud-drawer-close=${() => this.close(true)}>
        <div class="notif" id="notif-panel" data-testid="notif-panel">
          <hud-coach-inline></hud-coach-inline>
          <div class="panel-head">
            <span class="unread-sum" data-testid="notif-unread" role="status">${unreadSummary(n, this.items.length + this.gmail.length)}</span>
            ${this.items.length || this.gmail.length
              ? html`<button type="button" class="btn sm" data-testid="notif-read-all" data-tutorial="notif-read-all" ?disabled=${!n || this.marking} aria-busy=${this.marking ? 'true' : 'false'} @click=${() => void this.readAll()}>
                  ${this.marking ? html`<span class="spin" aria-hidden="true"></span>Marking…` : html`<sl-icon name="check2" aria-hidden="true"></sl-icon>Mark all read`}
                </button>`
              : nothing}
          </div>
          ${this.error
            ? html`<hud-error
                variant="banner"
                data-testid="notif-error"
                heading=${neverLoaded ? "Couldn't load notifications" : "Couldn't refresh notifications"}
                message=${this.error}
                note=${neverLoaded ? '' : 'Showing what was loaded before.'}
                ?no-dismiss=${neverLoaded}
                @hud-retry=${() => void this.load()}
                @hud-dismiss=${() => (this.error = '')}
              ></hud-error>`
            : nothing}
          ${this.error && neverLoaded ? nothing : this.renderList()}
        </div>
      </hud-drawer>
      <div class="sr-only" data-testid="notif-live" role="status" aria-live="polite">${this.live}</div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-bell': HudBell;
  }
}
