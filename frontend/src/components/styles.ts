import { css } from 'lit';
import { slPartStyles } from './sl-parts';

/**
 * Shared control styles: one look for every action (audit §4, R5) and, since polish G0, the standard
 * controls every stage uses (docs/design/ui-components.md): pressed/expanded buttons with a chevron,
 * the .spin loader, scoped icon sizes, the native checkbox (input.check), <details class="disclosure">
 * and the Shoelace part theme (sl-parts.ts) so menus, selects and radios look the same in every shadow root.
 */
const controlBase = css`
  *,
  *::before,
  *::after {
    box-sizing: border-box;
  }
  :host([hidden]),
  [hidden] {
    display: none !important;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--sp-2);
    min-height: var(--ctl-md);
    min-width: var(--target-min);
    padding: 0 var(--sp-3);
    border: 1px solid var(--line-2);
    border-radius: var(--radius);
    background: transparent;
    color: var(--text);
    font: var(--fw-strong) var(--fs-sm) / var(--lh-tight) var(--font);
    letter-spacing: var(--track-caps);
    text-transform: uppercase;
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
    white-space: nowrap;
    text-decoration: none;
  }
  .btn:hover {
    border-color: var(--accent);
  }
  /* One focus treatment (polish D5): an outline, which E2E reads. */
  .btn:focus-visible {
    outline: var(--focus-outline);
    outline-offset: var(--focus-outline-offset);
  }
  /* A toggle that is on (polish D9). */
  .btn[aria-pressed='true'] {
    background: rgb(var(--accent-rgb) / 0.16);
    border-color: var(--accent);
    color: var(--accent);
  }
  /* A disclosure or menu trigger that is open: the chevron (.chev) turns over. */
  .btn[aria-expanded='true'] {
    background: var(--panel-3);
    border-color: var(--accent);
  }
  .btn .chev {
    font-size: var(--icon-sm);
    margin-inline-end: calc(var(--sp-1) * -1);
    transition: transform var(--dur-fast) var(--ease);
  }
  .btn[aria-expanded='true'] .chev {
    transform: rotate(180deg);
  }
  .btn.sm {
    min-height: var(--ctl-sm);
    padding: 0 var(--sp-2);
  }
  .btn.lg {
    min-height: var(--ctl-lg);
    padding: 0 var(--sp-4);
    font-size: var(--fs-md);
  }
  .btn.primary {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-ink);
  }
  .btn.primary:hover {
    background: rgb(var(--accent-rgb) / 0.88);
  }
  .btn.danger {
    border-color: rgb(var(--bad-rgb) / 0.6);
    color: var(--bad);
  }
  .btn.danger:hover,
  .btn.armed,
  .btn.danger.solid {
    background: var(--bad);
    border-color: var(--bad);
    color: var(--bad-ink);
  }
  /* The confirm standard (p7): the destructive action of a confirm is filled red, last. */
  .btn.danger.solid:hover {
    background: rgb(var(--bad-rgb) / 0.88);
  }
  .btn.ghost {
    border-color: transparent;
  }
  /* button-intents: what kind of action it is, by colour (with its icon and label). Outline:
     \`btn <intent>\`; solid (the one action of its group): \`btn <intent> solid\`; quiet: \`btn ghost
     <intent>\`. danger is above (its hover fills, as before); the others tint on hover. */
  .btn.success {
    border-color: rgb(var(--ok-rgb) / 0.6);
    color: var(--ok);
  }
  .btn.success:hover,
  .btn.success[aria-expanded='true'] {
    border-color: var(--ok);
    background: rgb(var(--ok-rgb) / 0.12);
  }
  .btn.success:active {
    background: rgb(var(--ok-rgb) / 0.2);
  }
  .btn.success.solid {
    background: var(--ok);
    border-color: var(--ok);
    color: var(--intent-ink);
  }
  .btn.success.solid:hover {
    background: rgb(var(--ok-rgb) / 0.88);
  }
  .btn.ghost.success {
    border-color: transparent;
  }
  .btn.ghost.success:hover {
    border-color: rgb(var(--ok-rgb) / 0.6);
  }
  .btn.warning {
    border-color: rgb(var(--warn-rgb) / 0.6);
    color: var(--warn);
  }
  .btn.warning:hover,
  .btn.warning[aria-expanded='true'] {
    border-color: var(--warn);
    background: rgb(var(--warn-rgb) / 0.12);
  }
  .btn.warning:active {
    background: rgb(var(--warn-rgb) / 0.2);
  }
  .btn.warning.solid {
    background: var(--warn);
    border-color: var(--warn);
    color: var(--intent-ink);
  }
  .btn.warning.solid:hover {
    background: rgb(var(--warn-rgb) / 0.88);
  }
  .btn.ghost.warning {
    border-color: transparent;
  }
  .btn.ghost.warning:hover {
    border-color: rgb(var(--warn-rgb) / 0.6);
  }
  .btn.info {
    border-color: rgb(var(--info-rgb) / 0.6);
    color: var(--info);
  }
  .btn.info:hover,
  .btn.info[aria-expanded='true'] {
    border-color: var(--info);
    background: rgb(var(--info-rgb) / 0.12);
  }
  .btn.info:active {
    background: rgb(var(--info-rgb) / 0.2);
  }
  .btn.info.solid {
    background: var(--info);
    border-color: var(--info);
    color: var(--intent-ink);
  }
  .btn.info.solid:hover {
    background: rgb(var(--info-rgb) / 0.88);
  }
  .btn.ghost.info {
    border-color: transparent;
  }
  .btn.ghost.info:hover {
    border-color: rgb(var(--info-rgb) / 0.6);
  }
  .btn.ai {
    border-color: rgb(var(--ai-rgb) / 0.6);
    color: var(--ai);
  }
  .btn.ai:hover,
  .btn.ai[aria-expanded='true'] {
    border-color: var(--ai);
    background: rgb(var(--ai-rgb) / 0.12);
  }
  .btn.ai:active {
    background: rgb(var(--ai-rgb) / 0.2);
  }
  .btn.ai.solid {
    background: var(--ai);
    border-color: var(--ai);
    color: var(--intent-ink);
  }
  .btn.ai.solid:hover {
    background: rgb(var(--ai-rgb) / 0.88);
  }
  .btn.ghost.ai {
    border-color: transparent;
  }
  .btn.ghost.ai:hover {
    border-color: rgb(var(--ai-rgb) / 0.6);
  }
  .btn.danger:active {
    background: rgb(var(--bad-rgb) / 0.8);
  }
  .btn.ghost.danger {
    border-color: transparent;
    background: transparent;
    color: var(--bad);
  }
  .btn.ghost.danger:hover {
    border-color: rgb(var(--bad-rgb) / 0.6);
    background: rgb(var(--bad-rgb) / 0.12);
    color: var(--bad);
  }
  /* A disabled solid intent is not a call to action yet (as a disabled primary). */
  .btn.solid:disabled,
  .btn.solid[aria-disabled='true'] {
    background: transparent;
    border-color: var(--line-2);
    color: var(--text);
  }
  /* UX review: a disabled outline or ghost intent is muted, so it never reads as live. */
  .btn:is(.danger, .success, .warning, .info, .ai):not(.solid):is(:disabled, [aria-disabled='true']) {
    color: var(--muted);
    border-color: var(--line-2);
  }
  /* The amber focus ring would sit on an orange or a green fill: a solid intent's ring is the text colour. */
  .btn.solid:focus-visible {
    outline-color: var(--text);
  }
  /* A destructive menu item reads red, with its icon. */
  sl-menu-item.danger::part(label),
  sl-menu-item.danger::part(prefix) {
    color: var(--bad);
  }

  .btn.ghost:hover {
    border-color: var(--line-2);
  }
  /* A destructive action at rest is quiet: a muted ghost, red only on hover and focus. Filled red
     means "about to destroy": the armed state alone (audit round 5, T6). */
  .btn.rest {
    border-color: transparent;
    color: var(--muted);
  }
  .btn.rest:hover,
  .btn.rest:focus-visible {
    border-color: rgb(var(--bad-rgb) / 0.6);
    background: transparent;
    color: var(--bad);
  }
  .btn.icon-only {
    padding: 0;
    width: var(--ctl-md);
  }
  .btn.icon-only.sm {
    width: var(--ctl-sm);
  }
  /* p7-15: an icon-only close (dialogs, drawers, the Activity dock, toasts) is a 44px touch target on a phone. */
  @media (max-width: 599px) {
    .btn.icon-only.close,
    .btn.dlg-close {
      width: var(--target-touch);
      min-width: var(--target-touch);
      min-height: var(--target-touch);
    }
  }
  .btn:disabled,
  .btn[aria-disabled='true'] {
    opacity: 0.55;
    cursor: not-allowed;
  }
  /* A disabled primary is not the call to action yet: it renders as a default button (audit round 4, S6). */
  .btn.primary:disabled {
    background: transparent;
    border-color: var(--line-2);
    color: var(--text);
  }
  .btn[aria-busy='true'] {
    cursor: progress;
    opacity: 1;
  }
  /* Icons (polish D13): inline icons follow the text (1em); buttons and menus use --icon-md. */
  sl-icon {
    font-size: 1em;
    flex: none;
  }
  .btn sl-icon,
  sl-icon.icon-md {
    font-size: var(--icon-md);
  }
  sl-icon.icon-sm {
    font-size: var(--icon-sm);
  }
  sl-icon.icon-lg {
    font-size: var(--icon-lg);
  }
  /* The one loader primitive (polish D11): a ring in currentColor, next to a text label. */
  .spin {
    display: inline-block;
    flex: none;
    width: var(--sp-3);
    height: var(--sp-3);
    border: 2px solid currentColor;
    border-right-color: transparent;
    border-radius: var(--radius-pill);
    vertical-align: -0.1em;
    animation: hud-spin 0.8s linear infinite;
  }
  @keyframes hud-spin {
    to {
      transform: rotate(360deg);
    }
  }
  /* The native checkbox (polish D4): <input type="checkbox" class="check">. */
  input.check {
    appearance: none;
    flex: none;
    display: inline-grid;
    place-content: center;
    width: var(--icon-md);
    height: var(--icon-md);
    margin: 0;
    border: 1px solid var(--line-2);
    border-radius: var(--radius-sm);
    background: var(--panel-2);
    cursor: pointer;
    transition: background var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease);
  }
  input.check::before {
    content: '';
    width: 9px;
    height: 5px;
    border: solid var(--accent-ink);
    border-width: 0 0 2px 2px;
    transform: translateY(-1px) rotate(-45deg) scale(0);
    transition: transform var(--dur-fast) var(--ease);
  }
  input.check:hover {
    border-color: var(--accent);
  }
  input.check:checked {
    background: var(--accent);
    border-color: var(--accent);
  }
  input.check:checked::before {
    transform: translateY(-1px) rotate(-45deg) scale(1);
  }
  input.check:focus-visible {
    outline: var(--focus-outline);
    outline-offset: var(--focus-outline-offset);
  }
  input.check:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
  /* <label class="check-row"><input type="checkbox" class="check" /> Label</label> */
  .check-row {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: var(--target-min);
    cursor: pointer;
  }
  /* <details class="disclosure"><summary>Title</summary>…</details> (polish D10). */
  details.disclosure > summary {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: var(--ctl-sm);
    list-style: none;
    cursor: pointer;
    font-weight: var(--fw-strong);
    border-radius: var(--radius);
  }
  details.disclosure > summary::-webkit-details-marker {
    display: none;
  }
  details.disclosure > summary::before {
    content: '';
    flex: none;
    width: 6px;
    height: 6px;
    border: solid currentColor;
    border-width: 0 2px 2px 0;
    transform: rotate(-45deg);
    margin-inline: var(--sp-1);
    transition: transform var(--dur-fast) var(--ease);
  }
  details.disclosure[open] > summary::before {
    transform: rotate(45deg);
  }
  details.disclosure > summary:hover {
    color: var(--accent);
  }
  details.disclosure > summary:focus-visible {
    outline: var(--focus-outline);
    outline-offset: var(--focus-outline-offset);
  }
  details.disclosure > :not(summary) {
    margin-top: var(--sp-2);
  }
  @media (prefers-reduced-motion: reduce) {
    .btn,
    .btn .chev,
    input.check,
    input.check::before,
    details.disclosure > summary::before {
      transition: none;
    }
    .spin {
      animation: none;
    }
  }
`;

