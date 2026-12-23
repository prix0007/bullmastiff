import { LitElement, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { api, ApiError, type ApplySnapshot, type LatexStatus, type Run } from '../api';
import { SignalController } from '../lib/signal-controller';
import { formatElapsed } from '../lib/time';
import { runs } from '../lib/runs';
import { applySession, applyStore, isLive } from '../lib/apply-store';
import { announce } from '../lib/announce';
import { toasts } from '../lib/toast';
import { tutorialSignal } from '../tutorials/signals';
import { stageHref } from '../router';
import { below } from '../design/breakpoints';
import { applyBadge, applyStepText, isActive, latexProgress, logRun, PDF_ENGINE_FIRST_TIME, queueCounts, runBadge, runBadgeVariant, runSince, runStateLabel, sortRuns, stepOf, visibleRuns, waitsForPdfEngine } from './activity-model';

type Pane = 'queue' | 'log';

/**
 * The Activity dock (audit R3, R4): a grid row under the content, never a layer over it. Its head
 * counts active · done · failed separately (failed in the bad colour) and shows the selected run's
 * state as a labelled value; the body lists this tab's builds and the followed run's log.
 *
 * Polish G1 (p0-3..p0-5): the left column is a flex column whose queue scrolls under a fixed hint;
 * with no builds there is no log pane, only the empty state; the log follows the running build until
 * one is picked; below 600px Queue and Log are two tabs. Styles in shell.css (light DOM).
 */
@customElement('hud-activity')
export class HudActivity extends LitElement {
  @property({ type: Boolean }) open = false;

  private readonly all = new SignalController(this, runs.runs);
  private readonly session = new SignalController(this, runs.session);
  private readonly follow = new SignalController(this, runs.follow);
  /** The auto-apply session this tab follows (add-auto-apply D23). */
  private readonly apply = new SignalController(this, applySession);
  @state() private applyCancelling = false;
  /** The PDF engine's download while a build waits for it (desktop-first-run D7), polled each second. */
  @state() private latex: LatexStatus | null = null;
  private latexPolling = false;
  private tick: ReturnType<typeof setInterval> | null = null;
  /** Below 600px the queue and the log are tabs (p0-4); this is the tab shown. */
  @state() private pane: Pane = 'queue';
  @state() private phone = false;
  private readonly phoneQuery = window.matchMedia(below('sm'));
  private readonly onPhone = () => (this.phone = this.phoneQuery.matches);

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.phoneQuery.addEventListener('change', this.onPhone);
    this.onPhone();
    this.id = 'activity';
    this.dataset.testid = 'activity';
    this.setAttribute('role', 'region');
    this.setAttribute('aria-label', 'Build activity');
    // Elapsed times move while something is building.
    this.tick = setInterval(() => {
      if (this.open && (this.all.value.some((r) => r.status === 'queued' || r.status === 'running') || isLive(this.apply.value))) this.requestUpdate();
      void this.pollLatex();
    }, 1000);
  }

  /** While the dock is open and a build waits for the PDF engine, read its download progress. */
  private async pollLatex(): Promise<void> {
    if (this.latexPolling || !this.open || !this.all.value.some(waitsForPdfEngine)) {
      if (this.latex && !this.all.value.some(waitsForPdfEngine)) this.latex = null;
      return;
    }
    this.latexPolling = true;
    try {
      this.latex = (await api.tools.status()).latex ?? null;
    } catch {
      // The bar waits for the next tick; the step text still says what is happening.
    } finally {
      this.latexPolling = false;
    }
  }

  /** "Setting up the PDF engine (first time only)…" with a labelled determinate progress bar. */
  private renderPdfEngine(r: Run) {
    if (!waitsForPdfEngine(r)) return nothing;
    const p = latexProgress(this.latex);
    return html`<div class="pdf-engine" data-testid="pdf-engine-step">
      <span class="qstep">${PDF_ENGINE_FIRST_TIME}</span>
      ${p
        ? html`<progress aria-label="PDF engine download" max="100" value=${p.value}></progress><span class="qtime">${p.text}</span>`
        : html`<progress aria-label="PDF engine download"></progress>`}
    </div>`;
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.phoneQuery.removeEventListener('change', this.onPhone);
    if (this.tick) clearInterval(this.tick);
  }

  override updated(changed: Map<string, unknown>): void {
    this.dataset.open = String(this.open);
    this.hidden = !this.open;
    // A tutorial step waits for the dock to be on screen (T2b).
    if (changed.has('open') && this.open) tutorialSignal('activity:opened');
    // A build started waiting for the PDF engine: read its progress now, not on the next tick.
    if (!this.latex) void this.pollLatex();
  }

  private select(r: Run): void {
    runs.follow.set(r.id);
    // On a phone, picking a build shows its log.
    if (this.phone) this.pane = 'log';
  }

  /** The phone tabs: arrows move between Queue and Log (APG tabs, automatic activation). */
  private tabKey(e: KeyboardEvent): void {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    this.pane = e.key === 'Home' ? 'queue' : e.key === 'End' ? 'log' : this.pane === 'queue' ? 'log' : 'queue';
    void this.updateComplete.then(() => this.querySelector<HTMLElement>(`#activity-tab-${this.pane}`)?.focus());
  }

  private renderBadge(r: Run) {
    return html`<sl-badge class="qbadge" variant=${runBadgeVariant(r)} pill
      >${isActive(r) ? html`<span class="spin" aria-hidden="true"></span>` : nothing}${runBadge(r)}</sl-badge
    >`;
  }

  /** The Auto-apply row opens the card (the Resumes stage holds it). */
  private openApply(): void {
    applyStore.requestOpen();
    if (!location.hash.startsWith(stageHref('resumes'))) location.hash = stageHref('resumes');
  }

  private async cancelApply(s: ApplySnapshot): Promise<void> {
    if (this.applyCancelling) return;
    this.applyCancelling = true;
    try {
      applyStore.apply(await api.apply.cancel(s.session_id));
      const msg = 'Auto-apply cancelled. Nothing was sent.';
      toasts.show({ message: msg, variant: 'ok', key: 'apply-cancel' });
      announce(msg);
      void this.updateComplete.then(() => this.querySelector<HTMLElement>('[data-testid="activity-apply"]')?.focus());
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'too_late' || e.code === 'bad_state')) await applyStore.refresh();
      else toasts.show({ message: `Couldn't cancel auto-apply: ${e instanceof Error ? e.message : String(e)}`, variant: 'error', key: 'apply-cancel', action: { label: 'Retry', run: () => void this.cancelApply(s) } });
    } finally {
      this.applyCancelling = false;
    }
  }

  private renderApply(now: number) {
    const s = this.apply.value;
    if (!s) return nothing;
    const b = applyBadge(s);
    const end = s.state === 'submitted' || s.state === 'failed' || s.state === 'cancelled' ? (s.result?.submitted_ms ?? s.state_since_ms) : now;
    const canCancel = !['submitting', 'submitted', 'failed', 'cancelled'].includes(s.state) && !s.handoff?.submit_clicked;
    return html`<div class="apply-item">
      <button type="button" class="qitem apply-open" data-testid="activity-apply" data-state=${s.state} title="Open the auto-apply card" @click=${() => this.openApply()}>
        <sl-badge class="qbadge" variant=${b.variant} pill>${b.busy ? html`<span class="spin" aria-hidden="true"></span>` : nothing}${b.text}</sl-badge>
        <span class="qjob">Auto-apply · ${s.job} · ${s.company}</span>
        <span class="qtime">${formatElapsed(Math.max(0, end - s.started_ms))}</span>
        <span class="qstep">${applyStepText(s)}</span>
      </button>
      ${canCancel
        ? html`<button type="button" class="btn sm" data-testid="activity-apply-cancel" aria-label="Cancel auto-apply for ${s.job}" aria-busy=${this.applyCancelling ? 'true' : 'false'} @click=${() => void this.cancelApply(s)}>
            ${this.applyCancelling ? html`<span class="spin" aria-hidden="true"></span>Cancelling…` : 'Cancel'}
          </button>`
        : nothing}
    </div>`;
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent('hud-close', { bubbles: true }));
  }

  override render() {
    const shown = sortRuns(visibleRuns(this.all.value, this.session.value));
    const c = queueCounts(shown);
    const picked = shown.find((r) => r.id === this.follow.value) ?? null;
    const showing = logRun(shown, this.follow.value);
    const now = Date.now();
    const empty = !shown.length;
    const tabs = this.phone && !empty;
    const pane = tabs ? this.pane : null;
    return html`
      <div class="dock-head">
        <h2 id="activity-h">Activity</h2>
        <span class="counts" data-testid="queue-state"
          >${c.active} active · ${c.done} done · <span class=${c.failed ? 'bad' : ''}>${c.failed} failed</span></span
        >
        ${showing
          ? html`<span class="selected"
              ><span data-testid="run-state-label">${picked ? 'Selected' : 'Showing'}</span
              ><span class="val ${showing.status === 'failed' ? 'failed' : ''}" data-testid="run-state">${runStateLabel(showing)}</span></span
            >`
          : nothing}
        <sl-tooltip content="Close Activity (Esc)">
          <button type="button" class="btn ghost sm icon-only close" data-tutorial="activity-close" aria-label="Close activity" @click=${() => this.close()}>
            <sl-icon name="x-lg" aria-hidden="true"></sl-icon>
          </button>
        </sl-tooltip>
      </div>
      ${tabs
        ? html`<div class="dock-tabs" role="tablist" aria-label="Activity" @keydown=${(e: KeyboardEvent) => this.tabKey(e)}>
            ${(['queue', 'log'] as const).map(
              (p) => html`<button
                type="button"
                role="tab"
                class="dock-tab"
                id="activity-tab-${p}"
                aria-selected=${pane === p ? 'true' : 'false'}
                aria-controls="activity-pane-${p}"
                tabindex=${pane === p ? '0' : '-1'}
                @click=${() => (this.pane = p)}
              >
                ${p === 'queue' ? html`Queue <sl-badge variant="neutral" pill>${shown.length}</sl-badge>` : 'Log'}
              </button>`,
            )}
          </div>`
        : nothing}
      <div class="dock-body ${empty ? 'empty' : ''}" data-pane=${pane ?? nothing}>
        <div
          class="side"
          id="activity-pane-queue"
          role=${tabs ? 'tabpanel' : nothing}
          aria-labelledby=${tabs ? 'activity-tab-queue' : nothing}
          ?hidden=${pane === 'log'}
        >
          ${this.renderApply(now)}
          ${shown.length
            ? html`<ul class="queue" data-testid="queue" aria-label="Builds">
                ${shown.map(
                  (r, i) => html`<li>
                    <button
                      type="button"
                      class="qitem ${r.id === this.follow.value ? 'following' : ''}"
                      data-tutorial=${i === 0 ? 'activity-run' : nothing}
                      data-status=${r.status}
                      data-run-id=${r.id}
                      aria-pressed=${r.id === this.follow.value ? 'true' : 'false'}
                      @click=${() => this.select(r)}
                    >
                      ${this.renderBadge(r)}
                      <span class="qjob">${r.job}</span>
                      <span class="qtime"
                        >${r.status === 'queued' ? `waiting ${formatElapsed(now - runSince(r))}` : formatElapsed((r.finished_ms ?? now) - runSince(r))}</span
                      >
                      <span class="qstep">${r.status === 'failed' ? r.error || stepOf(r) : stepOf(r)}</span>
                    </button>
                    ${this.renderPdfEngine(r)}
                  </li>`,
                )}
              </ul>`
            : html`<div class="queue" data-testid="queue">
                <p class="empty">${this.apply.value ? 'No builds in this session yet.' : 'No builds in this session yet. Builds you start show their progress and log here.'}</p>
                <a class="btn primary sm" data-testid="activity-empty-cta" href=${stageHref('resumes')} @click=${() => this.close()}><sl-icon name="hammer" aria-hidden="true"></sl-icon>Build a resume</a>
              </div>`}
          <p class="hint">2 builds run at once; the rest wait their turn. ${empty ? '' : 'Pick one to see its log.'}</p>
        </div>
        <div
          class="log-pane"
          id="activity-pane-log"
          role=${tabs ? 'tabpanel' : nothing}
          aria-labelledby=${tabs ? 'activity-tab-log' : nothing}
          ?hidden=${empty || pane === 'queue'}
        >
          <pre class="log" data-testid="telemetry-log" data-tutorial="activity-log" role="log" aria-live="off" aria-label="Build log" tabindex="0">${showing
            ? showing.log.join('\n')
            : 'Pick a build to see its log.'}</pre>
        </div>
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-activity': HudActivity;
  }
}
