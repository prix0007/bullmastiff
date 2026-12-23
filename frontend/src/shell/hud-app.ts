import { LitElement, html, nothing } from 'lit';
import { customElement, query, state } from 'lit/decorators.js';
import { syncStickyTop } from './sticky-offset';
import type SlDialog from '@shoelace-style/shoelace/dist/components/dialog/dialog.js';
import type SlDropdown from '@shoelace-style/shoelace/dist/components/dropdown/dropdown.js';
import type SlMenu from '@shoelace-style/shoelace/dist/components/menu/menu.js';
import type SlMenuItem from '@shoelace-style/shoelace/dist/components/menu-item/menu-item.js';
import { NETWORK_MESSAGE, onPreconditionRequired, type Account } from '../api';
import { announce } from '../lib/announce';
import { ASSISTANT_SHORTCUT_LABEL, IS_MAC, deepActiveElement, shortcut } from '../lib/keys';
import { SignalController } from '../lib/signal-controller';
import { listenToDesktop } from '../lib/desktop-events';
import { toasts } from '../lib/toast';
import { parseRoute, stageHref, type Route } from '../router';
import { STAGES, stageById } from '../stages/registry';
import { stageTag } from '../stages/types';
import type { StageElement } from '../stages/stage-element';
import { account, firstName, loadAccount, suggested } from '../lib/account';
import { HUD_EVENTS } from '../lib/events';
import { runs } from '../lib/runs';
import { applySession, applyStore, isLive } from '../lib/apply-store';
import { stageBadges } from '../lib/badges';
import { holdAcrossSandbox, inSandbox } from '../lib/sandbox-events';
import { outreachStore } from '../lib/outreach-store';
import { statusText } from './activity-model';
import { anim, initMotion } from './motion';
import { openCommand, tourWasOpen, type HudTour } from './hud-tour';
import type { HudOnboarding } from './hud-onboarding';
import { needsWizard, type StepId } from './onboarding-model';
import '../components/hud-toast-stack';
import '../components/hud-state';
import './hud-stats';
import './hud-activity';
import './hud-bell';
import './hud-onboarding';
import './hud-tour';
import './hud-session-banner';
import './hud-offline-banner';
import '../palette/hud-palette';
import '../tutorials/hud-coachmark';
import { loadTutorialsHub, openTutorialsHub } from '../tutorials/open-hub';
import { offerTutorialResume } from '../tutorials/hud-learn-this';
import { tutorialRunner } from '../tutorials/runner';
import { progressStore } from '../tutorials/progress';
import { sandbox } from '../tutorials/sandbox';
import { tutorialById } from '../tutorials/catalogue';
import { DEMO_BANNER } from '../tutorials/demo-data';
import { SHORTCUT_LABEL } from '../palette/hud-palette';
import '../components/hud-assistant';
import type { HudAssistant } from '../components/hud-assistant';
import { shortcutAllowed } from '../components/assistant-model';
import { ASSISTANT_CLOSE, ASSISTANT_OPEN, assistantOpen, assistantSide, setAssistantStage, setAssistantItem, type OpenRequest } from '../lib/assistant-context';
import './shell.css';

/** The sandbox banner (p8-14): its first sentence always shows; the rest only from 600px, on one line on a phone. */
const BANNER_CUT = DEMO_BANNER.indexOf('. ') + 1;
const BANNER_HEAD = BANNER_CUT > 0 ? DEMO_BANNER.slice(0, BANNER_CUT) : DEMO_BANNER;
const BANNER_MORE = BANNER_CUT > 0 ? DEMO_BANNER.slice(BANNER_CUT) : '';
/** An open modal dialog anywhere (through open shadow roots), other than the assistant's own. */
function deepModalOpen(skip: Element | null): boolean {
  const walk = (root: Document | ShadowRoot): boolean => {
    for (const el of root.querySelectorAll('*')) {
      if (el === skip) continue;
      if (el instanceof HTMLDialogElement && el.open && el.matches(':modal')) return true;
      if (el.shadowRoot && walk(el.shadowRoot)) return true;
    }
    return false;
  };
  return walk(document);
}

export { ASSISTANT_SHORTCUT_LABEL };
const LOGO_SRC = `${import.meta.env.BASE_URL}logo.svg`;
const FAVICON_SRC = `${import.meta.env.BASE_URL}favicon.svg`;
const BADGE_MS = 60_000;
/** Old-UI hashes that now live elsewhere: #profile is Settings → Profile. */
const HASH_ALIASES: Readonly<Record<string, string>> = { '#profile': '#settings-profile', '#/profile': '#settings-profile' };
/** A tutorial deep link: #tutorial/<id> (or #/tutorial/<id>) starts that tutorial. */
const TUTORIAL_LINK = /^#\/?tutorial\/([a-z0-9-]{1,40})$/;
const HELP_ITEMS = ['tutorials', 'tour', 'shortcuts'] as const;
type HelpItem = (typeof HELP_ITEMS)[number];
/** Round 12 (a9-1): below this width the Stages nav is a drawer behind a menu button (shell.css). */
const PHONE = '(max-width: 599px)';

/**
 * The shell (p4 T2a): topbar (logo, stats, Activity status, bell, Tour, Help), the Stages
 * nav (pipeline order, badges, the account name), one stable content column (audit R2), the
 * Activity dock as a grid row (R3, R4), toasts above it (R1), onboarding and the tour.
 *
 * Light DOM (styles in shell.css): the focused shell control is `document.activeElement`, so focus
 * is always visible and measurable. Stages keep their own shadow roots and stay mounted (hidden)
 * once visited, so each keeps its state.
 */
