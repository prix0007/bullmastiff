import { LitElement, css, html } from 'lit';
import { customElement, property } from 'lit/decorators.js';

export type ChipTone = 'neutral' | 'ok' | 'bad' | 'warn' | 'accent';

/** A tag (skills, states): borderless and muted, so it never looks like a button (audit R6). */
@customElement('hud-chip')
export class HudChip extends LitElement {
  static override styles = css`
    :host {
      display: inline-flex;
    }
    :host([hidden]) {
      display: none;
    }
    span {
      display: inline-flex;
      align-items: center;
      gap: var(--sp-1);
      padding: 0 var(--sp-2);
      min-height: var(--target-min);
      border-radius: var(--radius-sm);
      background: var(--panel-2);
      color: var(--muted);
      font-size: var(--fs-xs);
      letter-spacing: var(--track-tight);
      white-space: nowrap;
    }
    /* ats-align: opt-in wrapping for a label that must always be read in full (the ATS score's
       job name). Without wrap a chip stays one line, as every other caller expects. */
    :host([wrap]) {
      display: flex;
      min-width: 0;
      max-width: 100%;
    }
    :host([wrap]) span {
      display: block;
      min-width: 0;
      padding-block: var(--sp-1);
      line-height: var(--lh-tight);
      white-space: normal;
      overflow-wrap: anywhere;
    }
    :host([tone='ok']) span {
      color: var(--ok);
      background: rgb(var(--ok-rgb) / 0.12);
    }
    :host([tone='bad']) span {
      color: var(--bad);
      background: rgb(var(--bad-rgb) / 0.12);
    }
    :host([tone='warn']) span,
    :host([tone='accent']) span {
      color: var(--accent);
      background: rgb(var(--accent-rgb) / 0.12);
    }
  `;

  @property({ reflect: true }) tone: ChipTone = 'neutral';
  /** Wrap onto as many lines as the text needs instead of one line (ats-align). */
  @property({ type: Boolean, reflect: true }) wrap = false;

  override render() {
    return html`<span part="chip"><slot></slot></span>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-chip': HudChip;
  }
}
