import { css } from 'lit';

/**
 * The first-run setup's own layout (desktop-first-run D1): the step components, the checklist and
 * the full-window first-run dialog. The step components render in the light DOM of their host (the
 * wizard in the document, Settings → Account in the Settings shadow root), and the CSP refuses
 * <style> tags, so this one sheet is adopted by each root that shows them, scoped to the hosts.
 */
export const setupStyles = css`
  /* First run fills the window; the content stays readable at 720 px. */
  dialog.wiz.first-run {
    width: 100vw;
    max-width: 100vw;
    height: 100dvh;
    max-height: 100dvh;
    margin: 0;
    border-radius: 0;
  }
  dialog.wiz.first-run form {
    max-width: 720px;
    margin-inline: auto;
    height: 100%;
  }
  .wiz-saved.has {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
    margin-bottom: var(--sp-3);
    padding: var(--sp-2) var(--sp-3);
    border: var(--border);
    border-left: 3px solid var(--ok);
    border-radius: var(--radius);
    font-size: var(--fs-sm);
  }
  .wiz-saved.has.bad {
    border-left-color: var(--bad);
  }
  .setup-tagline {
    margin: 0 0 var(--sp-3);
    font-size: var(--fs-lg);
    font-weight: 600;
  }
  .setup-privacy {
    margin: 0 0 var(--sp-4);
  }
  .setup-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
    margin-block: var(--sp-3);
  }
  .setup-choice {
    display: grid;
    gap: var(--sp-2);
    margin: 0 0 var(--sp-3);
    padding: 0;
    border: 0;
  }
  .setup-choice legend {
    margin-bottom: var(--sp-2);
    font-weight: 600;
  }
  .setup-option {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: start;
    gap: var(--sp-2);
    min-height: 24px;
    padding: var(--sp-2) var(--sp-3);
    border: var(--border);
    border-radius: var(--radius);
  }
  .setup-option input {
    margin-top: 0.2em;
    min-width: 16px;
    min-height: 16px;
  }
  .setup-option .sub {
    display: block;
    color: var(--muted);
    font-size: var(--fs-sm);
  }
  .setup-walk {
    margin: 0 0 var(--sp-3);
    padding-inline-start: var(--sp-5);
  }
  .setup-walk li + li {
    margin-top: var(--sp-1);
  }
  .setup-result {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-2);
    min-height: 1.5em;
    margin: var(--sp-2) 0 0;
  }
  .setup-result.ok {
    color: var(--ok);
  }
  .setup-result.bad {
    color: var(--bad);
  }
  .setup-list {
    display: grid;
    gap: var(--sp-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .setup-row {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--sp-1) var(--sp-3);
    padding: var(--sp-2) var(--sp-3);
    border: var(--border);
    border-radius: var(--radius);
  }
  .setup-row > sl-icon {
    font-size: var(--icon-md);
  }
  .setup-row[data-done='true'] > sl-icon {
    color: var(--ok);
  }
  .setup-row[data-done='false'] > sl-icon {
    color: var(--muted);
  }
  .setup-row .what {
    display: grid;
    gap: var(--sp-1);
    min-width: 0;
  }
  .setup-row .state {
    color: var(--muted);
    font-size: var(--fs-sm);
    overflow-wrap: anywhere;
  }
  .setup-row progress {
    grid-column: 2 / -1;
    width: 100%;
    height: 6px;
  }
  .setup-more {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .setup-folder summary {
    cursor: pointer;
    min-height: 24px;
  }
  .setup-folder .row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-2);
    align-items: flex-end;
  }
  .setup-folder .row .field {
    flex: 1 1 260px;
  }
  @media (max-width: 599px) {
    .setup-row {
      grid-template-columns: auto minmax(0, 1fr);
    }
    .setup-row .act {
      grid-column: 2;
      justify-self: start;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    dialog.wiz,
    dialog.wiz * {
      transition: none !important;
      animation: none !important;
    }
  }
`;

const SCOPE = 'hud-onboarding, hud-settings-account';
let sheet: CSSStyleSheet | null = null;
const adopted = new WeakSet<Document | ShadowRoot>();

/**
 * Adopt the setup sheet in `el`'s root, once per root. The shared controls come from the host's
 * own sheets (the wizard adopts the sources sheet; Settings has its own).
 */
export function adoptSetupStyles(el: Node): void {
  const root = el.getRootNode();
  if (!(root instanceof Document || root instanceof ShadowRoot) || adopted.has(root)) return;
  try {
    if (!sheet) {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(`@scope (${SCOPE}) { ${setupStyles.cssText} }`);
    }
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    adopted.add(root);
  } catch {
    // No constructable stylesheets (a test DOM): the controls still work unstyled.
  }
}
