import { LitElement, html } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { api, type Stats } from '../api';
import { HUD_EVENTS } from '../lib/events';
import { statCells } from './stats-model';

const REFRESH_MS = 15_000;
const MINOR = new Set(['applied', 'downloads']);
/** Hidden when the stats have under 290px (round 14, c9-2; shell.css): the Pipeline shows these too. */
const MID = new Set(['interview', 'offer']);

/**
 * The topbar's mission statistics (audit R9: zeros are muted, Avg ATS is "—" with no resumes).
 * Reloads on `hud-refresh` (a build ended, a status changed), on `hud-applications-changed` (an inbox
 * reply or a send moved a mission) and every 15 s while visible.
 */
@customElement('hud-stats')
export class HudStats extends LitElement {
  @state() private stats: Stats | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly reload = () => void this.load();
  /** Bumped by every load and every hand-over: only the newest answer is shown, never a late older one. */
  private seq = 0;
  private readonly take = (e: Event) => {
    const st = (e as CustomEvent<{ stats?: Stats }>).detail?.stats;
    if (!st) return;
    this.seq++;
    this.stats = st;
  };

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.setAttribute('role', 'region');
    this.setAttribute('aria-label', 'Mission statistics');
    window.addEventListener(HUD_EVENTS.refresh, this.reload);
    // An inbox reply or a send moved a mission: the same event that reloads the Pipeline (round 6 U8).
    window.addEventListener(HUD_EVENTS.appsChanged, this.reload);
    window.addEventListener(HUD_EVENTS.stats, this.take);
    this.timer = setInterval(() => {
      if (document.visibilityState === 'visible') void this.load();
    }, REFRESH_MS);
    void this.load();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener(HUD_EVENTS.refresh, this.reload);
    window.removeEventListener(HUD_EVENTS.appsChanged, this.reload);
    window.removeEventListener(HUD_EVENTS.stats, this.take);
    if (this.timer) clearInterval(this.timer);
  }

  async load(): Promise<void> {
    const seq = ++this.seq;
    try {
      const st = await api.stats();
      if (seq === this.seq) this.stats = st;
    } catch {
      // The last numbers stay; the Activity status shows when the server is unreachable.
    }
  }

  override render() {
    return html`<dl>
      ${statCells(this.stats).map(
        (c) => html`<div class="stat ${MINOR.has(c.key) ? 'minor' : MID.has(c.key) ? 'mid' : ''}">
          <dt>${c.label}</dt>
          <dd data-testid="stat-${c.key}" data-zero=${c.zero ? 'true' : 'false'} data-tone=${c.tone}>${c.value}</dd>
        </div>`,
      )}
    </dl>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-stats': HudStats;
  }
}
