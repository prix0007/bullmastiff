import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { controlStyles } from '../components/styles';
import '../components/hud-drawer';
import '../components/hud-chip';
import '../components/hud-error';
import '../components/hud-state';
import '@shoelace-style/shoelace/dist/components/input/input.js';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import { announce } from '../lib/announce';
import { HUD_EVENTS, emit } from '../lib/events';
import { AREAS, GROUP_ORDER, PLANNED, TUTORIALS, areaById } from './catalogue';
import { progressStore } from './progress';
import { tutorialRunner } from './runner';
import { statusLabel } from './status';
import type { TutorialDef } from './types';
import '../components/hud-info-tip';


/**
 * The Tutorials hub (design D13): a drawer listing every tutorial under its area, with its
 * duration, status and one action (Start, Resume or Start again; only the next one is the primary,
 * round 10 X6), Restart on an
 * in-progress one, a filter and "n of m done". Loading, empty-filter and error states (Retry).
 * Starting a tutorial closes the hub; focus then belongs to the tutorial, and returns to the hub's
 * opener (Help) when it ends.
 */
@customElement('hud-tutorials-hub')
export class HudTutorialsHub extends LitElement {
  static override styles = [
    controlStyles,
    css`
      .intro {
        margin: 0 0 var(--sp-3);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .tools {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-3);
        margin-bottom: var(--sp-4);
      }
      /*
       * Round 11 (Y9): the filter stays under the drawer's header while the list scrolls, so its
       * focus ring is never cut off. It sticks at the top of the drawer body's padding box (its top
       * padding is taken back), so no row shows above it;
       * its own padding leaves room for the ring.
       */
      .filter-row {
        position: sticky;
        top: calc(-1 * var(--sp-4));
        z-index: 1;
        margin-top: calc(-1 * var(--sp-2));
        padding-block: var(--sp-2);
        background: var(--panel);
        /* p8-15: rows scroll under it, so it ends with a divider. */
        border-bottom: var(--border);
      }
      .tools sl-input {
        flex: 1;
        min-width: 0;
      }
      .sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      .count {
        color: var(--muted);
        font-size: var(--fs-sm);
        white-space: nowrap;
      }
      h3 {
        margin: var(--sp-4) 0 var(--sp-2);
        font-size: var(--fs-xs);
        letter-spacing: var(--track-caps);
        text-transform: uppercase;
        color: var(--muted);
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: var(--sp-2);
      }
      li.row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        gap: var(--sp-1) var(--sp-3);
        align-items: center;
        padding: var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
      }
      .title {
        font-weight: var(--fw-strong);
      }
      .meta {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-2);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .summary {
        grid-column: 1 / -1;
        margin: 0;
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .acts {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: var(--sp-2);
        grid-row: 1 / span 2;
        grid-column: 2;
      }
      /* p8-3: on a phone the actions get a row of their own under the summary (Restart + Resume overflowed). */
      @media (max-width: 599px) {
        li.row {
          grid-template-columns: minmax(0, 1fr);
        }
        li.row .acts {
          grid-row: auto;
          grid-column: 1;
          justify-content: flex-start;
          order: 3;
        }
        li.row .summary {
          order: 2;
        }
      }
      hud-state {
        margin-top: var(--sp-2);
      }
      details.planned {
        margin-top: var(--sp-4);
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      details.planned ul {
        gap: var(--sp-1);
      }
      .foot {
        display: flex;
        flex-wrap: wrap;
        gap: var(--sp-2);
        margin-top: var(--sp-6);
        padding-top: var(--sp-3);
        border-top: var(--border);
      }
    `,
  ];

