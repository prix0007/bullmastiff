/**
 * Settings → Privacy & data, the desktop parts (desktop-shell-macos D4, D7, D11): Open at login,
 * restoring a pre-update backup, and Diagnostics → Copy report.
 */
import { ApiError, request } from '../../api';

/** One verified copy of the data, made before an update changed how it is stored. */
export interface PreUpdateBackup {
  name: string;
  from: number;
  to: number;
  created_ms: number;
  verified: boolean;
  bytes: number;
}

export type RestartKind = 'automatic' | 'manual';

function size(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** "Before update 19 → 20 · 6 Dec 2026, 09:05 · 2 KB". */
export function backupLabel(b: PreUpdateBackup): string {
  const when = new Date(b.created_ms).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return `Before update ${b.from} → ${b.to} · ${when} · ${size(b.bytes)}`;
}

/** What happens after a restore is staged. */
export function restartNote(kind: RestartKind): string {
  return kind === 'automatic' ? 'Restored. Bullmastiff is restarting onto the backup…' : 'Restore is ready. Restart Bullmastiff to finish.';
}

/** The desktop bridge answers 404 in a browser build. */
export function isDesktopMissing(e: unknown): boolean {
  return e instanceof ApiError && e.status === 404;
}

export const desktopApi = {
  backups: (signal?: AbortSignal) => request<{ backups: PreUpdateBackup[] }>('GET', '/api/backups/pre-update', undefined, { signal }),
  verify: (name: string, signal?: AbortSignal) =>
    request<{ ok: boolean; schema_version: number; tables: number; rows: number }>('POST', '/api/backups/pre-update/verify', { name }, { signal }),
  restore: (name: string) => request<{ staged: boolean; restart: RestartKind }>('POST', '/api/backups/pre-update/restore', { name }),
  report: () => request<{ text: string }>('GET', '/api/diagnostics/report'),
  autostart: (signal?: AbortSignal) => request<{ enabled: boolean }>('GET', '/api/desktop/autostart', undefined, { signal }),
  setAutostart: (enabled: boolean) => request<{ enabled: boolean }>('PUT', '/api/desktop/autostart', { enabled }),
  /** A native folder picker in the app; null when cancelled. Throws a 404 ApiError in a browser. */
  pickFolder: (title?: string) => request<{ path: string | null }>('POST', '/api/desktop/pick-folder', { title }),
  /** A native file picker in the app; null when cancelled. Throws a 404 ApiError in a browser. */
  pickFile: (extensions: string[] = [], title?: string) => request<{ path: string | null }>('POST', '/api/desktop/pick-file', { title, extensions }),
};
