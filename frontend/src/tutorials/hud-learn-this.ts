import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { controlStyles } from '../components/styles';
import { account, setupDismissed } from '../lib/account';
import { nudgesAllowed } from '../shell/onboarding-model';
import { announce } from '../lib/announce';
import { toasts } from '../lib/toast';
import { tourOpen } from '../lib/tour-state';
import { HUD_EVENTS } from '../lib/events';
import { TUTORIALS, areaById, primaryFor, tutorialsFor } from './catalogue';
import { interactiveCount, stepNumber } from './engine';
import { progressStore } from './progress';
import { tutorialRunner } from './runner';
import { sandbox } from './sandbox';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/dropdown/dropdown.js';
import '@shoelace-style/shoelace/dist/components/menu/menu.js';
import '@shoelace-style/shoelace/dist/components/menu-item/menu-item.js';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';
import '@shoelace-style/shoelace/dist/components/button-group/button-group.js';
import '@shoelace-style/shoelace/dist/components/badge/badge.js';


/** A tutorial's status in a word, as the menu says it (round 10, X1). */
function statusWord(st: string): string {
  return st === 'done' ? 'Done' : st === 'in_progress' ? 'In progress' : st === 'unknown' ? 'Status unavailable' : 'New';
}

/** "Jobs", "Saved searches": the area's name as said in "Learn this: <area> tutorial". */
function areaName(area: string): string {
  const label = areaById(area)?.label ?? area;
  return label.replace(/^Settings → /, '');
}

/** The key of the "Continue the … tutorial?" toast (one at a time). */
export const RESUME_TOAST_KEY = 'tutorial-resume';

/**
 * How long the resume offer stays (round 13, b6-5): long enough to read it and press Resume, but
 * shorter than the 20 s of other action toasts, because it sits over the stage's content (at 1024 the
 * Outreach Send log and its Send and Delete). Nothing is lost when it goes: the stage's Learn this
 * and Help → Tutorials resume the same tutorial at the same step.
 */
export const RESUME_OFFER_MS = 10_000;

/**
 * After a reload, an in-progress tutorial is offered, never started by itself (design D12):
 * Resume continues at the saved step; closing the toast (or letting it time out) keeps the
 * progress. Returns whether an offer was shown.
 */
export function offerTutorialResume(trigger: HTMLElement | null): boolean {
  const prog = progressStore.state.get().doc.progress;
  const open = TUTORIALS.filter((t) => t.presentation !== 'tour' && prog[t.id]?.status === 'in_progress').sort((x, y) => (prog[y.id]?.updated_ms ?? 0) - (prog[x.id]?.updated_ms ?? 0))[0];
  if (!open) return false;
  const step = stepNumber(open, prog[open.id]?.step ?? 0);
  toasts.show({
    message: `Continue the ${open.title} tutorial? Step ${step} of ${interactiveCount(open)}. Not now? Learn this or Help → Tutorials picks it up later.`,
    variant: 'info',
    key: RESUME_TOAST_KEY,
    timeoutMs: RESUME_OFFER_MS,
    action: { label: 'Resume', run: () => void tutorialRunner.start(open.id, { trigger }) },
  });
  return true;
}

/**
 * "Learn this" on a stage header or Settings tab (design D14): starts the area's primary tutorial
 * (resumes it when in progress). An area with several tutorials gets a menu listing them all with
 * their status. An area whose tutorial is not built yet says so (never a silent dead button).
 */
@customElement('hud-learn-this')
export class HudLearnThis extends LitElement {
  static override styles = [
    controlStyles,
    css`
      :host {
        display: inline-flex;
        gap: var(--sp-1);
      }
      .btn[aria-disabled='true'] {
        opacity: 0.6;
        cursor: help;
      }
      /* Layout only (the menu look is the shared sl-parts theme): long titles wrap, never past the
         viewport. The cap is on the items: sl-dropdown sets the slotted menu's max-width !important. */
      sl-menu-item {
        /* The window less the 16 px gutter on each side and the menu's 1 px border. */
        max-width: min(420px, calc(100vw - 2 * var(--sp-4) - 2px));
      }
      sl-menu-item::part(label) {
        white-space: normal;
      }
      sl-menu-item .meta {
        display: inline-flex;
        align-items: center;
        gap: var(--sp-2);
        white-space: nowrap;
        margin-inline-start: var(--sp-3);
      }
      /* "Starts here": the item the Learn this button itself starts. */
      sl-menu-item .here {
        margin-inline-start: var(--sp-2);
        color: var(--accent);
        font-size: var(--fs-xs);
        white-space: nowrap;
      }
      /* The split button: one joined pair (native .btn, polish D9), sharing the middle border. */
      .split {
        display: inline-flex;
      }
      .split::part(base) {
        display: inline-flex;
        align-items: stretch;
      }
      .split [data-testid='learn-this'] {
        border-start-end-radius: 0;
        border-end-end-radius: 0;
      }
      .split [data-testid='learn-this-more'] {
        border-start-start-radius: 0;
        border-end-start-radius: 0;
        border-inline-start: 1px solid var(--line);
      }
    `,
  ];

