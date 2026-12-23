import { css, type CSSResultGroup } from 'lit';
import { formStyles } from '../../components/form-styles';
import { panelStyles } from '../../components/styles';

/**
 * Polish G7: what the Account, Profile, Connections, Job sources, Saved searches and Privacy tabs
 * share. They render in light DOM inside the Settings stage's shadow root, which adopts `tabStyles`
 * (through tab-privacy's `privacyStyles`) after settingsStyles.
 */

/** An sl-select or sl-radio-group pick also fires a composed `input`, as a native pick does (a tutorial step waits for it). */
export function echoInput(e: Event): string {
  const el = e.target as HTMLElement & { value: unknown };
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  return String(el.value ?? '');
}

/** Saved searches' "Notify at score": a whole number from 0 to 100, or what is wrong with it. */
export function minScoreError(raw: string): string {
  const v = Number(raw);
  if (raw.trim() === '' || !Number.isInteger(v) || v < 0 || v > 100) return 'Enter a whole number from 0 to 100.';
  return '';
}

const layout = css`
  /* 24px targets for sl-switch and sl-select come from sl-parts (controlStyles). */
  /* p5-2: a column spaces its panels with its gap only (no extra panel margin on top). */
  .col > .panel + .panel {
    margin-top: 0;
  }
  /* p5-14: a banner inside a panel keeps its distance from what is above it. */
  .panel-banner,
  .panel > hud-error {
    display: block;
    margin-top: var(--sp-3);
  }
  .panel .alert > sl-icon {
    flex: none;
  }
  .tone-warn {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-2);
    margin: var(--sp-2) 0 0;
    color: var(--warn);
    font-size: var(--fs-sm);
  }
  .tone-warn > sl-icon {
    flex: none;
    margin-top: calc((1lh - 1em) / 2);
  }
  .field-error > sl-icon {
    flex: none;
  }
  .btn-group {
    display: inline-flex;
  }
  .btn-group > sl-tooltip:not(:last-child) .btn {
    border-start-end-radius: 0;
    border-end-end-radius: 0;
  }
  .btn-group > sl-tooltip:not(:first-child) .btn {
    border-inline-start-width: 0;
    border-start-start-radius: 0;
    border-end-start-radius: 0;
  }
  .btn-group .btn:focus-visible {
    position: relative;
    z-index: 1;
  }
`;

const sources = css`
  /* p6-13: search | category | show at desktop; search on its own row at 1024; one column at 390. */
  .portals-bar {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 240px) auto;
    align-items: end;
    gap: var(--sp-3);
    margin-bottom: var(--sp-4);
  }
  .portals-bar > .field {
    margin: 0;
  }
  @media (max-width: 1279px) {
    .portals-bar {
      grid-template-columns: minmax(0, 1fr) auto;
    }
    .portals-bar > .portals-find {
      grid-column: 1 / -1;
    }
  }
  @media (max-width: 599px) {
    .portals-bar {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .portal-group + .portal-group {
    margin-top: var(--sp-4);
  }
  .portal-row {
    gap: var(--sp-2);
    padding: var(--sp-3);
  }
  /* As wide as its label, so the whole visible control (and only it) toggles. */
  .portal-switch {
    justify-self: start;
    margin: 0;
  }
  .portal-name {
    font-weight: var(--fw-strong);
  }
  .portal-access {
    color: var(--muted);
  }
  .portal-access hud-chip {
    --target-min: var(--sp-6);
  }
  .portal-meta {
    font-size: var(--fs-xs);
  }
  /* p6-12: a fetch status is information, muted; only a failure is coloured. */
  .portal-status,
  .portal-status.ok {
    color: var(--muted);
    font-size: var(--fs-xs);
  }
  .portal-status.fail {
    color: var(--bad);
  }
  .portal-note {
    font-size: var(--fs-xs);
  }
`;

const saved = css`
  .saved-row {
    gap: var(--sp-1);
    padding: var(--sp-3) var(--sp-4);
  }
  /* p6-11: the query and its switch head the row. q6-4: a long query wraps; the switch keeps its place. */
  .saved-head {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: start;
    gap: var(--sp-2) var(--sp-3);
    margin-bottom: var(--sp-1);
  }
  .saved-title {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .saved-switch {
    flex: none;
  }
  .saved-switch::part(label) {
    font-size: var(--fs-sm);
    color: var(--muted);
  }
  .saved-actions {
    margin-top: var(--sp-2);
  }
  .saved-run {
    min-width: calc(var(--sp-8) * 4);
    font-variant-numeric: tabular-nums;
  }
  .saved-actions .push {
    margin-inline-start: auto;
  }
  .saved-confirm-note {
    margin-inline-start: auto;
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  .saved-confirm-note + .push {
    margin-inline-start: 0;
  }
  /* p6-9: one control height in the edit row; the error under it, full width. */
  .saved-edit {
    display: grid;
    gap: var(--sp-3);
    margin-top: var(--sp-3);
    padding: var(--sp-3);
    border: var(--border);
    border-radius: var(--radius);
    background: var(--panel-2);
  }
  .saved-edit-fields {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--sp-3);
  }
  .saved-edit-fields > sl-select {
    flex: 0 1 200px;
    min-width: 160px;
  }
  .saved-edit-fields > .field {
    flex: 0 1 200px;
    min-width: 160px;
  }
  .saved-edit-actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  .saved-edit-error {
    align-items: flex-start;
  }
  /* q6-5: "Notify at score" is labelled like the sl-select beside it (sl-parts form-control-label). */
  .saved-edit .saved-min {
    gap: 0;
  }
  .saved-edit .saved-min > .field-label {
    margin-bottom: var(--sp-1);
    line-height: var(--lh);
  }
  .saved-edit .saved-min > .field-help {
    margin-top: var(--sp-1);
  }
  /* q6-4: at 390 Run now, Edit and Delete share one row. */
  @media (max-width: 599px) {
    .saved-row {
      padding: var(--sp-3);
    }
    .saved-run {
      min-width: 0;
    }
    .saved-actions {
      gap: var(--sp-1);
    }
  }
`;

