import { describe, expect, it } from 'vitest';
import { checkStatusIcon, checkStatusText, reportText, summaryText, type SystemReport } from './system-model';

const report: SystemReport = {
  version: '0.1.0',
  os: 'macos',
  arch: 'aarch64',
  deep: false,
  summary: { ok: 1, warn: 1, fail: 1 },
  checks: [
    { id: 'data_dir', group: 'folders', label: 'Data folder', status: 'ok', message: 'Writable', hint: null, path: '~/Bullmastiff' },
    { id: 'tool:pdftotext', group: 'tools', label: 'PDF text reader', status: 'warn', message: 'Not installed', hint: 'Upload a DOCX or TXT instead.', path: null },
    { id: 'tool:tectonic', group: 'tools', label: 'PDF engine', status: 'fail', message: 'Not installed', hint: 'Set RESUME_TECTONIC to its full path.', path: null },
  ],
};

describe('system check model', () => {
  it('names every status in words (never colour alone)', () => {
    expect(checkStatusText('ok')).toBe('OK');
    expect(checkStatusText('warn')).toBe('Warning');
    expect(checkStatusText('fail')).toBe('Problem');
    expect(new Set(['ok', 'warn', 'fail'].map((s) => checkStatusIcon(s as 'ok')))).toHaveProperty('size', 3);
  });

  it('sums the report up', () => {
    expect(summaryText(report.summary)).toBe('1 problem, 1 warning');
    expect(summaryText({ ok: 12, warn: 0, fail: 0 })).toBe('All 12 checks passed');
    expect(summaryText({ ok: 3, warn: 2, fail: 0 })).toBe('2 warnings');
    expect(summaryText({ ok: 0, warn: 0, fail: 2 })).toBe('2 problems');
  });

  it('copies a plain-text report with each status, message and fix', () => {
    const text = reportText(report);
    expect(text).toContain('Bullmastiff system check');
    expect(text).toContain('0.1.0 (macos aarch64)');
    expect(text).toContain('[OK] Data folder: Writable (~/Bullmastiff)');
    expect(text).toContain('[Problem] PDF engine: Not installed');
    expect(text).toContain('Fix: Set RESUME_TECTONIC to its full path.');
    expect(text).toContain('1 problem, 1 warning');
  });

  it('marks a deep report', () => {
    expect(reportText({ ...report, deep: true })).toContain('deep check');
  });
});
