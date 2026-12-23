import { css } from 'lit';

/**
 * Layout shared by the Outreach, Inbox and Letters stages (p4 T2c): the two-column grid, lists and
 * split rows (text left, actions in one right-hand column), action rows (destructive pushed right),
 * the confirm row (its own line), the busy-button extras and the in-panel empty state. Fields come
 * from formStyles, the spinner and checkbox from controlStyles, panels from panelStyles (polish G5).
 * Panels are panelStyles and status pills sl-badge in all three stages (the Inbox moved at the polish
 * merge). Tokens only (the token lint checks this file too).
 */
export const outreachStyles = css`
  .cols {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: var(--sp-4);
    align-items: start;
  }
  .col {
    display: grid;
    gap: var(--sp-4);
    min-width: 0;
  }
  /* A panel in a column shrinks with it (panelStyles has the surface). */
  .col > .panel {
    min-width: 0;
  }
  @media (max-width: 960px) {
    .cols {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .tag {
    color: var(--muted);
    font-size: var(--fs-sm);
    font-weight: var(--fw-regular);
    letter-spacing: var(--track-tight);
    text-transform: none;
  }
  .hint {
    margin: 0;
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  .notice {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-3);
    margin: 0 0 var(--sp-4);
    padding: var(--sp-3) var(--sp-4);
    border: 1px solid var(--line-2);
    border-left: 3px solid var(--accent);
    border-radius: var(--radius);
    background: var(--panel);
    font-size: var(--fs-sm);
  }
  /* desktop-first-run D9: the empty stage's Gmail status, one line under its one card. */
  .gmail-line {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin: var(--sp-3) 0 0;
  }
  .empty-acts {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  .list {
    display: grid;
    gap: var(--sp-2);
  }
  .item {
    display: grid;
    gap: var(--sp-1);
    padding: var(--sp-2) var(--sp-3);
    border: var(--border);
    border-radius: var(--radius);
    background: var(--panel-2);
    min-width: 0;
  }
  .line {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-2);
    min-width: 0;
  }
  .grow {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .muted {
    color: var(--muted);
  }
  /* The one in-panel empty state (polish G5, p4-9): a compact dashed box, an optional title and
     an inline next step. */
  .empty {
    margin: 0;
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  div.empty {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-2) var(--sp-3);
    padding: var(--sp-3);
    border: 1px dashed var(--line-2);
    border-radius: var(--radius);
  }
  div.empty > .empty-text {
    flex: 1 1 240px;
    display: grid;
    gap: var(--sp-1);
    margin: 0;
  }
  /* A CTA that names a long contact wraps inside its button, never past the panel. */
  div.empty > .btn {
    max-width: 100%;
    white-space: normal;
    text-align: left;
  }
  div.empty .empty-title {
    color: var(--text);
    font-size: var(--fs-md);
    font-weight: var(--fw-strong);
  }
  /* Split rows (polish G5, p4-1, p4-2): the text on the left, the actions in one right-hand column
     that every row shares. In a narrow list (390, or a contact list squeezed at 1024) the actions
     wrap under the text, right-aligned, and the text keeps the whole row. */
  .list.rows {
    container-type: inline-size;
  }
  .item.split {
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    column-gap: var(--sp-3);
  }
  .item.split > .who {
    display: grid;
    gap: var(--sp-1);
    min-width: 0;
  }
  .item.split > .row-acts {
    justify-self: end;
  }
  @container (max-width: 440px) {
    .item.split {
      grid-template-columns: minmax(0, 1fr);
      row-gap: var(--sp-2);
    }
  }
  /* A status sl-badge (p4-8): sentence case, even inside an upper-case heading. */
  sl-badge.status-badge {
    text-transform: none;
    letter-spacing: normal;
    flex: none;
  }
  form {
    display: grid;
    gap: var(--sp-3);
    margin: var(--sp-4) 0 0;
  }
  .row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 160px), 1fr));
    gap: var(--sp-3);
  }
  /* On a phone the fields stack: two 160px tracks fit a 390px panel exactly, and each value was cut
     to 10-15 characters (no-hidden-text outreach-4). */
  @media (max-width: 600px) {
    .row {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  /* Round 13 (b6-4): a field's rows stay at the top. An inline error under one field of a .row
     makes the row taller; without align-content the other field stretched its own rows and its
     label and input slid down out of line. */
  .field {
    display: grid;
    align-content: start;
    gap: var(--sp-1);
    min-width: 0;
  }
  /* Fields come from formStyles; in these grids the gap spaces them, and a field's rows stay at the
     top when an inline error makes its neighbour taller (round 13, b6-4). */
  .field {
    align-content: start;
  }
  :is(form, .editor, .row) .field + .field {
    margin-top: 0;
  }
  legend {
    margin-bottom: var(--sp-1);
    color: var(--text);
    font-size: var(--fs-sm);
    font-weight: var(--fw-strong);
  }
  .req {
    color: var(--muted);
    font-weight: var(--fw-strong);
  }
  .actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .actions .push {
    margin-left: auto;
  }
  /* One layout for every named confirm (audit round 5, T8; the app-wide confirm, polish p7-1): the
     question, then a ghost Cancel, then the named action last, right-aligned on one row; a long
     label wraps inside its button instead of pushing a control to a line of its own. */
  .confirm-row {
    flex-basis: 100%;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex-wrap: wrap;
    min-width: 0;
    gap: var(--sp-2);
    margin-top: var(--sp-2);
    padding: var(--sp-2) var(--sp-3);
    border: 1px solid rgb(var(--accent-rgb) / 0.5);
    border-radius: var(--radius);
    background: rgb(var(--accent-rgb) / 0.08);
  }
  /* A named confirm can be long ("Confirm: Alex Kim reviewed and approved this exact text"): wrap it. */
  .confirm-row .btn {
    white-space: normal;
    overflow-wrap: anywhere;
    text-align: left;
    padding-block: var(--sp-1);
  }
  /* Cancel and the action stay together; in a narrow row they wrap under the question as a pair. */
  .confirm-acts {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--sp-2);
    flex: 0 1 auto;
    min-width: 0;
    margin-left: auto;
  }
  .confirm-acts > .busy,
  .confirm-row .lbl {
    flex: 0 1 auto;
    min-width: 0;
  }
  .confirm-acts > .busy > .btn {
    min-width: 0;
  }
  .confirm-acts > .btn {
    flex: none;
  }
  .confirm-row > .confirm-q {
    flex: 1 1 12ch;
    min-width: 0;
    font-size: var(--fs-sm);
    font-weight: var(--fw-strong);
  }
  .confirm-row .obj {
    overflow-wrap: anywhere;
  }
  /* The object of a confirm (an address) keeps its case under the upper-case button label. */
  .obj {
    text-transform: none;
    letter-spacing: var(--track-tight);
  }
  /* A contact address wraps only when it is wider than the whole row: the buttons wrap first (T12). */
  .grow.email {
    flex: 1 1 max-content;
    overflow-wrap: anywhere;
  }
  /* A row's actions wrap together, so Delete never sits alone on a row (round 6 U2). */
  .row-acts {
    display: inline-flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: var(--sp-2);
  }
  .state {
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  .busy {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-2);
  }
  .busy.push {
    margin-left: auto;
  }
  .elapsed,
  .note {
    color: var(--muted);
    font-size: var(--fs-sm);
    font-variant-numeric: tabular-nums;
  }
  .error {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-2);
    color: var(--bad);
    font-size: var(--fs-sm);
  }
  /* The Send log never scrolls sideways (round 12 a6-1, a6-2): long addresses and subjects wrap, and
     in a narrow column (the two-column grid at about 1024) each row stacks: date and Status pill on
     one line, then To, then the Subject at full width. Explicit table roles keep the semantics when
     the rows become grids. */
  .table-wrap {
    container-type: inline-size;
  }
  td.to,
  td.subject {
    overflow-wrap: anywhere;
  }
  @container (max-width: 560px) {
    .table-wrap table,
    .table-wrap tbody {
      display: block;
    }
    .table-wrap thead {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    .table-wrap tr {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas:
        'when status'
        'to to'
        'subject subject';
      column-gap: var(--sp-2);
      padding: var(--sp-2) 0;
      border-bottom: var(--border);
    }
    .table-wrap td {
      padding: 0;
      border-bottom: 0;
    }
    .table-wrap td.when {
      grid-area: when;
      align-self: center;
      color: var(--muted);
    }
    .table-wrap td.status {
      grid-area: status;
    }
    .table-wrap td.to {
      grid-area: to;
      color: var(--muted);
    }
    .table-wrap td.subject {
      grid-area: subject;
    }
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: var(--fs-sm);
  }
  th,
  td {
    padding: var(--sp-2);
    border-bottom: var(--border);
    text-align: left;
    vertical-align: middle;
  }
  th {
    color: var(--muted);
    font-weight: var(--fw-strong);
  }
  .linkish {
    min-height: var(--target-min);
    padding: 0;
    border: 0;
    background: none;
    color: var(--text);
    font: inherit;
    text-align: left;
    text-decoration: underline;
    text-decoration-color: var(--line-2);
    cursor: pointer;
  }
  .linkish:focus-visible {
    outline: var(--focus-outline);
    outline-offset: var(--focus-outline-offset);
  }
  fieldset {
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }
  /* An open picker shows the whole option: the label wraps (sl-parts, every select), the suffix
     (status, organization) keeps to its share instead of running past the list's edge, and a narrow
     picker still opens a list wide enough to read (no-hidden-text outreach-3). */
  sl-option::part(suffix) {
    flex-shrink: 0;
    max-width: 45%;
    overflow-wrap: anywhere;
  }
  sl-select::part(listbox) {
    min-width: min(22rem, calc(100vw - 2 * var(--sp-4)));
  }
`;
