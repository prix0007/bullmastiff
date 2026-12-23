import { css } from 'lit';

/**
 * One form-field look (polish D14), replacing the four per-area form sheets as groups migrate.
 * Everything is scoped under .field / .field-row so it does not fight the legacy `label` rules.
 *
 * <div class="field">
 *   <label class="field-label" for="x">Job title</label>
 *   <input id="x" class="field-input" aria-describedby="x-help x-err" />
 *   <p class="field-help" id="x-help">Shown on the cover letter.</p>
 *   <p class="field-error" id="x-err" role="alert">Enter a title</p>   (only when invalid; set aria-invalid="true")
 * </div>
 * Textareas: <textarea class="field-input" data-size="sm|md|lg">. A choice is an sl-select, never a native one.
 */
export const formStyles = css`
  .field {
    display: grid;
    gap: var(--sp-1);
    min-width: 0;
  }
  .field + .field {
    margin-top: var(--sp-3);
  }
  .field-row {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: var(--sp-3);
  }
  .field-row > .field {
    flex: 1 1 200px;
    margin-top: 0;
  }
  .field-label {
    color: var(--text);
    font-size: var(--fs-sm);
    font-weight: var(--fw-strong);
    line-height: var(--lh-tight);
    letter-spacing: normal;
    text-transform: none;
    margin: 0;
  }
  .field-label .opt {
    color: var(--muted);
    font-weight: var(--fw-regular);
  }
  .field-help {
    margin: 0;
    color: var(--muted);
    font-size: var(--fs-xs);
    line-height: var(--lh);
  }
  .field-error {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    margin: 0;
    color: var(--bad);
    font-size: var(--fs-xs);
  }
  .field-input,
  .field input:not([type='checkbox']):not([type='radio']):not([type='file']),
  .field textarea {
    width: 100%;
    min-height: var(--ctl-md);
    padding: 0 var(--sp-2);
    border: 1px solid var(--line-2);
    border-radius: var(--radius);
    background: var(--panel-2);
    color: var(--text);
    font: var(--fs-md) / var(--lh-tight) var(--font);
    transition: border-color var(--dur-fast) var(--ease);
  }
  .field-input:hover,
  .field input:hover,
  .field textarea:hover {
    border-color: var(--accent);
  }
  .field-input:focus-visible,
  .field input:focus-visible,
  .field textarea:focus-visible {
    outline: var(--focus-outline);
    outline-offset: 0;
    border-color: var(--accent);
    box-shadow: none;
  }
  textarea.field-input,
  .field textarea {
    min-height: var(--textarea-md);
    padding: var(--sp-2);
    line-height: var(--lh);
    resize: vertical;
  }
  textarea.field-input[data-size='sm'],
  .field textarea[data-size='sm'] {
    min-height: var(--textarea-sm);
  }
  textarea.field-input[data-size='lg'],
  .field textarea[data-size='lg'] {
    min-height: var(--textarea-lg);
  }
  .field [aria-invalid='true'] {
    border-color: var(--bad);
  }
  .field-input::placeholder,
  .field input::placeholder,
  .field textarea::placeholder {
    color: var(--muted);
  }
  .field-input:disabled,
  .field input:disabled,
  .field textarea:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
  .field sl-select,
  .field sl-radio-group {
    width: 100%;
  }
  @media (prefers-reduced-motion: reduce) {
    .field-input,
    .field input,
    .field textarea {
      transition: none;
    }
  }
`;
