import { LitElement, css, html, nothing } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { controlStyles } from '../components/styles';
import { SignalController } from '../lib/signal-controller';
import { styleProps } from '../lib/style-props';
import { isTyping } from '../lib/keys';
import { tutorialRunner } from './runner';
import { INLINE_CHANGE, busyLine } from './modal-host';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

/**
 * The running tutorial's step, inside a modal (T2a, design T2a-5). A modal `<dialog>` (the bell's
 * and Preferences' drawers, Save this search, the palette) sits in the top layer and makes the
 * rest of the page inert, so the coach mark beside the page is hidden behind it and cannot be
 * pressed. This note repeats the step where the learner is: "Step n of m", the instruction, the
 * detail, and Show me (or Next), Skip step and Exit, all reachable by Tab inside the modal.
 * It renders nothing when no tutorial runs. The engine is unchanged: it calls the runner's own
 * actions, so the step advances exactly as from the coach mark.
 */
@customElement('hud-coach-inline')
export class HudCoachInline extends LitElement {
  static override styles = [
    controlStyles,
    css`
      :host {
        display: block;
      }
      /* No step: no box at all, so a grid or flex gap around it does not show (round 11, Y6). */
      :host([hidden]) {
        display: none;
      }
      .note {
        display: grid;
        gap: var(--sp-1);
        margin: 0 0 var(--sp-3);
        padding: var(--sp-2) var(--sp-3);
        border: var(--border);
        border-left: 3px solid var(--accent);
        border-radius: var(--radius);
        background: var(--panel-2);
        font-size: var(--fs-sm);
      }
      .head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--sp-2);
      }
      .meta {
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-xs);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
      }
      /* p8-9: the thin progress bar, as on the coach card. */
      .bar {
        height: var(--sp-1);
        border-radius: var(--radius);
        background: var(--line-2);
        overflow: hidden;
      }
      .bar > span {
        display: block;
        height: 100%;
        background: var(--accent);
      }
      .instr {
        margin: 0;
        font-size: var(--fs-md);
        font-weight: var(--fw-strong);
      }
      .instr:focus {
        outline: none;
      }
      .instr:focus-visible {
        outline: var(--focus-outline);
        outline-offset: var(--focus-outline-offset);
      }
      .detail {
        margin: 0;
        color: var(--muted);
      }
      /* Round 13 merge: the status line is always there, one line high, so "Done, moving on…" or a
         busy line never pushes the panel below down (a click on Save landed beside it under load). */
      .busy {
        margin: 0;
        min-height: calc(1em * var(--lh, 1.5));
        color: var(--muted);
      }
      .busy .line {
        display: block;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }
      .busy .line .spin {
        margin-right: var(--sp-2);
      }
      /* p8-10: the card's footer order: quiet Skip and Restart left, Back and the primary right. */
      .row {
        display: flex;
        align-items: center;
        gap: var(--sp-1);
        margin-top: var(--sp-1);
      }
      .row .gap {
        flex: 1;
      }
    `,
  ];

  private readonly view = new SignalController(this, tutorialRunner.view);
  /** The step (tutorial id and index) whose instruction got focus, so a re-render does not redo it. */
  private focusedKey = '';

  /**
   * Round 10 (X7): when a new step shows here, in a drawer or dialog that is open, its instruction
   * takes focus at once, as the coach card's heading does at each step (D5). The bell had focused its
   * empty-state button, which went when the demo notifications loaded, and left focus on the page
   * body for about a second. A field the learner is typing in (the palette's input) keeps focus, and
   * so does a step that sends focus to its control.
   */
  protected override willUpdate(): void {
    this.hidden = this.view.value.kind !== 'step';
    if (this.isConnected) this.watchBusy(!this.hidden);
  }

  /** What the coach mark was last told (round 12): '' when no note shows, else the step's key. */
  private said = '';

  /** A drawer or dialog opening or closing shows or hides the note without a step change: say so too. */
  private sizes: ResizeObserver | null = null;

  /**
   * Round 13 (b5-4): what the panel around the note says it is doing (its `[data-tutorial-busy]`:
   * "Writing the draft… 3s"), so the note does not keep saying "Click Generate draft" while it runs.
   */
  @state() private busy: string | null = null;
  private busyTimer: ReturnType<typeof setInterval> | null = null;

  private readBusy(): void {
    const v = this.view.value;
    const root = this.getRootNode();
    const next = v.kind === 'step' && (root instanceof ShadowRoot || root instanceof Document) ? busyLine(root) : null;
    if (next !== this.busy) this.busy = next;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    if (this.view.value.kind === 'step') this.watchBusy(true);
    if (typeof ResizeObserver === 'undefined') return;
    this.sizes = new ResizeObserver(() => {
      if (this.said) window.dispatchEvent(new Event(INLINE_CHANGE));
    });
    this.sizes.observe(this);
  }

