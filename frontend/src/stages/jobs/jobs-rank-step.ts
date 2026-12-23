import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { RankStep } from '../../api';
import { controlStyles } from '../../components/styles';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import { limitLabel, phaseText, progressOf, stepHeadline } from './rank-step-model';

const TICK_MS = 500;

/**
 * "Ranking with Claude…" (improve-job-search D16-D18, hud spec "Rerank progress is visible and
 * cancellable"): shown instead of the result rows while Claude ranks the top of a search.
 *
 * Honest progress (D17): the plan's numbers (found, saved, new) and the elapsed seconds over the
 * server's limit as a native, labelled `<progress>`. It is not a live region: Jobs announces the
 * step once when it starts, and the ticking seconds are hidden from screen readers.
 * "Show without Claude" fires `rank-skip` (Jobs aborts the request and shows the match-score order);
 * "Turn Claude ranking off in Preferences" fires `rank-prefs` (Jobs skips and opens the drawer).
 * While shown it carries `data-tutorial-busy`, so a waiting coach card names the work.
 */
@customElement('hud-rank-step')
export class HudRankStep extends LitElement {
  static override styles = [
    controlStyles,
    css`
      :host {
        display: block;
      }
      .step {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-4) var(--sp-3);
        border: var(--border);
        border-left: 3px solid var(--accent);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        margin: 0;
        font-size: var(--fs-md);
        font-weight: var(--fw-strong);
      }
      .plan,
      .phase,
      .what {
        margin: 0;
        font-size: var(--fs-sm);
      }
      .phase,
      .what {
        color: var(--muted);
      }
      .meter {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      progress {
        flex: 1 1 12rem;
        height: var(--sp-2);
        accent-color: var(--accent);
      }
      .elapsed,
      .limit {
        color: var(--muted);
        font-size: var(--fs-sm);
        font-variant-numeric: tabular-nums;
      }
      .acts {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2) var(--sp-3);
      }
      .link-btn {
        padding: 0;
        border: 0;
        background: none;
        color: var(--accent);
        font: inherit;
        font-size: var(--fs-sm);
        text-decoration: underline;
        text-underline-offset: 2px;
        cursor: pointer;
      }
      .link-btn:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
    `,
  ];

  /** The search's plan (`rank_step`). */
  @property({ attribute: false }) plan: RankStep | null = null;
  /** How many listings the search found (shown). */
  @property({ type: Number }) found = 0;
  /** When the step started (ms). */
  @property({ type: Number }) started = 0;
  /** "Ranking 10 new listings with Claude…": a Load more page instead of a search. */
  @property() lead = '';

  @state() private now = Date.now();
  private timer: ReturnType<typeof setInterval> | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    this.timer = setInterval(() => (this.now = Date.now()), TICK_MS);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Focus "Show without Claude" (a keyboard user can skip at once). */
  focusSkip(): void {
    this.renderRoot.querySelector<HTMLButtonElement>('[data-testid="jobs-rank-step-skip"]')?.focus();
  }

  override render() {
    const p = this.plan;
    if (!p) return nothing;
    const elapsed = Math.max(0, Math.max(this.now, Date.now()) - this.started);
    const s = Math.floor(elapsed / 1000);
    return html`<div
      class="step"
      id="jobs-rank-step"
      data-testid="jobs-rank-step"
      data-tutorial="jobs-rank-step"
      data-tutorial-busy="Ranking the results with Claude…"
    >
      <p class="head"><span class="spin" aria-hidden="true"></span>${this.lead || 'Ranking with Claude…'}</p>
      <p class="plan">${stepHeadline(p, this.found)}</p>
      <p class="phase">${phaseText(p)}</p>
      <div class="meter">
        <progress data-testid="jobs-rank-step-progress" max="1" .value=${progressOf(elapsed, p.timeout_ms)} aria-label="Ranking progress, ${limitLabel(p.timeout_ms)}"></progress>
        <span class="elapsed" aria-hidden="true">${s} s</span><span class="limit" aria-hidden="true">${limitLabel(p.timeout_ms)}</span>
      </div>
      <p class="what">Sends listing text and a profile summary without your name or contacts.</p>
      <div class="acts">
        <button type="button" class="btn" data-testid="jobs-rank-step-skip" data-tutorial="jobs-rank-step-skip" @click=${() => this.dispatchEvent(new CustomEvent('rank-skip', { bubbles: true, composed: true }))}>
          <sl-icon name="skip-forward" aria-hidden="true"></sl-icon>Show without Claude
        </button>
        <button type="button" class="link-btn" data-testid="jobs-rank-step-off" aria-haspopup="dialog" @click=${(e: Event) => (e.currentTarget as HTMLElement).dispatchEvent(new CustomEvent('rank-prefs', { bubbles: true, composed: true }))}>Turn Claude ranking off in Preferences</button>
      </div>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-rank-step': HudRankStep;
  }
}
