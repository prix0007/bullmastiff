import { LitElement, css, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { ApiError, api, isAbort, type Application } from '../../api';
import { trackingApi, type AppMailItem, type MailKind, type TrackingOverview } from '../../lib/tracking-api';
import { assignChoices, checkMessage, KIND_CHOICES, newMissionJob, openGmailLabel, statusWord } from '../../lib/tracking-model';
import { AI_SETTINGS_HREF } from '../../lib/ai-copy';
import { toasts } from '../../lib/toast';
import { announce } from '../../lib/announce';
import { emit, HUD_EVENTS } from '../../lib/events';
import { ago } from '../../lib/format';
import { gotoItem } from '../../lib/goto';
import { onSandboxChange } from '../../lib/sandbox-events';
import { agentChip, DECISIONS, decisionText, filterFromHash, labelText, logApi, logHash, moveText, reasonTip, waitAction, waitText, type Decision, type LogEntry, type LogFilter, type LogPage } from './decision-log-model';
import '../../components/hud-info-tip';
import '../../components/hud-clamp';
import '../../components/hud-state';
import '../../components/hud-error';
import '@shoelace-style/shoelace/dist/components/badge/badge.js';

/** The hash that opens Application emails on its Needs you filter (the bell, the Pipeline). */
export const NEEDS_YOU_HASH = '#inbox-needs-you';

/** Add to mission's default label for an email (assessments count as an interview step). */
const defaultKind = (k: MailKind): MailKind => (k === 'assessment' ? 'interview' : KIND_CHOICES.some((c) => c.value === k) ? k : 'other');

const PAGE = 50;

/** An item's stored row id (`gm-7` -> 7), for keeping focus on its log row. */
const mailId = (i: Pick<AppMailItem, 'id'>): number | null => {
  const n = Number(i.id.replace(/^gm-/, ''));
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** Light-DOM styles, adopted by the Inbox stage (the CSP refuses <style> tags). */
export const appEmailsStyles = css`
  hud-app-emails {
    display: block;
    min-width: 0;
  }
  .app-emails .panel-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
  }
  .app-emails .log-filters {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
    margin-top: var(--sp-2);
  }
  .app-emails .log-filters a {
    min-height: var(--target-min);
  }
  .app-emails .log-filters a[aria-current='true'] {
    border-color: rgb(var(--accent-rgb) / 0.6);
    background: rgb(var(--accent-rgb) / 0.14);
    color: var(--text);
  }
  .app-emails .log-filters .count {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .app-emails .agent-wait {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1) var(--sp-2);
    margin-top: var(--sp-2);
    padding: var(--sp-1) var(--sp-2);
    border: 1px solid rgb(var(--accent-rgb) / 0.45);
    border-radius: var(--radius);
    background: rgb(var(--accent-rgb) / 0.08);
    font-size: var(--fs-sm);
  }
  /* The rows size to the panel, not the viewport (no-hidden-text inbox-1): the panel is narrow in
     Inbox's two columns (961-1279px) and around 481-800px too. */
  .app-emails .list {
    display: grid;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
    container: app-log / inline-size;
  }
  .log-row .line.head {
    flex-wrap: wrap;
  }
  .log-row .subj {
    min-width: 0;
    font-weight: var(--fw-strong);
    overflow-wrap: break-word;
  }
  @media (max-width: 30rem) {
    .log-row .subj {
      flex-basis: 100%;
      order: 1;
    }
  }
  /* Any narrow panel, whatever the viewport (Inbox's two columns, mid widths): the subject takes a
     row of its own under the chips, instead of a strip between the decision chip, the Agent chip
     and the time. */
  @container app-log (max-width: 520px) {
    .log-row .subj {
      flex-basis: 100%;
      order: 1;
    }
  }
  .log-row .line.sub,
  .log-row .line.why {
    min-width: 0;
    font-size: var(--fs-sm);
  }
  .log-row .line.sub .grow {
    overflow-wrap: anywhere;
  }
  /* One line (a dense list); hud-clamp shows the whole reason on hover and focus when it is cut. */
  .log-row .reason {
    min-width: 0;
  }
  .log-row .line.acts {
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  .log-row .line.acts:empty {
    display: none;
  }
  .log-row.d-needs_you {
    border-left: 3px solid var(--accent);
  }
  .dchip {
    flex: none;
    padding: 0 var(--sp-1);
    border: 1px solid var(--line);
    border-radius: var(--radius-sm);
    font-size: var(--fs-xs);
    font-weight: var(--fw-strong);
    white-space: nowrap;
  }
  .dchip.d-moved {
    border-color: rgb(var(--ok-rgb) / 0.6);
    color: var(--ok);
  }
  .dchip.d-needs_you,
  .dchip.d-waiting {
    border-color: rgb(var(--accent-rgb) / 0.6);
    color: var(--accent);
  }
  .dchip.d-skipped,
  .dchip.d-no_change,
  .dchip.d-undone {
    color: var(--muted);
  }
  .ai-chip {
    flex: none;
    padding: 0 var(--sp-1);
    border: 1px solid rgb(var(--accent-rgb) / 0.5);
    border-radius: var(--radius-sm);
    color: var(--accent);
    font-size: var(--fs-xs);
    white-space: nowrap;
  }
  .log-row select.pick {
    width: auto;
    max-inline-size: 100%;
    min-height: var(--ctl-sm);
    color-scheme: dark;
  }
  /* Wide enough for the whole "Search missions" placeholder (no-hidden-text inbox-3). */
  .log-row input.search {
    width: 14rem;
    max-inline-size: 100%;
    min-height: var(--ctl-sm);
  }
  .log-skeleton {
    display: grid;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .log-skeleton .bone {
    height: 3.5rem;
    border-radius: var(--radius);
    background: rgb(var(--accent-rgb) / 0.06);
    animation: log-pulse 1.2s ease-in-out infinite;
  }
  @keyframes log-pulse {
    50% {
      opacity: 0.5;
    }
  }
  .app-emails .log-more {
    margin-top: var(--sp-2);
  }
  @media (prefers-reduced-motion: reduce) {
    .log-skeleton .bone {
      animation: none;
    }
  }
`;

/**
 * Inbox → Application emails (gmail-agent-pipeline D9): the decision log. Every email the check
 * read, newest first, one compact row each: the decision chip (with text), the subject, the sender
 * domain, a move ("Applied → Rejected" with the mission), the label line ("Rejection · negative ·
 * 93%"), the agent's chip and its one-line reason with the full reason and phrase evidence in an
 * info tip. Filter chips with counts, each a link (`#inbox-log-<decision>`; the old
 * `#inbox-needs-you` still opens Needs you); Show more pages in 50s. A move has Undo, any row Open in
 * Gmail; a needs-you row keeps Add to mission (with what the email is: a rejection or offer moves at
 * once), New mission, Not a job email and Ignore. A banner above says how many emails wait for the
 * agent, why, and the next step. Light DOM: the Inbox stage adopts `appEmailsStyles`. A server
 * without the feature (404) shows nothing.
 */
@customElement('hud-app-emails')
export class HudAppEmails extends LitElement {
  @state() private filter: LogFilter = 'all';
  @state() private entries: LogEntry[] | null = null;
  @state() private next: number | null = null;
  @state() private counts: LogPage['counts'] | null = null;
  @state() private ov: TrackingOverview | null = null;
  @state() private error = '';
  @state() private paging = false;
  @state() private checking = false;
  @state() private busy = new Map<string, string>();
  @state() private picks = new Map<string, string>();
  @state() private kinds = new Map<string, MailKind>();
  @state() private searches = new Map<string, string>();
  @state() private missions: Application[] = [];
  @state() private gone = false;
  private seq = 0;
  private offSandbox: (() => void) | null = null;
  private readonly reload = () => void this.load();
  private readonly onHash = () => {
    const f = filterFromHash(location.hash);
    if (!f) return;
    if (f !== this.filter) this.show(f);
    if (location.hash !== '#inbox') void this.updateComplete.then(() => this.querySelector<HTMLElement>('#h-app-emails')?.scrollIntoView?.({ block: 'start' }));
  };

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener(HUD_EVENTS.notificationsRefresh, this.reload);
    window.addEventListener('hud-app-emails-changed', this.reload);
    window.addEventListener('hashchange', this.onHash);
    this.offSandbox = onSandboxChange(() => {
      this.entries = null;
      void this.load();
    });
    if (typeof location !== 'undefined') this.filter = filterFromHash(location.hash) ?? 'all';
    void this.load();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener(HUD_EVENTS.notificationsRefresh, this.reload);
    window.removeEventListener('hud-app-emails-changed', this.reload);
    window.removeEventListener('hashchange', this.onHash);
    this.offSandbox?.();
  }

  /** The overview (banner, needs-you items) and the log's first page for the current filter. */
  async load(): Promise<void> {
    const n = ++this.seq;
    const decision = this.filter === 'all' ? null : this.filter;
    const [ov, log] = await Promise.allSettled([trackingApi.overview(), logApi.list({ decision, limit: PAGE })]);
    if (n !== this.seq) return;
    if (ov.status === 'fulfilled') {
      this.ov = ov.value;
      this.gone = false;
    } else if (ov.reason instanceof ApiError && ov.reason.status === 404) {
      this.gone = true;
      return;
    }
    if (log.status === 'fulfilled') {
      this.entries = log.value.entries;
      this.next = log.value.next_before;
      this.counts = log.value.counts;
      this.error = '';
    } else if (!isAbort(log.reason)) {
      this.error = log.reason instanceof Error ? log.reason.message : String(log.reason);
    }
    // Add to mission's choices: whenever an email needs you (also past the overview's first items).
    const asks = (this.ov?.needs_you ?? 0) > 0 || (this.counts?.needs_you ?? 0) > 0 || !!this.ov?.items.some((i) => i.state === 'unmatched');
    if (asks && !this.missions.length) void this.loadMissions();
  }

  private async loadMissions(): Promise<void> {
    try {
      this.missions = (await api.applications.list()).filter((a) => a.status !== 'archived');
    } catch {
      /* Add to mission then offers only the tied and suggested missions */
    }
  }

  private show(f: LogFilter): void {
    this.filter = f;
    this.entries = null;
    this.next = null;
    void this.load();
  }

  private pick(e: Event, f: LogFilter): void {
    e.preventDefault();
    history.replaceState(null, '', logHash(f));
    if (f !== this.filter) this.show(f);
  }

  private async more(): Promise<void> {
    if (this.paging || this.next == null) return;
    this.paging = true;
    const n = this.seq;
    const filter = this.filter;
    try {
      const r = await logApi.list({ decision: filter === 'all' ? null : filter, before: this.next, limit: PAGE });
      // Another filter or a reload since: this page belongs to a list that is gone.
      if (n !== this.seq || filter !== this.filter) return;
      this.entries = [...(this.entries ?? []), ...r.entries];
      this.next = r.next_before;
      announce(`${r.entries.length} more ${r.entries.length === 1 ? 'email' : 'emails'} shown`);
    } catch (e) {
      if (!isAbort(e)) toasts.show({ message: `Couldn't load more: ${e instanceof Error ? e.message : String(e)}`, variant: 'error', key: 'app-emails-more' });
    } finally {
      this.paging = false;
    }
  }

  private async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const r = await trackingApi.check();
      const msg = checkMessage(r);
      toasts.show({ message: msg, variant: r.moved || r.needs_you ? 'ok' : 'info', key: 'gmail-tracking-check' });
      announce(msg);
      emit(HUD_EVENTS.appsChanged);
      emit(HUD_EVENTS.notificationsRefresh);
    } catch (e) {
      if (isAbort(e)) return;
      const msg = `Gmail check failed: ${e instanceof Error ? e.message : String(e)}`;
      toasts.show({ message: msg, variant: 'error', key: 'gmail-tracking-check' });
      announce(msg);
    } finally {
      this.checking = false;
    }
    await this.load();
  }

  /** One row's action: busy while it runs, a toast and an announcement, then the log reloads and
   * focus stays on the email's row (or the heading), never dropped to the page. */
  private async act(key: string, what: string, run: () => Promise<unknown>, done: string, mail?: number | null): Promise<void> {
    if (this.busy.has(key)) return;
    this.busy = new Map(this.busy).set(key, what);
    try {
      await run();
      toasts.show({ message: done, variant: 'ok', key: `app-email-${key}` });
      announce(done);
      emit(HUD_EVENTS.appsChanged);
      emit(HUD_EVENTS.notificationsRefresh);
    } catch (e) {
      if (isAbort(e)) return;
      const msg = e instanceof Error ? e.message : String(e);
      toasts.show({ message: msg, variant: 'error', key: `app-email-${key}` });
      announce(msg);
    } finally {
      const b = new Map(this.busy);
      b.delete(key);
      this.busy = b;
      await this.load();
      await this.updateComplete;
      this.keepFocus(mail);
    }
  }

  /** After a row changed: focus its email's first control, else the heading (WCAG 2.4.3). */
  private keepFocus(mail?: number | null): void {
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const row = mail == null ? null : this.querySelector<HTMLElement>(`[data-testid="log-row"][data-mail="${mail}"]`);
    const target = row?.querySelector<HTMLElement>('.acts button:not([disabled]), .acts a[href], .acts select:not([disabled])') ?? this.querySelector<HTMLElement>('#h-app-emails');
    target?.focus();
  }

  private undo(e: LogEntry): void {
    const back = `Undone: ${e.mission ?? 'the mission'} is back to ${statusWord(e.from_status) || 'its earlier stage'}`;
    void this.act(`e${e.id}`, 'Undoing…', () => trackingApi.undo(`gm-${e.app_mail_id}`, { expect: e.version, entry: e.id }), back, e.app_mail_id);
  }

  private kindOf(i: AppMailItem): MailKind {
    return this.kinds.get(i.id) ?? defaultKind(i.kind);
  }

  /** The chosen mission: the user's pick, else the agent's suggestion; '' until one is picked. */
  private selected(i: AppMailItem, choices: Array<{ id: string; job: string }>): string {
    const picked = this.picks.get(i.id);
    if (picked && choices.some((c) => c.id === picked)) return picked;
    const s = i.ai?.state === 'suggested' ? i.ai.app_id : null;
    return s && choices[0]?.id === s ? s : '';
  }

  private assign(i: AppMailItem): void {
    const choices = this.choices(i);
    const id = this.selected(i, choices);
    if (!id) return;
    const job = choices.find((c) => c.id === id)?.job.replace(/^Suggested(?: \(\d+%\))?: /, '') ?? 'the mission';
    // Only a label the user chose is sent; untouched, the server keeps the agent's own label.
    const kind = this.kinds.get(i.id);
    const done = kind === 'rejection' || kind === 'offer' ? `${job} moved to ${statusWord(kind === 'rejection' ? 'rejected' : 'offer')}` : `Added to ${job}`;
    void this.act(i.id, 'Adding…', () => trackingApi.assign(i.id, id, kind), done, mailId(i));
  }

  private newMission(job: string): void {
    gotoItem({ kind: 'new_mission', text: job });
    announce(`Opening Resumes to build ${job}`);
  }

  /** The agent's pick and the tied missions first, then every other open mission; narrowed by the search. */
  private choices(i: AppMailItem): Array<{ id: string; job: string }> {
    const open = this.missions.map((a) => ({ id: a.id, job: a.job }));
    const first = assignChoices(i, open);
    const all = [...first, ...open.filter((m) => !first.some((c) => c.id === m.id))];
    const q = (this.searches.get(i.id) ?? '').trim().toLowerCase();
    return q ? all.filter((c) => c.job.toLowerCase().includes(q)) : all;
  }

  private renderAsk(i: AppMailItem) {
    const busy = this.busy.get(i.id);
    const spin = busy ? html`<span class="spin" aria-hidden="true"></span>${busy}` : null;
    const subject = i.subject || 'this email';
    const choices = this.choices(i);
    const selected = this.selected(i, choices);
    const job = newMissionJob(i);
    return html`<input
        type="search"
        class="field-input search"
        data-testid="app-email-search"
        placeholder="Search missions"
        aria-label="Search missions for ${subject}"
        .value=${this.searches.get(i.id) ?? ''}
        ?disabled=${!!busy}
        @input=${(e: Event) => (this.searches = new Map(this.searches).set(i.id, (e.target as HTMLInputElement).value))}
      />
      <select class="field-input pick" data-testid="app-email-pick" aria-label="Mission for ${subject}" ?disabled=${!!busy || !choices.length} @change=${(e: Event) => (this.picks = new Map(this.picks).set(i.id, (e.target as HTMLSelectElement).value))}>
        ${choices.length
          ? html`${i.ai?.state === 'suggested' && selected ? nothing : html`<option value="" ?selected=${!selected}>Pick a mission</option>`}${choices.map((c) => html`<option value=${c.id} ?selected=${selected === c.id}>${c.job}</option>`)}`
          : html`<option value="">No matching missions</option>`}
      </select>
      <select class="field-input pick kind" data-testid="app-email-kind" aria-label="What ${subject} is" ?disabled=${!!busy} @change=${(e: Event) => (this.kinds = new Map(this.kinds).set(i.id, (e.target as HTMLSelectElement).value as MailKind))}>
        ${KIND_CHOICES.map((k) => html`<option value=${k.value} ?selected=${this.kindOf(i) === k.value}>${k.label}</option>`)}
      </select>
      <button type="button" class="btn sm primary" data-testid="app-email-assign" aria-label="Add ${subject} to the chosen mission" aria-busy=${busy === 'Adding…' ? 'true' : 'false'} ?disabled=${!!busy || !selected} @click=${() => this.assign(i)}>${busy === 'Adding…' ? spin : 'Add'}</button>
      ${job
        ? html`<button type="button" class="btn sm ghost" data-testid="app-email-new-mission" aria-label="New mission: ${job}" title="Opens Resumes with the job name filled in" ?disabled=${!!busy} @click=${() => this.newMission(job)}>
            <sl-icon name="plus-lg" aria-hidden="true"></sl-icon>New mission
          </button>`
        : nothing}
      <button type="button" class="btn sm ghost" data-testid="app-email-not-job" aria-label="Not a job email: ${subject}" aria-busy=${busy === 'Skipping…' ? 'true' : 'false'} ?disabled=${!!busy} @click=${() => void this.act(i.id, 'Skipping…', () => trackingApi.notJob(i.id), 'Marked not a job email', mailId(i))}>${busy === 'Skipping…' ? spin : 'Not a job email'}</button>
      <button type="button" class="btn sm ghost" data-testid="app-email-dismiss" aria-label="Ignore: ${subject}" aria-busy=${busy === 'Dismissing…' ? 'true' : 'false'} ?disabled=${!!busy} @click=${() => void this.act(i.id, 'Dismissing…', () => trackingApi.dismiss(i.id), 'Ignored; nothing changed', mailId(i))}>${busy === 'Dismissing…' ? spin : 'Ignore'}</button>`;
  }

  /** An old rule-made suggestion to move (from before the agent): its one move, or Ignore. */
  private renderLegacy(i: AppMailItem) {
    const busy = this.busy.get(i.id);
    const spin = busy ? html`<span class="spin" aria-hidden="true"></span>${busy}` : null;
    const to = statusWord(i.to_status);
    const subject = i.subject || 'this email';
    return html`<button type="button" class="btn sm primary" data-testid="log-confirm" aria-label="Move ${i.job ?? 'the mission'} to ${to} (${subject})" aria-busy=${busy === 'Moving…' ? 'true' : 'false'} ?disabled=${!!busy} @click=${() => void this.act(i.id, 'Moving…', () => trackingApi.confirm(i.id, i.updated_ms), `${i.job ?? 'The mission'} moved to ${to}`, mailId(i))}>
        ${busy === 'Moving…' ? spin : `Move to ${to}`}
      </button>
      <button type="button" class="btn sm ghost" data-testid="app-email-dismiss" aria-label="Ignore: ${subject}" aria-busy=${busy === 'Dismissing…' ? 'true' : 'false'} ?disabled=${!!busy} @click=${() => void this.act(i.id, 'Dismissing…', () => trackingApi.dismiss(i.id), 'Ignored; nothing changed', mailId(i))}>${busy === 'Dismissing…' ? spin : 'Ignore'}</button>`;
  }

  private renderRow(e: LogEntry) {
    const subject = e.subject || '(no subject)';
    const move = moveText(e);
    const label = labelText(e);
    const chip = agentChip(e);
    const busy = this.busy.get(`e${e.id}`);
    const found = e.decision === 'needs_you' && e.app_mail_id != null ? e.item ?? this.ov?.items.find((i) => i.id === `gm-${e.app_mail_id}`) : undefined;
    const ask = found && (found.state === 'unmatched' || found.state === 'suggested') ? found : undefined;
    return html`<article class="item log-row d-${e.decision}" data-testid="log-row" data-decision=${e.decision} data-id=${e.id} data-mail=${e.app_mail_id ?? nothing}>
      <div class="line head">
        <span class="dchip d-${e.decision}" data-testid="log-decision">${decisionText(e.decision)}</span>
        <span class="grow subj">${subject}</span>
        ${chip ? html`<span class="ai-chip" data-testid="log-agent">${chip}</span>` : nothing}
        <time class="muted when" datetime=${new Date(e.at_ms).toISOString()} title=${new Date(e.at_ms).toLocaleString()}>${ago(e.at_ms)}</time>
      </div>
      <div class="line sub">
        <span class="grow muted"
          >${e.domain || 'Gmail'}${move
            ? html` · <span data-testid="log-move">${move}${e.mission ? ` · ${e.mission}` : ''}</span>`
            : e.mission
              ? ` · ${e.mission}`
              : nothing}${label ? html` · <span data-testid="log-label">${label}</span>` : nothing}</span
        >
      </div>
      <div class="line why">
        <hud-clamp class="grow reason" data-testid="log-reason">${e.reason}</hud-clamp>
        <hud-info-tip trigger="hover" data-testid="log-reason-tip" label="Why: ${subject}" text=${reasonTip(e)}></hud-info-tip>
      </div>
      <div class="line acts">${ask ? (ask.state === 'suggested' ? this.renderLegacy(ask) : this.renderAsk(ask)) : nothing}${e.undo && e.app_mail_id != null
          ? html`<button type="button" class="btn sm" data-testid="log-undo" aria-label="Undo: ${move || decisionText(e.decision)} (${subject})" aria-busy=${busy ? 'true' : 'false'} ?disabled=${!!busy} @click=${() => this.undo(e)}>
              ${busy ? html`<span class="spin" aria-hidden="true"></span>${busy}` : html`<sl-icon name="arrow-counterclockwise" aria-hidden="true"></sl-icon>Undo`}
            </button>`
          : nothing}${e.gmail_url
          ? html`<a class="btn sm ghost" data-testid="log-gmail" href=${e.gmail_url} target="_blank" rel="noopener noreferrer" aria-label=${openGmailLabel(e)}
              ><sl-icon name="box-arrow-up-right" aria-hidden="true"></sl-icon>Open in Gmail</a
            >`
          : nothing}${e.app_id && !ask ? html`<a class="btn sm ghost" href="#/resumes/${encodeURIComponent(e.app_id)}"><sl-icon name="arrow-right" aria-hidden="true"></sl-icon>Open mission</a>` : nothing}</div>
    </article>`;
  }

  private renderFilters() {
    const c = this.counts;
    const total = c ? DECISIONS.reduce((n, d) => n + (c[d] ?? 0), 0) : null;
    return html`<nav class="log-filters" aria-label="Filter the email log" data-testid="log-filters">
      ${(['all', ...DECISIONS] as LogFilter[]).map((f) => {
        const n = f === 'all' ? total : c ? c[f as Decision] ?? 0 : null;
        return html`<a class="btn sm ghost" href=${logHash(f)} data-testid="log-filter" data-decision=${f} aria-current=${this.filter === f ? 'true' : nothing} @click=${(e: Event) => this.pick(e, f)}
          >${f === 'all' ? 'All' : decisionText(f as Decision)}${n == null ? nothing : html` <span class="count">${n}</span>`}</a
        >`;
      })}
    </nav>`;
  }

  private renderWaiting() {
    const n = this.ov?.waiting ?? 0;
    if (!n) return nothing;
    const cause = this.ov?.wait_cause ?? null;
    return html`<div class="agent-wait" data-testid="agent-waiting" role="status">
      <sl-icon name="hourglass-split" aria-hidden="true"></sl-icon>
      <span class="grow" data-testid="agent-waiting-text">${waitText(n, cause)}</span>
      ${waitAction(cause) === 'settings'
        ? html`<a class="btn sm" data-testid="agent-waiting-settings" href=${AI_SETTINGS_HREF}><sl-icon name="gear" aria-hidden="true"></sl-icon>Open AI settings</a>`
        : this.checkButton('agent-waiting-check')}
    </div>`;
  }

  private checkButton(testid: string) {
    return html`<button type="button" class="btn sm" data-testid=${testid} aria-busy=${this.checking ? 'true' : 'false'} ?disabled=${this.checking} @click=${() => void this.check()}>
      ${this.checking ? html`<span class="spin" aria-hidden="true"></span>Checking…` : html`<sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Check now`}
    </button>`;
  }

  private renderList() {
    if (this.error && !this.entries) {
      return html`<hud-error
        variant="banner"
        no-dismiss
        data-testid="log-error"
        heading="Couldn't load the email log"
        message=${this.error}
        note="Check the app is still running, then press Retry."
        @hud-retry=${() => void this.load()}
      ></hud-error>`;
    }
    if (!this.entries) {
      return html`<div class="log-skeleton" data-testid="log-skeleton" role="status" aria-busy="true" aria-label="Loading application emails">
        <div class="bone"></div>
        <div class="bone"></div>
        <div class="bone"></div>
      </div>`;
    }
    if (!this.entries.length) {
      return this.filter === 'all'
        ? html`<hud-state class="empty-row" compact data-testid="log-empty" message="No emails read yet">
            <span slot="action">${this.checkButton('log-empty-check')}</span>
          </hud-state>`
        : html`<hud-state class="empty-row" compact data-testid="log-none" message="No ${decisionText(this.filter).toLowerCase()} emails."></hud-state>`;
    }
    return html`<div class="list" data-testid="app-emails-list">${this.entries.map((e) => this.renderRow(e))}</div>
      ${this.next != null
        ? html`<button type="button" class="btn sm ghost log-more" data-testid="log-more" aria-busy=${this.paging ? 'true' : 'false'} ?disabled=${this.paging} @click=${() => void this.more()}>
            ${this.paging ? html`<span class="spin" aria-hidden="true"></span>Loading…` : 'Show more'}
          </button>`
        : nothing}`;
  }

  override render() {
    if (this.gone) return nothing;
    const unread = this.ov?.unread ?? 0;
    return html`<section class="panel app-emails" aria-labelledby="h-app-emails" aria-busy=${this.entries ? 'false' : 'true'} data-testid="app-emails">
      <header class="panel-head">
        <h2 class="panel-title" id="h-app-emails" tabindex="-1">
          Application emails ${unread ? html`<sl-badge variant="primary" pill data-testid="app-emails-unread">${unread} new</sl-badge>` : nothing}
        </h2>
      </header>
      <p class="hint" data-testid="log-hint">
        Every email the agent read, and why.<hud-info-tip
          data-testid="log-help"
          label="About the email log"
          text="The AI agent reads every new inbox email and decides what it means for your missions. Sure, and the email names a mission: it moves the mission (Moved, with Undo). Not sure: the email needs you. Not about a job: skipped. When AI can't run, emails wait and are read on a later check. Each row says why; the tip holds the full reason. Open in Gmail opens the email in a new tab. Turn this on or off in Settings → Connections."
        ></hud-info-tip>
      </p>
      ${this.renderWaiting()} ${this.renderFilters()} ${this.renderList()}
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-app-emails': HudAppEmails;
  }
}