  private watchBusy(on: boolean): void {
    if (on && !this.busyTimer) this.busyTimer = setInterval(() => this.readBusy(), 250);
    else if (!on && this.busyTimer) {
      clearInterval(this.busyTimer);
      this.busyTimer = null;
      this.busy = null;
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.watchBusy(false);
    this.sizes?.disconnect();
    this.sizes = null;
    if (this.said) {
      this.said = '';
      window.dispatchEvent(new Event(INLINE_CHANGE));
    }
  }

  protected override updated(): void {
    const v = this.view.value;
    // Round 12 (one step UI at a time): the coach mark hides its floating card while this note shows.
    const now = v.kind === 'step' ? `${v.def.id}:${v.index}` : '';
    if (now !== this.said) {
      this.said = now;
      window.dispatchEvent(new Event(INLINE_CHANGE));
    }
    if (v.kind !== 'step') {
      this.focusedKey = '';
      return;
    }
    const key = `${v.def.id}:${v.index}`;
    if (key === this.focusedKey || !this.getClientRects().length) return;
    this.focusedKey = key;
    if (v.step.focus === 'target') return;
    if (isTyping()) return;
    this.renderRoot.querySelector<HTMLElement>('[data-testid="coach-inline-title"]')?.focus({ preventScroll: true });
  }

  /** Focus the step's instruction (Alt+T from the control, round 13 review); whether there was one. */
  focusTitle(): boolean {
    const title = this.renderRoot.querySelector<HTMLElement>('[data-testid="coach-inline-title"]');
    if (!title) return false;
    title.focus({ preventScroll: true });
    return true;
  }

  override render() {
    const v = this.view.value;
    if (v.kind !== 'step') return nothing;
    const s = v.step;
    const read = s.kind === 'point';
    const finishing = !!v.advancing && v.number >= v.total;
    // No sl-tooltip here: this note lives inside modal dialogs, and an sl-tooltip shown there (its
    // CloseWatcher) left the dialog deaf to the next Esc in Brave (tutorials-jobs, Exit from inside
    // the Preferences drawer). The icon-only buttons keep their aria-label and a plain title.
    // p8-9: the status line is reserved only on a hands-on step (its control can make the panel
    // busy, round 13 merge) or while something is said; a read step has no empty line.
    const status = !read || v.advancing || this.busy;
    return html`<section class="note" data-testid="coach-inline" aria-busy=${v.advancing || this.busy ? 'true' : 'false'} aria-label="Tutorial: ${v.def.title}, step ${v.number} of ${v.total}">
      <div class="head">
        <p class="meta">Tutorial · ${finishing ? 'Finishing…' : `Step ${v.number} of ${v.total}`}</p>
        <button type="button" class="btn sm ghost icon-only" data-testid="coach-inline-exit" aria-label="Exit tutorial (progress is kept)" title="Exit tutorial. Your progress is kept." @click=${() => tutorialRunner.exit()}>
            <sl-icon name="x-lg" aria-hidden="true"></sl-icon>
          </button>
      </div>
      <div class="bar" data-testid="coach-inline-bar" role="progressbar" aria-label="Tutorial progress" aria-valuemin="0" aria-valuenow=${v.number - 1} aria-valuemax=${v.total} aria-valuetext="Step ${v.number} of ${v.total}">
        <span style=${styleProps({ width: `${Math.round(((v.number - 1) / v.total) * 100)}%` })}></span>
      </div>
      <p class="instr" data-testid="coach-inline-title" tabindex="-1">${s.instruction}</p>
      ${s.detail ? html`<p class="detail">${s.detail}</p>` : nothing}
      ${v.error ? html`<p class="detail" role="alert">${v.error}</p>` : nothing}
      ${status
        ? html`<p class="busy" data-testid="coach-inline-status">
            ${v.advancing
              ? html`<span class="line" data-testid="coach-inline-advancing"><span class="spin" aria-hidden="true"></span>${finishing ? 'Done, finishing…' : 'Done, moving on…'}</span>`
              : this.busy
                ? html`<span class="line" data-testid="coach-inline-busy"><span class="spin" aria-hidden="true"></span>${this.busy} The step goes on when it is ready.</span>`
                : nothing}
          </p>`
        : nothing}
      <div class="row">
        <button type="button" class="btn sm ghost" data-testid="coach-inline-skip" @click=${() => void tutorialRunner.skip()}>Skip step</button>
        <button type="button" class="btn sm ghost icon-only" data-testid="coach-inline-restart" aria-label="Restart" title="Restart from step 1" @click=${() => void tutorialRunner.restart()}>
            <sl-icon name="arrow-counterclockwise" aria-hidden="true"></sl-icon>
          </button>
        <span class="gap"></span>
        <button type="button" class="btn sm ghost icon-only" data-testid="coach-inline-back" aria-label="Back" title="Back" ?disabled=${v.number <= 1} @click=${() => void tutorialRunner.back()}>
            <sl-icon name="arrow-left" aria-hidden="true"></sl-icon>
          </button>
        ${read
          ? html`<button type="button" class="btn sm primary" data-testid="coach-inline-next" ?disabled=${!!v.advancing} @click=${() => void tutorialRunner.ack()}>Next</button>`
          : html`<button type="button" class="btn sm info solid lead" data-testid="coach-inline-show" ?disabled=${!!v.advancing} @click=${() => void tutorialRunner.showMe()}>
              <sl-icon name="play-fill" aria-hidden="true"></sl-icon>Show me
            </button>`}
      </div>
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-coach-inline': HudCoachInline;
  }
}
