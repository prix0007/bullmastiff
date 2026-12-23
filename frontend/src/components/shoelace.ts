/**
 * Shoelace, cherry-picked: only the primitives the kit uses are registered (dialog, drawer,
 * dropdown + menu, select, tooltip, tabs, icon, spinner, switch; polish G0 adds radio-group,
 * radio-button, radio, checkbox and badge). Assets are local: the base path
 * is /shoelace/, and the "system" icon library (inline data: URIs, which `connect-src 'self'`
 * would block) is re-pointed at local SVG files.
 */
import { registerIconLibrary } from '@shoelace-style/shoelace/dist/utilities/icon-library.js';
import { setBasePath } from '@shoelace-style/shoelace/dist/utilities/base-path.js';
import '@shoelace-style/shoelace/dist/components/dialog/dialog.js';
import '@shoelace-style/shoelace/dist/components/drawer/drawer.js';
import '@shoelace-style/shoelace/dist/components/dropdown/dropdown.js';
import '@shoelace-style/shoelace/dist/components/menu/menu.js';
import '@shoelace-style/shoelace/dist/components/menu-item/menu-item.js';
import '@shoelace-style/shoelace/dist/components/select/select.js';
import '@shoelace-style/shoelace/dist/components/option/option.js';
import '@shoelace-style/shoelace/dist/components/tooltip/tooltip.js';
import '@shoelace-style/shoelace/dist/components/tab-group/tab-group.js';
import '@shoelace-style/shoelace/dist/components/tab/tab.js';
import '@shoelace-style/shoelace/dist/components/tab-panel/tab-panel.js';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';
import '@shoelace-style/shoelace/dist/components/spinner/spinner.js';
import '@shoelace-style/shoelace/dist/components/switch/switch.js';
import '@shoelace-style/shoelace/dist/components/radio-group/radio-group.js';
import '@shoelace-style/shoelace/dist/components/radio-button/radio-button.js';
import '@shoelace-style/shoelace/dist/components/radio/radio.js';
import '@shoelace-style/shoelace/dist/components/checkbox/checkbox.js';
import '@shoelace-style/shoelace/dist/components/badge/badge.js';
import { slPartStyles } from './sl-parts';
import './sl-select-race';
import './sl-dialog-race';

export const SHOELACE_BASE = `${import.meta.env.BASE_URL}shoelace`;

/** The gap every dropdown and select popup keeps from the window edge (the page gutter at 390, G9 p8-4). */
export const POPUP_EDGE = 16;

/**
 * sl-popup's shift padding is 0 and sl-dropdown / sl-select do not expose it, so a menu at 390 can
 * touch the window edge. Set it on the popup as it shows (sl-show is composed: the real target is the
 * first entry of the composed path). Tooltips are left alone.
 */
export function popupEdge(e: Event): void {
  const el = e.composedPath()[0] as (Element & { popup?: { shiftPadding: number } }) | undefined;
  if (!el || (el.localName !== 'sl-dropdown' && el.localName !== 'sl-select')) return;
  if (el.popup && el.popup.shiftPadding !== POPUP_EDGE) el.popup.shiftPadding = POPUP_EDGE;
}

let popupEdgeOn = false;

export function setupShoelace(): void {
  if (!popupEdgeOn) {
    document.addEventListener('sl-show', popupEdge, true);
    popupEdgeOn = true;
  }
  setBasePath(SHOELACE_BASE);
  // The Shoelace part theme for light-DOM primitives (shadow roots get it through controlStyles).
  const sheet = slPartStyles.styleSheet;
  if (sheet && !document.adoptedStyleSheets.includes(sheet)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  registerIconLibrary('system', {
    resolver: (name) => `${SHOELACE_BASE}/assets/system/${name}.svg`,
    mutator: (svg) => svg.setAttribute('fill', 'currentColor'),
  });
}
