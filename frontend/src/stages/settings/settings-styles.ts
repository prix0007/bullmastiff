import { css } from 'lit';
import { formStyles } from '../../components/form-styles';
import { panelStyles } from '../../components/styles';

/**
 * Settings styles. Every tab renders into the Settings stage's one shadow root (tab elements use
 * light DOM inside it), so these rules, the kit's controlStyles and the stage base apply to all.
 * The shared form (.field, .field-label, .field-help, .field-error) and panel looks are composed in
 * here (polish D14), so the Jobs Preferences drawer, which adopts this sheet too, gets them as well.
 * The native text fields are drawn like sl-input / sl-select (polish F3, q6-7): one height, border,
 * fill, padding and focus outline for every field in Settings.
 */
export const settingsStyles = css`
  ${formStyles}
  ${panelStyles}
  /* improve-job-search: Preferences' work mode and employment type checkboxes, one wrapping row. */
  .checks {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1) var(--sp-4);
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
  /* One row at every width: it scrolls sideways rather than wrap into two groups (audit round 8, V2). */
  .tabs {
    display: flex;
    flex-wrap: nowrap;
    gap: var(--sp-1);
    margin-bottom: var(--sp-4);
    border-bottom: var(--border);
    overflow-x: auto;
    scrollbar-width: thin;
    scroll-snap-type: x proximity;
  }
  /* Round 14 (c9-4): the edge with more tabs past it fades out, so a cut tab reads as "scroll for more". */
  .tabs[data-more='end'] {
    mask-image: linear-gradient(to right, rgb(var(--shadow-rgb)) calc(100% - var(--sp-8)), transparent);
  }
  .tabs[data-more='start'] {
    mask-image: linear-gradient(to left, rgb(var(--shadow-rgb)) calc(100% - var(--sp-8)), transparent);
  }
  .tabs[data-more='both'] {
    mask-image: linear-gradient(to right, transparent, rgb(var(--shadow-rgb)) var(--sp-8), rgb(var(--shadow-rgb)) calc(100% - var(--sp-8)), transparent);
  }
  .tab {
    flex: none;
    min-height: var(--ctl-lg);
    padding: 0 var(--sp-3);
    white-space: nowrap;
    scroll-snap-align: center;
    border: 0;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--muted);
    font: var(--fw-strong) var(--fs-sm) / var(--lh-tight) var(--font);
    letter-spacing: var(--track-caps);
    text-transform: uppercase;
    cursor: pointer;
  }
  .tab:hover {
    color: var(--text);
    border-bottom-color: var(--line-2);
  }
  .tab[aria-selected='true'] {
    color: var(--text);
    border-bottom-color: var(--accent);
  }
  .tab:focus-visible {
    outline: none;
    /* Inside the tab: the row scrolls, so an outer ring would be clipped (polish D5). */
    box-shadow: var(--focus-ring-inset);
  }
  .tab .ts {
    display: none;
  }
  @media (max-width: 1100px) {
    .tab {
      padding: 0 var(--sp-2);
    }
    .tab .tl {
      display: none;
    }
    .tab .ts {
      display: inline;
    }
  }
  [role='tabpanel']:focus-visible {
    outline: none;
  }

  .two {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-4);
    align-items: start;
  }
  .col {
    display: grid;
    gap: var(--sp-4);
    min-width: 0;
  }
  @media (max-width: 1100px) {
    .two {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  /* The surface is panelStyles; a panel in a grid column may shrink. */
  .panel {
    min-width: 0;
  }
  .narrow {
    max-width: 720px;
  }
  /* q7-1: not a dialog's title (the Import from resume dialog opens inside a panel): that is the modal title. */
  .panel h2:not(.dlg-title) {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-sm);
    font-weight: var(--fw-strong);
    letter-spacing: var(--track-caps);
    text-transform: uppercase;
  }
  .panel h3 {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin: var(--sp-4) 0 var(--sp-2);
    font-size: var(--fs-sm);
    color: var(--muted);
    letter-spacing: var(--track-caps);
    text-transform: uppercase;
  }
  .tag {
    padding: 0 var(--sp-2);
    border-radius: var(--radius-sm);
    background: var(--panel-2);
    color: var(--muted);
    font-size: var(--fs-xs);
    font-weight: var(--fw-regular);
    letter-spacing: var(--track-tight);
    text-transform: none;
  }
  .hint {
    margin: 0 0 var(--sp-3);
    color: var(--muted);
    font-size: var(--fs-sm);
    max-width: 80ch;
  }
  .hint p {
    margin: 0 0 var(--sp-2);
  }
  label,
  legend {
    display: block;
    margin: var(--sp-3) 0 var(--sp-1);
    font-size: var(--fs-sm);
    font-weight: var(--fw-strong);
  }
  fieldset {
    margin: var(--sp-3) 0 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }
  /* Low specificity (:where), so a component rule like the priority field's width wins. */
  :where(input:not([type='checkbox']):not([type='radio']):not([type='range']), textarea) {
    width: 100%;
    min-height: var(--ctl-md);
    padding: 0 var(--sp-4);
    border: 1px solid var(--line-2);
    border-radius: var(--radius);
    background: var(--panel-2);
    color: var(--text);
    font: var(--fs-md) / var(--lh-tight) var(--font);
  }
  textarea {
    min-height: 96px;
    padding: var(--sp-2) var(--sp-3);
    resize: vertical;
  }
  /* q6-7: a native text field reads as sl-input / sl-select (they pad --sl-input-spacing-medium, --sp-4),
     .field-input ones included (form-styles pads --sp-2), and a search field drops the WebKit look. */
  :is(.field, .chip-add, .amount, .with-unit) input:not([type='checkbox']):not([type='radio']):not([type='file']):not([type='range']) {
    padding-inline: var(--sp-4);
  }
  input[type='search'] {
    appearance: none;
  }
  :where(input:not([type='checkbox']):not([type='radio']):not([type='range']), textarea):hover {
    border-color: var(--accent);
  }
  :where(input:not([type='checkbox']):not([type='radio']):not([type='range']), textarea):focus-visible {
    outline: var(--focus-outline);
    outline-offset: 0;
    border-color: var(--accent);
  }
  [aria-invalid='true'] {
    border-color: var(--bad) !important;
  }
  .form-row {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-3);
  }
  .alert {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
    margin: var(--sp-3) 0;
    padding: var(--sp-2) var(--sp-3);
    border: 1px solid rgb(var(--bad-rgb) / 0.5);
    border-left: 3px solid var(--bad);
    border-radius: var(--radius);
    background: rgb(var(--bad-rgb) / 0.08);
    color: var(--text);
  }
  .alert > sl-icon {
    color: var(--bad);
  }
  /* Information, not an error: a draft rebased on values saved elsewhere. */
  .alert.info {
    border-color: rgb(var(--warn-rgb) / 0.5);
    border-left-color: var(--warn);
    background: rgb(var(--warn-rgb) / 0.08);
  }
  .alert.info > sl-icon {
    color: var(--warn);
  }
  .alert.info > span {
    flex: 1 1 0;
    min-width: 0;
  }
  .note {
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  .note.ok {
    color: var(--ok);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .actions .push {
    margin-left: auto;
  }
  .empty {
    display: grid;
    justify-items: start;
    gap: var(--sp-3);
    padding: var(--sp-4);
    border: 1px dashed var(--line);
    border-radius: var(--radius);
    color: var(--muted);
  }
  .empty p {
    margin: 0;
  }
  a {
    color: var(--accent);
  }
  code {
    font-family: var(--font);
    font-size: var(--fs-xs);
    padding: 0 var(--sp-1);
    border: var(--border);
    border-radius: var(--radius-sm);
    background: var(--panel-2);
  }
  .btn.busy-label,
  .elapsed {
    font-variant-numeric: tabular-nums;
  }

  /* Preferences (polish G6). A group is a label, an optional hint and its control: --sp-6 between
     groups, --sp-2 from the hint to the control (p6-5, p1-9). Group labels at --fs-md/600, the
     labels inside a group (From, To, Amount…) muted (p1-10). */
  .pref-group {
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }
  .pref-group + .pref-group {
    margin-top: var(--sp-6);
  }
  .panel > .hint + .pref-group {
    margin-top: var(--sp-4);
  }
  .group-label,
  .pref-group > legend {
    display: block;
    margin: 0 0 var(--sp-1);
    padding: 0;
    color: var(--text);
    font-size: var(--fs-md);
    font-weight: var(--fw-strong);
    line-height: var(--lh-tight);
  }
  .pref-group .hint {
    margin: 0 0 var(--sp-2);
  }
  /* In a Shoelace label slot the part already gives the --sp-1 below. */
  [slot='label'].group-label,
  [slot='label'].sub-label {
    margin: 0;
  }
  .sub-label {
    display: block;
    margin: 0 0 var(--sp-1);
    color: var(--muted);
    font-size: var(--fs-sm);
    font-weight: var(--fw-regular);
    line-height: var(--lh-tight);
  }
  .legend-note {
    color: var(--muted);
    font-weight: var(--fw-regular);
  }
  .pref-group .field-error {
    margin-top: var(--sp-1);
  }
  .pref-pair {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-3);
    align-items: end;
  }
  .pref-pair > * {
    min-width: 0;
  }
  sl-radio-group sl-radio + sl-radio {
    margin-top: var(--sp-1);
  }
  /* Salary: amount and currency read as one control (p6-7). */
  .joined {
    display: flex;
    align-items: flex-end;
    min-width: 0;
  }
  .joined > .amount {
    flex: 1 1 auto;
    min-width: 0;
  }
  .joined > .amount input {
    border-inline-end-width: 0;
    border-start-end-radius: 0;
    border-end-end-radius: 0;
  }
  .joined > sl-select {
    flex: 0 0 auto;
    width: 112px;
  }
  .joined > sl-select::part(combobox) {
    border-start-start-radius: 0;
    border-end-start-radius: 0;
  }
  /* q1-1 (polish F1): the rerank pair shares three rows (label, input, help) through a subgrid, so
     the inputs line up even when one help text wraps to two lines. Labels sit at the row's end. */
  .rerank-pair {
    align-items: start;
    row-gap: 0;
  }
  .rerank-pair > * {
    display: grid;
    grid-row: span 3;
    grid-template-rows: subgrid;
    row-gap: var(--sp-1);
  }
  .rerank-pair .sub-label {
    align-self: end;
    margin: 0;
  }
  @media (max-width: 599px) {
    .rerank-pair > * + * {
      margin-top: var(--sp-3);
    }
  }
  /* A number with its unit after it (rerank top N, daily limit). */
  .with-unit {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
  }
  .with-unit input {
    width: 88px;
    flex: none;
  }
  .with-unit .unit {
    color: var(--muted);
    font-size: var(--fs-sm);
  }

  /* chips: a hud-chip tag with its own labelled remove button (keyboard reachable) */
  .pchips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
    margin: 0 0 var(--sp-2);
    padding: 0;
    list-style: none;
  }
  /* q6-1: a long chip shrinks to the panel; its label ellipsizes (full text in its title), the X stays. */
  .pchip {
    max-width: 100%;
    min-width: 0;
  }
  .pchip hud-chip {
    max-width: 100%;
    min-width: 0;
  }
  .pchip hud-chip::part(chip) {
    max-width: 100%;
    min-width: 0;
    padding-inline-end: 0;
    color: var(--text);
    font-size: var(--fs-sm);
  }
  .pchip-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pchip .btn.icon-only.sm {
    flex: none;
    width: var(--target-min);
    min-width: var(--target-min);
    min-height: var(--target-min);
  }
  .chip-add {
    display: flex;
    gap: var(--sp-2);
  }
  .chip-add input {
    flex: 1 1 auto;
    min-width: 0;
  }
  /* Weights: one grid, so every slider starts at the same x and no label wraps (p6-18, p1-12). */
  .weights {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr) 5ch;
    column-gap: var(--sp-3);
    row-gap: var(--sp-1);
  }
  .weight {
    display: grid;
    grid-column: 1 / -1;
    grid-template-columns: subgrid;
    align-items: center;
  }
  .weight label {
    margin: 0;
    font-weight: var(--fw-regular);
    white-space: nowrap;
  }
  .weight input {
    width: 100%;
    margin: 0;
    accent-color: var(--accent);
    min-height: var(--target-min);
  }
  .weight output {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  @media (max-width: 599px) {
    .weights {
      grid-template-columns: minmax(0, 1fr);
      row-gap: var(--sp-2);
    }
    .weight {
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas: 'label value' 'range range';
    }
    .weight label {
      grid-area: label;
      white-space: normal;
    }
    .weight output {
      grid-area: value;
    }
    .weight input {
      grid-area: range;
    }
  }
  /* The sticky Save bar: a divider and a shadow so it reads above the scrolled form; one row (p6-8). */
  /* Application answers (add-auto-apply D18.6): the same gap between every question. */
  .apply-answers-fields {
    display: grid;
    gap: var(--sp-4);
  }
  /* apply-agent A7: "Let Claude fill every field": the switch, then its one confirm. */
  [data-testid='fill-all'] sl-switch {
    min-height: 24px;
  }
  [data-testid='fill-all'] .confirm-row {
    display: grid;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
    padding: var(--sp-3);
    border: 1px solid rgb(var(--warn-rgb) / 0.5);
    border-radius: var(--radius);
  }
  [data-testid='fill-all'] .confirm-row .q {
    margin: 0;
  }
  .fill-all-list {
    margin: 0;
    padding-left: var(--sp-4);
    font-size: var(--fs-sm);
  }
  .fill-all-list .never {
    color: var(--muted);
  }
  .prefs-bar {
    position: sticky;
    /* Below the sticky sandbox banner in a tutorial (hud-app sets it on #main; round 12). */
    top: var(--tut-sticky-top, 0);
    z-index: 1;
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: var(--sp-3);
    margin-bottom: var(--sp-4);
    padding: var(--sp-3) 0;
    border-bottom: var(--border);
    background: var(--bg);
    box-shadow: 0 var(--sp-2) var(--sp-2) calc(var(--sp-2) * -1) rgb(var(--shadow-rgb) / 0.45);
  }
  .prefs-bar .btn {
    flex: none;
  }
  /* no-hidden-text (D2): the state line wraps beside the buttons instead of clipping on a phone. */
  .prefs-state {
    flex: 1 1 0;
    min-width: 0;
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  .prefs-state.dirty {
    color: var(--accent);
  }
  .prefs-bar .bar-short {
    display: none;
  }
  @media (max-width: 599px) {
    .prefs-bar {
      gap: var(--sp-2);
    }
    .prefs-bar .bar-long {
      display: none;
    }
    .prefs-bar .bar-short {
      display: inline;
    }
    .pref-pair {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .pref-group .usage {
    margin: var(--sp-3) 0 0;
  }
  /* Learning under the Preferences form (not in the Jobs drawer). */
  .prefs + hud-settings-learning > .panel {
    margin-top: var(--sp-4);
  }

  /* learning (p6-15): the head, then a margin; the state is an sl-badge; a visible bordered track */
  .learning-head {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2) var(--sp-3);
    align-items: center;
    margin-bottom: var(--sp-3);
  }
  .learning-state.loading {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    color: var(--muted);
  }
  .learning-progress {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin: var(--sp-3) 0;
  }
  .learning-track {
    flex: 1;
    max-width: 360px;
    height: var(--sp-3);
    border: 1px solid var(--line-2);
    border-radius: var(--radius-pill);
    background: var(--panel-2);
    overflow: hidden;
  }
  .learning-track > span {
    display: block;
    height: 100%;
    background: var(--accent);
  }
  .learning-decision {
    margin: 0 0 var(--sp-3);
  }
  .learning sl-switch {
    margin-top: var(--sp-2);
  }

  /* saved searches */
  .saved-list {
    display: grid;
    gap: var(--sp-3);
  }
  .saved-row {
    display: grid;
    /* no-hidden-text (D3): a failed run or back-off with a long URL wraps inside the row. */
    grid-template-columns: minmax(0, 1fr);
    gap: var(--sp-1);
    padding: var(--sp-3);
    border: var(--border);
    border-radius: var(--radius);
  }
  .saved-q {
    font-weight: var(--fw-strong);
    font-size: var(--fs-md);
  }
  .saved-meta,
  .saved-next,
  .saved-last {
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  .saved-last.fail {
    color: var(--bad);
  }
  .saved-backoff {
    display: flex;
    gap: var(--sp-2);
    color: var(--warn);
    font-size: var(--fs-sm);
  }
  .saved-meta,
  .saved-next,
  .saved-last,
  .saved-backoff > span {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  /* no-hidden-text (D1, D3): Profile > Stored resumes. A long file name clips to one line through
     hud-clamp (hover and focus show it), and the list never grows past the panel. ul.ps-files beats
     the scoped sources sheet's .ps-files by specificity. */
  ul.ps-files {
    grid-template-columns: minmax(0, 1fr);
  }
  .ps-file > hud-clamp.ps-file-name {
    flex: 0 1 auto;
    min-width: 0;
    font-weight: var(--fw-strong);
  }
  .saved-confirm {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
    flex-basis: 100%;
  }
  .saved-edit {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sp-3);
  }
  .saved-edit > div {
    min-width: 160px;
  }

  /* portals */
  .portals-bar {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-3);
    align-items: flex-end;
    margin-bottom: var(--sp-3);
  }
  .portals-bar > :first-child {
    flex: 1 1 280px;
  }
  .portals-bar label {
    margin-top: 0;
  }
  .portal-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: var(--sp-2);
  }
  .portal-row {
    display: grid;
    align-content: start;
    gap: var(--sp-1);
    padding: var(--sp-2) var(--sp-3);
    border: var(--border);
    border-radius: var(--radius);
    font-size: var(--fs-sm);
  }
  /* Enabled cards keep the neutral border: the switch and the Feed / Link only tag show the state
     (audit round 4, S13). */
  .portal-access,
  .portal-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
    color: var(--muted);
  }
  .portal-meta a {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    min-height: var(--target-min);
  }
  .pa {
    padding: 0 var(--sp-1);
    border-radius: var(--radius-sm);
    background: var(--panel-2);
    color: var(--text);
  }
  .pa.feed {
    color: var(--ok);
  }
  .portal-status.ok {
    color: var(--ok);
  }
  .portal-status.fail {
    color: var(--bad);
  }
  .portal-note {
    color: var(--muted);
  }
  .portal-status.warn {
    color: var(--warn);
  }

  /* job-index: Companies (Add company, its confirm card, Refresh, the row actions) */
  .company-add {
    display: grid;
    gap: var(--sp-1);
    margin-bottom: var(--sp-3);
  }
  .company-add .field-label {
    margin-top: 0;
  }
  .company-add-row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  .company-add-row .field-input {
    flex: 1 1 240px;
    min-width: 0;
  }
  .company-add .hint {
    margin: 0;
  }
  .company-confirm {
    display: grid;
    gap: var(--sp-2);
    margin-bottom: var(--sp-3);
    padding: var(--sp-3);
    border: var(--border);
    border-left: 3px solid var(--accent);
    border-radius: var(--radius);
    background: var(--panel-2);
  }
  .company-confirm:focus-visible {
    outline: 2px solid var(--focus, var(--accent));
    outline-offset: 2px;
  }
  .company-confirm p {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .company-confirm a {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
  }
  .company-confirm .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  .companies-refresh {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
    margin-bottom: var(--sp-3);
  }
  /* job-index phase E: Settings → Job sources → Aggregators. */
  .agg-place {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sp-2);
    margin-bottom: var(--sp-3);
  }
  .agg-list {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr));
    gap: var(--sp-3);
  }
  .agg-card {
    display: grid;
    /* no-hidden-text (D3): the card never grows past its column for an unbroken URL or address. */
    grid-template-columns: minmax(0, 1fr);
    gap: var(--sp-2);
    padding: var(--sp-3);
    border: var(--border);
    border-radius: var(--radius);
    background: var(--panel-2);
    min-width: 0;
  }
  .agg-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--sp-2);
  }
  .agg-head h3 {
    margin: 0;
    font-size: var(--fs-md);
  }
  .agg-signup,
  .agg-attr {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    min-height: var(--target-min);
    font-size: var(--fs-sm);
  }
  .agg-status,
  .agg-result {
    margin: 0;
    font-size: var(--fs-sm);
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .agg-status.tone-none {
    color: var(--muted);
  }
  .agg-status.tone-ok,
  .agg-result {
    color: var(--ok);
  }
  .agg-status.tone-warn {
    color: var(--warn);
  }
  .agg-status.tone-fail {
    color: var(--bad);
  }
  .agg-confirm {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
    font-size: var(--fs-sm);
  }
  .agg-fields {
    display: grid;
    gap: var(--sp-2);
  }
  .agg-fields .field-input {
    width: 100%;
    box-sizing: border-box;
  }
  .agg-actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  .companies-refresh .interval {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sp-2);
  }
  .companies-refresh .interval sl-select {
    width: 8rem;
  }
  .companies-refresh .note {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  .company-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: var(--sp-1);
  }
  .company-row .portal-status {
    overflow-wrap: anywhere;
  }

  /* profile */
  .profile-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
    margin-bottom: var(--sp-4);
  }
  /* final-lows 8: in place of the link to Resumes when nothing is stale. */
  .profile-bar .up-to-date {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    color: var(--muted);
  }
  .profile-bar .up-to-date sl-icon {
    color: var(--ok);
  }
  .pgroup + .pgroup {
    margin-top: var(--sp-4);
  }
  .pgroup .sub {
    margin-bottom: var(--sp-2);
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  .pitem {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: var(--sp-2) var(--sp-3);
    align-items: start;
    padding: var(--sp-2) 0;
    border-bottom: var(--border);
  }
  /* A bullet's toolbar (Edit, Pin, priority, move, Delete) sits under its text, so the text keeps
     the column's width at 1440 and 1024 (audit N8). */
  .pitem.bullet {
    grid-template-columns: minmax(0, 1fr);
  }
  .pitem.pinned .ptext {
    color: var(--accent);
  }
  .pactions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
    align-items: center;
  }
  .pitem.bullet .pactions hud-confirm-delete,
  .pitem .pactions > hud-confirm-delete {
    margin-left: auto;
  }
  /* profile-add-delete: a section's inline Add form spans the item grid. */
  .pitem.add-form {
    grid-template-columns: minmax(0, 1fr);
    margin-top: var(--sp-2);
    padding-top: var(--sp-3);
    border-top: 1px solid var(--line);
  }
  .pactions input[type='number'] {
    width: 64px;
    min-height: var(--ctl-sm);
  }
  .pitem textarea,
  .pitem .editor {
    grid-column: 1 / -1;
  }
  .editor {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  @media (max-width: 1279px) {
    .pitem {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  /* connections */
  .state {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-bottom: var(--sp-2);
  }
  .dot {
    width: var(--sp-2);
    height: var(--sp-2);
    border-radius: var(--radius-pill);
    background: var(--muted);
  }
  .dot.on {
    background: var(--ok);
  }

  /* Resume defaults (add-resume-build-options) */
  .resume-defaults {
    display: grid;
    /* no-hidden-text (D3): the column never grows past the panel (page limit buttons, hint). */
    grid-template-columns: minmax(0, 1fr);
    gap: var(--sp-4);
    max-width: 52rem;
  }
  .resume-defaults .rd-row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
    gap: var(--sp-3);
  }
  .resume-defaults .rd-group {
    display: grid;
    gap: var(--sp-2);
    margin: 0;
  }
  .resume-defaults .rd-group sl-switch,
  .resume-defaults .rd-group sl-checkbox {
    min-height: 24px;
  }
  .resume-defaults .rd-confirm {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
  }
  .resume-defaults sl-radio-group::part(form-control-input),
  .resume-defaults sl-radio-group::part(button-group__base) {
    flex-wrap: wrap;
  }
`;