export const controlStyles = css`
  ${controlBase}
  ${slPartStyles}
`;

/**
 * One panel surface (polish D14): <section class="panel"> with an optional
 * <header class="panel-head"><h2 class="panel-title">…</h2><div class="panel-actions">…</div></header>.
 */
export const panelStyles = css`
  .panel {
    background: var(--panel);
    border: var(--border);
    border-radius: var(--radius-panel);
    padding: var(--sp-4);
  }
  .panel + .panel {
    margin-top: var(--sp-4);
  }
  .panel-head {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin-bottom: var(--sp-3);
  }
  /* A heading that names something ("Edit <name>") wraps a long unbroken name (no-hidden-text). */
  .panel-title {
    min-width: 0;
    overflow-wrap: anywhere;
    margin: 0;
    font-size: var(--fs-sm);
    font-weight: var(--fw-strong);
    letter-spacing: var(--track-caps);
    text-transform: uppercase;
  }
  .panel-actions {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-inline-start: auto;
  }
  .panel.inset {
    background: var(--panel-2);
  }
`;

/**
 * The shared look of the HUD's native <dialog>s (polish D8). Markup:
 * <dialog class="dlg" aria-labelledby="t">
 *   <header class="dlg-head"><h2 class="dlg-title" id="t">Title</h2>
 *     <button class="btn ghost icon-only sm dlg-close" aria-label="Close"><sl-icon name="x-lg"></sl-icon></button></header>
 *   <div class="dlg-body">…</div>
 *   <footer class="dlg-foot"><button class="btn">Cancel</button><button class="btn primary">Save</button></footer>
 * </dialog>
 * Button order: secondary (Cancel) first, primary last on the right.
 */
