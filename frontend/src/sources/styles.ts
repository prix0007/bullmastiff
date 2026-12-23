import SOURCES_CSS from './sources.css?inline';
import { controlStyles, dialogStyles } from '../components/styles';
import { formStyles } from '../components/form-styles';

/**
 * The sources components render in the light DOM of whatever hosts them: the shell (the wizard)
 * or the Settings stage's shadow root (Your links and resume). The app's CSP has no
 * 'unsafe-inline' style-src, so a <style> tag is refused: the rules go in one constructed sheet,
 * adopted once by each root that shows one of them.
 */
let sheet: CSSStyleSheet | null = null;
let standard: CSSStyleSheet | null = null;
const adopted = new WeakSet<Document | ShadowRoot>();

/** The hosts whose light DOM shows the sources components (polish G8). */
export const STANDARD_SCOPE = 'hud-onboarding, hud-profile-sources';

/**
 * The shared controls, fields and dialogs (polish D4, D8, D10, D11, D14) for these light-DOM hosts:
 * the wizard lives in the document, which has none of them, and the Settings shadow root has no
 * formStyles or dialogStyles. Scoped to the hosts, so nothing else on the page changes: one
 * source of truth, no local copies.
 */
export function standardSheetText(): string {
  return `@scope (${STANDARD_SCOPE}) { ${controlStyles.cssText} ${formStyles.cssText} ${dialogStyles.cssText} }`;
}

export function adoptSourcesStyles(el: Node): void {
  const root = el.getRootNode();
  if (!(root instanceof Document || root instanceof ShadowRoot) || adopted.has(root)) return;
  try {
    if (!sheet) {
      standard = new CSSStyleSheet();
      standard.replaceSync(standardSheetText());
      sheet = new CSSStyleSheet();
      // In the same scope as the shared sheet: scope proximity ties, so this layout, adopted after it,
      // refines it by plain specificity and order (an unscoped rule would lose every tie to a scoped one).
      sheet.replaceSync(`@scope (${STANDARD_SCOPE}) { ${SOURCES_CSS} }`);
    }
    // The shared sheet first, so the local layout below can refine it.
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, standard!, sheet];
    adopted.add(root);
  } catch {
    // No constructable stylesheets (an old engine or a test DOM): the controls still work unstyled.
  }
}

/** "24 KB", "4.8 MB" (decimal units, as file managers show them). */
export function fileSize(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1000))} KB`;
}

/** "2.1" of "2.1 of 4.8 MB". */
export const mb = (bytes: number) => (bytes / 1_000_000).toFixed(1);
