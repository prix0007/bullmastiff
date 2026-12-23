/**
 * Whether this computer is online (desktop-first-run D10). The browser's `online`/`offline` events
 * drive it; the offline banner may confirm a drop with `GET /api/setup/status` (`network.online`).
 * While offline, the actions that need the internet fail at once with "You're offline." (and Retry)
 * instead of waiting for a timeout: see `isNetworkAction`. Nothing here imports the API client, so
 * `api.ts` can ask `isOffline()` without an import cycle.
 */
import { signal } from './signal';

export const OFFLINE_BANNER = "You're offline. Search, AI and email are paused; your data is safe.";
export const OFFLINE_ERROR = "You're offline.";
export const BACK_ONLINE = 'Back online';

const initial = typeof navigator === 'undefined' || navigator.onLine !== false;
/** true while online. Starts from `navigator.onLine` (unknown counts as online). */
export const online = signal<boolean>(initial);

export function isOffline(): boolean {
  return !online.get();
}

/**
 * The requests that need the internet: job search and the index refresh, AI (the assistant, chat,
 * rerank, key checks), and Gmail (checks, tests, sends, connecting). Everything else is local and
 * keeps working offline.
 */
const NETWORK: ReadonlyArray<[string, RegExp]> = [
  ['POST', /^\/api\/jobs\/(search|search\/more|rerank|rerank\/offer|index\/refresh)$/],
  ['POST', /^\/api\/saved-searches\/[^/]+\/run$/],
  ['POST', /^\/api\/(chat|assistant)$/],
  ['POST', /^\/api\/ai\/key\/validate$/],
  ['POST', /^\/api\/(inbox|tracking)\/check$/],
  ['POST', /^\/api\/mail\/test$/],
  ['PUT', /^\/api\/mail\/account$/],
  ['POST', /^\/api\/(emails|letters)\/[^/]+\/send$/],
];

export function isNetworkAction(method: string, path: string): boolean {
  const p = path.split('?')[0] ?? '';
  return NETWORK.some(([m, re]) => m === method.toUpperCase() && re.test(p));
}

let wired = false;
/** Follow the browser's online/offline events (the shell calls this once). */
export function watchNetwork(): void {
  if (wired || typeof window === 'undefined') return;
  wired = true;
  window.addEventListener('online', () => online.set(true));
  window.addEventListener('offline', () => online.set(false));
}

/** Tests only. */
export function resetNetwork(): void {
  online.set(true);
}
