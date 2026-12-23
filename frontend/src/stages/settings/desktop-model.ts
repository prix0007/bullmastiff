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

export type UpdateState = 'unavailable' | 'idle' | 'checking' | 'up_to_date' | 'downloading' | 'ready' | 'installing' | 'failed';

/** Automatic updates as the desktop app reports them (`GET /api/desktop/update`). */
export interface UpdateStatus {
  state: UpdateState;
  current: string;
  version: string | null;
  percent: number | null;
  auto: boolean;
  error: string | null;
}

/** One line on where updates stand. */
export function updateLine(u: UpdateStatus): string {
  const next = u.version ? `Bullmastiff ${u.version}` : 'The update';
  switch (u.state) {
    case 'checking':
      return 'Checking for updates…';
    case 'downloading':
      return `Downloading ${next}${u.percent === null ? '' : ` (${u.percent}%)`}…`;
    case 'ready':
      return `${next} is ready. Restart to update.`;
    case 'installing':
      return `Installing ${next}…`;
    case 'failed':
      return u.error ?? "Couldn't get the update. Try again.";
    case 'up_to_date':
      return `Bullmastiff ${u.current} is the newest version.`;
    case 'unavailable':
      return `Bullmastiff ${u.current}. This build can't check for updates.`;
    default:
      return `Bullmastiff ${u.current}.`;
  }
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
  /** Show the newest downloaded file in Finder. */
  revealDownload: () => request<{ ok: boolean }>('POST', '/api/desktop/reveal-download', {}),
  update: (signal?: AbortSignal) => request<UpdateStatus>('GET', '/api/desktop/update', undefined, { signal }),
  setAutoUpdate: (enabled: boolean) => request<UpdateStatus>('PUT', '/api/desktop/update', { enabled }),
  checkUpdate: () => request<UpdateStatus>('POST', '/api/desktop/update/check', {}),
  /** Installs and restarts the app: this page goes away. Throws a 409 with the reason when it can't. */
  installUpdate: () => request<{ ok: boolean }>('POST', '/api/desktop/update/install', {}),
  /** A native folder picker in the app; null when cancelled. Throws a 404 ApiError in a browser. */
  pickFolder: (title?: string) => request<{ path: string | null }>('POST', '/api/desktop/pick-folder', { title }),
  /** A native file picker in the app; null when cancelled. Throws a 404 ApiError in a browser. */
  pickFile: (extensions: string[] = [], title?: string) => request<{ path: string | null }>('POST', '/api/desktop/pick-file', { title, extensions }),
};