@customElement('hud-app')
export class HudApp extends LitElement {
  @state() private route: Route = parseRoute(HudApp.aliased());
  @state() private dockOpen = false;
  @state() private loadError = '';
  @state() private mounted: string[] = [];
  @state() private onboarding = false;
  /** The wizard is open in replay mode (the "Replay first-run setup" tutorial, D21). */
  @state() private replaying = false;
  @state() private hubOpen = false;
  /** Mirrors the Help sl-dropdown (its sl-show / sl-hide), to keep its tooltip quiet while open. */
  @state() private helpOpen = false;
  /** The phone layout's Stages drawer (round 12, a9-1); the sidebar is always shown from 600px. */
  @state() private navOpen = false;
  /** Below 600px (the phone layout): the banner's Exit is icon-only. */
  @state() private phoneLayout = false;
  private readonly phone = window.matchMedia(PHONE);
  /** A #tutorial/<id> link waiting for boot (the account and the progress) before it starts. */
  private pendingTutorial: string | null = null;
  private booted = false;
  private readonly sandboxOn = new SignalController(this, sandbox.active);
  /** Sidebar counts, published by the outreach store (Outreach, Inbox and this shell share it). */
  private readonly badges = new SignalController(this, stageBadges);

  @query('main') private mainEl!: HTMLElement;
  @query('#shortcuts') private shortcutsDialog!: SlDialog;
  @query('#activity-toggle') private activityToggle!: HTMLButtonElement;
  @query('#help-dropdown') private helpDropdown!: SlDropdown;
  @query('hud-tour') private tour!: HudTour;
  @query('hud-onboarding') private onboard!: HudOnboarding;

  private readonly acct = new SignalController(this, account);
  private readonly allRuns = new SignalController(this, runs.runs);
  /** An auto-apply session the topbar counts (add-auto-apply D23). */
  private readonly applying = new SignalController(this, applySession);
  private readonly online = new SignalController(this, runs.online);
  private offKeys: Array<() => void> = [];
  /** The global assistant (add-assistant D1): open across stage changes. */
  @state() private assistantOpen = false;
  @state() private assistantSide = false;
  /** Round 11 (Y1): the dock is put back as it was when a tutorial's sandbox turns off. */
  private offDockHold: (() => void) | null = null;
  private badgeTimer: ReturnType<typeof setInterval> | null = null;
  private readonly stageEls = new Map<string, HTMLElement>();

  /**
   * The hash, with old-UI aliases rewritten in place (no new history entry). A tutorial deep link
   * is replaced by its tutorial's stage and remembered, to start once the app is ready.
   */
  private static aliased(app?: HudApp): string {
    const link = TUTORIAL_LINK.exec(location.hash);
    if (link?.[1]) {
      const t = tutorialById(link[1]);
      history.replaceState(null, '', stageHref(t?.entry.stage ?? 'resumes', t?.entry.sub));
      if (app) app.queueTutorial(link[1]);
      else HudApp.linked = link[1];
    }
    const to = HASH_ALIASES[location.hash];
    if (to) history.replaceState(null, '', to);
    return location.hash;
  }

  /** A deep link seen before the element existed (the first route). */
  private static linked: string | null = null;

  private queueTutorial(id: string): void {
    this.pendingTutorial = id;
    if (this.booted) this.startPendingTutorial();
  }

  private startPendingTutorial(): void {
    const id = this.pendingTutorial;
    this.pendingTutorial = null;
    if (!id || this.onboarding) return;
    if (!tutorialById(id)) {
      toasts.show({ message: "That tutorial link doesn't match a tutorial. Help → Tutorials lists them all.", variant: 'info', key: 'tutorial-link' });
      return;
    }
    void tutorialRunner.start(id, { trigger: this.querySelector<HTMLElement>('[data-testid="help-menu"]') });
  }

  override createRenderRoot() {
    return this;
  }

  private readonly onHash = () => {
    this.navOpen = false;
    this.route = parseRoute(HudApp.aliased(this));
    void this.show(this.route.stage, true);
  };