  @property() area = '';
  /** The menu is open: its trigger's tooltip stays quiet (it would sit over the items). */
  @state() private menuShown = false;
  private off: (() => void) | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    this.off = progressStore.state.subscribe(() => this.requestUpdate());
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.off?.();
  }

  /** Focus the main Learn this button (the nudge's Dismiss hands focus here). */
  override focus(options?: FocusOptions): void {
    this.renderRoot.querySelector<HTMLElement>('[data-testid="learn-this"]')?.focus(options);
  }

  private start(id: string, trigger: HTMLElement): void {
    // Round 13 (b6-5): the learner took a tutorial here, so the resume offer is answered.
    toasts.dismiss(RESUME_TOAST_KEY);
    void tutorialRunner.start(id, { trigger });
  }

  private press(e: Event): void {
    const btn = e.currentTarget as HTMLElement;
    const t = primaryFor(this.area);
    if (!t) {
      announce(`The ${areaName(this.area)} tutorial is coming in this release. Help → Tutorials lists the ones ready now.`, { from: 'chrome' });
      return;
    }
    this.start(t.id, btn);
  }

  /** The menu trigger: focus returns here when the menu closes or a tutorial it started ends. */
  private get moreBtn(): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>('[data-testid="learn-this-more"]');
  }

  /** A menu item chosen (click, Enter or Space): sl-dropdown closes and refocuses the trigger. */
  private pick(e: CustomEvent<{ item: { value: string } }>): void {
    const id = e.detail.item.value;
    const trigger = this.moreBtn;
    if (id && trigger) this.start(id, trigger);
  }

  /**
   * Opened by click or Enter, the first item takes focus (WAI-ARIA menu button), so arrows, Home
   * and End move at once; sl-dropdown alone keeps focus on the trigger until ArrowDown.
   */
  private shown(e: Event): void {
    if (e.target !== e.currentTarget) return;
    // Closed again before its show animation ended (a quick Esc): focus stays on the trigger.
    if (!(e.currentTarget as HTMLElement & { open: boolean }).open) return;
    // Opened by ArrowUp or End, sl-dropdown already focused an item: leave it there.
    if (this.shadowRoot?.activeElement?.localName === 'sl-menu-item') return;
    const menu = this.renderRoot.querySelector('sl-menu') as (HTMLElement & { getAllItems(): HTMLElement[]; setCurrentItem(i: HTMLElement): void }) | null;
    const first = menu?.getAllItems?.()[0];
    if (!menu || !first) return;
    menu.setCurrentItem(first);
    first.focus();
  }

  /** The status badge's variant: New neutral, In progress primary (accent), Done success. */
  private static badge(st: string): string {
    return st === 'done' ? 'success' : st === 'in_progress' ? 'primary' : 'neutral';
  }

  /** The status icon in front of each item (only icons copied by scripts/icons.mjs). */
  private static icon(st: string): string {
    return st === 'done' ? 'check-circle' : st === 'in_progress' ? 'play-fill' : st === 'unknown' ? 'question-circle' : 'mortarboard';
  }

  override render() {
    const name = areaName(this.area);
    const primary = primaryFor(this.area);
    const all = tutorialsFor(this.area);
    const status = primary ? progressStore.statusOf(primary.id) : 'new';
    const entry = primary ? progressStore.entry(primary.id) : undefined;
    // Round 12 (a0-5): the state is said to screen readers too (aria-describedby), not only in the title.
    const said =
      primary && status === 'in_progress'
        ? `In progress: resumes at step ${stepNumber(primary, entry?.step ?? 0)} of ${interactiveCount(primary)}`
        : status === 'done'
          ? 'Done: starts again'
          : '';
    const state = said ? ` (${said.charAt(0).toLowerCase()}${said.slice(1)})` : '';
    const hint = primary ? `${primary.title} · ~${primary.minutes} min, hands-on${state}` : `The ${name} tutorial is coming in this release`;
    const main = html`<sl-tooltip content=${hint}
      ><button
        type="button"
        class="btn sm ghost info"
        data-testid="learn-this"
        aria-label="Learn this: ${name} tutorial"
        aria-disabled=${primary ? 'false' : 'true'}
        aria-describedby=${primary ? (said ? 'lt-state' : nothing) : 'lt-soon'}
        @click=${(e: Event) => this.press(e)}
      >
        <sl-icon name="mortarboard" aria-hidden="true"></sl-icon>Learn this
      </button></sl-tooltip
    >`;
    const hidden = html`${primary ? nothing : html`<span id="lt-soon" hidden>Coming in this release</span>`}${said ? html`<span id="lt-state" hidden>${said}</span>` : nothing}`;
    if (all.length < 2) return html`${main}${hidden}`;
    // p8-4: a split button: Learn this starts the primary tutorial, the chevron lists them all.
    return html`<sl-button-group class="split" label="${name} tutorials">
        ${main}
        <sl-tooltip content="More ${name} tutorials" ?disabled=${this.menuShown}
          ><sl-dropdown
            hoist
            placement="bottom-end"
            distance="4"
            @sl-select=${(e: CustomEvent<{ item: { value: string } }>) => this.pick(e)}
            @sl-show=${(e: Event) => e.target === e.currentTarget && (this.menuShown = true)}
            @sl-after-show=${(e: Event) => this.shown(e)}
            @sl-after-hide=${(e: Event) => e.target === e.currentTarget && (this.menuShown = false)}
          >
            <button slot="trigger" type="button" class="btn sm ghost icon-only" data-testid="learn-this-more" aria-label="More ${name} tutorials">
              <sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon>
            </button>
            <sl-menu aria-label="${name} tutorials">
              ${all.map((t) => {
                const raw = progressStore.statusOf(t.id);
                const st = statusWord(raw);
                const here = t.id === primary?.id;
                return html`<sl-menu-item value=${t.id} aria-label="${t.title}, about ${t.minutes === 1 ? '1 minute' : `${t.minutes} minutes`}, ${st}${here ? ', starts here' : ''}">
                  <sl-icon slot="prefix" name=${HudLearnThis.icon(raw)} aria-hidden="true"></sl-icon>${t.title}${here
                    ? html`<span class="here" data-testid="learn-this-here">Starts here</span>`
                    : nothing}<span slot="suffix" class="meta">~${t.minutes} min <sl-badge variant=${HudLearnThis.badge(raw)} pill>${st}</sl-badge></span>
                </sl-menu-item>`;
              })}
            </sl-menu>
          </sl-dropdown></sl-tooltip
        >
      </sl-button-group>${hidden}`;
  }
}