export const dialogStyles = css`
  dialog.dlg {
    width: var(--dialog-w);
    max-height: 85vh;
    padding: 0;
    border: var(--border);
    border-radius: var(--radius-lg);
    background: var(--panel);
    color: var(--text);
    box-shadow: var(--elev-3);
  }
  dialog.dlg.lg {
    width: var(--dialog-w-lg);
  }
  dialog.dlg::backdrop {
    background: var(--scrim);
  }
  /* The modal standard (p7): one header block with a divider, a sentence-case title, the close top right. */
  .dlg-head {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding: var(--sp-4);
    border-bottom: var(--border);
  }
  .dlg-title {
    margin: 0;
    flex: 1;
    font-size: var(--fs-lg);
    font-weight: var(--fw-strong);
    letter-spacing: normal;
    text-transform: none;
  }
  .dlg-close {
    margin-inline-start: auto;
  }
  .dlg-body {
    padding: var(--sp-4);
    overflow: auto;
  }
  .dlg-foot {
    display: flex;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: var(--sp-2);
    padding: var(--sp-3) var(--sp-4);
    border-top: var(--border);
  }
`;

/** button-intents: the kinds of action, each with an outline, a solid and a ghost form. */
export type Intent = 'danger' | 'success' | 'warning' | 'info' | 'ai';
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | Intent | `${Intent} solid` | `ghost ${Intent}`;
export type ButtonSize = 'sm' | 'md' | 'lg';
