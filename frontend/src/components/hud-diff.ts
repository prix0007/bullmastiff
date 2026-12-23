import { LitElement, css, html } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import { controlStyles } from './styles';
import { wordDiff } from './word-diff';

/**
 * An accessible before/after diff (ask-claude-improve, design D15). Never colour-only:
 *
 * - removed text is `<del>`: struck through, the danger tint and a "−" glyph;
 * - added text is `<ins>`: underlined, the success tint and a "+" glyph;
 * - each mark starts with the visually hidden word "removed:" or "added:", so a screen reader
 *   says what changed;
 * - "Show before and after" (`details.disclosure`) gives both full texts as plain paragraphs.
 *
 * An empty `newText` is a deletion and reads "Deletes: …". Reusable by the resume chat later (D14).
 */
@customElement('hud-diff')
export class HudDiff extends LitElement {
  static override styles = [
    controlStyles,
    css`
      :host {
        display: block;
        min-width: 0;
      }
      .diff {
        margin: 0;
        padding: var(--sp-2) var(--sp-3);
        border: var(--border);
        border-radius: var(--radius);
        background: var(--panel-2);
        line-height: var(--lh);
        overflow-wrap: anywhere;
        white-space: pre-wrap;
      }
      del {
        text-decoration: line-through;
        text-decoration-thickness: 2px;
        color: var(--bad);
        background: rgb(var(--bad-rgb) / 0.12);
      }
      ins {
        text-decoration: underline;
        text-decoration-thickness: 2px;
        text-underline-offset: 3px;
        color: var(--ok);
        background: rgb(var(--ok-rgb) / 0.12);
      }
      /* The glyph is a visual cue only: empty alternative text (the hidden word says it). */
      del::before {
        content: '−' / '';
        text-decoration: none;
        display: inline-block;
        font-weight: var(--fw-strong);
      }
      ins::before {
        content: '+' / '';
        text-decoration: none;
        display: inline-block;
        font-weight: var(--fw-strong);
      }
      .sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        padding: 0;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
        border: 0;
      }
      .disclosure {
        margin-top: var(--sp-2);
        font-size: var(--fs-sm);
      }
      .full {
        margin: var(--sp-1) 0 0;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .full b {
        display: block;
        color: var(--muted);
        font-weight: var(--fw-strong);
      }
    `,
  ];

  /** The text before the change. */
  @property({ attribute: false }) oldText = '';
  /** The text after it ('' = a deletion). */
  @property({ attribute: false }) newText = '';

  override render() {
    const deletes = this.oldText && !this.newText;
    return html`${deletes
        ? html`<p class="diff" part="diff">Deletes: <del><span class="sr-only">removed: </span>${this.oldText}</del></p>`
        : html`<p class="diff" part="diff">${wordDiff(this.oldText, this.newText).map((o) =>
            o.op === 'eq' ? o.text : o.op === 'del' ? html`<del><span class="sr-only">removed: </span>${o.text}</del>` : html`<ins><span class="sr-only">added: </span>${o.text}</ins>`,
          )}</p>`}
      <details class="disclosure">
        <summary>Show before and after</summary>
        <p class="full"><b>Before</b>${this.oldText}</p>
        <p class="full"><b>After</b>${this.newText || html`<i>(removed)</i>`}</p>
      </details>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'hud-diff': HudDiff;
  }
}
