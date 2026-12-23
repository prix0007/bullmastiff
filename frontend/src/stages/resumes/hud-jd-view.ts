import { LitElement, css, html, nothing } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { api, isAbort, type JdView } from '../../api';
import { controlStyles } from '../../components/styles';
import '../../components/hud-info-tip';
import { removedTip, toggleLabel } from './jd-view-model';

/**
 * A mission's JD (jd-cleaning): a "JD" disclosure; open, the saved text with "Cleaned · Show
 * original" when an original was kept, and a tip listing the removed lines. Loaded on first open.
 */
@customElement('hud-jd-view')
export class HudJdView extends LitElement {
  static override styles = [
    controlStyles,
    css`
      :host {
        display: block;
      }
      .bar {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: var(--sp-2);
        margin-block-start: var(--sp-2);
      }
      .btn {
        min-height: 24px;
      }
      pre {
        margin: var(--sp-2) 0 0;
        max-height: 16rem;
        overflow: auto;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        font: var(--fs-sm) / var(--lh-body, 1.5) var(--font);
        color: var(--text);
        background: var(--panel-2);
        border: 1px solid var(--line-1);
        border-radius: var(--radius);
        padding: var(--sp-2);
      }
      pre:focus-visible {
        outline: var(--focus-outline);
      }
    `,
  ];

  @property({ attribute: 'app-id' }) appId = '';
  @state() private open = false;
  @state() private view: JdView | null = null;
  @state() private error = '';
  @state() private original = false;
  private abort?: AbortController;

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.abort?.abort();
  }

  override willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('appId') && changed.get('appId') !== undefined) {
      this.abort?.abort();
      this.view = null;
      this.error = '';
      this.original = false;
      if (this.open) void this.load();
    }
  }

  private async load() {
    this.abort = new AbortController();
    try {
      this.view = await api.applications.jd(this.appId, { signal: this.abort.signal });
    } catch (e) {
      if (!isAbort(e)) this.error = 'Could not load the JD.';
    }
  }

  private toggle() {
    this.open = !this.open;
    if (this.open && !this.view) void this.load();
  }

  override render() {
    const v = this.view;
    const tip = v ? removedTip(v) : '';
    return html`<div class="bar">
        <button type="button" class="btn sm" aria-expanded=${this.open ? 'true' : 'false'} aria-controls="jd" data-testid="jd-view-toggle" @click=${this.toggle}>JD</button>
        ${this.open && v?.original != null
          ? html`<span class="hint" data-testid="jd-state">${this.original ? 'Original' : 'Cleaned'}</span>·<button
                type="button"
                class="btn sm"
                aria-pressed=${this.original ? 'true' : 'false'}
                data-testid="jd-original"
                @click=${() => (this.original = !this.original)}
              >${toggleLabel(this.original)}</button>`
          : nothing}
        ${this.open && tip ? html`<hud-info-tip label="What was removed" text=${tip} data-testid="jd-removed"></hud-info-tip>` : nothing}
      </div>
      ${this.open
        ? html`<pre id="jd" tabindex="0" aria-label="Job description" data-testid="jd-text">${this.error || (v ? (this.original && v.original != null ? v.original : v.text) : 'Loading…')}</pre>`
        : nothing}`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-jd-view': HudJdView;
  }
}
