import { css } from 'lit';

/**
 * The Shoelace part theme (polish D1-D8): ONE source for menus, selects, options, radios, switches,
 * checkboxes, tooltips, badges and dialogs. ::part() does not cross shadow roots, so this sheet is in
 * controlStyles (every component's shadow root) and adopted by the document in setupShoelace() (light
 * DOM). Colours, sizes and the focus ring that Shoelace reads from custom properties are mapped in
 * design/shoelace-theme.css; this file only does what custom properties cannot.
 */
export const slPartStyles = css`
  /* Menus (D1): a floating panel; rows share --menu-item-h; hover is a tint, keyboard focus adds an inset ring. */
  sl-menu {
    min-width: var(--menu-w-min);
    padding: var(--sp-1) 0;
    background: var(--panel-3);
    border: 1px solid var(--line-2);
    border-radius: var(--radius-panel);
    box-shadow: var(--elev-2);
  }
  sl-menu-item::part(base) {
    min-height: var(--menu-item-h);
    padding: 0 var(--menu-item-px);
    align-items: center;
    color: var(--text);
    font-size: var(--fs-md);
    line-height: var(--lh-tight);
  }
  sl-menu-item:not([type='checkbox'])::part(checked-icon) {
    display: none;
  }
  sl-menu-item:not(:has([slot='submenu']))::part(submenu-icon) {
    display: none;
  }
  sl-menu-item > sl-icon[slot='prefix'] {
    font-size: var(--icon-md);
    color: var(--muted);
  }
  sl-menu-item::part(suffix),
  sl-menu-item > [slot='suffix'] {
    color: var(--muted);
    font-size: var(--fs-xs);
  }
  sl-menu-item:hover::part(base) {
    background: rgb(var(--text-rgb) / 0.06);
    color: var(--text);
  }
  sl-menu-item:focus-visible::part(base) {
    background: rgb(var(--accent-rgb) / 0.16);
    color: var(--text);
    box-shadow: var(--focus-ring-inset);
  }
  sl-menu-item[disabled]::part(base),
  sl-menu-item[aria-disabled='true']::part(base) {
    opacity: 0.55;
  }
  sl-menu-item[aria-disabled='true']::part(base) {
    cursor: not-allowed;
  }
  sl-divider {
    --spacing: var(--sp-1);
    --color: var(--line);
  }

  /* Selects (D2): combobox like a native input; the listbox like a menu. */
  sl-select::part(form-control-label) {
    font-size: var(--fs-sm);
    font-weight: var(--fw-strong);
    color: var(--text);
    margin-bottom: var(--sp-1);
  }
  sl-select::part(form-control-help-text) {
    font-size: var(--fs-xs);
    color: var(--muted);
  }
  sl-select::part(combobox) {
    border-radius: var(--radius);
  }
  /* A 24px target at least (WCAG 2.5.8), as the native fields (polish merge, from G7). */
  sl-select::part(display-input) {
    min-height: var(--target-min);
  }
  sl-select[aria-invalid='true']::part(combobox) {
    border-color: var(--bad);
  }
  sl-select::part(expand-icon) {
    color: var(--muted);
  }
  sl-select:focus-within::part(combobox) {
    border-color: var(--accent);
    box-shadow: none;
    outline: var(--focus-outline);
    outline-offset: 0;
  }
  sl-select::part(listbox) {
    padding: var(--sp-1) 0;
    background: var(--panel-3);
    border: 1px solid var(--line-2);
    border-radius: var(--radius-panel);
    box-shadow: var(--elev-2);
  }
  sl-option {
    /* The keyboard/hover row ("current") is a tint, not a solid accent fill. */
    --sl-color-primary-600: rgb(var(--accent-rgb) / 0.16);
    --sl-color-neutral-0: var(--text);
  }
  sl-option::part(base) {
    min-height: var(--menu-item-h);
    padding: 0 var(--menu-item-px);
    font-size: var(--fs-md);
    color: var(--text);
  }
  /* no-hidden-text (kit): a long unbroken option (a URL, a 60-character name) wraps inside the list
     instead of running past its edge, in every select. */
  sl-option::part(label) {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  sl-option[aria-selected='true']::part(checked-icon) {
    color: var(--accent);
  }

  /* Segmented choice (D2, 2-4 exclusive options): looks like .btn; the checked one like .btn[aria-pressed=true]. */
  sl-radio-button::part(button) {
    background: transparent;
    border-color: var(--line-2);
    color: var(--text);
    font-weight: var(--fw-strong);
    font-size: var(--fs-sm);
    letter-spacing: var(--track-caps);
    text-transform: uppercase;
  }
  sl-radio-button::part(button):hover {
    background: transparent;
    border-color: var(--accent);
    color: var(--text);
  }
  sl-radio-button::part(button--checked),
  sl-radio-button::part(button--checked):hover {
    background: rgb(var(--accent-rgb) / 0.16);
    border-color: var(--accent);
    color: var(--accent);
  }
  sl-radio-group::part(form-control-label) {
    font-size: var(--fs-sm);
    font-weight: var(--fw-strong);
    color: var(--text);
    margin-bottom: var(--sp-1);
  }

  /* Radios and checkboxes (D2 long labels, D4 indeterminate): the same box as input.check. */
  sl-radio::part(control),
  sl-checkbox::part(control) {
    background: var(--panel-2);
    border: 1px solid var(--line-2);
  }
  sl-radio::part(control--checked) {
    background: var(--panel-2);
    border-color: var(--accent);
    color: var(--accent);
  }
  sl-checkbox::part(control--checked),
  sl-checkbox::part(control--indeterminate) {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-ink);
  }
  sl-radio::part(label),
  sl-checkbox::part(label) {
    color: var(--text);
    font-size: var(--fs-md);
  }

  /* Switches (D3): grey track off, accent on. */
  sl-switch {
    --sl-color-neutral-400: var(--line-2);
  }
  /* The switch's click target is its whole label row: at least --target-min tall (the track alone is 15px). */
  sl-switch::part(base) {
    min-height: var(--target-min);
  }
  sl-switch::part(label) {
    color: var(--text);
    font-size: var(--fs-md);
  }

  /* Tooltips (D6). */
  sl-tooltip {
    --max-width: 280px;
  }
  /* no-hidden-text (kit): an unbroken URL wraps, and the body never runs past a phone screen. */
  sl-tooltip::part(body) {
    max-width: min(280px, calc(100vw - 2 * var(--sp-3)));
    overflow-wrap: anywhere;
    padding: var(--sp-1) var(--sp-2);
    border-radius: var(--radius);
    box-shadow: var(--elev-2);
    font-size: var(--fs-sm);
    line-height: var(--lh-tight);
    text-transform: none;
    letter-spacing: normal;
  }

  /* Badges (D7): counts and status. Tags are hud-chip. */
  sl-badge::part(base) {
    min-width: var(--sp-4);
    padding: 0 var(--sp-1);
    border: 1px solid transparent;
    border-radius: var(--radius-pill);
    font: var(--fw-strong) var(--fs-xs) / var(--lh-tight) var(--font);
    font-variant-numeric: tabular-nums;
  }
  sl-badge[variant='primary']::part(base),
  sl-badge[variant='warning']::part(base) {
    background: var(--accent);
    color: var(--accent-ink);
  }
  sl-badge[variant='success']::part(base) {
    background: var(--ok);
    color: var(--bg);
  }
  sl-badge[variant='danger']::part(base) {
    background: var(--bad);
    color: var(--bad-ink);
  }
  sl-badge[variant='neutral']::part(base) {
    background: var(--panel-3);
    border-color: var(--line-2);
    color: var(--muted);
  }

  /* Dialogs (D8): one width, the modal-standard title, a right-aligned footer with a gap between native .btn. */
  sl-dialog {
    --width: var(--dialog-w);
  }
  sl-dialog::part(panel) {
    border: var(--border);
    border-radius: var(--radius-panel);
  }
  /* The modal standard (p7): a sentence-case title, like dialog.dlg (dialogStyles). */
  sl-dialog::part(title) {
    padding: var(--header-spacing);
    font-size: var(--fs-lg);
    font-weight: var(--fw-strong);
    letter-spacing: normal;
    text-transform: none;
  }
  sl-dialog::part(footer) {
    display: flex;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: var(--sp-2);
    border-top: var(--border);
  }
  /* Final polish F3 (q7-2): the dialog.dlg chrome (dialogStyles) on sl-dialog too: a header with a
     divider and --sp-4 padding, a footer with a divider, --sp-4 around the body. */
  sl-dialog {
    --header-spacing: var(--sp-4);
    --body-spacing: var(--sp-4);
    --footer-spacing: var(--sp-3) var(--sp-4);
  }
  sl-dialog::part(header) {
    border-bottom: var(--border);
  }
  sl-dialog::part(header-actions) {
    padding: var(--sp-2) var(--sp-3);
    align-items: center;
  }
  /* q7-3: every dialog footer button is one height (the modal standard, p7-6). */
  .dlg-foot .btn,
  sl-dialog > [slot='footer'] {
    min-height: var(--ctl-lg);
  }
  /* q7-2: the close is a 44px touch target at 390, as dialog.dlg's (.dlg-close). */
  @media (max-width: 599px) {
    sl-dialog::part(close-button__base) {
      width: var(--target-touch);
      height: var(--target-touch);
      justify-content: center;
    }
  }
`;
