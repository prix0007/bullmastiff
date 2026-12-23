import { LitElement, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { controlStyles, type ButtonSize, type ButtonVariant } from './styles';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';

/** Icon-only buttons must be named: throws (development) so a nameless control never ships. */
export function assertButtonProps(p: { iconOnly: boolean; label: string }): void {
  if (p.iconOnly && !p.label.trim()) throw new Error('an icon-only hud-button needs a label (its accessible name)');
}

/**
 * The kit button: primary (one per panel), secondary, danger, ghost; sm 28px / md 32px / lg 40px.
 * Renders a native <button type="button">, so roles, keyboard and forms behave natively.
 */
@customElement('hud-button')
export class HudButton extends LitElement {
  static override shadowRootOptions = { ...LitElement.shadowRootOptions, delegatesFocus: true };
  static override styles = controlStyles;

  @property({ reflect: true }) variant: ButtonVariant = 'secondary';
  @property({ reflect: true }) size: ButtonSize = 'md';
  @property() icon = '';
  @property({ type: Boolean, attribute: 'icon-only' }) iconOnly = false;
  /** Accessible name; required for icon-only buttons. */
  @property() label = '';
  @property({ type: Boolean, reflect: true }) disabled = false;

  protected override willUpdate(): void {
    try {
      assertButtonProps({ iconOnly: this.iconOnly, label: this.label });
    } catch (e) {
      if (import.meta.env.DEV) throw e;
      console.error(e);
    }
  }

  override render() {
    const cls = ['btn', this.variant, this.size, this.iconOnly ? 'icon-only' : ''].join(' ');
    const button = html`<button
      type="button"
      part="button"
      class=${cls}
      ?disabled=${this.disabled}
      aria-label=${this.iconOnly || this.label ? this.label : nothing}
    >
      ${this.icon ? html`<sl-icon name=${this.icon} aria-hidden="true"></sl-icon>` : nothing}<slot></slot>
    </button>`;
    // An icon-only button shows its name as an sl-tooltip (polish D6), unless its host already wraps it in one.
    return this.iconOnly && !this.closest('sl-tooltip') ? html`<sl-tooltip content=${this.label}>${button}</sl-tooltip>` : button;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-button': HudButton;
  }
}
