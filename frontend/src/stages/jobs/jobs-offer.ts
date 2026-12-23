import { LitElement, css, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { api } from '../../api';
import { controlStyles } from '../../components/styles';
import { BusyController } from '../../components/busy-controller';
import { announce } from '../../lib/announce';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '../../components/hud-info-tip';

export const OFFER_DONE = 'Claude ranking is on. Your next search is ranked before it shows';

/**
 * The one-time Claude ranking offer (improve-job-search D15, hud spec "One-time Claude ranking
 * offer"): shown inline once, to a user who saved preferences with the ranking off while Claude is
 * connected. "Turn on" and "Not now" are each answered once (POST /api/jobs/rerank/offer); a failure
 * keeps the card with the error and Retry. Fires `offer-answered` with `{ answer }` when stored.
 */
@customElement('hud-rerank-offer')
export class HudRerankOffer extends LitElement {
  static override styles = [
    controlStyles,
    css`
      :host {
        display: block;
        margin-bottom: var(--sp-3);
      }
      .card {
        display: grid;
        gap: var(--sp-2);
        padding: var(--sp-3);
        border: var(--border);
        border-left: 3px solid var(--accent);
        border-radius: var(--radius);
        background: var(--panel-2);
        font-size: var(--fs-sm);
      }
      h3 {
        margin: 0;
        font-size: var(--fs-md);
      }
      p {
        margin: 0;
      }
      .muted {
        color: var(--muted);
      }
      .acts {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
      }
      .error {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        color: var(--bad);
      }
      /* The card's main action, without a second .primary in the Results panel (Search stays primary). */
      .btn.cta {
        border-color: var(--accent);
        color: var(--accent);
      }
      .done {
        display: flex;
        align-items: center;
        gap: var(--sp-2);
        color: var(--ok);
        font-size: var(--fs-sm);
      }
    `,
  ];

  @state() private answered: 'on' | 'not_now' | null = null;
  @state() private pending: 'on' | 'not_now' | null = null;
  private readonly ctl = new BusyController(this, 'Claude ranking offer');

  private async answer(a: 'on' | 'not_now'): Promise<void> {
    this.pending = a;
    const r = await this.ctl.run((signal) => api.jobs.rerankOffer({ answer: a }, { signal }));
    if (!r) {
      await this.updateComplete;
      this.renderRoot.querySelector<HTMLElement>('[data-testid="jobs-rerank-offer-retry"]')?.focus();
      return;
    }
    this.answered = a;
    if (a === 'on') {
      announce(OFFER_DONE);
      // The pressed button is gone: focus goes to the confirmation that replaced it.
      await this.updateComplete;
      this.renderRoot.querySelector<HTMLElement>('[data-testid="jobs-rerank-offer-done"]')?.focus();
    }
    this.dispatchEvent(new CustomEvent('offer-answered', { detail: { answer: a, preferences: r.preferences }, bubbles: true, composed: true }));
  }

  override render() {
    if (this.answered === 'not_now') return nothing;
    if (this.answered === 'on') {
      return html`<p class="done" data-testid="jobs-rerank-offer-done" tabindex="-1"><sl-icon name="check2" aria-hidden="true"></sl-icon>${OFFER_DONE}.</p>`;
    }
    const busy = this.ctl.busy;
    return html`<section class="card" data-testid="jobs-rerank-offer" aria-labelledby="offer-h">
      <h3 id="offer-h">Rank results with Claude before showing them?</h3>
      <p>
        Claude puts the best fits first, with a reason for each.<hud-info-tip
          label="About ranking with Claude"
          text="Claude reads the top results and puts the best fits for you first, with a reason for each. It takes a few seconds per search; saved answers are reused for free."
        ></hud-info-tip>
      </p>
      <p class="muted">Sends listing text and a profile summary without your name or contacts, only to the Claude you connected. You can turn it off in Preferences.</p>
      <div class="acts">
        <button type="button" class="btn sm ai solid" data-testid="jobs-rerank-offer-on" aria-busy=${busy && this.pending === 'on' ? 'true' : 'false'} aria-disabled=${busy ? 'true' : 'false'} @click=${() => !busy && void this.answer('on')}>
          ${busy && this.pending === 'on' ? html`<span class="spin" aria-hidden="true"></span>Turning on…` : 'Turn on'}
        </button>
        <button type="button" class="btn ghost sm" data-testid="jobs-rerank-offer-later" aria-busy=${busy && this.pending === 'not_now' ? 'true' : 'false'} aria-disabled=${busy ? 'true' : 'false'} @click=${() => !busy && void this.answer('not_now')}>
          ${busy && this.pending === 'not_now' ? html`<span class="spin" aria-hidden="true"></span>Saving…` : 'Not now'}
        </button>
      </div>
      ${!busy && this.ctl.error
        ? html`<p class="error" role="alert">
            <span>Couldn't save your answer: ${this.ctl.error}</span>
            <button type="button" class="btn sm" data-testid="jobs-rerank-offer-retry" @click=${() => void this.answer(this.pending ?? 'not_now')}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button>
          </p>`
        : nothing}
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-rerank-offer': HudRerankOffer;
  }
}
