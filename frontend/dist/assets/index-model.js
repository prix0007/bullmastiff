import{U as ue,ai as fe,q as re,a2 as ge,aS as H,cB as x,ax as M,c as g,b as m,a1 as N,d as Y,n as C,t as D,i as F,W as k,A as l,e as n,cC as me,D as u,al as ve,r as d,g as ae,o as ye,s as ie,V as be,N as we,O as $e}from"./app.js";import"./hud-busy-button.js";import"./hud-browser-permission.js";const mt=re`
  ${ue}
  ${fe}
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
`,xe={work_regions:[],hide_ineligible:!0,posted_within:"any",salary_required:!1,work_modes:[],employment_types:[],visa_sponsorship:!1,must_have_keywords:[],exclude_keywords:[],sources:[]};function T(e){const t={...e};for(const[s,r]of Object.entries(xe))t[s]===void 0&&(t[s]=Array.isArray(r)?[...r]:r);return t}function ke(e,t,s,r){const a=new Set(e);s?a.add(t):a.delete(t);const i=o=>{const p=r.indexOf(o);return p<0?r.length:p};return[...a].sort((o,p)=>i(o)-i(p))}function _e(e){return!e?.codes.length||!e.place?"":e.basis==="profile_location"?`your profile location (${e.place})`:e.basis==="recent_role"?`your most recent role’s location (${e.place})`:""}function Ee(e,t,s){if(!e.length)return"";const r=e.map(t).join(", "),a=_e(s);return a?`From ${a}: ${r}. Pick countries or regions here to change it.`:`Inferred from your locations: ${r}`}const Se={skill_coverage:"Skill coverage",must_have_coverage:"Must-have coverage",seniority_fit:"Seniority fit",title_similarity:"Title similarity",location_fit:"Location / remote fit",recency:"Recency",company_preference:"Watchlist / company",source_quality:"Source quality"},j={locations:{key:"locations",what:"location",max:20,maxLen:60},titles:{key:"exclude_title_words",what:"title word",max:30,maxLen:40},companies:{key:"exclude_companies",what:"company",max:50,maxLen:80},must:{key:"must_have_keywords",what:"keyword",max:20,maxLen:40},exclude:{key:"exclude_keywords",what:"keyword",max:30,maxLen:40}};function Ce(e){return e.remote_only?"remote_only":e.remote_ok?"remote_ok":"onsite"}function Le(e,t){return{...e,remote_ok:t!=="onsite",remote_only:t==="remote_only"}}function Ae(e,t,s){const r=j[s],a=t.replace(/,/g," ").split(/\s+/).filter(Boolean).join(" ");return a?a.length>r.maxLen?{list:[...e],error:`Each ${r.what} can be at most ${r.maxLen} characters.`}:e.some(i=>i.toLowerCase()===a.toLowerCase())?{list:[...e],duplicate:a}:e.length>=r.max?{list:[...e],error:`At most ${r.max} entries.`}:{list:[...e,a],added:a}:{list:[...e]}}function K(e,t,s){if(e.seniority_min&&e.seniority_max&&t.indexOf(e.seniority_min)>t.indexOf(e.seniority_max))return["seniority_min",`"From" (${e.seniority_min}) is above "To" (${e.seniority_max}). Pick a lower From or a higher To.`];const r=s.trim();if(r&&!(/^\d+$/.test(r)&&Number(r)>=1&&Number(r)<=1e9))return["salary_floor.amount","Enter a yearly amount in whole units (above 0), or leave it empty for no floor."];if(Object.values(e.weights).every(i=>Number(i)===0))return["weights","At least one weight must be above 0."];const a=e.rerank;if(a){if(!(Number.isInteger(a.top_n)&&Number(a.top_n)>=2&&Number(a.top_n)<=50))return["rerank.top_n","Rerank between 2 and 50 listings."];if(!(Number.isInteger(a.daily_cap)&&Number(a.daily_cap)>=1&&Number(a.daily_cap)<=500))return["rerank.daily_cap","Allow between 1 and 500 rerank requests a day."]}return null}const _=e=>JSON.parse(JSON.stringify(e)),Re=(e,t)=>JSON.stringify(e)===JSON.stringify(t);function Oe(e,t,s){const r=_(s);for(const i of new Set([...Object.keys(e),...Object.keys(t)]))i!=="weights"&&(Re(e[i],t[i])||(e[i]===void 0?delete r[i]:r[i]=_(e[i])));const a={...r.weights};for(const i of new Set([...Object.keys(e.weights??{}),...Object.keys(t.weights??{})]))e.weights?.[i]!==t.weights?.[i]&&(e.weights?.[i]===void 0?delete a[i]:a[i]=e.weights[i]);return r.weights=a,r}function U(e,t){return!!e&&JSON.stringify(e)!==JSON.stringify(t)}function Ne(e){return e.saving?"Saving…":e.dirty?"Unsaved changes":e.savedFlag?"Saved":"Nothing filtered yet"}function Pe(e){return e==="remote_only"||e==="remote_ok"?"remote":e==="locations"?"locations":e==="exclude_title_words"?"titles":e==="exclude_companies"?"companies":e==="seniority_min"||e==="seniority_max"?"seniority":e.startsWith("salary_floor")?"salary":e==="weights"||e.startsWith("weights.")?"weights":e.startsWith("rerank")?"rerank":e.startsWith("work_regions")||e==="hide_ineligible"?"regions":e==="posted_within"?"posted":e.startsWith("work_modes")?"workmodes":e.startsWith("employment_types")?"employment":e==="salary_required"?"salary":e==="visa_sponsorship"?"visa":e.startsWith("must_have_keywords")?"must":e.startsWith("exclude_keywords")?"exclude":e.startsWith("sources")?"sources":null}function Te(e,t=Date.now()){const s=Number(e.labelled)||0,r=Number(e.min_events)||30,a=s<r?`${s} of ${r} events`:`${s} events (${r} needed)`,i=e.in_use==="learned",o=i?"Using your learned taste":s<r?"Not enough events yet":"Using your weights",p=e.decision;let v;if(p){const $=p.used&&!e.use_learned?" Switched off below, so your weights rank.":"";v=`${p.reason}${$} Last retrain ${ge(p.trained_ms,t)}.`}else{const $=r-s;v=`Not retrained yet. ${$>0?`${H($,"more event")} needed before a learned model is tried.`:"Retrain now to see whether a learned model beats your weights."}`}return{signals:`Learned from ${H(s,"event")}`,count:a,valueNow:Math.min(s,r),valueMax:r,pct:Math.min(100,s/r*100),state:o,learned:i,decision:v}}function je(e,t){if(!e)return"Off: your weights always rank, whatever the model learns.";const s="On: a learned model ranks only after it beats your weights by 0.03 AUC.";return t?t.in_use==="learned"?`${s} Now: the learned model.`:`${s} Now: your weights.`:s}const qe=500;class De{constructor(){this.status=x(null),this.loadError=x(""),this.loading=x(!1),this.error=x(null),this.note=x(""),this.live=x(""),this.retraining=x(!1),this.elapsedMs=x(0),this.saving=x(null),this.focus=x(null),this.ctrl=null,this.inFlight=!1,this.gen=0,typeof window<"u"&&M(()=>{this.gen++,this.ctrl?.abort(),this.ctrl=null,this.retraining.set(!1),this.error.set(null),this.note.set("");const t=this.inFlight;this.inFlight=!1,this.loading.set(!1),(this.status.get()!==null||this.loadError.get()||t)&&(this.status.set(null),this.load())})}requestFocus(t){this.focus.set(t),setTimeout(()=>{this.focus.get()===t&&this.focus.set(null)},250)}say(t){this.live.set(""),setTimeout(()=>this.live.set(t),30),g(t)}async load(){if(this.inFlight)return;const t=this.gen;this.inFlight=!0,this.loading.set(!0);try{const s=await m.learning.status();if(t!==this.gen)return;this.status.set(s),this.loadError.set("")}catch(s){if(t!==this.gen)return;this.loadError.set(s instanceof Error?s.message:String(s))}finally{t===this.gen&&(this.inFlight=!1,this.loading.set(!1))}}async setUseLearned(t){if(this.saving.get()===null){this.saving.set(t),this.error.set(null);try{const s=await m.learning.settings({use_learned:t});this.status.set(s),this.say(t?s.in_use==="learned"?"Learned ranking on: it ranks your next searches.":"Learned ranking on: it will rank your searches once a retrain passes the check.":"Learned ranking off: Your weights will rank your next searches."),N("settings:learning-switched")}catch(s){this.error.set({message:`Couldn't ${t?"turn on":"turn off"} learned ranking: ${s instanceof Error?s.message:String(s)}`,retry:()=>{this.setUseLearned(t)}}),this.requestFocus("retry")}finally{this.saving.set(null)}}}async retrain(){if(this.ctrl)return;const t=new AbortController;this.ctrl=t;const s=Date.now();this.elapsedMs.set(0),this.retraining.set(!0),this.error.set(null),this.note.set(""),g("Retraining from your feedback…");const r=setInterval(()=>this.elapsedMs.set(Date.now()-s),qe);try{const a=await m.learning.retrain({signal:t.signal});if(t.signal.aborted)return;this.status.set(a),this.say(a.decision?.reason??"Retrained."),N("settings:retrained")}catch(a){if(t.signal.aborted||Y(a))return;this.error.set({message:`Retrain failed: ${a instanceof Error?a.message:String(a)}. Your current ranking stays.`,retry:()=>{this.retrain()}}),this.requestFocus("retry")}finally{clearInterval(r),this.ctrl===t&&(this.ctrl=null),this.retraining.set(!1)}}cancel(){this.ctrl&&(this.ctrl.abort(),this.ctrl=null,this.retraining.set(!1),this.note.set("Retrain cancelled. The ranking in use did not change; the server may still finish it, and the panel shows the result next time it opens."),g("Retrain cancelled"),this.requestFocus("retrain"),N("settings:retrain-cancelled"))}}const f=new De;var Fe=Object.defineProperty,Ie=Object.getOwnPropertyDescriptor,ne=(e,t,s,r)=>{for(var a=r>1?void 0:r?Ie(t,s):t,i=e.length-1,o;i>=0;i--)(o=e[i])&&(a=(r?o(t,s,a):o(a))||a);return r&&a&&Fe(t,s,a),a};let G=class extends F{constructor(){super(...arguments),this.active=!1,this.status=new k(this,f.status),this.loadError=new k(this,f.loadError),this.loading=new k(this,f.loading),this.error=new k(this,f.error),this.note=new k(this,f.note),this.liveText=new k(this,f.live),this.retraining=new k(this,f.retraining),this.elapsed=new k(this,f.elapsedMs),this.saving=new k(this,f.saving),this.focusReq=new k(this,f.focus)}createRenderRoot(){return this}willUpdate(e){e.has("active")&&this.active&&f.load()}updated(){const e=this.focusReq.value;!this.active||!e||(f.focus.set(null),e==="retry"?this.querySelector('[data-testid="learning-error"]')?.focusRetry?.():this.querySelector('[data-testid="learning-retrain"]')?.focus())}retrainClick(){this.retraining.value||f.retrain()}render(){if(!this.active)return l;const e=this.status.value,t=e?Te(e):null,s=this.retraining.value,r=this.saving.value,a=r??!!e?.use_learned,i=this.error.value;if(!e&&this.loadError.value&&!this.loading.value)return n`<section class="panel learning" aria-labelledby="h-learning" data-testid="learning-panel">
        <h2 id="h-learning">Learning from your feedback</h2>
        <hud-error variant="block" data-testid="learning-load-error" heading="Couldn't load what the ranking learned" message=${this.loadError.value} @hud-retry=${()=>{f.load()}}></hud-error>
      </section>`;const o=!e;return n`<section class="panel learning" aria-labelledby="h-learning" data-testid="learning-panel" aria-busy=${o?"true":"false"}>
      <h2 id="h-learning">Learning from your feedback</h2>
      <div class="learning-head">
        ${o?n`<span class="learning-state loading" data-testid="learning-loading" role="status" aria-busy="true"><span class="spin" aria-hidden="true"></span>Loading what the ranking learned…</span>`:n`<hud-chip class="learning-state" tone=${t?.learned?"ok":"neutral"} data-testid="learning-state">${t?.state??""}</hud-chip>`}
        <span class="note" data-testid="learning-signals">${t?.signals??""}</span>
      </div>
      <p class="hint" id="learning-what">
        Save, Dismiss, builds and Pipeline moves teach the ranking what you like.<hud-info-tip
          label="About learning"
          text="Save, Dismiss, builds and moving an application to Applied, Interview or Offer teach the ranking what you like (a rejection is the employer's call, so it is not counted). A model learned from them ranks your searches only when it beats your weights on your newest feedback by 0.03 AUC or more; otherwise your weights stay. It only reorders listings that pass your hard filters, and never changes your profile or resumes."
        ></hud-info-tip>
      </p>
      <div class="learning-progress" data-tutorial="learning-progress">
        <div
          class="learning-track"
          data-testid="learning-progress"
          role="progressbar"
          aria-label="Labelled events towards a learned model"
          aria-valuemin="0"
          aria-valuemax=${t?.valueMax??30}
          aria-valuenow=${t?.valueNow??0}
          aria-valuetext=${t?.count??l}
        >
          <span style=${me({width:`${Math.round(t?.pct??0)}%`})}></span>
        </div>
        <span class="note" data-testid="learning-count">${t?.count??""}</span>
      </div>
      <p class="learning-decision" data-testid="learning-decision">${t?.decision??""}</p>
      <sl-switch
        id="learning-use"
        data-testid="learning-use"
        data-tutorial="learning-use"
        aria-busy=${r!==null?"true":"false"}
        .checked=${u(a)}
        .disabled=${!e}
        @sl-change=${p=>{f.setUseLearned(p.currentTarget.checked),this.requestUpdate()}}
        >Use learned ranking when it passes the check
        <span slot="help-text" id="learning-use-hint" data-testid="learning-use-hint">${je(a,e)}</span>
      </sl-switch>
      <div class="actions">
        <button
          type="button"
          class="btn"
          data-testid="learning-retrain"
          data-tutorial="learning-retrain"
          aria-busy=${s?"true":"false"}
          aria-disabled=${s?"true":"false"}
          ?disabled=${o}
          @click=${()=>this.retrainClick()}
        >
          ${s?n`<span class="spin" aria-hidden="true"></span>Retraining… ${ve(this.elapsed.value)}`:n`<sl-icon name="arrow-repeat" aria-hidden="true"></sl-icon>Retrain now`}
        </button>
        <button type="button" class="btn ghost" data-testid="learning-cancel" data-tutorial="learning-cancel" aria-label="Cancel the retrain" ?hidden=${!s} @click=${()=>f.cancel()}>Cancel</button>
      </div>
      ${i?n`<hud-error
            variant="banner"
            data-testid="learning-error"
            retry-testid="learning-error-retry"
            heading=${i.message}
            @hud-retry=${()=>{f.error.set(null),i.retry()}}
            @hud-dismiss=${()=>f.error.set(null)}
          ></hud-error>`:l}
      <p class="note" data-testid="learning-note" role="status">${this.note.value}</p>
      <div class="sr-only" data-testid="learning-live" role="status" aria-live="polite">${this.liveText.value}</div>
    </section>`}};ne([C({type:Boolean})],G.prototype,"active",2);G=ne([D("hud-settings-learning")],G);const q=["gender","race","hispanic_latino","veteran","disability"],Ue={gender:"Gender",race:"Race",hispanic_latino:"Hispanic or Latino",veteran:"Veteran status",disability:"Disability status"},oe=60,le=80;function W(e){return JSON.parse(JSON.stringify(e))}function V(e,t){return JSON.stringify(e)!==JSON.stringify(t)}function ze(e){const t=e.trim();if(!t)return"Write an answer, or leave it not set.";if(/[\n\r\u0000-\u001f\u007f]/.test(t))return"Keep it to one line.";if([...t].length>oe)return"Keep it to 60 characters or fewer.";const s=t.toLowerCase();return t.includes("@")||s.includes("://")||s.includes("www.")?"Leave out links and email addresses.":null}function Be(e){const t=e.trim();return t?/[\u0000-\u001f\u007f]/.test(t)||[...t].length>le?"Keep it to 80 characters or fewer, on one line.":null:"Type the option exactly as the site shows it."}function Me(e){const t={};for(const s of["notice_period","salary_expectation"]){const r=e[s];if(r!==null){const a=ze(r);a&&(t[s]=a)}}for(const s of q){const r=e.eeo[s];if(r&&typeof r=="object"){const a=Be(r.label);a&&(t[`eeo.${s}`]=a)}}return t}function We(e){const t=e?.errors;if(!Array.isArray(t))return{};const s={};for(const r of t){const a=r;typeof a.field=="string"&&typeof a.message=="string"&&!(a.field in s)&&(s[a.field]=a.message)}return s}function Je(e){return e===null?"":e==="decline"?"decline":"label"}function He(e,t){return e==="decline"?"decline":e==="label"?{label:t}:null}function Ye(e){return e===null?"unset":e?"yes":"no"}function Ge(e){return e==="yes"?!0:e==="no"?!1:null}function Ke(e){return e.trim()?e:null}const Ve="Let Claude fill every field? You still review and submit.",de=["Qualification questions, only with a quote from your profile","Consent boxes such as privacy notices","Self-identification: your saved choice, else the decline option"],pe=["Background checks and legal attestations stay with you","Nothing is sent until you press Submit"];function Xe(e){return e?{enabled:!0,confirm:!0}:{enabled:!1}}var Qe=Object.defineProperty,Ze=Object.getOwnPropertyDescriptor,E=(e,t,s,r)=>{for(var a=r>1?void 0:r?Ze(t,s):t,i=e.length-1,o;i>=0;i--)(o=e[i])&&(a=(r?o(t,s,a):o(a))||a);return r&&a&&Qe(t,s,a),a};const et="Used only by Auto-apply, and only for these questions. Never guessed.";let b=class extends F{constructor(){super(...arguments),this.active=!1,this.saved=null,this.draft=null,this.labels={gender:"",race:"",hispanic_latino:"",veteran:"",disability:""},this.loadError="",this.loading=!1,this.errors={},this.saveError=null,this.justSaved=!1,this.offSandbox=null,this.gen=0,this.saveAction=async e=>{const t=this.draft;if(!t)return null;this.saveError=null;const s=Me(t);if(Object.keys(s).length)return this.errors=s,await this.focusFirstError(),null;try{return await m.apply.saveDefaults(t,{signal:e})}catch(r){if(r instanceof ae&&r.code==="invalid_defaults"){const a=We(r.body);if(Object.keys(a).length)return this.errors=a,await this.focusFirstError(),null}throw r}}}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),this.offSandbox=M(()=>{this.gen++,this.saved=null,this.draft=null,this.errors={},this.saveError=null,this.active&&this.load()})}disconnectedCallback(){super.disconnectedCallback(),this.offSandbox?.(),this.offSandbox=null}willUpdate(e){e.has("active")&&this.active&&(!this.draft||!V(this.draft,this.saved))&&this.load()}async load(){const e=++this.gen;this.loading=!0,this.loadError="";try{const t=await m.apply.defaults();if(e!==this.gen)return;this.saved=t,this.draft=W(t);const s={...this.labels};for(const r of q){const a=t.eeo[r];a&&typeof a=="object"&&(s[r]=a.label)}this.labels=s,this.errors={}}catch(t){if(e!==this.gen)return;this.loadError=t instanceof Error?t.message:String(t)}finally{e===this.gen&&(this.loading=!1)}}edit(e,t){if(!this.draft)return;const s=W(this.draft);if(e(s),this.draft=s,this.justSaved=!1,t&&t in this.errors){const r={...this.errors};delete r[t],this.errors=r}}onSaved(e){e.detail&&(this.saved=e.detail,this.draft=W(e.detail),this.errors={},this.saveError=null,this.justSaved=!0,g("Application answers saved."))}onSaveFailed(e){const t=e.detail;this.saveError=t instanceof Error&&t.message?t.message:"Not saved."}async retrySave(){await this.updateComplete,this.querySelector('[data-testid="apply-answers-save"]')?.run?.()}async focusFirstError(){await this.updateComplete;const e=Object.keys(this.errors)[0];if(!e)return;const t=e==="notice_period"?"apply-notice":e==="salary_expectation"?"apply-salary":e.startsWith("eeo.")?`apply-eeo-${e.slice(4)}-label`:"";if(e.startsWith("eeo.")){const s=this.querySelector('[data-testid="apply-answers-eeo"]');s&&(s.open=!0),await this.updateComplete}(t?this.querySelector(`#${t}`):null)?.focus()}yesNo(e,t,s,r){return n`<sl-radio-group
      id=${e}
      data-testid=${e}
      label=${t}
      name=${e}
      .value=${u(Ye(s))}
      @sl-change=${a=>r(Ge(a.target.value))}
    >
      <sl-radio value="yes">Yes</sl-radio>
      <sl-radio value="no">No</sl-radio>
      <sl-radio value="unset">Not set</sl-radio>
    </sl-radio-group>`}text(e,t,s,r,a){const i=this.draft,o=this.errors[t],p=o?`${e}-help ${e}-error`:`${e}-help`;return n`<div class="field">
      <label class="field-label" for=${e}>${s} <span class="opt">(optional)</span></label>
      <input
        id=${e}
        class="field-input"
        data-testid=${e}
        maxlength=${oe}
        autocomplete="off"
        placeholder=${a}
        aria-invalid=${o?"true":"false"}
        aria-describedby=${p}
        .value=${u(i[t]??"")}
        @input=${v=>{const $=v.target.value;this.edit(P=>P[t]=Ke($),t)}}
      />
      <p class="field-help" id="${e}-help">${r}</p>
      ${o?n`<p class="field-error" id="${e}-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${o}</p>`:l}
    </div>`}eeo(e){const t=this.draft,s=Je(t.eeo[e]),r=`apply-eeo-${e}`,a=`eeo.${e}`,i=this.errors[a];return n`<div class="field">
      <sl-select
        id=${r}
        data-testid=${r}
        hoist
        label=${Ue[e]}
        .value=${u(s)}
        placeholder="Not set"
        @sl-change=${o=>{const p=o.target.value;this.edit(v=>v.eeo[e]=He(p,this.labels[e]),a)}}
      >
        <sl-option value="">Not set</sl-option>
        <sl-option value="decline">Decline to self-identify</sl-option>
        <sl-option value="label">Use this answer</sl-option>
      </sl-select>
      ${s==="label"?n`<label class="field-label" for="${r}-label">The answer, exactly as the form shows it</label>
            <input
              id="${r}-label"
              class="field-input"
              data-testid="${r}-label"
              maxlength=${le}
              autocomplete="off"
              aria-invalid=${i?"true":"false"}
              aria-describedby=${i?`${r}-error`:l}
              .value=${u(this.labels[e])}
              @input=${o=>{const p=o.target.value;this.labels={...this.labels,[e]:p},this.edit(v=>v.eeo[e]={label:p},a)}}
            />
            ${i?n`<p class="field-error" id="${r}-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${i}</p>`:l}`:l}
    </div>`}render(){if(!this.active)return l;const e=n`<h2 id="h-apply-answers">Application answers</h2>`;if(!this.draft)return n`<section class="panel" aria-labelledby="h-apply-answers" data-testid="apply-answers" aria-busy=${this.loading?"true":"false"}>
        ${e}
        ${this.loadError&&!this.loading?n`<hud-error variant="block" data-testid="apply-answers-load-error" heading="Couldn't load your application answers" message=${this.loadError} @hud-retry=${()=>{this.load()}}></hud-error>`:n`<hud-state kind="loading" heading="Loading your application answers…"></hud-state>`}
      </section>`;const t=this.draft,s=V(t,this.saved),r=q.filter(a=>t.eeo[a]!==null).length;return n`<section class="panel" aria-labelledby="h-apply-answers" data-testid="apply-answers">
      ${e}
      <p class="hint" id="apply-answers-help">${et}</p>
      <div class="apply-answers-fields">
      ${this.yesNo("apply-work-authorized","Authorised to work where the job is",t.work_authorized,a=>this.edit(i=>i.work_authorized=a))}
      ${this.yesNo("apply-needs-sponsorship","Need visa sponsorship",t.needs_sponsorship,a=>this.edit(i=>i.needs_sponsorship=a))}
      ${this.text("apply-notice","notice_period","Notice period",'One line, for example "4 weeks".',"4 weeks")}
      ${this.text("apply-salary","salary_expectation","Salary expectation",'One line, for example "EUR 70,000 per year".',"EUR 70,000 per year")}
      <details class="disclosure" data-testid="apply-answers-eeo" ?open=${r>0||q.some(a=>`eeo.${a}`in this.errors)}>
        <summary>Voluntary self-identification${r?` (${r} set)`:""}</summary>
        <p class="hint">
          Left for you on every form unless you choose here.<hud-info-tip
            label="About self-identification"
            text="Left for you on every form unless you choose here. Bullmastiff never infers these from your profile or name."
          ></hud-info-tip>
        </p>
        ${q.map(a=>this.eeo(a))}
      </details>
      </div>
      ${this.saveError?n`<hud-error variant="banner" no-dismiss data-testid="apply-answers-error" heading="Application answers not saved" message=${this.saveError} @hud-retry=${()=>{this.retrySave()}}></hud-error>`:l}
      <div class="actions">
        <hud-busy-button
          data-testid="apply-answers-save"
          variant="primary"
          label="Save application answers"
          busy-label="Saving…"
          no-inline-error
          ?disabled=${!s}
          .action=${this.saveAction}
          @hud-done=${a=>this.onSaved(a)}
          @hud-error=${a=>this.onSaveFailed(a)}
        ></hud-busy-button>
        <span class="note ${this.justSaved&&!s?"ok":""}" role="status" data-testid="apply-answers-state">${s?"Unsaved changes":this.justSaved?"Saved":""}</span>
      </div>
    </section>`}};E([C({type:Boolean})],b.prototype,"active",2);E([d()],b.prototype,"saved",2);E([d()],b.prototype,"draft",2);E([d()],b.prototype,"labels",2);E([d()],b.prototype,"loadError",2);E([d()],b.prototype,"loading",2);E([d()],b.prototype,"errors",2);E([d()],b.prototype,"saveError",2);E([d()],b.prototype,"justSaved",2);b=E([D("hud-apply-answers")],b);var tt=Object.defineProperty,st=Object.getOwnPropertyDescriptor,O=(e,t,s,r)=>{for(var a=r>1?void 0:r?st(t,s):t,i=e.length-1,o;i>=0;i--)(o=e[i])&&(a=(r?o(t,s,a):o(a))||a);return r&&a&&tt(t,s,a),a};const rt=`When on, Claude may also fill: ${de.join("; ")}. ${pe.join(". ")}. Every such field is marked on the review card so you can change it.`;let R=class extends F{constructor(){super(...arguments),this.active=!1,this.doc=null,this.confirming=!1,this.busy=!1,this.error="",this.loadError="",this.offSandbox=null,this.gen=0}createRenderRoot(){return this}connectedCallback(){super.connectedCallback(),this.offSandbox=M(()=>{this.gen++,this.doc=null,this.confirming=!1,this.active&&this.load()})}disconnectedCallback(){super.disconnectedCallback(),this.offSandbox?.(),this.offSandbox=null}willUpdate(e){e.has("active")&&this.active&&this.load()}async load(){const e=++this.gen;this.loadError="";try{const t=await m.apply.fillAll();e===this.gen&&(this.doc=t)}catch(t){e===this.gen&&(this.loadError=t instanceof Error?t.message:String(t))}}async save(e){this.busy=!0,this.error="";try{this.doc=await m.apply.saveFillAll(Xe(e)),this.confirming=!1,g(e?"Claude may now fill every field. You still review and submit.":"Claude fills only what it is sure of."),await this.updateComplete,this.querySelector('[data-testid="fill-all-switch"]')?.focus()}catch(t){this.error=t instanceof Error?t.message:String(t)}finally{this.busy=!1}}onToggle(e){const t=e.currentTarget;t.checked?(t.checked=!1,this.confirming=!0,this.updateComplete.then(()=>this.querySelector('[data-testid="fill-all-confirm-cancel"]')?.focus())):this.save(!1)}render(){if(!this.active)return l;const e=n`<h2 id="h-fill-all">Let Claude fill every field</h2>`;if(!this.doc)return n`<section class="panel" aria-labelledby="h-fill-all" data-testid="fill-all" aria-busy=${this.loadError?"false":"true"}>
        ${e}
        ${this.loadError?n`<hud-error variant="block" heading="Couldn't load this setting" message=${this.loadError} @hud-retry=${()=>{this.load()}}></hud-error>`:n`<hud-state kind="loading" heading="Loading…"></hud-state>`}
      </section>`;const t=this.doc.enabled;return n`<section class="panel" aria-labelledby="h-fill-all" data-testid="fill-all">
      ${e}
      <p class="hint" id="fill-all-help">
        Off: Claude leaves qualification, consent and self-identification to you.<hud-info-tip label="What this setting covers" text=${rt}></hud-info-tip>
      </p>
      <sl-switch
        data-testid="fill-all-switch"
        aria-describedby="fill-all-help"
        aria-busy=${this.busy?"true":"false"}
        .checked=${t}
        ?disabled=${this.busy||this.confirming}
        @sl-change=${s=>this.onToggle(s)}
        >${t?"On: Claude fills every field it can back up":"Off"}</sl-switch
      >
      ${this.confirming?n`<div class="confirm-row" role="group" aria-labelledby="fill-all-q" data-testid="fill-all-confirm">
            <p class="q" id="fill-all-q"><strong>${Ve}</strong></p>
            <ul class="fill-all-list">
              ${de.map(s=>n`<li>${s}</li>`)}
              ${pe.map(s=>n`<li class="never">${s}</li>`)}
            </ul>
            <div class="actions">
              <button type="button" class="btn ghost" data-testid="fill-all-confirm-cancel" ?disabled=${this.busy} @click=${()=>{this.confirming=!1,this.updateComplete.then(()=>this.querySelector('[data-testid="fill-all-switch"]')?.focus())}}>Cancel</button>
              <button type="button" class="btn warning solid" data-testid="fill-all-confirm-on" aria-busy=${this.busy?"true":"false"} ?disabled=${this.busy} @click=${()=>{this.save(!0)}}>
                ${this.busy?n`<span class="spin" aria-hidden="true"></span>Turning on…`:"Turn it on"}
              </button>
            </div>
          </div>`:l}
      ${this.error?n`<hud-error variant="banner" no-dismiss data-testid="fill-all-error" heading="Setting not saved" message=${this.error} @hud-retry=${()=>{this.save(this.confirming||!t)}}></hud-error>`:l}
    </section>`}};O([C({type:Boolean})],R.prototype,"active",2);O([d()],R.prototype,"doc",2);O([d()],R.prototype,"confirming",2);O([d()],R.prototype,"busy",2);O([d()],R.prototype,"error",2);O([d()],R.prototype,"loadError",2);R=O([D("hud-apply-fill-all")],R);var at=Object.defineProperty,it=Object.getOwnPropertyDescriptor,w=(e,t,s,r)=>{for(var a=r>1?void 0:r?it(t,s):t,i=e.length-1,o;i>=0;i--)(o=e[i])&&(a=(r?o(t,s,a):o(a))||a);return r&&a&&at(t,s,a),a};const vt=re`
  hud-settings-apply-browser {
    display: block;
  }
  hud-settings-apply-browser .ab-list {
    margin: 0 0 var(--sp-3);
    padding: 0;
    border: 0;
    display: grid;
    gap: var(--sp-1);
  }
  hud-settings-apply-browser .ab-list legend {
    padding: 0;
    margin-bottom: var(--sp-1);
    font-weight: var(--fw-strong);
  }
  hud-settings-apply-browser .ab-option label {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    min-block-size: var(--target-min);
    cursor: pointer;
  }
  hud-settings-apply-browser .ab-option input[type='radio'] {
    inline-size: 1.1rem;
    block-size: 1.1rem;
    margin: 0;
    accent-color: var(--accent);
  }
  hud-settings-apply-browser .ab-version {
    color: var(--muted);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
  }
  hud-settings-apply-browser .ab-other {
    display: grid;
    gap: var(--sp-2);
    margin-block: var(--sp-2);
  }
  hud-settings-apply-browser .ab-other .field-input {
    font-family: var(--mono);
    min-inline-size: 0;
  }
`,nt=`Auto-apply opens its own window of this browser, with a separate profile just for job applications. Your everyday browser profile and its sign-ins are never used. Supported: ${ie()}.`,X=e=>e.name;let y=class extends F{constructor(){super(...arguments),this.active=!1,this.doc=null,this.loadError="",this.choosing="",this.chooseError="",this.otherPath="",this.otherError="",this.resetStep=0,this.liveText="",this.testFailed=!1,this.recheck=async e=>{const t=await m.apply.browser({refresh:!0},{signal:e});return this.take(t),this.say(t.found.length?`Found ${t.found.length} browser${t.found.length===1?"":"s"}.`:"No supported browser found."),t},this.test=async e=>{this.testFailed=!1;try{const t=await m.apply.testBrowser({signal:e});return this.say("The browser opened and closed."),t}catch(t){throw this.testFailed=!Y(t),t}},this.reset=async e=>{const t=await m.apply.resetBrowserProfile({signal:e});return this.resetStep=0,g("Auto-apply sign-ins removed."),await this.updateComplete,this.querySelector('[data-testid="apply-browser-reset"]')?.focus(),t}}createRenderRoot(){return this}willUpdate(e){e.has("active")&&this.active&&!this.doc&&this.load()}take(e){this.doc=e,e.selected&&ye.set({name:e.selected.name})}async load(){this.loadError="";try{this.take(await m.apply.browser())}catch(e){if(Y(e))return;this.loadError=e instanceof Error?e.message:String(e)}}say(e){this.liveText="",setTimeout(()=>this.liveText=e,30)}async choose(e,t=!1){if(!this.choosing){this.choosing=e,this.chooseError="",this.otherError="";try{this.take(await m.apply.chooseBrowser(e)),this.say(`Auto-apply uses ${this.doc?.selected?.name??"the chosen browser"}.`),t&&(this.otherPath="")}catch(s){const r=s instanceof Error?s.message:String(s);t?this.otherError=r:this.chooseError=r,this.say(`Not changed: ${r}`)}finally{this.choosing=""}}}async ask(e,t){this.resetStep=e,await this.updateComplete,this.querySelector(t)?.focus()}option(e,t,s,r,a){return n`<div class="ab-option">
      <label>
        <input
          type="radio"
          name="apply-browser"
          data-testid=${t}
          .value=${e.path}
          .checked=${u(s)}
          ?disabled=${r}
          @change=${()=>a?.()}
        /><span>${X(e)}</span>
        ${e.version?n`<span class="ab-version">${e.version}</span>`:l}
      </label>
      ${a?l:n`<hud-info-tip label=${`Where ${X(e)} is`} text=${e.path}></hud-info-tip>`}
      ${this.choosing===e.path?n`<span class="note" role="status"><span class="spin" aria-hidden="true"></span>Saving…</span>`:l}
    </div>`}renderList(e){const t=e.selected?.path??"",s=e.selected&&!e.found.some(a=>a.path===t)?e.selected:null;if(!e.found.length&&!s)return n`<hud-state kind="empty" data-testid="apply-browser-none" heading="No supported browser found" text=${`Install ${ie()}, then Check again.`}></hud-state>`;const r=e.overridden||!!this.choosing;return n`<fieldset class="ab-list" data-testid="apply-browser-list" aria-busy=${this.choosing?"true":"false"} aria-describedby=${this.chooseError?"apply-browser-err":l}>
        <legend>Browser</legend>
        ${s?this.option(s,"apply-browser-option-chosen",!0,r,null):l}
        ${e.found.map((a,i)=>this.option(a,`apply-browser-option-${i}`,t===a.path,r,()=>{this.choose(a.path)}))}
      </fieldset>
      ${this.chooseError?n`<p class="field-error" id="apply-browser-err" data-testid="apply-browser-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.chooseError}</p>`:l}`}renderOther(e){if(e.overridden)return l;const t=!!this.choosing;return n`<details class="disclosure" data-testid="apply-browser-other" ?open=${!!this.otherError}>
      <summary>Use another browser…</summary>
      <form
        class="ab-other"
        @submit=${s=>{s.preventDefault();const r=this.otherPath.trim();if(!r){this.otherError="Enter the browser program's full path.";return}this.choose(r,!0)}}
      >
        <label for="apply-browser-path">Program path<hud-info-tip label="About the program path" text="The program inside the browser's app, for example /Applications/Example.app/Contents/MacOS/Example. It must be a Chromium-family browser, owned by you or the system."></hud-info-tip></label>
        <input
          id="apply-browser-path"
          class="field-input"
          data-testid="apply-browser-path"
          autocomplete="off"
          spellcheck="false"
          .value=${u(this.otherPath)}
          aria-invalid=${this.otherError?"true":"false"}
          aria-describedby=${this.otherError?"apply-browser-path-err":l}
          @input=${s=>this.otherPath=s.target.value}
        />
        ${this.otherError?n`<p class="field-error" id="apply-browser-path-err" data-testid="apply-browser-path-error" role="alert"><sl-icon name="exclamation-circle" aria-hidden="true"></sl-icon>${this.otherError}</p>`:l}
        <div class="actions">
          <button type="submit" class="btn" data-testid="apply-browser-use" aria-busy=${t?"true":"false"} ?disabled=${t}>${t?"Saving…":"Use this browser"}</button>
        </div>
      </form>
    </details>`}renderReset(){if(this.resetStep===0)return n`<button type="button" class="btn danger" data-testid="apply-browser-reset" @click=${()=>{this.ask(1,'[data-testid="apply-browser-reset-next"]')}}>Remove auto-apply sign-ins</button>`;const e=this.resetStep===1;return n`<div class="alert warn" role="group" aria-labelledby="apply-browser-reset-q" data-testid="apply-browser-reset-ask">
      <span id="apply-browser-reset-q">${e?"This signs you out of every job site in the auto-apply window.":"Remove them now? This can't be undone."}</span>
      <div class="actions">
        <button type="button" class="btn ghost" data-testid="apply-browser-reset-keep" @click=${()=>{this.ask(0,'[data-testid="apply-browser-reset"]')}}>Keep</button>
        ${e?n`<button type="button" class="btn danger" data-testid="apply-browser-reset-next" @click=${()=>{this.ask(2,'[data-testid="apply-browser-reset-confirm"] button')}}>Remove sign-ins</button>`:n`<hud-busy-button data-testid="apply-browser-reset-confirm" variant="danger" label="Yes, remove" busy-label="Removing…" .action=${this.reset}></hud-busy-button>`}
      </div>
    </div>`}renderBody(){const e=this.doc;return e?n`${e.overridden?n`<p class="hint" data-testid="apply-browser-override">Set by RESUME_APPLY_BROWSER: ${e.selected?.name??""}.</p>`:l}
      ${this.renderList(e)}
      <div class="actions">
        ${e.selected?n`<hud-busy-button data-testid="apply-browser-test" variant="primary" icon="window" label="Test: open a window" busy-label="Opening…" cancellable .action=${this.test}></hud-busy-button>`:l}
        <hud-busy-button data-testid="apply-browser-recheck" variant=${e.selected?"secondary":"primary"} icon="arrow-clockwise" label="Check again" busy-label="Checking…" .action=${this.recheck}></hud-busy-button>
      </div>
      ${e.selected?n`<hud-browser-permission ?open=${this.testFailed}></hud-browser-permission>`:l}
      ${this.renderOther(e)}
      ${this.renderReset()}`:this.loadError?n`<hud-error variant="block" data-testid="apply-browser-load-error" heading="Couldn't check the browsers" message=${this.loadError} @hud-retry=${()=>{this.load()}}></hud-error>`:n`<hud-state kind="loading" data-testid="apply-browser-loading" heading="Looking for browsers…"></hud-state>`}render(){return n`<section class="panel" data-testid="apply-browser-panel" aria-labelledby="h-apply-browser">
      <h2 id="h-apply-browser">Auto-apply browser<hud-info-tip label="About the auto-apply browser" text=${nt}></hud-info-tip></h2>
      ${this.renderBody()}
      <div class="sr-only" data-testid="apply-browser-live" role="status" aria-live="polite">${this.liveText}</div>
    </section>`}};w([C({type:Boolean})],y.prototype,"active",2);w([d()],y.prototype,"doc",2);w([d()],y.prototype,"loadError",2);w([d()],y.prototype,"choosing",2);w([d()],y.prototype,"chooseError",2);w([d()],y.prototype,"otherPath",2);w([d()],y.prototype,"otherError",2);w([d()],y.prototype,"resetStep",2);w([d()],y.prototype,"liveText",2);w([d()],y.prototype,"testFailed",2);y=w([D("hud-settings-apply-browser")],y);var ot=Object.defineProperty,lt=Object.getOwnPropertyDescriptor,c=(e,t,s,r)=>{for(var a=r>1?void 0:r?lt(t,s):t,i=e.length-1,o;i>=0;i--)(o=e[i])&&(a=(r?o(t,s,a):o(a))||a);return r&&a&&ot(t,s,a),a};const dt=e=>e.charAt(0).toUpperCase()+e.slice(1),J="any",z={locations:{input:"prefs-location-input",list:"prefs-locations",testList:"prefs-locations",label:"Locations",hint:"prefs-location-hint",placeholder:"e.g. Bengaluru",listLabel:"Locations"},titles:{input:"prefs-title-input",list:"prefs-titles",testList:"prefs-titles",label:"Exclude titles with",hint:"prefs-title-hint",placeholder:"e.g. intern",listLabel:"Excluded title words"},companies:{input:"prefs-company-input",list:"prefs-companies",testList:"prefs-companies",label:"Exclude companies",placeholder:"e.g. Acme",listLabel:"Excluded companies"},must:{input:"prefs-must-input",list:"prefs-must",testList:"prefs-must",label:"Must mention",hint:"prefs-must-hint",placeholder:"e.g. typescript",listLabel:"Words a listing must mention"},exclude:{input:"prefs-exclude-input",list:"prefs-exclude",testList:"prefs-exclude",label:"Hide listings that mention",placeholder:"e.g. php",listLabel:"Words that hide a listing"}},Q={any:"Any time","24h":"Past 24 hours","3d":"Past 3 days","7d":"Past week","30d":"Past month"},Z={remote:"Remote",hybrid:"Hybrid",onsite:"On-site"},ee={full_time:"Full-time",contract:"Contract",part_time:"Part-time",internship:"Internship"},pt={remote:"#prefs-remote",locations:"#prefs-location-input",titles:"#prefs-title-input",companies:"#prefs-company-input",seniority:"#prefs-seniority-min",salary:"#prefs-salary-amount",weights:"#prefs-weights input",rerank:"#prefs-rerank-top-n",regions:"#prefs-regions",posted:"#prefs-posted",workmodes:"#prefs-workmode-remote",employment:"#prefs-employment-full_time",visa:"#prefs-visa",must:"#prefs-must-input",exclude:"#prefs-exclude-input",sources:"#prefs-sources"},B=e=>e.salary_floor?String(e.salary_floor.amount):"",te=(e,t)=>JSON.stringify(e)===JSON.stringify(t),se="Preferences were saved elsewhere after you made these edits. Your edits are kept on top of the new values: review them, then Save or Discard.",ht='Jobs waits up to 20 seconds for the ranking before it shows the results ("Show without Claude" skips it). Claude may move a listing up to 5 places and gives a reason for each. Every reason is checked for invented facts: it may only name skills and numbers from the listing or your profile, and a skill or number only the listing has must read as something the listing needs (“Needs Kubernetes”), never as yours. If any reason fails, the match-score order stays. Answers are reused for the same results, so repeat searches cost nothing.';let h=class extends F{constructor(){super(...arguments),this.active=!1,this.visit=0,this.embedded=!1,this.saved=null,this.draft=null,this.defaults=null,this.levels=[],this.currencies=[],this.savedFlag=!1,this.loading=!1,this.busy=!1,this.usage=null,this.salaryRaw="",this.fieldErrors={},this.formError=null,this.rebased=!1,this.options=null,this.inferred=[],this.regionsInUse=null,this.offSandbox=null,this.externalBar=!1,this.lastState="",this.restore=null,this.realDraft=null,this.reloadPending=!1,this.sandboxGen=0,this.onSandbox=e=>{if(this.embedded)return;if(this.sandboxGen++,e){const s=this.takeDraft();s&&!this.realDraft&&(this.realDraft=s),this.restore=null}else this.restore=this.realDraft,this.realDraft=null;const t=!!this.draft;if(this.draft=null,this.saved=null,this.formError=null,this.fieldErrors={},this.rebased=!1,this.loading){this.reloadPending=!0;return}(t||this.active)&&this.load(!0)}}createRenderRoot(){return this}get dirty(){return U(this.draft,this.saved)}get saving(){return this.busy}get stateText(){return Ne({saving:this.busy,dirty:this.dirty,savedFlag:this.savedFlag})}updated(e){super.updated(e);const t={dirty:this.dirty,saving:this.busy,stateText:this.stateText},s=JSON.stringify(t);s!==this.lastState&&(this.lastState=s,this.dispatchEvent(new CustomEvent("prefs-state",{detail:t,bubbles:!0,composed:!0})))}takeDraft(){if(this.draft)return this.dirty&&this.saved?{draft:_(this.draft),base:_(this.saved),salaryRaw:this.salaryRaw}:null}willUpdate(e){(e.has("active")||e.has("visit"))&&this.active&&this.load()}connectedCallback(){super.connectedCallback(),this.offSandbox=M(this.onSandbox)}disconnectedCallback(){super.disconnectedCallback(),this.offSandbox?.(),this.offSandbox=null}async load(e=!1){if(this.loading){e&&(this.reloadPending=!0);return}this.loading=!0;const t=this.sandboxGen;try{const s=await m.preferences.get();if(t!==this.sandboxGen){this.reloadPending=!0;return}this.usage=s.rerank_usage??null,this.levels=s.levels??[],this.currencies=s.currencies??[],this.inferred=s.work_regions_inferred??[],this.regionsInUse=s.regions_in_use??null,this.options||this.loadOptions();const r=T(s.preferences);if(!this.draft||e||!U(this.draft,this.saved)){this.saved=r,this.savedFlag=!!s.saved,this.defaults=s.defaults?T(s.defaults):null,this.draft=_(r),this.salaryRaw=B(r),this.formError=null,this.fieldErrors={},this.rebased=!1;const a=this.restore;this.restore=null,a&&this.keepDraft(T(a.draft),a.base?T(a.base):r,a.salaryRaw,r)}else if(this.saved&&!te(r,this.saved)){const a=this.saved;this.saved=r,this.savedFlag=!!s.saved,this.defaults=s.defaults??this.defaults,this.keepDraft(this.draft,a,this.salaryRaw,r)}}catch(s){if(t!==this.sandboxGen){this.reloadPending=!0;return}this.formError={message:`Couldn't load your preferences: ${s instanceof Error?s.message:String(s)}`,retry:()=>{this.load(!0)}}}finally{this.loading=!1,this.reloadPending&&(this.reloadPending=!1,this.load(!0))}}keepDraft(e,t,s,r){const a=!te(t,r),i=a?Oe(e,t,r):_(e);if(!U(i,r)){this.draft=_(r),this.salaryRaw=B(r),this.rebased=!1;return}this.draft=i,this.salaryRaw=a&&JSON.stringify(e.salary_floor)===JSON.stringify(t.salary_floor)?B(r):s,this.rebased=a,a&&g(se)}async loadOptions(){try{this.options=await m.jobs.filterOptions()}catch{}}async focusField(e){for(let s=0;s<50&&!this.draft;s++)await new Promise(r=>setTimeout(r,20));await this.updateComplete;const t=this.q(e==="regions"?"#prefs-regions":"#prefs-rerank");t?.scrollIntoView({block:"center"}),t?.focus()}async focusFirst(){for(let e=0;e<50&&!this.draft;e++)await new Promise(t=>setTimeout(t,20));await this.updateComplete,(this.q('#prefs-remote sl-radio[aria-checked="true"]')??this.q("#prefs-remote"))?.focus()}set(e){this.draft=e}q(e){return this.querySelector(e)}async markError(e,t){const s=Pe(e);return s?(this.fieldErrors={...this.fieldErrors,[s]:t},await this.updateComplete,(e.startsWith("weights.")?this.q(`#prefs-weight-${e.slice(8)}`):this.q(pt[s]??"")??this.q("#prefs-remote"))?.focus(),g(t),!0):!1}clearError(e){if(!(e in this.fieldErrors))return;const t={...this.fieldErrors};delete t[e],this.fieldErrors=t}add(e){const t=this.draft,s=this.q(`#${z[e].input}`);if(!t||!s)return;const r=j[e];this.clearError(e);const a=Ae(t[r.key]??[],s.value,e);if(a.error){this.markError(r.key,a.error);return}s.value="",a.duplicate&&g(`${a.duplicate} is already in the list`),a.added&&(this.set({...t,[r.key]:a.list}),g(`Added ${a.added}`),this.updateComplete.then(()=>N("settings:pref-added")))}async removeChip(e,t){const s=this.draft;if(!s)return;const r=j[e],a=[...s[r.key]??[]],[i]=a.splice(t,1);this.set({...s,[r.key]:a}),g(`Removed ${i}`),await this.updateComplete;const o=this.querySelectorAll(`#${z[e].list} button`);(o[t]??o[t-1]??this.q(`#${z[e].input}`))?.focus()}chipKey(e,t){const s=this.draft;if(!s)return;const r=j[t];if(e.key==="Enter"||e.key===",")e.preventDefault(),this.add(t);else if(e.key==="Backspace"&&!e.target.value&&(s[r.key]??[]).length){e.preventDefault();const a=[...s[r.key]??[]],i=a.pop();this.set({...s,[r.key]:a}),g(`Removed ${i}`)}}async save(e){e?.preventDefault();const t=this.draft;if(!t||this.busy)return;this.fieldErrors={},this.formError=null;const s=K(t,this.levels,this.salaryRaw);if(s){await this.markError(s[0],s[1]);return}this.busy=!0;try{const r=await m.preferences.save(t);this.saved=T(r.preferences),this.draft=_(this.saved),this.savedFlag=!0,this.rebased=!1,this.embedded||be.show({message:"Preferences saved",variant:"ok",key:"prefs"}),g("Preferences saved"),we($e.preferencesSaved),this.dispatchEvent(new CustomEvent("hud-prefs-saved",{detail:{preferences:this.saved},bubbles:!0,composed:!0})),this.load(),this.updateComplete.then(()=>N("settings:prefs-saved"))}catch(r){const a=r instanceof Error?r.message:String(r);r instanceof ae&&r.field&&await this.markError(r.field,a)||g(`Preferences not saved: ${a}`),this.formError={message:`Not saved: ${a}. Your changes are still here.`,retry:()=>{this.save()}}}finally{this.busy=!1}}discard(){this.saved&&(this.draft=_(this.saved),this.salaryRaw=B(this.saved),this.fieldErrors={},this.formError=null,this.rebased=!1,g("Changes discarded"),this.updateComplete.then(()=>N("settings:prefs-discarded")))}syncSalary(){const e=this.draft;if(!e)return;const t=this.salaryRaw.trim(),s=Number(t),r=(this.q("#prefs-salary-currency")?.value||this.currencies[0])??"";this.set({...e,salary_floor:t?{amount:Number.isFinite(s)?s:t,currency:r}:null})}setSeniority(){const e=this.draft;if(!e)return;const t=r=>{const a=this.q(r)?.value;return a&&a!==J?a:null},s={...e,seniority_min:t("#prefs-seniority-min"),seniority_max:t("#prefs-seniority-max")};this.set(s),this.fieldErrors.seniority&&!(K(s,this.levels,this.salaryRaw)?.[0]??"").startsWith("seniority")&&this.clearError("seniority")}setRerank(e,t){const s=this.draft;if(!s)return;const r=s.rerank??{enabled:!1,top_n:20,daily_cap:20};this.set({...s,rerank:{...r,[e]:/^\d+$/.test(t.trim())?Number(t.trim()):t}}),this.clearError("rerank")}err(e){const t=this.fieldErrors[e];return t?n`<div class="field-error" id="prefs-${e}-error">${t}</div>`:l}chips(e){const t=this.draft;if(!t)return l;const s=z[e],r=j[e],a=t[r.key]??[],i=!!this.fieldErrors[e];return n`<div class="pref-group">
      <label class="group-label" for=${s.input}>${s.label}</label>
      ${e==="locations"?n`<p class="hint" id="prefs-location-hint">
            Where you can work on site; empty means anywhere.<hud-info-tip
              ?in-modal=${this.embedded}
              label="About locations"
              text="Cities or regions you can work on site. Empty means anywhere. Enter or comma adds one; Backspace in the empty field removes the last."
            ></hud-info-tip>
          </p>`:e==="titles"?n`<p class="hint" id="prefs-title-hint">Whole words or phrases: "intern" hides "Frontend Intern", not "Internal Tools Engineer".</p>`:e==="must"?n`<p class="hint" id="prefs-must-hint">
                A listing must name each of these.<hud-info-tip
                  ?in-modal=${this.embedded}
                  label="About must-have words"
                  text="A listing must name each of these in its title, tags or description (whole words; &quot;api&quot; also matches &quot;apis&quot;)."
                ></hud-info-tip>
              </p>`:l}
      <ul class="pchips" id=${s.list} data-testid=${s.testList} aria-label=${s.listLabel} ?hidden=${!a.length}>
        ${a.map((o,p)=>n`<li class="pchip">
            <hud-chip
              ><span class="pchip-label" data-testid="pref-chip" title=${o}>${o}</span
              ><button type="button" class="btn ghost sm icon-only" aria-label="Remove ${r.what} ${o}" title="Remove ${o}" @click=${()=>{this.removeChip(e,p)}}>
                <sl-icon name="x-lg" aria-hidden="true"></sl-icon></button
            ></hud-chip>
          </li>`)}
      </ul>
      <div class="chip-add">
        <input
          id=${s.input}
          data-testid=${s.input}
          data-tutorial=${e==="titles"?"prefs-title":l}
          maxlength=${r.maxLen}
          placeholder=${s.placeholder}
          aria-invalid=${i?"true":"false"}
          aria-describedby=${[s.hint,i?`prefs-${e}-error`:""].filter(Boolean).join(" ")||l}
          @keydown=${o=>this.chipKey(o,e)}
          @blur=${o=>{o.target.value.trim()&&this.add(e)}}
        />
        <button
          type="button"
          class="btn"
          @click=${()=>{this.add(e),this.q(`#${s.input}`)?.focus()}}
        >
          <sl-icon name="plus-lg" aria-hidden="true"></sl-icon>Add
        </button>
      </div>
      ${this.err(e)}
    </div>`}filters(e){const t=Ce(e),s=this.fieldErrors.seniority;return n`<section class="panel" aria-labelledby="h-prefs-filters">
      <h2 id="h-prefs-filters">Hard filters</h2>
      <p class="hint">
        Jobs hides listings that break one of these, and says why.<hud-info-tip
          ?in-modal=${this.embedded}
          label="About hard filters"
          text="Jobs hides listings that break one of these, and tells you why (you can still show them). A listing that doesn't state its salary, location or level is never hidden for it."
        ></hud-info-tip>
      </p>
      <div class="pref-group">
        <sl-radio-group
          id="prefs-remote"
          name="prefs-remote"
          data-tutorial="prefs-remote"
          .value=${u(t)}
          aria-invalid=${this.fieldErrors.remote?"true":"false"}
          @sl-change=${r=>{this.set(Le(e,r.currentTarget.value))}}
        >
          <span slot="label" class="group-label">Remote or on-site</span>
          <sl-radio value="remote_ok" data-testid="prefs-remote-ok">In my locations, or remote</sl-radio>
          <sl-radio value="remote_only" data-testid="prefs-remote-only">Remote only</sl-radio>
          <sl-radio value="onsite" data-testid="prefs-onsite">On-site in my locations only</sl-radio>
        </sl-radio-group>
        ${this.err("remote")}
      </div>
      ${this.chips("locations")}
      <fieldset class="pref-group" aria-describedby="prefs-seniority-hint">
        <legend class="group-label">Seniority</legend>
        <p class="hint" id="prefs-seniority-hint">Read from the job title (intern, junior, senior, staff, lead, principal…).</p>
        <div class="pref-pair">
          ${["min","max"].map(r=>n`<sl-select
              hoist
              id="prefs-seniority-${r}"
              data-testid="prefs-seniority-${r}"
              data-tutorial=${r==="min"?"prefs-seniority":l}
              aria-invalid=${s&&r==="min"?"true":"false"}
              .value=${u((r==="min"?e.seniority_min:e.seniority_max)??J)}
              @sl-change=${()=>this.setSeniority()}
            >
              <span slot="label" class="sub-label">${r==="min"?"From":"To"}</span>
              <sl-option value=${J}>Any</sl-option>
              ${this.levels.map(a=>n`<sl-option value=${a}>${dt(a)}</sl-option>`)}
            </sl-select>`)}
        </div>
        ${this.err("seniority")}
      </fieldset>
      ${this.regions(e)} ${this.listingFilters(e)} ${this.chips("titles")} ${this.chips("companies")} ${this.chips("must")} ${this.chips("exclude")} ${this.sources(e)}
      <fieldset class="pref-group" aria-describedby="prefs-salary-hint">
        <legend class="group-label">Salary floor <span class="legend-note">(per year, optional)</span></legend>
        <p class="hint" id="prefs-salary-hint">
          Hides only a listing stating a lower yearly maximum (same currency).<hud-info-tip
            ?in-modal=${this.embedded}
            label="About the salary floor"
            text="Hides a listing only when it states a yearly maximum below this, in the same currency. No salary, or another currency: kept."
          ></hud-info-tip>
        </p>
        <div class="joined">
          <div class="amount">
            <label class="sub-label" for="prefs-salary-amount">Amount</label>
            <input
              id="prefs-salary-amount"
              data-testid="prefs-salary-amount"
              data-tutorial="prefs-salary"
              type="number"
              inputmode="numeric"
              min="1"
              step="1000"
              placeholder="No floor"
              aria-invalid=${this.fieldErrors.salary?"true":"false"}
              aria-describedby=${this.fieldErrors.salary?"prefs-salary-error":l}
              .value=${u(this.salaryRaw)}
              @input=${r=>{this.salaryRaw=r.target.value,this.clearError("salary"),this.syncSalary()}}
            />
          </div>
          <sl-select
            hoist
            id="prefs-salary-currency"
            data-testid="prefs-salary-currency"
            .value=${u(e.salary_floor?.currency??this.currencies[0]??"")}
            @sl-change=${()=>this.syncSalary()}
          >
            <span slot="label" class="sub-label">Currency</span>
            ${this.currencies.map(r=>n`<sl-option value=${r}>${r}</sl-option>`)}
          </sl-select>
        </div>
        <sl-switch
          id="prefs-salary-required"
          data-testid="prefs-salary-required"
          .checked=${u(!!e.salary_required)}
          @sl-change=${r=>this.set({...e,salary_required:r.currentTarget.checked})}
          >Only listings that state a salary</sl-switch
        >
        ${this.err("salary")}
      </fieldset>
    </section>`}regionLabel(e){return this.options?.regions.find(t=>t.code===e)?.label??e}regions(e){const t=e.work_regions??[],s=!!this.fieldErrors.regions,r=t.length?"":Ee(this.inferred,i=>this.regionLabel(i),this.regionsInUse),a=this.options?.regions??[];return n`<div class="pref-group">
      <sl-select
        hoist
        multiple
        clearable
        max-options-visible="4"
        id="prefs-regions"
        data-testid="prefs-regions"
        data-tutorial="prefs-regions"
        placeholder="Pick countries or regions"
        aria-invalid=${s?"true":"false"}
        aria-describedby=${s?"prefs-regions-hint prefs-regions-error":"prefs-regions-hint"}
        .value=${u([...t])}
        @sl-change=${i=>{this.clearError("regions"),this.set({...e,work_regions:[...i.currentTarget.value??[]]})}}
      >
        <span slot="label" class="group-label">Where you can work</span>
        ${a.map(i=>n`<sl-option value=${i.code}>${i.label}${i.kind==="group"?" (region)":""}</sl-option>`)}
      </sl-select>
      <p class="hint" id="prefs-regions-hint" data-testid="prefs-regions-hint">
        ${r||n`Countries or regions you can be hired in.<hud-info-tip
            ?in-modal=${this.embedded}
            label="About regions"
            text="Countries or regions you can be hired in. A listing that clearly hires only elsewhere (&quot;US only&quot;) is hidden, with its reason; an unclear one gets a &quot;Check eligibility&quot; note."
          ></hud-info-tip>`}
      </p>
      ${this.err("regions")}
      <sl-switch
        id="prefs-hide-ineligible"
        data-testid="prefs-hide-ineligible"
        .checked=${u(e.hide_ineligible!==!1)}
        @sl-change=${i=>this.set({...e,hide_ineligible:i.currentTarget.checked})}
        >Hide jobs I can't apply to</sl-switch
      >
    </div>`}listingFilters(e){const t=this.options,s=t?.work_modes??Object.keys(Z),r=t?.employment_types??Object.keys(ee),a=(i,o,p,v,$,P,L)=>{const I=e[i]??[];return n`<fieldset class="pref-group" aria-describedby="prefs-${L}-hint">
        <legend class="group-label">${$}</legend>
        <p class="hint" id="prefs-${L}-hint">${P}</p>
        <div class="checks">
          ${o.map(A=>n`<label class="check-row"><input
                type="checkbox"
                class="check"
                id="${v}-${A}"
                data-testid="${v}-${A}"
                aria-invalid=${this.fieldErrors[L]?"true":"false"}
                aria-describedby=${this.fieldErrors[L]?`prefs-${L}-error`:l}
                .checked=${u(I.includes(A))}
                @change=${ce=>this.set({...e,[i]:ke(I,A,ce.target.checked,o)})}
              />${p[A]??A}</label>`)}
        </div>
        ${this.err(L)}
      </fieldset>`};return n`<div class="pref-group">
        <sl-select
          hoist
          id="prefs-posted"
          data-testid="prefs-posted"
          aria-invalid=${this.fieldErrors.posted?"true":"false"}
          aria-describedby=${this.fieldErrors.posted?"prefs-posted-error":l}
          .value=${u(e.posted_within??"any")}
          @sl-change=${i=>this.set({...e,posted_within:i.currentTarget.value})}
        >
          <span slot="label" class="group-label">Date posted</span>
          ${(t?.posted_within??Object.keys(Q)).map(i=>n`<sl-option value=${i}>${Q[i]??i}</sl-option>`)}
        </sl-select>
        ${this.err("posted")}
      </div>
      ${a("work_modes",s,Z,"prefs-workmode","Work mode","None ticked means any. A listing that does not say how it works is never hidden for it.","workmodes")}
      ${a("employment_types",r,ee,"prefs-employment","Employment type","None ticked means any. A listing that does not say is never hidden for it.","employment")}
      <div class="pref-group">
        <sl-switch
          id="prefs-visa"
          data-testid="prefs-visa"
          aria-invalid=${this.fieldErrors.visa?"true":"false"}
          aria-describedby=${this.fieldErrors.visa?"prefs-visa-error":l}
          .checked=${u(!!e.visa_sponsorship)}
          @sl-change=${i=>this.set({...e,visa_sponsorship:i.currentTarget.checked})}
          >I need visa sponsorship
          <div slot="help-text" class="hint">
            Only for jobs that need you to move.<hud-info-tip
              ?in-modal=${this.embedded}
              label="About visa sponsorship"
              text="Jobs in the places you can work, and remote jobs open to you, are never hidden for this. A job that needs you to move (on site elsewhere, or remote only in other countries) is hidden only when it says it doesn't sponsor; one that doesn't mention it stays, with a note, ranked a little lower."
            ></hud-info-tip>
          </div></sl-switch
        >
        ${this.err("visa")}
      </div>`}sources(e){const t=e.sources??[],s=this.options?.sources??[];return n`<div class="pref-group">
      <sl-select
        hoist
        multiple
        clearable
        max-options-visible="3"
        id="prefs-sources"
        data-testid="prefs-sources"
        placeholder="Every source you switched on"
        aria-invalid=${this.fieldErrors.sources?"true":"false"}
        aria-describedby=${this.fieldErrors.sources?"prefs-sources-error":l}
        .value=${u([...t])}
        @sl-change=${r=>this.set({...e,sources:[...r.currentTarget.value??[]]})}
      >
        <span slot="label" class="group-label">Sources</span>
        ${s.map(r=>n`<sl-option value=${r.id}>${r.label}</sl-option>`)}
      </sl-select>
      ${this.err("sources")}
    </div>`}weights(e){return n`<section class="panel" aria-labelledby="h-prefs-weights">
      <h2 id="h-prefs-weights">Ranking weights</h2>
      <p class="hint" id="prefs-weights-hint">
        How much each signal counts (0 = ignore, 1 = most).<hud-info-tip
          ?in-modal=${this.embedded}
          label="About ranking weights"
          text="How much each signal counts when ranking (0 = ignore, 1 = most). Jobs uses them for the match score."
        ></hud-info-tip>
      </p>
      <div class="weights" id="prefs-weights" role="group" aria-labelledby="h-prefs-weights" aria-describedby=${this.fieldErrors.weights?"prefs-weights-hint prefs-weights-error":"prefs-weights-hint"}>
        ${Object.entries(Se).map(([t,s],r)=>{const a=Number(e.weights[t]??0);return n`<div class="weight">
            <label for="prefs-weight-${t}">${s}</label>
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              id="prefs-weight-${t}"
              data-testid="prefs-weight-${t}"
              data-tutorial=${r===0?"prefs-weight":l}
              .value=${u(String(a))}
              aria-valuetext=${a.toFixed(2)}
              @input=${i=>this.set({...e,weights:{...e.weights,[t]:Number(i.target.value)}})}
            />
            <output id="prefs-weight-${t}-value" data-testid="prefs-weight-${t}-value" for="prefs-weight-${t}">${a.toFixed(2)}</output>
          </div>`})}
      </div>
      ${this.err("weights")}
      <div class="actions">
        <button
          type="button"
          class="btn"
          data-testid="prefs-weights-reset"
          ?disabled=${!this.defaults}
          @click=${()=>{!this.draft||!this.defaults||(this.set({...this.draft,weights:_(this.defaults.weights)}),g("Weights reset to defaults"))}}
        >
          <sl-icon name="arrow-counterclockwise" aria-hidden="true"></sl-icon>Reset weights to defaults
        </button>
      </div>
    </section>`}rerank(e){const t=e.rerank??{enabled:!1,top_n:20,daily_cap:20},s=this.usage,r=!!this.fieldErrors.rerank,a=(i,o,p,v,$,P,L,I)=>n`<div>
        <label class="sub-label" for=${o}>${p}</label>
        <div class="with-unit">
          <input
            id=${o}
            data-testid=${o}
            data-tutorial=${I??l}
            type="number"
            inputmode="numeric"
            min=${v}
            max=${$}
            step="1"
            aria-invalid=${r&&i==="top_n"?"true":"false"}
            aria-describedby=${r?`${o}-help prefs-rerank-error`:`${o}-help`}
            .value=${u(String(t[i]))}
            @input=${A=>this.setRerank(i,A.target.value)}
          />
          <span class="unit" aria-hidden="true">${P}</span>
        </div>
        <p class="field-help" id="${o}-help">${L}</p>
      </div>`;return n`<section class="panel" aria-labelledby="h-prefs-rerank" data-testid="prefs-rerank-panel">
      <h2 id="h-prefs-rerank">Claude ranking (optional)</h2>
      <div class="pref-group">
        <sl-switch
          id="prefs-rerank"
          data-testid="prefs-rerank"
          .checked=${u(!!t.enabled)}
          @sl-change=${i=>{const o=i.currentTarget.checked;this.set({...e,rerank:{...t,enabled:o}}),g(o?"Claude ranking on; save to apply":"Claude ranking off; save to apply")}}
          >Rank results with Claude before showing them
          <div slot="help-text" class="hint" id="prefs-rerank-what">
            <p>
              <strong>What is sent</strong>, only while this is on and only to the Claude you connected in Settings → Connections: the top results' title, company, location and up to 1,200 characters
              of each description, plus a summary of your profile (headlines, summary, skills, role titles). Nothing else: never your name, employers, contacts, links, email or tracker data.
            </p>
            <p>
              Claude may move a listing up to 5 places, with a checked reason.<hud-info-tip
                ?in-modal=${this.embedded}
                label="How the ranking works"
                text=${ht}
              ></hud-info-tip>
            </p>
          </div>
        </sl-switch>
      </div>
      <div class="pref-group">
        <div class="pref-pair rerank-pair">
          ${a("top_n","prefs-rerank-top-n","Rerank the top",2,50,"results","From 2–50 of the best matches.")}
          ${a("daily_cap","prefs-rerank-cap","Daily limit",1,500,"requests a day","From 1–500 requests; resets at 00:00 UTC.","prefs-rerank-cap")}
        </div>
        ${this.err("rerank")}
        <p class="hint usage" id="prefs-rerank-usage" data-testid="prefs-rerank-usage" aria-live="polite">
          ${s?n`Today: ${s.used} of ${s.cap} rerank requests used (resets at 00:00 UTC; saved answers are free).
              ${s.connected?"Claude is connected.":n`Claude isn’t connected yet: <a href="#settings-connections">connect it in Settings → Connections</a>.`}`:l}
        </p>
      </div>
    </section>`}render(){const e=this.draft;if(!e)return this.formError?n`<hud-error variant="block" heading="Couldn't load your preferences" message=${this.formError.message} @hud-retry=${()=>{this.load(!0)}}></hud-error>`:n`<hud-state kind="loading" heading="Loading your preferences…"></hud-state>`;const t=U(e,this.saved);return n`<form class="prefs" novalidate autocomplete="off" data-testid="prefs-form" @submit=${s=>{this.save(s)}}>
        ${this.externalBar?l:n`<div class="prefs-bar">
          <button type="submit" class="btn primary" data-testid="prefs-save" data-tutorial="prefs-save" aria-busy=${this.busy?"true":"false"} ?disabled=${!t||this.busy||this.loading}>
            ${this.busy?n`<span class="spin" aria-hidden="true"></span>Saving…`:n`<span class="bar-long">Save preferences</span><span class="bar-short">Save</span>`}
          </button>
          <button type="button" class="btn ghost" data-testid="prefs-discard" data-tutorial="prefs-discard" ?disabled=${!t||this.busy} @click=${()=>this.discard()}>
            <span class="bar-long">Discard changes</span><span class="bar-short">Discard</span>
          </button>
          <span class="prefs-state ${t?"dirty":""}" data-testid="prefs-state" role="status">${this.stateText}</span>
        </div>`}
        ${this.rebased&&t?n`<div class="alert info" data-testid="prefs-rebased">
              <sl-icon name="info-circle" aria-hidden="true"></sl-icon><span>${se}</span>
            </div>`:l}
        ${this.formError?n`<hud-error variant="banner" no-dismiss data-testid="prefs-error" heading=${this.formError.message} @hud-retry=${()=>this.formError?.retry()}></hud-error>`:l}
        <div class="two">
          <div class="col">${this.filters(e)}</div>
          <div class="col">${this.weights(e)} ${this.rerank(e)}</div>
        </div>
      </form>
      ${this.embedded?l:n`<hud-apply-answers .active=${this.active}></hud-apply-answers><hud-apply-fill-all .active=${this.active}></hud-apply-fill-all><hud-settings-apply-browser .active=${this.active}></hud-settings-apply-browser>`}
      ${this.embedded?l:n`<hud-settings-learning .active=${this.active}></hud-settings-learning>`}`}};c([C({type:Boolean})],h.prototype,"active",2);c([C({type:Number})],h.prototype,"visit",2);c([C({type:Boolean})],h.prototype,"embedded",2);c([d()],h.prototype,"saved",2);c([d()],h.prototype,"draft",2);c([d()],h.prototype,"defaults",2);c([d()],h.prototype,"levels",2);c([d()],h.prototype,"currencies",2);c([d()],h.prototype,"savedFlag",2);c([d()],h.prototype,"loading",2);c([d()],h.prototype,"busy",2);c([d()],h.prototype,"usage",2);c([d()],h.prototype,"salaryRaw",2);c([d()],h.prototype,"fieldErrors",2);c([d()],h.prototype,"formError",2);c([d()],h.prototype,"rebased",2);c([d()],h.prototype,"options",2);c([d()],h.prototype,"inferred",2);c([d()],h.prototype,"regionsInUse",2);c([C({type:Boolean,attribute:"external-bar"})],h.prototype,"externalBar",2);c([C({attribute:!1})],h.prototype,"restore",2);h=c([D("hud-settings-preferences")],h);function he(e,t=Date.now()){const s=Math.max(0,(t-e)/1e3);return s<60?"just now":s<3600?`${Math.floor(s/60)}m ago`:s<86400?`${Math.floor(s/3600)}h ago`:`${Math.floor(s/86400)}d ago`}function ct(e,t=Date.now()){const s=Math.max(0,(e-t)/1e3);return s<3600?`in ${Math.max(1,Math.round(s/60))}m`:s<86400?`in ${Math.round(s/3600)}h`:`in ${Math.round(s/86400)}d`}const S=e=>e.toLocaleString("en-US");function yt(e){return!e.running&&!!e.index&&!e.index.last_refresh_ms&&e.index.open===0}function bt(e,t=Date.now()){const s=`${S(e.open)} ${e.open===1?"job":"jobs"} indexed`;return e.last_refresh_ms?`${s} · refreshed ${he(e.last_refresh_ms,t)}`:`${s} · not refreshed yet`}function wt(e,t=Date.now()){const s=e.index;return s?[`Searches read your local job index: ${S(s.open)} open ${s.open===1?"listing":"listings"} from ${S(s.companies)} ${s.companies===1?"company":"companies"} and ${H(s.sources,"source")}, so results come back at once.`,`It refreshes every ${s.interval_hours} h in the background${e.background===!1?" (off in this run: use Refresh now)":""}${e.next_due_ms&&e.background!==!1?`, next ${ct(e.next_due_ms,t)}`:""}. Change it in Settings → Job sources.`,"Refresh now asks every company board and job site again; closed roles leave your results."].join(" "):""}function $t(e,t=Date.now()){const s=Math.max(0,Math.floor((t-e.started_ms)/1e3)),r=`${Math.floor(s/60)}:${String(s%60).padStart(2,"0")}`,a=e.total?`${S(e.done)} of ${S(e.total)}`:"starting",i=e.new?` · ${S(e.new)} new`:"";return`Refreshing · ${a}${i} · ${r}`}function xt(e){return e.total?Math.min(100,Math.round(e.done/e.total*100)):0}function kt(e,t=Date.now()){return!e?.stale||!e.last_refresh_ms?null:`Out of date: last refreshed ${he(e.last_refresh_ms,t)}.`}function _t(e){if(!e)return"Refresh finished.";if(e.status==="cancelled")return"Refresh cancelled: everything fetched so far is kept.";if(e.status==="failed")return"Refresh failed: no board answered. Check your connection and try again.";const t=Object.keys(e.errors??{}).length,s=[`${S(e.new_count)} new`];return e.closed_count&&s.push(`${S(e.closed_count)} closed`),t&&s.push(`${t} failed`),`Index refreshed: ${s.join(", ")}.`}const Et=e=>`New since your last visit (${S(e)})`,St=[1,2,3,4,6,8,12,24,48],Ct={adzuna:{text:"Jobs by Adzuna",url:"https://www.adzuna.in/"},jooble:{text:"Jobs via Jooble",url:"https://in.jooble.org/"}};export{Ct as A,St as I,$t as a,kt as b,bt as c,_t as d,wt as e,vt as f,yt as i,Et as n,xt as p,mt as s};
