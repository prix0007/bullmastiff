import { LitElement, css, type CSSResultGroup } from 'lit';
import { property } from 'lit/decorators.js';

/**
 * Base for stage elements. The shell sets `route` (the hash parts after the stage, e.g.
 * ['connections'] for #settings-connections) and calls `focusHeading()` after a user navigation,
 * so every stage renders one `<h1 tabindex="-1">`.
 */
export class StageElement extends LitElement {
  static override styles: CSSResultGroup = css`
    *,
    *::before,
    *::after {
      box-sizing: border-box;
    }
    :host {
      display: block;
    }
    :host([hidden]) {
      display: none;
    }
    h1 {
      margin: 0 0 var(--sp-4);
      font-size: var(--fs-xl);
      font-weight: var(--fw-strong);
      letter-spacing: var(--track-head);
      text-transform: uppercase;
    }
    /* The stage heading row: the h1 and its "Learn this" tutorial entry (add-feature-tutorials). */
    .stage-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--sp-3);
      margin: 0 0 var(--sp-4);
    }
    .stage-head h1 {
      margin: 0;
    }
    /* Focused programmatically after navigation (for screen readers): no ring on a heading, also
       when the navigation was by keyboard (:focus-visible; audit round 4, S10). */
    h1[tabindex='-1']:focus,
    h1[tabindex='-1']:focus-visible {
      outline: none;
      box-shadow: none;
    }
  `;

  @property({ attribute: false }) route: readonly string[] = [];

  focusHeading(): void {
    this.renderRoot.querySelector<HTMLElement>('h1')?.focus();
  }
}
