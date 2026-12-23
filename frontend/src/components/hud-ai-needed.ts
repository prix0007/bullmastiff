import { LitElement, css, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { announce } from '../lib/announce';
import { AI_OFF, AI_SETTINGS_HREF, NEEDS_AI, TURN_ON_IN_SETTINGS } from '../lib/ai-copy';
import { controlStyles, type ButtonSize, type ButtonVariant } from './styles';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

let seq = 0;

/**
 * An action that needs AI while AI is off (hud spec "AI-gated actions share one pattern",
 * desktop-ai-provider D7): the button stays visible and focusable with `aria-disabled="true"`,
 * described by "Needs AI · Turn on in Settings" (a link to Settings → Connections). Pressing it only
 * says that AI is off. The host renders the real action instead once AI is on.
 */
@customElement('hud-ai-needed')
export class HudAiNeeded extends LitElement {
  static override styles = [
    controlStyles,
    css`
      :host {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: var(--sp-1) var(--sp-2);
      }
      .btn[aria-disabled='true'] {
        opacity: 0.6;
        cursor: not-allowed;
      }
      .need {
        color: var(--muted);
        font-size: var(--fs-sm);
      }
      .need a {
        color: var(--info);
        display: inline-flex;
        align-items: center;
        min-block-size: var(--target-min);
      }
    `,
  ];

  @property() label = '';
  @property() icon = '';
  @property({ reflect: true }) variant: ButtonVariant = 'secondary';
  @property({ reflect: true }) size: ButtonSize = 'md';
  /** What is missing, in words ("Needs AI" by default). */
  @property() need = NEEDS_AI;
  /** The Settings link's text. */
  @property() fix = TURN_ON_IN_SETTINGS;
  /** What pressing the button announces. */
  @property() message = AI_OFF;
  /** The inner button's `data-testid` (the same id the real action has). */
  @property({ attribute: 'button-testid' }) buttonTestid = '';

  private readonly noteId = `ai-needed-${++seq}`;

  /** Focus the inner button (a stage restoring focus after a dialog). */
  override focus(): void {
    this.renderRoot.querySelector<HTMLButtonElement>('button')?.focus();
  }

  override render() {
    return html`<button
        type="button"
        class="btn ${this.variant} ${this.size}"
        data-testid=${this.buttonTestid || nothing}
        aria-disabled="true"
        aria-describedby=${this.noteId}
        @click=${() => announce(this.message)}
      >
        ${this.icon ? html`<sl-icon name=${this.icon} aria-hidden="true"></sl-icon>` : nothing}${this.label}
      </button>
      <span class="need" id=${this.noteId}>${this.need} · <a href=${AI_SETTINGS_HREF}>${this.fix}</a></span>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-ai-needed': HudAiNeeded;
  }
}
