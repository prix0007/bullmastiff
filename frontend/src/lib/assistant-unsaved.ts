/**
 * Items with unsaved edits in an open editor (add-assistant tasks 6.2, ask-claude-improve C1): a
 * stage marks the item it edits ("letter:<id>") while its text differs from the saved text, and the
 * assistant holds every card that would write to it, so an accept never replaces the user's edits
 * silently. The server's version check covers saved changes.
 *
 * Every open tab counts (harden-assistant H9): each tab announces its own marks on the
 * `hud-unsaved` BroadcastChannel, and `unsavedItems` is this tab's marks plus the other tabs'.
 */
import { signal } from './signal';

/** This tab's marks plus every other open tab's: what holds the assistant's cards. */
export const unsavedItems = signal<ReadonlySet<string>>(new Set());

/** This tab's own marks. */
const local = signal<ReadonlySet<string>>(new Set());
/** The other tabs' marks, by tab. */
const remote = new Map<string, string[]>();

const CHANNEL = 'hud-unsaved';
const TAB = `tab-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
/** Most keys a tab's message may carry (the server takes at most 20 per turn). */
const MAX_KEYS = 20;

type Message = { type: 'state'; tab: string; keys: string[] } | { type: 'hello'; tab: string } | { type: 'bye'; tab: string };

let channel: BroadcastChannel | null = null;

function recompute(): void {
  const all = new Set(local.get());
  for (const keys of remote.values()) for (const k of keys) all.add(k);
  const cur = unsavedItems.get();
  if (all.size === cur.size && [...all].every((k) => cur.has(k))) return;
  unsavedItems.set(all);
}

function post(m: Message): void {
  try {
    channel?.postMessage(m);
  } catch {
    /* a closed channel: the other tabs ask again with hello */
  }
}

function announceState(): void {
  post({ type: 'state', tab: TAB, keys: [...local.get()].slice(0, MAX_KEYS) });
}

function onMessage(e: MessageEvent): void {
  const m = e.data as Partial<Message> | null;
  if (!m || typeof m !== 'object' || typeof m.tab !== 'string' || m.tab === TAB || m.tab.length > 80) return;
  if (m.type === 'hello') {
    announceState();
    return;
  }
  if (m.type === 'bye') remote.delete(m.tab);
  else if (m.type === 'state' && Array.isArray(m.keys)) {
    const keys = m.keys.filter((k): k is string => typeof k === 'string' && k.length <= 160 && /^[A-Za-z0-9_-]{1,40}:\S/.test(k)).slice(0, MAX_KEYS);
    if (keys.length) remote.set(m.tab, keys);
    else remote.delete(m.tab);
  }
  recompute();
}

function connect(): void {
  if (channel || typeof BroadcastChannel !== 'function') return;
  try {
    channel = new BroadcastChannel(CHANNEL);
  } catch {
    return;
  }
  channel.onmessage = onMessage;
  // A new tab asks the others for their marks; on leaving, it takes its own away.
  post({ type: 'hello', tab: TAB });
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => post({ type: 'bye', tab: TAB }));
    // Back from the back/forward cache: the other tabs dropped this one's marks; say them again.
    window.addEventListener('pageshow', (e) => {
      if (!(e as PageTransitionEvent).persisted) return;
      post({ type: 'hello', tab: TAB });
      announceState();
    });
  }
}

connect();

function setLocal(next: ReadonlySet<string>): void {
  local.set(next);
  announceState();
  recompute();
}

/** Mark or clear `kind:id` (an unchanged mark changes nothing). */
export function setUnsaved(kind: string, id: string, dirty: boolean): void {
  const key = `${kind}:${id}`;
  const cur = local.get();
  if (cur.has(key) === dirty) return;
  const next = new Set(cur);
  if (dirty) next.add(key);
  else next.delete(key);
  setLocal(next);
}

/** Clear every mark of `kind` (the editor closed). */
export function clearUnsaved(kind: string): void {
  const cur = local.get();
  const next = new Set([...cur].filter((k) => !k.startsWith(`${kind}:`)));
  if (next.size !== cur.size) setLocal(next);
}

/** The marks of `kind` become exactly `id` (an editor with unsaved edits) or none; no change, no update. */
export function markOnly(kind: string, id: string | null): void {
  const cur = local.get();
  const mine = [...cur].filter((k) => k.startsWith(`${kind}:`));
  if (id === null ? mine.length === 0 : mine.length === 1 && mine[0] === `${kind}:${id}`) return;
  const next = new Set([...cur].filter((k) => !k.startsWith(`${kind}:`)));
  if (id !== null) next.add(`${kind}:${id}`);
  setLocal(next);
}
