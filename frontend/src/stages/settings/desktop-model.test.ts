import { describe, expect, it } from 'vitest';
import { backupLabel, restartNote, isDesktopMissing, type PreUpdateBackup } from './desktop-model';
import { ApiError } from '../../api';

const b: PreUpdateBackup = { name: 'pre-update-v19-to-v20-1765000000000', from: 19, to: 20, created_ms: 1765000000000, verified: true, bytes: 2048 };

describe('desktop settings model', () => {
  it('labels a backup by its update and size', () => {
    const label = backupLabel(b);
    expect(label).toContain('Before update 19 → 20');
    expect(label).toContain('2 KB');
  });

  it('says how the restore finishes', () => {
    expect(restartNote('automatic')).toMatch(/restarting/i);
    expect(restartNote('manual')).toMatch(/Restart Bullmastiff/);
  });

  it('treats a 404 from the bridge as a browser build', () => {
    expect(isDesktopMissing(new ApiError({ status: 404, kind: 'http', message: 'only in the desktop app' }))).toBe(true);
    expect(isDesktopMissing(new ApiError({ status: 500, kind: 'server', message: 'x' }))).toBe(false);
    expect(isDesktopMissing(new Error('x'))).toBe(false);
  });
});
