import type { LitElement } from 'lit';

/** Mount a kit element in the document and wait for its first render. */
export async function mount<T extends LitElement>(html: string): Promise<T> {
  const host = document.createElement('div');
  host.innerHTML = html;
  document.body.append(host);
  const el = host.firstElementChild as T;
  await el.updateComplete;
  return el;
}

export function shadow(el: Element): ShadowRoot {
  if (!el.shadowRoot) throw new Error(`${el.tagName} has no shadow root`);
  return el.shadowRoot;
}

export function $(el: Element, sel: string): HTMLElement {
  const found = shadow(el).querySelector<HTMLElement>(sel);
  if (!found) throw new Error(`${sel} not found in ${el.tagName}`);
  return found;
}

/** Let pending promises settle (microtasks) and Lit re-render. */
export async function settle(el?: LitElement): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
  if (el) await el.updateComplete;
}

export function srStatus(): string {
  return document.getElementById('sr-status')?.textContent ?? '';
}

export function ensureSrStatus(): void {
  if (!document.getElementById('sr-status')) {
    const live = document.createElement('div');
    live.id = 'sr-status';
    live.setAttribute('role', 'status');
    document.body.append(live);
  }
}