  @property({ type: Boolean }) open = false;
  @state() private filter = '';
  private off: (() => void) | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    this.off = progressStore.state.subscribe(() => this.requestUpdate());
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.off?.();
  }

  protected override updated(changed: PropertyValues<this>): void {
    if (changed.has('open') && this.open) {
      const s = progressStore.state.get();
      if (!s.loaded && !s.loading) void progressStore.load();
      // The filter first: the dialog's name ("Tutorials") is read with it, and typing narrows the list.
      void this.updateComplete.then(() => requestAnimationFrame(() => this.renderRoot.querySelector<HTMLElement>('#tut-filter')?.focus()));
    }
  }

  /**
   * Retry after "Couldn't load your tutorial progress" (round 12, a0-2): the banner and its Retry
   * go away on success, so focus goes back to the filter and the result is said.
   */
  private async retryLoad(): Promise<void> {
    await progressStore.load();
    const s = progressStore.state.get();
    if (!s.loaded || s.loadError) return;
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>('#tut-filter')?.focus();
    announce(`Progress loaded, ${this.doneCount()} of ${TUTORIALS.length + PLANNED.length} done`, { from: 'chrome' });
  }

  /** Clear filter (the empty state's action): every tutorial shows again and focus goes back to the filter. */
  private async clearFilter(): Promise<void> {
    this.filter = '';
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>('#tut-filter')?.focus();
  }

  private doneCount(): number {
    return TUTORIALS.filter((t) => progressStore.statusOf(t.id) === 'done').length;
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent('hud-close', { bubbles: true, composed: true }));
  }

  private start(t: TutorialDef, restart = false): void {
    if (restart) progressStore.set(t.id, null);
    this.close();
    // The tutorial's focus belongs to it; when it ends, focus returns to the hub's opener.
    void tutorialRunner.start(t.id, { trigger: this.opener });
  }

  /** The control that opened the hub (set by the shell). */
  @property({ attribute: false }) opener: HTMLElement | null = null;

  private fits(t: { title: string; summary?: string }): boolean {
    const q = this.filter.trim().toLowerCase();
    return !q || t.title.toLowerCase().includes(q) || (t.summary ?? '').toLowerCase().includes(q);
  }

  /**
   * The one tutorial whose action is the primary (round 10, X6): the first in-progress one in the
   * list (Resume), else the first new one (Start). Every other action is a default button, so the
   * hub keeps the one-primary rule.
   */
  private primaryId(shown: readonly TutorialDef[]): string | null {
    const st = (t: TutorialDef) => progressStore.statusOf(t.id);
    return (shown.find((t) => st(t) === 'in_progress') ?? shown.find((t) => st(t) === 'new'))?.id ?? null;
  }

  private row(t: TutorialDef, primary: boolean) {
    const st = progressStore.statusOf(t.id);
    const label = statusLabel(t);
    // p8-2: three tones that read apart (--warn equals --accent): New neutral, In progress accent, Done ok.
    const tone = st === 'done' ? 'ok' : st === 'in_progress' ? 'accent' : 'neutral';
    const action = st === 'in_progress' ? 'Resume' : st === 'done' ? 'Start again' : 'Start';
    return html`<li class="row" data-testid="tut-row" data-id=${t.id}>
      <div>
        <div class="title" id="tut-t-${t.id}">${t.title}</div>
        <div class="meta">
          <span data-testid="tut-duration">~${t.minutes} min</span>
          ${st === 'unknown'
            ? nothing
            : html`<hud-chip tone=${tone} data-testid="tut-status">${label}${st === 'done' ? html`<span aria-hidden="true"> ✓</span>` : nothing}</hud-chip>`}
        </div>
      </div>
      <div class="acts">
        ${st === 'in_progress'
          ? html`<button type="button" class="btn sm ghost" data-testid="tut-restart" aria-label="Restart ${t.title} from step 1" @click=${() => this.start(t, true)}>Restart</button>`
          : nothing}
        <button type="button" class="btn sm ${primary ? 'primary' : ''}" data-testid="tut-start" aria-describedby="tut-t-${t.id}" @click=${() => this.start(t, st === 'done')}>${action}</button>
      </div>
      <p class="summary">${t.summary}</p>
    </li>`;
  }

  private body() {
    const s = progressStore.state.get();
    const shown = TUTORIALS.filter((t) => this.fits(t));
    const done = this.doneCount();
    const total = TUTORIALS.length + PLANNED.length;
    const groups = GROUP_ORDER.map((g) => ({ g, items: shown.filter((t) => areaById(t.area)?.group === g) })).filter((x) => x.items.length);
    const primary = this.primaryId(groups.flatMap((x) => x.items));
    const planned = PLANNED.filter((p) => this.fits(p));
    return html`<p class="intro">
        Hands-on, on the real screen; risky steps use demo data.<hud-info-tip
          in-modal
          label="About tutorials"
          text="Hands-on tutorials: you do each step on the real screen, and risky steps run on demo data, so nothing is sent, deleted or built for real."
        ></hud-info-tip>
      </p>
      ${s.loadError
        ? html`<hud-error
            variant="banner"
            heading="Couldn't load your tutorial progress"
            message="The app couldn't read which tutorials you have done. Check the server is running, then Retry."
            note="Every tutorial still works; only its status is hidden until it loads."
            @hud-retry=${() => void this.retryLoad()}
          ></hud-error>`
        : nothing}
      <div class="tools filter-row">
        <sl-input
          id="tut-filter"
          type="search"
          clearable
          data-testid="tut-filter"
          placeholder="Filter tutorials"
          aria-label="Filter tutorials"
          .value=${this.filter}
          @sl-input=${(e: Event) => (this.filter = (e.target as HTMLInputElement).value)}
          @sl-clear=${() => (this.filter = '')}
          ><sl-icon slot="prefix" name="search" aria-hidden="true"></sl-icon
        ></sl-input>
        <span class="count" data-testid="tut-count" role="status">${s.loaded ? `${done} of ${total} done` : s.loading ? 'Loading progress…' : ''}</span>
        <!-- Round 12 (a0-3): how many the filter shows, said politely and apart from "n of m done". -->
        <span class="sr-only" data-testid="tut-shown" role="status">${this.filter.trim() && shown.length + planned.length ? `Showing ${shown.length + planned.length} of ${total} tutorials` : ''}</span>
      </div>
      ${groups.length
        ? groups.map(({ g, items }) => html`<section aria-labelledby="tut-g-${GROUP_ORDER.indexOf(g)}"><h3 id="tut-g-${GROUP_ORDER.indexOf(g)}">${g}</h3><ul>${items.map((t) => this.row(t, t.id === primary))}</ul></section>`)
        : html`<hud-state data-testid="tut-empty" role="status" heading="No tutorial matches “${this.filter.trim()}”" message="Try another word, or clear the filter to see them all."
            ><button slot="action" type="button" class="btn sm" data-testid="tut-clear-filter" @click=${() => this.clearFilter()}>Clear filter</button></hud-state
          >`}
      ${planned.length
        ? html`<details class="disclosure planned" data-testid="tut-planned">
            <summary>Coming in this release (${planned.length})</summary>
            <ul>${planned.map((p) => html`<li>${p.title} <span class="meta">· ${AREAS.find((a) => a.id === p.area)?.label ?? ''}</span></li>`)}</ul>
          </details>`
        : nothing}
      <div class="foot">
        <button
          type="button"
          class="btn sm ghost"
          data-testid="tut-shortcuts"
          @click=${() => {
            this.close();
            emit(HUD_EVENTS.shortcutsOpen);
          }}
        >
          <sl-icon name="keyboard" aria-hidden="true"></sl-icon>Keyboard shortcuts
        </button>
      </div>`;
  }

  override render() {
    return html`<hud-drawer label="Tutorials" .open=${this.open} @hud-drawer-close=${() => this.close()}>
      <div data-testid="tutorials-hub">${this.open ? this.body() : nothing}</div>
    </hud-drawer>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-tutorials-hub': HudTutorialsHub;
  }
}
