// desktop-ai-provider 6 (D6): the monthly AI limit notice in the bell. It reads as its own text,
// has no "Top:" line, and opens Settings → Connections instead of Jobs.
import { describe, expect, it } from 'vitest';
import { notifGo, notifSub, notifText, type BellItem } from '../src/shell/bell-model';

const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);

const limit: BellItem = {
  id: 7,
  kind: 'ai_limit',
  read: false,
  count: 1,
  query: 'Monthly AI limit reached. Background AI paused until January 1.',
  created_ms: NOW - 120_000,
  run_id: null,
  top: { title: '', company: '', score: 0 },
};

const matches: BellItem = { id: 8, kind: 'new_matches', read: true, count: 3, query: 'frontend', created_ms: NOW, run_id: 42, top: { title: 'Engineer', company: 'Northwind Labs', score: 81 } };

describe('bell: the monthly AI limit notice', () => {
  it('shows the notice text, not a match count', () => {
    expect(notifText(limit)).toBe('Monthly AI limit reached. Background AI paused until January 1.');
    expect(notifText(limit)).not.toContain('match');
  });

  it('has no Top line, only the time and read state', () => {
    expect(notifSub(limit, NOW)).toBe('2m ago · unread');
  });

  it('opens Settings → Connections with its own label', () => {
    expect(notifGo(limit)).toEqual({ hash: '#settings-connections', label: 'Open Settings', icon: 'gear' });
  });

  it('keeps saved-search notifications as they were', () => {
    expect(notifText(matches)).toContain('frontend');
    expect(notifGo(matches)).toEqual({ hash: '#/jobs/run/42', label: 'Open in Jobs', icon: 'briefcase' });
    expect(notifGo({ ...matches, run_id: null })).toEqual({ hash: '#/jobs/query/frontend', label: 'Open in Jobs', icon: 'briefcase' });
  });
});
