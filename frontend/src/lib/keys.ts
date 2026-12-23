/**
 * Global single-key shortcuts. Ignored while the user types in a field (deep active element),
 * unless the shortcut opts in (Esc-like keys). Returns an unregister function.
 */
type Handler = (e: KeyboardEvent) => void;

export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
/** The assistant's shortcut (add-assistant D1): ⌘K is the palette and `?` the shortcuts. */
export const ASSISTANT_SHORTCUT_LABEL = IS_MAC ? '⌘J' : 'Ctrl J';
interface Shortcut {
  key: string;
  handler: Handler;
  whileTyping: boolean;
}

const shortcuts: Shortcut[] = [];

export function deepActiveElement(root: Document | ShadowRoot = document): Element | null {
  const a = root.activeElement;
  return a?.shadowRoot ? deepActiveElement(a.shadowRoot) ?? a : a;
}

export function isTyping(): boolean {
  const el = deepActiveElement();
  if (!el) return false;
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file'].includes(type);
  }
  return false;
}

function onKey(e: KeyboardEvent): void {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
  for (const s of shortcuts) {
    if (s.key !== e.key) continue;
    if (!s.whileTyping && isTyping()) continue;
    s.handler(e);
    return;
  }
}

let installed = false;
export function shortcut(key: string, handler: Handler, opts: { whileTyping?: boolean } = {}): () => void {
  if (!installed) {
    document.addEventListener('keydown', onKey);
    installed = true;
  }
  const s: Shortcut = { key, handler, whileTyping: opts.whileTyping ?? false };
  shortcuts.push(s);
  return () => {
    const i = shortcuts.indexOf(s);
    if (i >= 0) shortcuts.splice(i, 1);
  };
}