const profile = css`
  /* Go to item: an outline for 2 s, not a colour change alone. */
  .pitem.improve-target {
    box-shadow: var(--focus-ring-inset);
    border-radius: var(--radius);
  }
  /* remove-ask-claude-entry-points: the item the assistant works on (focused or clicked) has an
     accent bar at its start, not a colour change alone. */
  .pitem.selected {
    box-shadow: inset 3px 0 0 var(--accent);
    /* The bar sits in the gutter: the text keeps its place and its wrapping. */
    margin-left: calc(-1 * var(--sp-2));
    padding-left: var(--sp-2);
  }
  /* p5-1: Your links and resume, then a gap, then the profile toolbar. */
  .profile-bar {
    margin-top: var(--sp-4);
  }
  /* p5-7: a role or project is a subhead (h3), its dates and stack muted beside it. */
  .panel h3.sub {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--sp-1) var(--sp-2);
    margin: 0 0 var(--sp-1);
    color: var(--text);
    font-size: var(--fs-md);
    font-weight: var(--fw-strong);
    letter-spacing: normal;
    text-transform: none;
  }
  .sub-meta {
    color: var(--muted);
    font-size: var(--fs-sm);
    font-weight: var(--fw-regular);
  }
  .pempty {
    margin: 0;
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  /* p5-9: one layout for every editable line: the text, then its toolbar under it. */
  .pitem,
  .pitem.bullet {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--sp-2);
  }
  /* p5-3: no divider under the last line of a group. */
  .pitem:not(:has(~ .pitem)) {
    border-bottom: 0;
  }
  /* p5-6: pinned is the icon and the pressed Pin, not amber text. */
  .pitem.pinned .ptext {
    color: inherit;
  }
  .pin-mark {
    margin-inline-end: var(--sp-1);
    color: var(--accent);
    vertical-align: -0.1em;
  }
  /* p5-5: Pin / Pinned keep one width. */
  .pin-btn {
    min-width: calc(var(--sp-8) * 3);
  }
  .prio {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
  }
  .prio .prio-label {
    display: inline;
    margin: 0;
    color: var(--muted);
    font-size: var(--fs-xs);
    font-weight: var(--fw-regular);
  }
  .pactions .prio input {
    width: calc(var(--sp-8) * 2);
    min-height: var(--ctl-sm);
    padding: 0 var(--sp-2);
  }
  /* q5-2: one stepper. The move arrows are the only buttons; Priority is typed (arrow keys still step). */
  .pactions .prio input {
    appearance: textfield;
  }
  .pactions .prio input::-webkit-inner-spin-button,
  .pactions .prio input::-webkit-outer-spin-button {
    appearance: none;
    margin: 0;
  }
  /* q5-1, q5-2: a bullet's toolbar is its tools, then Delete in its own cell on the first row. Priority
     and the move arrows are one group, so they wrap together (at 390: Edit and Pin, then the order). */
  .pitem.bullet .pactions {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: start;
    gap: var(--sp-1) var(--sp-2);
  }
  .ptools {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
    min-width: 0;
  }
  .porder {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
  }
  /* profile-entry-add-delete: a role, education entry or project heads its group with its heading
     and dates, then Edit, Move up, Move down and Delete (under the heading when narrow). */
  .pentry-head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--sp-1) var(--sp-3);
    margin-bottom: var(--sp-2);
  }
  .pentry-head .sub {
    flex: 1 1 16rem;
    min-width: 0;
    margin-bottom: 0;
    color: var(--text);
    overflow-wrap: anywhere;
  }
  .pentry-head .pactions {
    flex: 0 1 auto;
  }
  .pentry-head.arming .pactions > :not(hud-confirm-delete) {
    display: none;
  }
  .pentry.improve-target {
    box-shadow: var(--focus-ring-inset);
    border-radius: var(--radius);
    padding: var(--sp-2);
  }
  .pentry + .actions,
  .pempty + .actions {
    margin-top: var(--sp-2);
  }
  /* The entry form: labelled fields in a grid (one column when narrow); the bullet spans it. */
  .entry-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
    gap: var(--sp-3);
  }
  .entry-field {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    min-width: 0;
  }
  .entry-field.wide {
    grid-column: 1 / -1;
  }
  .entry-field .field-input {
    width: 100%;
  }
  .entry-field .present {
    font-size: var(--fs-sm);
    white-space: nowrap;
  }
  /* UX review: Start and End stay side by side (one column only when very narrow). */
  .entry-dates {
    grid-column: span 2;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr));
    gap: var(--sp-3);
    min-width: 0;
  }
  @media (max-width: 599px) {
    .entry-dates {
      grid-column: 1 / -1;
    }
  }
  /* UX review: an open entry form is a box, apart from the bullets around it. */
  .pitem.entry-form {
    padding: var(--sp-3);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--panel-2);
  }
  /* UX review: an entry's heading reads above its bullets, and entries are set apart. */
  .pentry-head .sub {
    font-size: var(--fs-lg);
  }
  .pentry + .pentry {
    border-top: 1px solid var(--line);
    padding-top: var(--sp-4);
  }
  .panel > .actions:last-child {
    border-top: 1px dashed var(--line);
    padding-top: var(--sp-3);
    margin-top: var(--sp-3);
  }
  /* While Delete asks "Delete?", it has the toolbar row to itself: nothing wraps or jumps under it. */
  .pitem.arming .ptools {
    display: none;
  }
  .pitem.arming .pactions hud-confirm-delete {
    grid-column: 1 / -1;
    justify-self: end;
  }
  /* q5-4: the blank profile's stand-in text is a muted placeholder, with a tag saying so. */
  .ptext.is-template {
    color: var(--muted);
    font-style: italic;
  }
  .ptext .tpl-tag {
    margin-inline-start: var(--sp-2);
    font-style: normal;
    vertical-align: middle;
  }
  .pitem .field-error {
    margin: 0;
  }
  .pitem .editor {
    gap: var(--sp-2);
  }
  /* p5-21: at 390 the toolbar buttons share the row evenly. */
  @media (max-width: 599px) {
    .profile-bar > .btn {
      flex: 1 1 100%;
    }
  }
`;

