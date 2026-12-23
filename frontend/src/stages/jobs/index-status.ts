import { LitElement, css, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { ApiError, api } from '../../api';
import { controlStyles } from '../../components/styles';
import { announce } from '../../lib/announce';
import { toasts } from '../../lib/toast';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '../../components/hud-info-tip';
import { doneLine, indexLine, indexTip, isEmptyIndex, progressLine, progressPct, staleLine, type IndexStatus } from './index-model';

/** How often a running refresh is polled. */
const POLL_MS = 1000;
/** How often the "refreshed 2h ago" text is brought up to date. */
const TICK_MS = 30_000;

/** The job index's long story, for the Jobs empty state's info tip. */
export const BUILD_TIP =
  'The first refresh reads every company board and job site you have on, about one request a second per site, and takes about 5 minutes. Search works while it runs; results grow as boards finish. After that it refreshes in the background.';

/**
 * The Jobs stage's job-index status (job-index phase B, D15): one short line ("19,519 jobs indexed
 * · refreshed 2h ago") with the details in an info tip, Refresh now, a running refresh's progress
 * with elapsed time and Cancel, and the stale warning. An index never filled shows nothing here: the
 * Jobs stage merges "Build index" into its empty state (desktop-first-run D9) and calls `build()`.
 * Fires `index-state` ({empty}) when that changes, and `index-refreshed` with the finished run when
 * a refresh it watched ends. Shows nothing when the server has no job index (404).
 */
@customElement('hud-index-status')
export class HudIndexStatus extends LitElement {
  static override styles = [
    controlStyles,
    css`
      :host {
        display: block;
        margin: var(--sp-2) 0;
        font-size: var(--fs-sm);
      }
      .row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        min-height: 2rem;
      }
      .line {
        color: var(--muted);
      }
      .stale {
        color: var(--warn);
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
      }
      .err {
        color: var(--bad);
        display: inline-flex;
        align-items: center;
        gap: var(--sp-1);
      }
      progress {
        width: min(16rem, 100%);
        height: 0.5rem;
        accent-color: var(--info, var(--accent));
      }
      .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
      }
    `,
  ];

  @state() private st: IndexStatus | null = null;
  @state() private loading = true;
  @state() private error = '';
  @state() private absent = false;
  @state() private starting = false;
  @state() private now = Date.now();
  @state() private live = '';
  private poll: ReturnType<typeof setTimeout> | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private watching = false;

  override connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    this.ticker = setInterval(() => (this.now = Date.now()), TICK_MS);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.poll) clearTimeout(this.poll);
    if (this.ticker) clearInterval(this.ticker);
    this.poll = null;
    this.ticker = null;
  }

  /** Read the status again (after a search, or from Retry). */
  async load(): Promise<void> {
    if (this.poll) clearTimeout(this.poll);
    this.poll = null;
    try {
      const s = (await api.jobsIndex.status()) as unknown as IndexStatus;
      this.absent = false;
      this.error = '';
      this.now = Date.now();
      const was = this.watching;
      this.st = s;
      this.emitState();
      if (s.running) {
        this.watching = true;
        this.poll = setTimeout(() => void this.load(), POLL_MS);
      } else if (was) {
        this.watching = false;
        this.live = doneLine(s.last_run);
        announce(this.live);
        this.dispatchEvent(new CustomEvent('index-refreshed', { detail: s.last_run ?? {}, bubbles: true, composed: true }));
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        this.absent = true;
      } else if (this.watching) {
        // A missed poll is retried; the refresh goes on on the server.
        this.poll = setTimeout(() => void this.load(), POLL_MS * 3);
      } else {
        this.error = e instanceof Error ? e.message : String(e);
      }
    } finally {
      this.loading = false;
    }
  }

  private lastEmpty: boolean | null = null;
  /** Tell the stage whether the index is empty (only on a change; an unknown status says nothing). */
  private emitState(): void {
    const empty = !!this.st && isEmptyIndex(this.st);
    if (empty === this.lastEmpty) return;
    this.lastEmpty = empty;
    this.dispatchEvent(new CustomEvent('index-state', { detail: { empty }, bubbles: true, composed: true }));
  }

  /**
   * Start the first refresh (the Jobs empty state's Build index, a `hud-busy-button`): resolves once
   * it runs, and throws when it did not start, for the button to show the cause with Retry.
   */
  async build(signal?: AbortSignal): Promise<void> {
    await this.start(signal);
  }

  private async start(signal?: AbortSignal): Promise<void> {
    if (this.starting || this.st?.running) return;
    this.starting = true;
    try {
      const r = await api.jobsIndex.refresh(signal ? { signal } : undefined);
      this.watching = true;
      this.live = r.joined ? 'A refresh is already running: showing it.' : 'Refreshing your job index.';
      this.st = { ...(this.st ?? ({} as IndexStatus)), running: true, cancelling: false, progress: (r.progress as never) ?? null };
      this.emitState();
      this.now = Date.now();
      if (this.poll) clearTimeout(this.poll);
      this.poll = setTimeout(() => void this.load(), 150);
    } finally {
      this.starting = false;
    }
  }

  private async refresh(): Promise<void> {
    try {
      await this.start();
    } catch (e) {
      toasts.show({ message: `Refresh didn't start: ${e instanceof Error ? e.message : String(e)}`, variant: 'error', key: 'index-refresh', action: { label: 'Retry', run: () => void this.refresh() } });
    }
  }

  private async cancel(): Promise<void> {
    if (!this.st) return;
    this.st = { ...this.st, cancelling: true };
    try {
      await api.jobsIndex.cancel();
      this.live = 'Stopping after the requests in flight. Everything fetched so far is kept.';
    } catch (e) {
      this.st = { ...this.st, cancelling: false };
      toasts.show({ message: `Couldn't cancel: ${e instanceof Error ? e.message : String(e)}`, variant: 'error', key: 'index-refresh' });
    }
  }

  private renderRunning(s: IndexStatus) {
    const p = s.progress;
    const pct = p ? progressPct(p) : 0;
    return html`<div class="row" role="group" aria-label="Job index refresh">
      <span class="spin" aria-hidden="true"></span>
      <span data-testid="index-progress" id="index-progress">${p ? progressLine(p, this.now) : 'Refreshing…'}</span>
      <progress data-testid="index-progress-bar" max="100" value=${pct} aria-label="Refresh progress" aria-describedby="index-progress"></progress>
      <button type="button" class="btn sm ghost" data-testid="index-cancel" ?disabled=${s.cancelling} aria-busy=${s.cancelling ? 'true' : 'false'} @click=${() => void this.cancel()}>
        ${s.cancelling ? 'Stopping…' : 'Cancel'}
      </button>
      <button type="button" class="btn sm info" data-testid="index-refresh" disabled title="A refresh is running">
        <sl-icon name="arrow-repeat" aria-hidden="true"></sl-icon>Refresh now
      </button>
    </div>`;
  }

  override render() {
    if (this.absent) return nothing;
    const live = html`<span class="sr" data-testid="index-live" role="status" aria-live="polite">${this.live}</span>`;
    if (this.loading && !this.st) {
      return html`<div class="row line" data-testid="index-loading" aria-busy="true"><span class="spin" aria-hidden="true"></span>Loading your job index…</div>${live}`;
    }
    if (this.error && !this.st) {
      return html`<div class="row" data-testid="index-error" role="alert">
          <span class="err"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>Couldn't read your job index.</span>
          <button type="button" class="btn sm" data-testid="index-retry" @click=${() => void this.load()}>Retry</button>
          <hud-info-tip label="Why the job index failed" text=${this.error}></hud-info-tip>
        </div>${live}`;
    }
    const s = this.st;
    if (!s) return live;
    if (s.running) return html`${this.renderRunning(s)}${live}`;
    // desktop-first-run D9: the Jobs empty state offers Build index; nothing competes with it here.
    if (isEmptyIndex(s)) return live;
    const stale = staleLine(s.index, this.now);
    return html`<div class="row">
        <span class="line" data-testid="index-line">${s.index ? indexLine(s.index, this.now) : ''}</span>
        <hud-info-tip label="About your job index" text=${indexTip(s, this.now)}></hud-info-tip>
        ${stale ? html`<span class="stale" data-testid="index-stale"><sl-icon name="exclamation-triangle" aria-hidden="true"></sl-icon>${stale}</span>` : nothing}
        <button type="button" class="btn sm info" data-testid="index-refresh" aria-busy=${this.starting ? 'true' : 'false'} ?disabled=${this.starting} @click=${() => void this.refresh()}>
          ${this.starting ? html`<span class="spin" aria-hidden="true"></span>Starting…` : html`<sl-icon name="arrow-repeat" aria-hidden="true"></sl-icon>Refresh now`}
        </button>
      </div>${live}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-index-status': HudIndexStatus;
  }
}
