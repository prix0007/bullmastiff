import { css } from 'lit';

/**
 * Resumes → Missions: the filter bar, its 390 popover, the scrolling list with its fades, and the
 * compact cards (missions-filter, design D2, D8, D12, D13). Local layout only; the controls are the
 * house ones (controlStyles, formStyles).
 */
export const missionsFilterStyles = css`
  .mfilter {
    position: relative;
    display: grid;
    /* no-hidden-text resumes-2 (D3): a long search chip never widens the column (an auto column
       grew to the chip and pushed the page sideways at 390). */
    grid-template-columns: minmax(0, 1fr);
    gap: var(--sp-2);
    margin-bottom: var(--sp-2);
  }
  .mf-top {
    display: flex;
    gap: var(--sp-2);
    align-items: center;
  }
  .mf-top > .btn {
    flex: none;
  }
  .mf-search {
    flex: 1 1 0;
    min-width: 0;
    min-height: var(--target-min);
  }
  .mf-panel {
    display: grid;
    gap: var(--sp-2);
  }
  /* no-hidden-text resumes-5 (D2): the pills wrap at every width. A sideways row with a hidden
     scrollbar and a fade hid Interview, Offer, Rejected and Show archived from a mouse user. */
  .mf-stages {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
  }
  .mf-stages > * {
    flex: none;
    white-space: nowrap;
  }
  /* Stage toggles (aria-pressed): sentence-case pills, so six fit the 280px column in two rows. */
  .mf-pill {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    min-height: var(--target-min);
    padding: 0 var(--sp-2);
    border: 1px solid var(--line-2);
    border-radius: var(--radius-pill);
    background: transparent;
    color: var(--text);
    font: var(--fs-xs) / var(--lh-tight) var(--font);
    cursor: pointer;
  }
  .mf-pill:hover {
    border-color: var(--accent);
  }
  .mf-pill:focus-visible {
    outline: var(--focus-outline);
    outline-offset: var(--focus-outline-offset);
  }
  /* Pressed: a tint, the accent border and bold text, so it is never colour alone. */
  .mf-pill[aria-pressed='true'] {
    border-color: var(--accent);
    background: rgb(var(--accent-rgb) / 0.26);
    font-weight: var(--fw-strong);
  }
  .mf-pill .n {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .mf-pill[aria-pressed='true'] .n {
    color: var(--text);
  }
  .mf-pill.arch {
    border-style: dashed;
  }
  .mf-pill.arch[aria-pressed='true'] {
    border-style: solid;
  }
  .mf-view {
    flex: none;
    margin-left: auto;
    padding-inline: var(--sp-1);
    white-space: nowrap;
  }
  .mf-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-1) var(--sp-2);
  }
  .mf-chips {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-1);
    min-width: 0;
  }
  .mf-chip {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    min-height: var(--target-min);
    max-width: 100%;
    padding: 0 var(--sp-2);
    border: 1px solid var(--line-2);
    border-radius: var(--radius-pill);
    background: var(--panel-2);
    color: var(--text);
    font: var(--fs-xs) / var(--lh-tight) var(--font);
    cursor: pointer;
  }
  .mf-chip span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .mf-chip:hover {
    border-color: var(--accent);
  }
  .mf-chip:focus-visible,
  .fbtn:focus-visible {
    outline: var(--focus-outline);
    outline-offset: var(--focus-outline-offset);
  }
  .mf-status {
    margin: 0;
    color: var(--muted);
    font-size: var(--fs-xs);
    font-variant-numeric: tabular-nums;
  }
  .mf-hidden {
    margin: 0 0 var(--sp-2);
    color: var(--muted);
    font-size: var(--fs-xs);
  }
  .linkish {
    min-height: var(--target-min);
    padding: 0;
    border: 0;
    background: none;
    color: var(--info);
    font: inherit;
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }
  .linkish:focus-visible {
    outline: var(--focus-outline);
    outline-offset: var(--focus-outline-offset);
  }

  /* The list scrolls on its own (D8): its height is set from the space left in the column. */
  .mlist-wrap {
    position: relative;
  }
  .mlist-wrap::before,
  .mlist-wrap::after {
    content: '';
    position: absolute;
    left: 0;
    right: 10px;
    z-index: 1;
    height: var(--sp-6);
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--dur-fast) var(--ease);
  }
  .mlist-wrap::before {
    top: 0;
    background: linear-gradient(var(--panel), transparent);
  }
  .mlist-wrap::after {
    bottom: 0;
    background: linear-gradient(transparent, var(--panel));
  }
  .mlist-wrap[data-more-above='true']::before,
  .mlist-wrap[data-more-below='true']::after {
    opacity: 1;
  }
  .missions {
    /* The containing block of the cards' visually hidden labels: they must not hang outside it. */
    position: relative;
    max-height: var(--mlist-max, 70dvh);
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-gutter: stable;
    /* Room for focus rings inside the scroll box. */
    padding: var(--sp-1);
    margin: calc(-1 * var(--sp-1));
  }
  @supports not selector(::-webkit-scrollbar) {
    .missions {
      scrollbar-width: thin;
      scrollbar-color: var(--line-2) transparent;
    }
  }
  .missions::-webkit-scrollbar {
    width: 8px;
  }
  .missions::-webkit-scrollbar-track {
    background: transparent;
  }
  .missions::-webkit-scrollbar-thumb {
    border-radius: var(--radius-pill);
    background: var(--line-2);
  }
  .missions::-webkit-scrollbar-thumb:hover {
    background: var(--muted);
  }
  .more-row {
    display: flex;
    justify-content: center;
    padding: var(--sp-2) 0;
  }

  /* Compact list (D13): the open card keeps its notes and actions. */
  .mcard.dense:not(.active) .row,
  .mcard.dense:not(.active) .tags {
    display: none;
  }

  /* Funnel rows are quick filters (bar mode). */
  .fbtn {
    width: 100%;
    min-height: var(--target-min);
    padding: 0 var(--sp-1);
    margin: 0 calc(-1 * var(--sp-1));
    border: 0;
    border-radius: var(--radius-sm);
    background: none;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    box-sizing: content-box;
  }
  .fbtn:hover {
    background: var(--panel-2);
  }
  .fbtn[aria-pressed='true'] > span:first-child {
    color: var(--accent);
    font-weight: var(--fw-strong);
  }

  /* A phone (D12): the bar sticks, the filters fold into a popover. */
  :host([data-narrow]) .mfilter {
    position: sticky;
    top: calc(var(--tut-sticky-top, 0px) + env(safe-area-inset-top, 0px));
    z-index: 3;
    margin-inline: calc(-1 * var(--sp-2));
    padding: var(--sp-2);
    background: var(--panel);
    border-bottom: 1px solid var(--line);
  }
  :host([data-narrow]) .mf-panel {
    position: absolute;
    top: calc(100% + var(--sp-1));
    left: 0;
    right: 0;
    z-index: var(--z-popover);
    padding: var(--sp-3);
    border: var(--border);
    border-radius: var(--radius-lg);
    background: var(--panel);
    box-shadow: var(--elev-3);
  }
  :host([data-narrow]) .mf-panel[hidden] {
    display: none;
  }
  :host([data-narrow]) .missions {
    max-height: 70dvh;
  }
`;