  private readonly onAssistantKey = (e: KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'j' || e.defaultPrevented) return;
    // Another modal (a drawer, a dialog) or the first-run wizard keeps the keyboard.
    const mine = this.querySelector('hud-assistant');
    const otherModal = deepModalOpen(this.assistantOpen ? mine : null);
    if (!shortcutAllowed({ onboarding: this.onboarding || this.replaying, otherModal })) return;
    e.preventDefault();
    e.stopPropagation();
    void this.toggleAssistant(!this.assistantOpen);
  };

  private readonly onAssistantOpen = (e: Event) => {
    const req = (e as CustomEvent<OpenRequest>).detail ?? {};
    const a = this.querySelector<HudAssistant>('hud-assistant');
    if (a && req.opener && !this.assistantOpen) a.returnTo = req.opener;
    void this.toggleAssistant(true, req.prompt);
  };

  private readonly onAssistantCloseRequest = () => void this.toggleAssistant(false);

  /** Open or close the assistant; `prompt` goes in its composer (not sent). */
  private async toggleAssistant(open: boolean, prompt?: string): Promise<void> {
    this.assistantOpen = open;
    assistantOpen.set(open);
    await this.updateComplete;
    const a = this.querySelector<HudAssistant>('hud-assistant');
    this.assistantSide = a?.layout === 'side';
    assistantSide.set(open && this.assistantSide);
    if (open && a) {
      await a.updateComplete;
      if (prompt) await a.prefill(prompt);
      else a.focusInput();
    }
  }

  private readonly onKeydown = (e: KeyboardEvent) => {
    // Esc on the open Help menu is the menu's (it closes through a CloseWatcher, so it is not prevented).
    // Esc inside an open dialog (a drawer such as the auto-apply card) is the dialog's.
    const inDialog = e.composedPath().some((n) => n instanceof HTMLDialogElement && n.open);
    if (e.key === 'Escape' && this.dockOpen && !e.defaultPrevented && !this.helpOpen && !inDialog) {
      this.toggleDock(false);
      this.activityToggle?.focus();
    }
  };

  private readonly onActivityOpen = (e: Event) => {
    const id = (e as CustomEvent<{ runId?: string } | undefined>).detail?.runId;
    if (id) runs.follow.set(id);
    this.toggleDock(true);
    void runs.poll();
  };

  private readonly onRunStarted = (e: Event) => {
    const id = (e as CustomEvent<{ runId?: string } | undefined>).detail?.runId;
    if (id) runs.started(id);
  };

  private readonly onTourStart = () => this.startTour();
  private readonly onReplay = () => void this.replayOnboarding();
  private readonly onSetupAgain = (e: Event) => void this.setupAgain((e as CustomEvent<{ step?: StepId } | undefined>).detail?.step);
  private readonly onHubOpen = () => this.openHub();
  private readonly onPageHide = () => progressStore.flushOnExit();
  private readonly onShortcutsOpen = () => this.openShortcuts();
  private readonly onTutorialStart = (e: Event) => {
    const id = (e as CustomEvent<{ id?: string }>).detail?.id;
    if (id) void tutorialRunner.start(id, { trigger: deepActiveElement() as HTMLElement | null });
  };
  /**
   * Everything was deleted (Settings → Privacy & data) and the user chose "Set up again": start
   * the app afresh on Resumes, so no stage keeps data that is gone; boot shows onboarding.
   */
  private readonly onDataDeleted = () => {
    history.replaceState(null, '', stageHref('resumes'));
    location.reload();
  };
  private readonly refreshBadges = () => void this.loadBadges();
  /** Leaving the phone layout closes the drawer, so nothing stays inert at 600px and up. */
  private readonly onPhoneChange = () => {
    this.phoneLayout = this.phone.matches;
    if (!this.phone.matches) this.navOpen = false;
  };

  /** Undo for the desktop app's download and update messages. */
  private offDesktop: () => void = () => undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    initMotion();
    // Right after startup, so opening it never waits.
    setTimeout(loadTutorialsHub, 0);
    this.offDesktop = listenToDesktop();
    window.addEventListener('hashchange', this.onHash);
    document.addEventListener('keydown', this.onKeydown);
    document.addEventListener('keydown', this.onAssistantKey, true);
    window.addEventListener(ASSISTANT_OPEN, this.onAssistantOpen);
    window.addEventListener(ASSISTANT_CLOSE, this.onAssistantCloseRequest);
    window.addEventListener(HUD_EVENTS.activityOpen, this.onActivityOpen);
    window.addEventListener(HUD_EVENTS.runStarted, this.onRunStarted);
    window.addEventListener(HUD_EVENTS.tourStart, this.onTourStart);
    window.addEventListener(HUD_EVENTS.tutorialsOpen, this.onHubOpen);
    window.addEventListener('pagehide', this.onPageHide);
    window.addEventListener(HUD_EVENTS.shortcutsOpen, this.onShortcutsOpen);
    window.addEventListener(HUD_EVENTS.tutorialStart, this.onTutorialStart);
    window.addEventListener(HUD_EVENTS.refresh, this.refreshBadges);
    window.addEventListener(HUD_EVENTS.dataDeleted, this.onDataDeleted);
    window.addEventListener(HUD_EVENTS.onboardingReplay, this.onReplay);
    window.addEventListener(HUD_EVENTS.setupAgain, this.onSetupAgain);
    this.phone.addEventListener('change', this.onPhoneChange);
    this.phoneLayout = this.phone.matches;
    this.offKeys.push(shortcut('?', () => this.openShortcuts()));
    this.offDockHold = holdAcrossSandbox(
      () => this.dockOpen,
      (open) => this.toggleDock(open),
    );
    onPreconditionRequired(() => void this.showOnboarding());
    this.badgeTimer = setInterval(() => {
      if (document.visibilityState === 'visible') void this.loadBadges();
    }, BADGE_MS);
    void this.setFavicon();
    void this.show(this.route.stage, false);
    void this.boot();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.offDesktop();
    this.bannerObs?.disconnect();
    window.removeEventListener('hashchange', this.onHash);
    document.removeEventListener('keydown', this.onKeydown);
    document.removeEventListener('keydown', this.onAssistantKey, true);
    window.removeEventListener(ASSISTANT_OPEN, this.onAssistantOpen);
    window.removeEventListener(ASSISTANT_CLOSE, this.onAssistantCloseRequest);
    window.removeEventListener(HUD_EVENTS.activityOpen, this.onActivityOpen);
    window.removeEventListener(HUD_EVENTS.runStarted, this.onRunStarted);
    window.removeEventListener(HUD_EVENTS.tourStart, this.onTourStart);
    window.removeEventListener(HUD_EVENTS.tutorialsOpen, this.onHubOpen);
    window.removeEventListener('pagehide', this.onPageHide);
    window.removeEventListener(HUD_EVENTS.shortcutsOpen, this.onShortcutsOpen);
    window.removeEventListener(HUD_EVENTS.tutorialStart, this.onTutorialStart);
    window.removeEventListener(HUD_EVENTS.refresh, this.refreshBadges);
    window.removeEventListener(HUD_EVENTS.dataDeleted, this.onDataDeleted);
    window.removeEventListener(HUD_EVENTS.onboardingReplay, this.onReplay);
    window.removeEventListener(HUD_EVENTS.setupAgain, this.onSetupAgain);
    this.phone.removeEventListener('change', this.onPhoneChange);
    for (const off of this.offKeys) off();
    this.offDockHold?.();
    onPreconditionRequired(null);
    if (this.badgeTimer) clearInterval(this.badgeTimer);
  }

  /**
   * First run: no account, or a setup not finished → the setup (desktop-first-run D8a). The tour
   * never opens by itself any more (it is offered on Ready, in the title bar and in Help). Then
   * `data-ready`.
   */
  private async boot(): Promise<void> {
    void runs.poll();
    // A running auto-apply (or one waiting for Mark as Applied) shows in Activity on any stage.
    if (!inSandbox()) void applyStore.init();
    void this.loadBadges();
    let a: Account | null = null;
    try {
      a = await loadAccount();
      // No account, a setup not finished, or an unfinished setup in this tab (D8a). An account
      // from before this change is set up: straight into the HUD, as before.
      if (needsWizard(a)) await this.showOnboarding();
      // A tour that was open in this tab when it reloaded goes on (it never starts by itself).
      else if (!a!.tour_done && tourWasOpen()) this.startTour();
    } catch {
      // Accounts disabled on this server: no gate.
    }
    // Tutorial progress (the hub, Learn this, the nudges). A failure shows in the hub with Retry.
    await progressStore.load();
    this.booted = true;
    if (HudApp.linked) {
      this.pendingTutorial = HudApp.linked;
      HudApp.linked = null;
    }
    if (this.pendingTutorial) this.startPendingTutorial();
    else if (a?.tour_done && !this.onboarding) this.offerResume();
    this.dataset.ready = 'true';
  }

  /**
   * After a reload, an in-progress tutorial is offered, never started by itself (design D12):
   * Resume continues at the saved step; closing the toast (Not now) keeps the progress.
   */
  private offerResume(): void {
    offerTutorialResume(this.querySelector<HTMLElement>('[data-testid="help-menu"]'));
  }

  private openHub(): void {
    loadTutorialsHub();
    this.closeHelp();
    this.toggleDock(false);
    this.hubOpen = true;
  }

  private closeHub(): void {
    this.hubOpen = false;
    // Starting a tutorial from the hub moves focus to the coach mark instead.
    // After the drawer's native dialog has closed (it restores focus to the hidden menu item).
    if (!tutorialRunner.running)
      void this.updateComplete.then(() =>
        requestAnimationFrame(() => {
          if (!tutorialRunner.running) this.querySelector<HTMLElement>('[data-testid="help-menu"]')?.focus();
        }),
      );
  }

  // ---------------------------------------------------------------- the phone Stages drawer (a9-1)
  private navLinks(): HTMLElement[] {
    return [...this.querySelectorAll<HTMLElement>('nav.sidebar a.nav-item')];
  }

  /** Open: focus moves to the current stage's link. Close: focus goes back to the menu button. */
  private toggleNav(open = !this.navOpen, refocus = true): void {
    if (open === this.navOpen) return;
    this.navOpen = open;
    this.closeHelp();
    void this.updateComplete.then(() => {
      if (open) (this.navLinks().find((a) => a.getAttribute('aria-current') === 'page') ?? this.navLinks()[0])?.focus();
      else if (refocus) this.querySelector<HTMLElement>('[data-testid="nav-toggle"]')?.focus();
    });
  }

  /** Set when a drawer link was chosen: show() then makes sure focus did not drop to body. */
  private navPick = false;

  /**
   * A stage link was chosen (review, round 13): the drawer closes under the focused link, which
   * drops focus to body. show() focuses the new stage's heading, but not during a tutorial, and
   * the current stage's link changes no hash at all. So both paths end in rescueFocus().
   */
  private onNavPick(e: Event): void {
    const link = (e.target as HTMLElement).closest<HTMLAnchorElement>('a.nav-item');
    if (!link) return;
    const wasOpen = this.navOpen;
    this.toggleNav(false, false);
    if (!wasOpen) return;
    if (link.getAttribute('href') === location.hash) void this.updateComplete.then(() => this.rescueFocus());
    else this.navPick = true;
  }

  /** Focus on body or left in the closed drawer moves to the stage heading, else to #main. */
  private rescueFocus(): void {
    const nav = this.querySelector('nav.sidebar');
    const lost = () => {
      const a = deepActiveElement();
      return !a || a === document.body || !!nav?.contains(a) || !(a as HTMLElement).isConnected;
    };
    if (!lost()) return;
    this.querySelector<StageElement>(stageTag(this.route.stage))?.focusHeading();
    if (lost()) this.mainEl?.focus();
  }

  /** The drawer is modal: Tab and Shift+Tab cycle through its links, Esc closes it. */
  private navKey(e: KeyboardEvent): void {
    if (!this.navOpen) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      this.toggleNav(false);
      return;
    }
    if (e.key !== 'Tab') return;
    const links = this.navLinks();
    const i = links.indexOf(document.activeElement as HTMLElement);
    const next = e.shiftKey ? (i <= 0 ? links.length - 1 : i - 1) : i === links.length - 1 ? 0 : i + 1;
    e.preventDefault();
    links[next]?.focus();
  }

  // ---------------------------------------------------------------- the Help menu (sl-dropdown, polish D1)
  /**
   * Enter or Space on the closed Help button opens the menu ON its first item, at once, so an arrow
   * pressed right after moves on from there (the ARIA menu button pattern). Shoelace's own handler
   * would open it with focus left on the button.
   */
  private async helpTriggerKey(e: KeyboardEvent): Promise<void> {
    // Arrows typed while the menu is still opening queue up and are applied once it has focus.
    if (this.helpPending && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      e.stopPropagation();
      this.helpPending.moves += e.key === 'ArrowDown' ? 1 : -1;
      return;
    }
    if ((e.key !== 'Enter' && e.key !== ' ') || this.helpOpen) return;
    e.preventDefault();
    e.stopPropagation();
    const trigger = e.currentTarget;
    const dd = this.helpDropdown;
    const pending = { moves: 0 };
    this.helpPending = pending;
    try {
      void dd.show();
      await dd.updateComplete;
      for (let i = 0; i < 20 && document.activeElement === trigger; i++) {
        this.onHelpShown();
        if (document.activeElement !== trigger) break;
        await new Promise((r) => setTimeout(r));
      }
    } finally {
      this.helpPending = null;
    }
    const menu = this.querySelector<SlMenu>('#help-menu-list');
    const items = menu?.getAllItems() ?? [];
    if (!pending.moves || !menu || !items.length || !dd.open) return;
    const to = items[(((pending.moves % items.length) + items.length) % items.length)];
    if (to) {
      menu.setCurrentItem(to);
      to.focus();
    }
  }

  /** Set while Enter/Space is opening the Help menu (arrows typed meanwhile are counted here). */
  private helpPending: { moves: number } | null = null;

  /** Close the Help menu (another surface is opening). */
  private closeHelp(): void {
    if (this.helpOpen) void this.helpDropdown?.hide();
  }

  /**
   * Opened by Enter, Space or a click, Shoelace keeps focus on the trigger: move it to the first item,
   * as the ARIA menu button pattern (and the old menu) did. Arrow keys already focus an item.
   */
  private onHelpShown(): void {
    const trigger = this.querySelector<HTMLElement>('[data-testid="help-menu"]');
    // Closed again meanwhile (a quick Esc): focus stays on the button.
    if (!this.helpDropdown?.open || document.activeElement !== trigger) return;
    const menu = this.querySelector<SlMenu>('#help-menu-list');
    const first = menu?.getAllItems()[0];
    if (!menu || !first) return;
    menu.setCurrentItem(first);
    first.focus();
  }

  /**
   * Reopened during the menu's 100 ms hide animation (a click right after Welcome tour + Esc), Shoelace
   * 2.20 runs the new show first and the stale hide's tail after it: the panel is hidden under an open
   * dropdown, so the menu flashes and focus drops to body. The hide ending while `open` is true is that
   * race: put the panel back and focus its first item.
   */
  private onHelpAfterHide(): void {
    const dd = this.helpDropdown;
    if (!dd?.open || !dd.panel || !dd.popup) return;
    dd.panel.hidden = false;
    dd.popup.active = true;
    this.helpOpen = true;
    requestAnimationFrame(() => {
      if (!dd.open) return;
      dd.reposition();
      const a = document.activeElement;
      const trigger = this.querySelector<HTMLElement>('[data-testid="help-menu"]');
      if (a && a !== document.body && a !== trigger) return;
      const menu = this.querySelector<SlMenu>('#help-menu-list');
      const first = menu?.getAllItems()[0];
      if (!menu || !first) return;
      menu.setCurrentItem(first);
      first.focus();
    });
  }

  private runHelp(e: CustomEvent<{ item: SlMenuItem }>): void {
    const item = e.detail.item.value as HelpItem;
    // Round 10 (X8): announced as from anywhere else ("Tutorials"), then opened by its event.
    if (item === 'tutorials') openTutorialsHub();
    else if (item === 'tour') this.startTour();
    else this.openShortcuts();
  }

  override updated(): void {
    document.title = 'Bullmastiff';
    this.watchBanner();
  }

  /** Keep `--tut-sticky-top` on #main equal to the sandbox banner's height (it wraps when narrow). */
  private bannerObs: ResizeObserver | null = null;
  private watchedBanner: HTMLElement | null = null;
  private watchBanner(): void {
    const main = this.querySelector<HTMLElement>('#main');
    const banner = this.querySelector<HTMLElement>('.tut-banner');
    if (!main) return;
    if (banner !== this.watchedBanner) {
      this.bannerObs?.disconnect();
      this.watchedBanner = banner;
      if (banner && typeof ResizeObserver !== 'undefined') {
        this.bannerObs ??= new ResizeObserver(() => {
          if (this.watchedBanner) syncStickyTop(main, this.watchedBanner);
        });
        this.bannerObs.observe(banner);
      }
    }
    syncStickyTop(main, banner);
  }

  /** The favicon is the logo as a data: URI (img-src allows data:), so it never needs a request. */
  private async setFavicon(): Promise<void> {
    try {
      const svg = await (await fetch(FAVICON_SRC)).text();
      let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (!link) {
        link = document.createElement('link');
        link.rel = 'icon';
        document.head.append(link);
      }
      link.type = 'image/svg+xml';
      link.href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    } catch {
      // The file favicon stays.
    }
  }

  private loadBadges(): Promise<void> {
    // Errors (Outreach disabled, server away) keep the last counts; the stages show the error.
    return outreachStore.refresh();
  }

  private async showOnboarding(): Promise<void> {
    if (this.onboarding) return;
    this.onboarding = true;
    await this.updateComplete;
    this.onboard.suggested = suggested.get();
    await this.onboard.show();
  }

  /** The "Replay first-run setup" tutorial: the wizard on demo data, only in the sandbox (D21). */
  private async replayOnboarding(): Promise<void> {
    if (this.onboarding || this.replaying) return;
    this.replaying = true;
    await this.updateComplete;
    const opened = await this.onboard.show({ mode: 'replay' });
    if (!opened) this.replaying = false;
  }

  private onReplayClosed(): void {
    this.replaying = false;
    this.onboarding = false;
  }

  /** Run setup again (Settings → Account): the setup on real data, from Your resume (D1). */
  private async setupAgain(step?: StepId): Promise<void> {
    if (this.onboarding || this.replaying) return;
    this.onboarding = true;
    await this.updateComplete;
    const opened = await this.onboard.show({ mode: 'replay-real', step: step ?? 'resume' });
    if (!opened) this.onboarding = false;
  }

  /** The Ready step finished: go where it asked. The tour opens only when asked for (D8). */
  private onOnboarded(e: CustomEvent<{ next?: 'jobs' | 'profile' | 'tour' }>): void {
    this.onboarding = false;
    const next = e.detail?.next ?? 'jobs';
    toasts.show({ message: `Welcome, ${firstName(account.get())}.`, variant: 'ok' });
    if (next === 'profile') location.hash = stageHref('settings', 'profile');
    else location.hash = stageHref('jobs');
    if (next === 'tour') void this.updateComplete.then(() => this.startTour());
  }

  private startTour(): void {
    if (this.onboarding) return;
    this.closeHelp();
    this.hubOpen = false;
    if (tutorialRunner.running) tutorialRunner.exit();
    this.toggleDock(false);
    this.tour?.start();
  }

  private onTourEnd(e: CustomEvent<{ next: string }>): void {
    if (e.detail.next === 'first-build') void openCommand('paste-jd', true).then(() => this.rescueFocus());
    else if (e.detail.next === 'start-button') {
      // Round 14 (c1-4): at phone width the title-bar Tour button is hidden and takes no focus:
      // the stage heading then, else #main.
      this.querySelector<HTMLElement>('[data-testid="tour-start"]')?.focus();
      this.rescueFocus();
      // Polish merge F: Esc on the focused tour card ends the tour while the card still holds focus
      // (connected, so not "lost" yet); once the tour has re-rendered without it, focus is on the
      // body. Rescue again then.
      void this.tour?.updateComplete.then(() => this.rescueFocus());
    }
  }

  /** Load the stage chunk, mount it once, then (after a user navigation) focus its heading. */
  private async show(id: string, focus: boolean): Promise<void> {
    const def = stageById(id);
    if (!def) return;
    setAssistantStage(id);
    // Settings tabs name themselves as the context ("Settings → Profile").
    const sub = this.route.rest[0];
    if (id === 'settings' && sub) setAssistantItem({ kind: 'settings_tab', id: sub, label: sub.charAt(0).toUpperCase() + sub.slice(1) });
    // A tour step that switches stage must not pull focus out of the tour card, even when the
    // stage chunk arrives after the tour has ended (Esc right after a step): decide up front.
    const byTour = !!this.tour?.isOpen || tutorialRunner.navigating;
    try {
      await def.load();
      this.loadError = '';
    } catch {
      this.loadError = `Couldn't load ${def.label}. Reload the page to try again.`;
      return;
    }
    if (!this.mounted.includes(id)) this.mounted = [...this.mounted, id];
    await this.updateComplete;
    const el = this.querySelector<StageElement>(stageTag(id));
    if (el) el.route = this.route.rest;
    if (focus && el && !byTour && !this.tour?.isOpen && !tutorialRunner.navigating) {
      await el.updateComplete;
      el.focusHeading();
      announce(`${def.label} stage`, { from: 'chrome' });
    }
    if (this.navPick) {
      this.navPick = false;
      await el?.updateComplete;
      this.rescueFocus();
    }
  }

  /** Shoelace restores focus to the shadow host, not the control inside it: do it ourselves. */
  private openShortcuts(): void {
    const trigger = deepActiveElement();
    this.shortcutsDialog.addEventListener(
      'sl-after-hide',
      () => {
        if (trigger instanceof HTMLElement) trigger.focus();
      },
      { once: true },
    );
    void this.shortcutsDialog.show();
  }

  private toggleDock(open = !this.dockOpen): void {
    if (open === this.dockOpen) return;
    this.dockOpen = open;
    if (open) {
      void runs.poll();
      void this.updateComplete.then(() => anim(this.querySelector('hud-activity .dock-body'), { opacity: [0, 1], y: [8, 0] }, { duration: 0.2 }));
    }
  }

  private skipToContent(e: Event): void {
    e.preventDefault();
    const el = this.querySelector<StageElement>(stageTag(this.route.stage));
    if (el) el.focusHeading();
    else this.mainEl.focus();
  }

  /** Stage hosts are created once (fixed registry ids, never user input) and kept. */
  private stageEl(id: string): HTMLElement {
    let el = this.stageEls.get(id);
    if (!el) {
      el = document.createElement(stageTag(id));
      el.dataset.testid = `view-${id}`;
      this.stageEls.set(id, el);
    }
    el.hidden = id !== this.route.stage;
    return el;
  }

  private badge(id: string) {
    const n = this.badges.value[id] ?? 0;
    if (id !== 'outreach' && id !== 'inbox') return nothing;
    const what = id === 'outreach' ? 'follow-up due' : 'unread reply';
    const whats = id === 'outreach' ? 'follow-ups due' : 'unread replies';
    return html`<sl-badge class="nbadge" variant="primary" pill data-testid="nav-badge-${id}" id="badge-${id}" aria-hidden="true" title=${n === 1 ? `1 ${what}` : `${n} ${whats}`} ?hidden=${!n}>${n || ''}</sl-badge
      ><span class="sr-only" id="badge-${id}-desc">${n ? (n === 1 ? `1 ${what}` : `${n} ${whats}`) : ''}</span>`;
  }

  override render() {
    const current = this.route.stage;
    const a = this.acct.value;
    const status = statusText(this.allRuns.value, isLive(this.applying.value) && !['submitted', 'failed', 'cancelled'].includes(this.applying.value?.state ?? ''));
    const building = status !== 'idle';
    return html`
      <a class="skip" href="#main" @click=${this.skipToContent}>Skip to content</a>
      <div class="app ${this.dockOpen ? 'dock-open' : ''} ${this.navOpen ? 'nav-open' : ''} ${this.assistantOpen && this.assistantSide ? 'assistant-side' : ''}" ?inert=${this.onboarding}>
        <header class="topbar">
          <button
            type="button"
            class="btn ghost sm icon-only nav-toggle"
            data-testid="nav-toggle"
            aria-label="Stages menu"
            aria-expanded=${this.navOpen ? 'true' : 'false'}
            aria-controls="stages-nav"
            @click=${() => this.toggleNav()}
          >
            ${this.navOpen ? html`<sl-icon name="x-lg" aria-hidden="true"></sl-icon>` : html`<span class="burger" aria-hidden="true"></span>`}
          </button>
          <div class="brand">
            <img src=${LOGO_SRC} alt="Bullmastiff" data-testid="logo" />
            <span class="brand-word" aria-hidden="true" data-testid="brand-word">Bullmastiff</span>
          </div>
          <hud-stats></hud-stats>
          <div class="bar-end">
            <hud-palette></hud-palette>
            <sl-tooltip content=${this.online.value ? 'Builds and their logs' : NETWORK_MESSAGE}>
              <button
                id="activity-toggle"
                data-testid="activity-toggle"
                type="button"
                class="btn ghost sm"
                aria-expanded=${this.dockOpen ? 'true' : 'false'}
                aria-controls="activity"
                @click=${() => this.toggleDock()}
              >
                <span class="dot ${building ? 'busy' : this.online.value ? '' : 'off'}" aria-hidden="true"></span>Activity<span class="status ${building ? 'busy' : ''}"
                  >· ${this.online.value ? status : 'offline'}</span
                >
              </button>
            </sl-tooltip>
            <sl-tooltip content="Assistant (${ASSISTANT_SHORTCUT_LABEL})">
              <button
                type="button"
                class="btn ghost sm ai assistant-toggle"
                data-testid="assistant-toggle"
                aria-label="Assistant"
                data-tutorial="assistant-toggle"
                data-tour="assistant"
                aria-expanded=${this.assistantOpen ? 'true' : 'false'}
                aria-keyshortcuts=${IS_MAC ? 'Meta+J' : 'Control+J'}
                @click=${() => void this.toggleAssistant(!this.assistantOpen)}
              >
                <sl-icon name="stars" aria-hidden="true"></sl-icon><span class="assistant-label">Assistant</span>
              </button>
            </sl-tooltip>
            <hud-bell></hud-bell>
            <sl-tooltip content="Take the guided tour">
              <button type="button" class="btn ghost sm" data-testid="tour-start" @click=${() => this.startTour()}>
                <sl-icon name="question-circle" aria-hidden="true"></sl-icon>Tour
              </button>
            </sl-tooltip>
            <sl-tooltip content="Tutorials, the guided tour and keyboard shortcuts" ?disabled=${this.helpOpen}>
              <sl-dropdown
                id="help-dropdown"
                data-testid="help-dropdown"
                placement="bottom-end"
                distance="4"
                hoist
                @sl-show=${() => {
                  this.helpOpen = true;
                  // Next frame (the panel is shown by then): before a quick ArrowDown, so it moves on from the first item.
                  requestAnimationFrame(() => this.onHelpShown());
                }}
                @sl-after-show=${() => this.onHelpShown()}
                @sl-hide=${() => (this.helpOpen = false)}
                @sl-after-hide=${() => this.onHelpAfterHide()}
                @sl-select=${(e: CustomEvent<{ item: SlMenuItem }>) => this.runHelp(e)}
              >
                <button
                  slot="trigger"
                  type="button"
                  class="btn ghost sm help-trigger"
                  id="help-menu"
                  data-testid="help-menu"
                  aria-label="Help"
                  @keydown=${(e: KeyboardEvent) => void this.helpTriggerKey(e)}
                >
                  <sl-icon name="life-preserver" aria-hidden="true"></sl-icon><span class="help-label" aria-hidden="true">Help</span
                  ><sl-icon class="chev" name="chevron-down" aria-hidden="true"></sl-icon>
                </button>
                <sl-menu id="help-menu-list" aria-label="Help">
                  <sl-menu-item value="tutorials" data-testid="help-tutorials"><sl-icon slot="prefix" name="mortarboard" aria-hidden="true"></sl-icon>Tutorials</sl-menu-item>
                  <sl-menu-item value="tour" data-testid="help-tour"><sl-icon slot="prefix" name="question-circle" aria-hidden="true"></sl-icon>Welcome tour</sl-menu-item>
                  <sl-menu-item value="shortcuts" data-testid="help-shortcuts"
                    ><sl-icon slot="prefix" name="keyboard" aria-hidden="true"></sl-icon>Keyboard shortcuts<kbd slot="suffix" aria-hidden="true">?</kbd></sl-menu-item
                  >
                </sl-menu>
              </sl-dropdown>
            </sl-tooltip>
          </div>
        </header>

        <div class="nav-scrim" data-testid="nav-scrim" aria-hidden="true" ?hidden=${!this.navOpen} @click=${() => this.toggleNav(false)}></div>
        <nav
          class="sidebar"
          id="stages-nav"
          aria-label="Stages"
          @keydown=${(e: KeyboardEvent) => this.navKey(e)}
          @click=${(e: Event) => this.onNavPick(e)}
        >
          ${STAGES.map(
            (s) => html`<a
              href=${stageHref(s.id)}
              class="nav-item ${s.id === 'settings' ? 'foot' : ''}"
              data-nav=${s.id}
              data-testid="nav-${s.id}"
              aria-current=${s.id === current ? 'page' : nothing}
              aria-describedby=${s.id === 'outreach' || s.id === 'inbox' ? `badge-${s.id}-desc` : nothing}
              ><sl-icon name=${s.icon} aria-hidden="true"></sl-icon>${s.label}${this.badge(s.id)}${s.id === 'settings'
                ? html`<span class="who" id="nav-who" aria-hidden="true">${a?.name ?? ''}</span>`
                : nothing}</a
            >${s.id === 'letters' ? html`<p class="nav-hint">Find roles → tailor resumes → reach out → track replies → line up recommendations.</p>` : nothing}`,
          )}
        </nav>

        <main id="main" tabindex="-1" ?inert=${this.navOpen}>
          <hud-session-banner></hud-session-banner>
          <hud-offline-banner></hud-offline-banner>
          ${
            /* Round 13 (b2-2): a child of the scroller itself, not of .wrap, so it stays pinned at
               the column's top however short the stage is (a sticky box never leaves its parent). */
            this.sandboxOn.value
              ? html`<div class="tut-banner" data-testid="tutorial-banner" role="status">
                  <sl-icon name="mortarboard" aria-hidden="true"></sl-icon><span class="tb-text"
                    >${BANNER_HEAD}<span class="tb-more">${BANNER_MORE}</span></span
                  >
                  ${this.phoneLayout
                    ? html`<sl-tooltip content="Exit tutorial"
                        ><button type="button" class="btn sm ghost icon-only tb-exit" data-testid="tutorial-banner-exit" aria-label="Exit tutorial" @click=${() => tutorialRunner.exit()}>
                          <sl-icon name="x-lg" aria-hidden="true"></sl-icon></button
                      ></sl-tooltip>`
                    : html`<button type="button" class="btn sm ghost tb-exit" data-testid="tutorial-banner-exit" @click=${() => tutorialRunner.exit()}>Exit tutorial</button>`}
                </div>`
              : nothing
          }
          <div class="wrap">
            ${this.loadError ? html`<hud-state kind="error" heading="Stage unavailable" message=${this.loadError} @hud-retry=${() => location.reload()}></hud-state>` : nothing}
            ${this.mounted.map((id) => this.stageEl(id))}
          </div>
        </main>

        <hud-activity
          .open=${this.dockOpen}
          @hud-close=${() => {
            this.toggleDock(false);
            this.activityToggle.focus();
          }}
        ></hud-activity>
        <hud-assistant
          .open=${this.assistantOpen}
          @hud-assistant-close=${() => {
            void this.toggleAssistant(false);
          }}
          @hud-assistant-layout=${(e: CustomEvent<{ layout: string }>) => {
            this.assistantSide = e.detail.layout === 'side';
            assistantSide.set(this.assistantOpen && this.assistantSide);
          }}
        ></hud-assistant>
        <hud-toast-stack id="toasts"></hud-toast-stack>
      </div>

      <hud-onboarding
        ?hidden=${!this.onboarding && !this.replaying}
        @hud-onboarded=${(e: CustomEvent<{ next?: 'jobs' | 'profile' | 'tour' }>) => this.onOnboarded(e)}
        @hud-onboarding-closed=${() => this.onReplayClosed()}
      ></hud-onboarding>
      <hud-tour @hud-tour-end=${(e: CustomEvent<{ next: string }>) => this.onTourEnd(e)}></hud-tour>
      <hud-coachmark></hud-coachmark>
      <hud-tutorials-hub .open=${this.hubOpen} .opener=${this.querySelector<HTMLElement>('[data-testid="help-menu"]')} @hud-close=${() => this.closeHub()}></hud-tutorials-hub>

      <sl-dialog id="shortcuts" label="Keyboard shortcuts">
        <dl class="keys">
          <dt><kbd>${SHORTCUT_LABEL}</kbd></dt>
          <dd>Search or jump: stages, actions, resumes and jobs</dd>
          <dt><kbd>?</kbd></dt>
          <dd>Show these shortcuts</dd>
          <dt><kbd>${ASSISTANT_SHORTCUT_LABEL}</kbd></dt>
          <dd>Open or close the assistant</dd>
          <dt><kbd>/</kbd></dt>
          <dd>Focus the job link (Resumes)</dd>
          <dt><kbd>f</kbd></dt>
          <dd>Open the resume full screen</dd>
          <dt><kbd>c</kbd></dt>
          <dd>Copy the open document (Resumes → Documents)</dd>
          <dt><kbd>←</kbd> <kbd>→</kbd></dt>
          <dd>Move through the guided tour</dd>
          <dt><kbd>Alt</kbd> <kbd>T</kbd></dt>
          <dd>In a tutorial: move between the tutorial card and its control</dd>
          <dt><kbd>Esc</kbd></dt>
          <dd>Close the viewer, dialog, tour or Activity</dd>
        </dl>
        <button slot="footer" type="button" class="btn" data-testid="shortcuts-close" @click=${() => void this.shortcutsDialog.hide()}>Close</button>
      </sl-dialog>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-app': HudApp;
  }
}
