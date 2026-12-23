import { announce } from './announce';
import { toasts } from './toast';
import { desktopApi, updateLine, type UpdateStatus } from '../stages/settings/desktop-model';

/**
 * What the desktop app tells the HUD, as window events (the page has no native access): a download
 * ended, and where an update stands. A browser build gets neither: the browser shows its own.
 */
export const DOWNLOAD_EVENT = 'bullmastiff:download';
export const UPDATE_EVENT = 'bullmastiff:update';

function onDownload(e: Event): void {
  const d = (e as CustomEvent<{ ok: boolean; file: string | null }>).detail;
  const file = d.file ?? 'the file';
  const message = d.ok ? `Saved ${file} to Downloads` : `Couldn't save ${file}. Try again.`;
  // No key: two files saved in a row each get their own message.
  toasts.show({
    message,
    variant: d.ok ? 'ok' : 'error',
    ...(d.ok ? { action: { label: 'Show in Finder', run: () => void reveal() }, timeoutMs: 8_000 } : {}),
  });
  announce(message);
}

async function reveal(): Promise<void> {
  try {
    await desktopApi.revealDownload();
  } catch (err) {
    toasts.show({ message: (err as Error).message || "Couldn't show the file.", variant: 'error' });
  }
}

/** Install and restart; says why when it can't. */
export async function restartToUpdate(): Promise<void> {
  try {
    await desktopApi.installUpdate();
  } catch (err) {
    toasts.show({ message: (err as Error).message || "The update couldn't be installed.", variant: 'error', key: 'update' });
  }
}

/** The version whose "ready" message was already shown: said once, then it stays in Settings. */
let told: string | null = null;

function offer(u: UpdateStatus): void {
  if (u.state !== 'ready' || !u.version || told === u.version) return;
  told = u.version;
  const message = updateLine(u);
  toasts.show({ message, variant: 'info', key: 'update', action: { label: 'Restart to update', run: () => void restartToUpdate() } });
  announce(message);
}

const onUpdate = (e: Event) => offer((e as CustomEvent<UpdateStatus>).detail);

/** Listen for the desktop app's events; returns the undo. */
export function listenToDesktop(): () => void {
  window.addEventListener(DOWNLOAD_EVENT, onDownload);
  window.addEventListener(UPDATE_EVENT, onUpdate);
  // An update that became ready before this page loaded. 404 in a browser build.
  void desktopApi.update().then(offer, () => undefined);
  return () => {
    window.removeEventListener(DOWNLOAD_EVENT, onDownload);
    window.removeEventListener(UPDATE_EVENT, onUpdate);
    told = null;
  };
}