/** Areas whose nudge was announced in this page load (it is said once). */
const announced = new Set<string>();

/**
 * "New here? Take the 1-minute tutorial" (design D14): a one-line dismissible callout under a
 * stage heading. Only after onboarding and the Welcome tour, only while the area's primary
 * tutorial is New and its nudge was never dismissed, and never while a tutorial runs. It never
 * takes focus; it is announced politely once. Start and Dismiss both record it as dismissed.
 */
@customElement('hud-tutorial-nudge')
export class HudTutorialNudge extends LitElement {
  static override styles = [
    controlStyles,
    css`
      :host {
        display: block;
      }
      /* Icon | message | actions: the message wraps, Start and Dismiss stay together on its first
         line at every width (polish G9: at 390 Dismiss had dropped to a line of its own). */
      .nudge {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr) auto;
        align-items: center;
        gap: var(--sp-2) var(--sp-3);
        margin: 0 0 var(--sp-4);
        padding: var(--sp-2) var(--sp-3);
        border: var(--border);
        border-left: 3px solid var(--accent);
        border-radius: var(--radius);
        background: var(--panel-2);
        font-size: var(--fs-sm);
      }
      .nudge > sl-icon {
        font-size: var(--icon-md);
        color: var(--accent);
      }
      .acts {
        display: flex;
        align-items: center;
        gap: var(--sp-1);
      }
      /* p8-8: on a phone Dismiss is pinned top-right beside the message, Start goes under it. */
      @media (max-width: 599px) {
        .nudge {
          align-items: start;
        }
        .acts {
          display: contents;
        }
        .acts > sl-tooltip {
          grid-column: 3;
          grid-row: 1;
        }
        [data-testid='nudge-start'] {
          grid-column: 2;
          grid-row: 2;
          justify-self: start;
        }
      }
    `,
  ];

