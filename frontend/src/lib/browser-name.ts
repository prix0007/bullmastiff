import { api, type MissionsDoc } from '../api';
import { signal } from './signal';

/**
 * The auto-apply browser's name for the copy (desktop-first-run D6). Auto-apply runs on the
 * detected or chosen Chromium-family browser, so the HUD names that browser ("Show in Edge") and
 * never a fixed brand. Until the name is known it reads "the browser".
 *
 * This is the only file that may name a brand (the detection list below); a lint in
 * test/browser-name.test.ts checks the rest of frontend/src.
 */

/** The browsers detection looks for, in order (`src/apply/browser.rs` KNOWN_BROWSERS). */
export const DETECTED_BROWSERS = ['Brave', 'Chrome', 'Chromium', 'Edge'] as const;

export interface BrowserInfo {
  name?: string | null;
}

/** The chosen browser, from the missions listing or `GET /api/apply/browser`. */
export const applyBrowser = signal<BrowserInfo | null>(null);

const known = (b: BrowserInfo | null | undefined): string | null => {
  const n = b?.name?.trim();
  return n ? n : null;
};

/** "Edge", or "the browser" while the name is unknown. */
export function browserName(b: BrowserInfo | null | undefined = applyBrowser.get()): string {
  return known(b) ?? 'the browser';
}

/** "the Edge window", or "the browser window". */
export function browserWindow(b: BrowserInfo | null | undefined = applyBrowser.get()): string {
  return `the ${known(b) ?? 'browser'} window`;
}

/** browserWindow() at the start of a sentence: "The Edge window". */
export function BrowserWindow(b: BrowserInfo | null | undefined = applyBrowser.get()): string {
  return `The ${known(b) ?? 'browser'} window`;
}

/** browserName() at the start of a sentence: "Edge", or "The browser". */
export function BrowserName(b: BrowserInfo | null | undefined = applyBrowser.get()): string {
  const n = browserName(b);
  return n.charAt(0).toUpperCase() + n.slice(1);
}

/** Keep the name the server reports (an older server sends none: what is known stays). */
export function noteBrowser(doc: Pick<MissionsDoc, 'browser'> | null | undefined): void {
  const n = known(doc?.browser);
  if (n && n !== known(applyBrowser.get())) applyBrowser.set({ name: n });
}

/** "Brave, Chrome, Chromium or Edge": the browsers auto-apply supports, for the install copy. */
export function supportedBrowsers(): string {
  const all = [...DETECTED_BROWSERS];
  return `${all.slice(0, -1).join(', ')} or ${all[all.length - 1]}`;
}

let asked: Promise<void> | null = null;

/** Ask the server once per page when nothing has named the browser yet (a session after a reload). */
export function ensureBrowserName(): void {
  if (known(applyBrowser.get()) || asked) return;
  asked = api.apply
    .browser()
    .then((d) => {
      if (d.selected && !known(applyBrowser.get())) applyBrowser.set({ name: d.selected.name });
    })
    .catch(() => {
      asked = null;
    });
}