const connections = css`
  /* p5-14, p5-16: the status (dot on its first line, inbox check under it) with Disconnect beside it. */
  .state-row {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--sp-2) var(--sp-3);
    margin-bottom: var(--sp-4);
  }
  .state {
    align-items: flex-start;
  }
  .state > .dot {
    flex: none;
    margin-top: calc((1lh - var(--sp-2)) / 2);
  }
  .state-row .state {
    flex: 1 1 240px;
    min-width: 0;
    margin: 0;
  }
  .state-text {
    display: grid;
    gap: var(--sp-1);
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .state-sub {
    color: var(--muted);
    font-size: var(--fs-sm);
    /* no-hidden-text (D3): a long address or URL in a status line (a failed Gmail check) wraps. */
    overflow-wrap: anywhere;
  }
  .state-sub.fail {
    color: var(--bad);
  }
  .mail-fields {
    align-items: start;
  }
  /* desktop-first-run D5: Test connection and its last result (text plus an icon, never colour alone). */
  .gmail-test {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2) var(--sp-3);
    margin-bottom: var(--sp-4);
  }
  .gmail-test .state-sub {
    flex: 1 1 100%;
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    margin: 0;
    overflow-wrap: anywhere;
  }
  /* track-applications-from-gmail: Mission updates under a connected Gmail. */
  .tracking {
    display: grid;
    /* no-hidden-text (D3): the column never grows past the panel for an unbroken token. */
    grid-template-columns: minmax(0, 1fr);
    gap: var(--sp-2);
    margin-top: var(--sp-4);
    padding-top: var(--sp-3);
    border-top: var(--border);
  }
  .tracking .sub-head {
    margin: 0;
    font-size: var(--fs-sm);
    letter-spacing: var(--track-caps);
    text-transform: uppercase;
    color: var(--muted);
  }
  .tracking .switch-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-1);
  }
  .tracking .switch {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    min-height: var(--target-min);
    cursor: pointer;
  }
  .tracking .switch input {
    inline-size: var(--sp-4);
    block-size: var(--sp-4);
    accent-color: var(--accent);
  }
  .tracking .tracking-interval .field-input {
    max-inline-size: 10ch;
  }
  .tracking .ai-at {
    margin-inline-start: var(--sp-3);
  }
  .tracking #tracking-threshold {
    inline-size: 7ch;
    min-block-size: var(--target-min);
  }
  .tracking .switch-row .field-error {
    flex-basis: 100%;
    margin: 0;
  }
  .tracking .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
  }
`;

export const tabStyles: CSSResultGroup = [formStyles, panelStyles, layout, sources, saved, profile, connections];