  @property() area = '';
  private offs: Array<() => void> = [];
  private readonly refresh = () => this.requestUpdate();

  override connectedCallback(): void {
    super.connectedCallback();
    this.offs = [progressStore.state.subscribe(this.refresh), account.subscribe(this.refresh), setupDismissed.subscribe(this.refresh), tutorialRunner.view.subscribe(this.refresh), sandbox.active.subscribe(this.refresh), tourOpen.subscribe(this.refresh)];
    window.addEventListener(HUD_EVENTS.tourStart, this.refresh);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    for (const off of this.offs) off();
    window.removeEventListener(HUD_EVENTS.tourStart, this.refresh);
  }

  private get shown(): boolean {
    const t = primaryFor(this.area);
    const a = account.get();
    // desktop-first-run D8: never during setup (or behind its dialog after a reload). The tour no
    // longer opens by itself, so a finished setup is enough; an open tour still hides them.
    return !!t && !!a && nudgesAllowed(a, setupDismissed.get()) && progressStore.state.get().loaded && progressStore.statusOf(t.id) === 'new' && !progressStore.nudgeDismissed(this.area) && !tutorialRunner.running && !sandbox.active.get() && !tourOpen.get();
  }

  protected override updated(): void {
    if (this.shown && !announced.has(this.area)) {
      announced.add(this.area);
      announce(`Tip: a hands-on ${areaName(this.area)} tutorial is available. Learn this starts it.`, { from: 'chrome', optional: true });
    }
  }

  /**
   * Dismiss (round 12, a0-1): the nudge goes away with the focused button, so focus moves first to
   * the area's Learn this button (which starts the tutorial any time), else the stage heading.
   */
  private dismiss(): void {
    const root = this.getRootNode() as Document | ShadowRoot;
    const lt = root.querySelector<HTMLElement>(`hud-learn-this[area="${this.area}"]`) ?? root.querySelector<HTMLElement>('hud-learn-this');
    const h1 = root.querySelector<HTMLElement>('h1');
    if (lt) lt.focus();
    else if (h1) {
      if (!h1.hasAttribute('tabindex')) h1.setAttribute('tabindex', '-1');
      h1.focus();
    }
    progressStore.dismissNudge(this.area);
    announce('Tutorial suggestion dismissed. Learn this starts it any time.', { from: 'chrome' });
  }

  override render() {
    const t = primaryFor(this.area);
    if (!t || !this.shown) return nothing;
    return html`<div class="nudge" data-testid="tutorial-nudge" role="note" aria-label="Tutorial suggestion">
      <sl-icon name="lightbulb" aria-hidden="true"></sl-icon>
      <span class="msg">New here? Take the ${t.minutes}-minute tutorial: ${t.title}.</span>
      <span class="acts">
      <button
        type="button"
        class="btn sm"
        data-testid="nudge-start"
        @click=${() => {
          progressStore.dismissNudge(this.area);
          // The nudge goes away: focus returns to the stage heading when the tutorial ends.
          const root = this.getRootNode() as Document | ShadowRoot;
          void tutorialRunner.start(t.id, { trigger: root.querySelector<HTMLElement>('h1') });
        }}
      >
        Start
      </button>
      <sl-tooltip content="Dismiss"><button type="button" class="btn sm ghost icon-only" data-testid="nudge-dismiss" aria-label="Dismiss the tutorial suggestion" @click=${() => this.dismiss()}>
        <sl-icon name="x-lg" aria-hidden="true"></sl-icon>
      </button></sl-tooltip>
      </span>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-learn-this': HudLearnThis;
    'hud-tutorial-nudge': HudTutorialNudge;
  }
}
