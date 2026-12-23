import { html, nothing, type PropertyValues } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { controlStyles } from '../../components/styles';
import { StageElement } from '../stage-element';
import { settingsStyles } from './settings-styles';
import { applyBrowserStyles } from './hud-settings-apply-browser';
import { SETTINGS_TABS, isTab, type TabId } from './tabs';
import './tab-account';
import './tab-profile';
import './tab-resume-defaults';
import './tab-connections';
import type { HudSettingsConnections } from './tab-connections';
import './tab-sources';
import './tab-preferences';
import './tab-saved';
import './tab-learning';
import { privacyStyles } from './tab-privacy';
import { aiCardStyles } from './hud-settings-ai';
import { aiModelsStyles } from './hud-ai-models';
import '../../components/hud-state';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '../../tutorials/hud-learn-this';

/**
 * Settings (p4 T2a): Account, Profile, Connections, Job sources, Preferences, Saved searches,
 * Learning and Privacy & data (v2 final), one tab each (#settings-<tab>). Tabs follow the ARIA tabs pattern with automatic
 * activation (arrows, Home, End). A visited tab stays mounted, so unsaved Preferences and a
 * running "Run now" survive switching tabs.
 */
@customElement('hud-stage-settings')
export class HudStageSettings extends StageElement {
  static override styles = [StageElement.styles, controlStyles, settingsStyles, privacyStyles, aiCardStyles, aiModelsStyles, applyBrowserStyles];

  @state() private tab: TabId = 'account';
  @state() private visited: TabId[] = [];
  @state() private visit = 0;
  /** False while the shell has this stage hidden (it stays mounted): Privacy then drops a stale export outcome (audit round 9, W1). */
  @state() private shown = true;
  private readonly hiddenWatch = new MutationObserver(() => {
    this.shown = !this.hidden;
  });
  private rowWatch: ResizeObserver | null = null;

