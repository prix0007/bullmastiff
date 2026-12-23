import { html } from 'lit';
import { property } from 'lit/decorators.js';
import { StageElement } from './stage-element';
import '../components/hud-state';

/**
 * Placeholder for a stage not yet ported. The old UI is retired (p4 T1b), so there is nowhere else
 * to send the user: the placeholder says plainly that the stage is being rebuilt and that saved
 * data is untouched, and offers no link (a link to the retired UI would reload this page).
 */
export class StagePlaceholder extends StageElement {
  static override styles = [StageElement.styles];

  @property() stageId = '';
  @property() heading = '';
  @property() summary = '';

  override render() {
    return html`<h1 tabindex="-1">${this.heading}</h1>
      <hud-state
        kind="empty"
        heading="${this.heading} is being rebuilt"
        message="${this.summary} It comes back in an upcoming update of this HUD. Everything you saved is kept on this computer."
      ></hud-state>`;
  }
}
