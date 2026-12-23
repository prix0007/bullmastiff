/**
 * The panel, form and list styles the Jobs and Resumes stages share (p4 T2b; tokens only), on top of
 * the shared sheets (polish F1, q9-2): `panelStyles` here is the shared panel (styles.ts) plus the
 * stage rules below, and `controlStyles` / `formStyles` are re-exported, so a stage imports one place.
 * The legacy focus ring, checkbox and .tag rules are gone: focus is the token outline (D5), a
 * checkbox is input.check (D4) and a tag is hud-chip.
 */
import { css } from 'lit';
import { panelStyles as sharedPanelStyles } from './styles';

export { controlStyles } from './styles';
export { formStyles } from './form-styles';

export const panelStyles = css`
  ${sharedPanelStyles}
  .panel {
    min-width: 0;
  }
  h2 {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-sm);
    font-weight: var(--fw-strong);
    letter-spacing: var(--track-caps);
    text-transform: uppercase;
  }
  .hint {
    color: var(--muted);
    font-size: var(--fs-sm);
    line-height: var(--lh);
  }
  /* button-intents: an informational notice (what the page is showing and why) carries the info
     blue as a bar and on its icon; its text stays the body colour. */
  .hint.info {
    /* No vertical padding: the notice keeps its height, so nothing below it moves (tutorial targets). */
    padding-left: var(--sp-2);
    box-shadow: inset 3px 0 0 var(--info);
    background: rgb(var(--info-rgb) / 0.08);
    border-radius: var(--radius-sm);
    color: var(--text);
  }
  .hint.info > sl-icon {
    color: var(--info);
  }
  .sub {
    margin: var(--sp-3) 0 var(--sp-2);
    color: var(--muted);
    font-size: var(--fs-xs);
    letter-spacing: var(--track-caps);
    text-transform: uppercase;
  }
  .empty {
    padding: var(--sp-3);
    border: 1px dashed var(--line);
    border-radius: var(--radius);
    color: var(--muted);
    font-size: var(--fs-sm);
    line-height: var(--lh);
  }
  .empty .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin-top: var(--sp-2);
  }
  .sr {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  label {
    display: block;
    margin: var(--sp-3) 0 var(--sp-1);
    color: var(--muted);
    font-size: var(--fs-xs);
    letter-spacing: var(--track-caps);
    text-transform: uppercase;
  }
  label.check {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    margin: 0;
    text-transform: none;
    letter-spacing: var(--track-tight);
    font-size: var(--fs-sm);
    color: var(--text);
  }
  input:not([type='checkbox']):not([type='file']),
  textarea,
  select {
    width: 100%;
    min-height: var(--ctl-md);
    padding: var(--sp-1) var(--sp-2);
    border: 1px solid var(--line-2);
    border-radius: var(--radius);
    background: var(--panel-2);
    color: var(--text);
    font: var(--fs-md) / var(--lh-tight) var(--font);
  }
  textarea {
    min-height: 120px;
    padding: var(--sp-2);
    line-height: var(--lh);
    resize: vertical;
  }
  /* One focus treatment (polish D5): the token outline. */
  input:focus-visible,
  textarea:focus-visible,
  select:focus-visible,
  [tabindex]:focus-visible,
  a:focus-visible,
  summary:focus-visible {
    outline: var(--focus-outline);
    outline-offset: var(--focus-outline-offset);
  }
  [aria-invalid='true'] {
    border-color: var(--bad) !important;
  }
  .field-error {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
    margin-top: var(--sp-1);
    color: var(--bad);
    font-size: var(--fs-sm);
  }
  /* An error with Retry above the content it is about (Pipeline, Jobs, Resumes; audit round 4, S3/S4). */
  .alert {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
    margin: 0 0 var(--sp-3);
    padding: var(--sp-2) var(--sp-3);
    border: 1px solid rgb(var(--bad-rgb) / 0.6);
    border-radius: var(--radius);
    background: rgb(var(--bad-rgb) / 0.08);
    font-size: var(--fs-sm);
  }
  .alert .msg {
    flex: 1;
    min-width: 0;
  }
  .actions-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .actions-row .push {
    margin-left: auto;
  }
  a {
    color: var(--accent);
  }
  /* The loader is the shared .spin (controlStyles, polish D11). */
`;