  override connectedCallback(): void {
    super.connectedCallback();
    this.shown = !this.hidden;
    this.hiddenWatch.observe(this, { attributes: true, attributeFilter: ['hidden'] });
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.hiddenWatch.disconnect();
    this.rowWatch?.disconnect();
    this.rowWatch = null;
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('route')) {
      const id = this.route[0];
      if (isTab(id)) this.tab = id;
      // The shell sets `route` on every visit: the visible tab reloads what other stages may have
      // changed (rerank usage after a Jobs rerank, Gmail after Outreach), keeping unsaved input.
      this.visit++;
    }
    if (!this.visited.includes(this.tab)) this.visited = [...this.visited, this.tab];
  }

  override updated(changed: PropertyValues<this>): void {
    super.updated(changed);
    // The tab row scrolls at narrow widths: the selected tab sits in the middle of it, so the tabs on
    // both sides show (audit round 8, V2; round 14, c9-4: centred, as scrollIntoView inline 'center'
    // would, but without scrolling the page). Also when the stage comes back into view.
    const row = this.renderRoot.querySelector<HTMLElement>('.tabs');
    if (row && !this.rowWatch) {
      this.rowWatch = new ResizeObserver(() => this.syncFade(row));
      this.rowWatch.observe(row);
    }
    if (changed.has('tab' as keyof HudStageSettings) || changed.has('route') || changed.has('shown' as keyof HudStageSettings)) {
      const t = this.renderRoot.querySelector<HTMLElement>(`#stab-btn-${this.tab}`);
      if (t && row && row.scrollWidth > row.clientWidth) {
        row.scrollLeft = t.offsetLeft - row.offsetLeft - (row.clientWidth - t.offsetWidth) / 2;
      }
    }
    if (row) this.syncFade(row);
  }

  /** Round 14 (c9-4): `data-more` names the edge(s) with more tabs past it; the CSS fades that edge. */
  private syncFade(row: HTMLElement): void {
    const start = row.scrollLeft > 1;
    const end = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
    row.dataset.more = start && end ? 'both' : start ? 'start' : end ? 'end' : '';
  }

  /** `#settings-connections-gmail` (Outreach and Inbox "Connect Gmail") lands in the Gmail form, not on the heading. */
  override focusHeading(): void {
    if (this.route[0] === 'connections' && this.route[1] === 'gmail') {
      void this.updateComplete.then(() => this.renderRoot.querySelector<HudSettingsConnections>('hud-settings-connections')?.focusGmail());
      return;
    }
    super.focusHeading();
  }

  private select(id: TabId, focus = false): void {
    this.tab = id;
    const hash = `#settings-${id}`;
    if (location.hash !== hash) history.replaceState(null, '', hash);
    if (focus) void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(`#stab-btn-${id}`)?.focus());
  }

  private onTabKey(e: KeyboardEvent, id: TabId): void {
    const ids = SETTINGS_TABS.map((t) => t.id);
    const i = ids.indexOf(id);
    const next =
      e.key === 'ArrowRight' ? ids[(i + 1) % ids.length] : e.key === 'ArrowLeft' ? ids[(i + ids.length - 1) % ids.length] : e.key === 'Home' ? ids[0] : e.key === 'End' ? ids[ids.length - 1] : undefined;
    if (!next) return;
    e.preventDefault();
    this.select(next, true);
  }

  private panel(id: TabId) {
    const on = id === this.tab;
    switch (id) {
      case 'account':
        return html`<hud-settings-account></hud-settings-account>`;
      case 'profile':
        return html`<hud-settings-profile .active=${on}></hud-settings-profile>`;
      case 'resume':
        return html`<hud-settings-resume-defaults .active=${on}></hud-settings-resume-defaults>`;
      case 'connections':
        return html`<hud-settings-connections .active=${on} .fromOutreach=${this.route[0] === 'connections' && this.route[1] === 'gmail'}></hud-settings-connections>`;
      case 'sources':
        return html`<hud-settings-sources .active=${on}></hud-settings-sources>`;
      case 'preferences':
        return html`<hud-settings-preferences .active=${on} .visit=${this.visit}></hud-settings-preferences>`;
      case 'saved':
        return html`<hud-settings-saved .active=${on}></hud-settings-saved>`;
      case 'learning':
        return html`<hud-settings-learning .active=${on}></hud-settings-learning>`;
      case 'privacy':
        return html`<hud-settings-privacy .active=${on && this.shown}></hud-settings-privacy>`;
    }
  }

  override render() {
    return html`<div class="stage-head"><h1 tabindex="-1">Settings</h1><hud-learn-this area="settings-${this.tab}"></hud-learn-this></div>
      <hud-tutorial-nudge area="settings-${this.tab}"></hud-tutorial-nudge>
      <div class="tabs" role="tablist" aria-label="Settings" @scroll=${(e: Event) => this.syncFade(e.currentTarget as HTMLElement)}>
        ${SETTINGS_TABS.map(
          (t) => html`<button
            type="button"
            role="tab"
            class="tab"
            id="stab-btn-${t.id}"
            data-testid="stab-${t.id}"
            aria-selected=${t.id === this.tab ? 'true' : 'false'}
            aria-controls="stab-panel-${t.id}"
            tabindex=${t.id === this.tab ? 0 : -1}
            @click=${() => this.select(t.id)}
            @keydown=${(e: KeyboardEvent) => this.onTabKey(e, t.id)}
            aria-label=${'short' in t ? t.label : nothing}
          >
            ${'short' in t ? html`<span class="tl">${t.label}</span><span class="ts" aria-hidden="true">${t.short}</span>` : t.label}
          </button>`,
        )}
      </div>
      ${SETTINGS_TABS.map(
        // One fixed slot per tab (same order, same template), filled once visited: a visited tab is
        // never re-created or moved, so its state and any running request survive tab switches.
        (t) => html`<div
          role="tabpanel"
          id="stab-panel-${t.id}"
          aria-labelledby="stab-btn-${t.id}"
          data-testid=${t.id === 'profile' ? 'view-profile' : `stab-panel-${t.id}`}
          ?hidden=${t.id !== this.tab}
        >
          ${this.visited.includes(t.id) ? this.panel(t.id) : nothing}
        </div>`,
      )}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-stage-settings': HudStageSettings;
  }
}
