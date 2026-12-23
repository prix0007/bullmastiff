import { LitElement, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { SetupStatus } from '../api';
import { checklistRows, type ChecklistRow, type SkipId } from './onboarding-model';
import { adoptSetupStyles } from './setup-styles';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

/**
 * The setup checklist (desktop-first-run D7, hud spec "A setup checklist in Settings"): profile,
 * AI, Gmail, auto-apply browser and the PDF engine, each with a text status (never colour alone)
 * and at most one action. Shown on the Ready step and in Settings → Account → Setup. Light DOM;
 * the action fires `hud-setup-action` { row } for the host to route.
 */
@customElement('hud-setup-checklist')
export class HudSetupChecklist extends LitElement {
  @property({ attribute: false }) status: SetupStatus | null = null;
  @property({ attribute: false }) skipped: readonly SkipId[] = [];
  /** The heading the list is named by (its id). */
  @property({ attribute: 'labelled-by' }) labelledBy = '';

  override createRenderRoot() {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    adoptSetupStyles(this);
  }

  private act(row: ChecklistRow): void {
    this.dispatchEvent(new CustomEvent('hud-setup-action', { detail: { row }, bubbles: true, composed: true }));
  }

  private row(r: ChecklistRow) {
    const pct = r.progress && r.progress.max > 0 ? Math.round((r.progress.value / r.progress.max) * 100) : null;
    return html`<li class="setup-row" data-testid="setup-row-${r.id}" data-done=${r.done ? 'true' : 'false'}>
      <sl-icon name=${r.done ? 'check2-circle' : r.progress ? 'download' : 'clock'} aria-hidden="true"></sl-icon>
      <span class="what">
        <span class="label">${r.label}<span class="sr-only">: ${r.done ? 'done' : 'not done'}</span></span>
        <span class="state" data-testid="setup-row-${r.id}-state">${r.text}</span>
      </span>
      ${r.action
        ? html`<span class="act"
            ><button type="button" class="btn sm" data-testid="setup-row-${r.id}-action" aria-label="${r.action}: ${r.label}" @click=${() => this.act(r)}>${r.action}</button></span
          >`
        : html`<span class="act"></span>`}
      ${r.progress
        ? html`<progress
            max=${r.progress.max}
            .value=${r.progress.value}
            aria-label="PDF engine download"
            aria-valuemin="0"
            aria-valuemax=${r.progress.max}
            aria-valuenow=${r.progress.value}
            aria-valuetext=${pct === null ? 'Downloading' : `${pct}%`}
          ></progress>`
        : nothing}
    </li>`;
  }

  override render() {
    if (!this.status) return nothing;
    return html`<ul class="setup-list" data-testid="setup-checklist" aria-labelledby=${this.labelledBy || nothing} aria-label=${this.labelledBy ? nothing : 'Setup checklist'}>
      ${checklistRows(this.status, this.skipped).map((r) => this.row(r))}
    </ul>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-setup-checklist': HudSetupChecklist;
  }
}
