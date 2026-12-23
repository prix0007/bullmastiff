// p4 T2a (port-a): the shell's pure models: Activity counts (R4), topbar stats (R9), the tour,
// onboarding validation, the bell's wording and the shared formatters.
import { describe, expect, it } from 'vitest';
import type { Run, Stats } from '../src/api';
import { queueCounts, queueSummary, runBadge, runStateLabel, sortRuns, statusText, stepOf, visibleRuns } from '../src/shell/activity-model';
import { statCells } from '../src/shell/stats-model';
import { TOUR_STEPS, placeCard } from '../src/shell/tour-steps';
import { validateAccount } from '../src/shell/onboarding-model';
import { notifSub, notifText } from '../src/shell/bell-model';
import { ago, boldParts, every, matchesText, plural, until } from '../src/lib/format';

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);

const run = (over: Partial<Run>): Run => ({
  id: 'r1',
  job: 'Acme Frontend',
  status: 'running',
  log: ['fetching', '  -> detail', 'building'],
  app_id: null,
  error: null,
  started_ms: NOW - 10_000,
  running_ms: NOW - 8_000,
  finished_ms: null,
  position: null,
  ...over,
});

describe('Activity model (audit R4: failures are counted on their own)', () => {
  it('counts active, done and failed separately', () => {
    const runs = [run({ id: 'a' }), run({ id: 'b', status: 'queued', position: 1 }), run({ id: 'c', status: 'done' }), run({ id: 'd', status: 'failed', error: 'no JD' })];
    expect(queueCounts(runs)).toEqual({ active: 2, done: 1, failed: 1 });
    expect(queueSummary(queueCounts(runs))).toBe('2 active · 1 done · 1 failed');
  });

  it('a lone failed run reads "1 failed", never "finished"', () => {
    const s = queueSummary(queueCounts([run({ status: 'failed' })]));
    expect(s).toContain('1 failed');
    expect(s).not.toContain('finished');
  });

  it('says idle when nothing ran', () => {
    expect(queueSummary(queueCounts([]))).toBe('idle');
  });

  it('the topbar status: idle, or how many are building', () => {
    expect(statusText([])).toBe('idle');
    expect(statusText([run({ status: 'done' })])).toBe('idle');
    expect(statusText([run({}), run({ id: 'q', status: 'queued', position: 1 })])).toBe('2 building');
    expect(statusText([run({})])).toBe('1 building');
  });

  it('shows runs started or seen in this tab, plus anything still active', () => {
    const runs = [run({ id: 'old', status: 'done' }), run({ id: 'mine', status: 'failed' }), run({ id: 'live' })];
    expect(visibleRuns(runs, new Set(['mine'])).map((r) => r.id).sort()).toEqual(['live', 'mine']);
  });

  it('orders running, queued, failed, done', () => {
    const runs = [run({ id: 'd', status: 'done' }), run({ id: 'f', status: 'failed' }), run({ id: 'q', status: 'queued', position: 1 }), run({ id: 'r' })];
    expect(sortRuns(runs).map((r) => r.id)).toEqual(['r', 'q', 'f', 'd']);
  });

  it('the current step skips detail lines; badges and the labelled state', () => {
    expect(stepOf(run({}))).toBe('building');
    expect(runBadge(run({ status: 'queued', position: 2 }))).toBe('Queued #2');
    expect(runBadge(run({ status: 'failed' }))).toBe('Failed');
    expect(runStateLabel(run({ status: 'queued', position: 3 }))).toBe('queued #3');
    expect(runStateLabel(run({ status: 'failed' }))).toBe('failed');
  });
});

describe('topbar stats (audit R9)', () => {
  const zero: Stats = { total: 0, by_status: {}, avg_match: 0, downloads: 0, top_gaps: [] };

  it('zero values are flagged so they render muted, and Avg ATS is "—" with no resumes', () => {
    const cells = statCells(zero);
    expect(cells.map((c) => c.key)).toEqual(['total', 'applied', 'interview', 'offer', 'avg', 'downloads']);
    expect(cells.every((c) => c.zero)).toBe(true);
    expect(cells.find((c) => c.key === 'avg')?.value).toBe('—');
  });

  it('non-zero values keep their tone; Avg ATS is a percentage', () => {
    const cells = statCells({ total: 2, by_status: { interview: 1 }, avg_match: 81.25, downloads: 3, top_gaps: [] });
    const by = Object.fromEntries(cells.map((c) => [c.key, c]));
    expect(by.total?.value).toBe('2');
    expect(by.interview).toMatchObject({ value: '1', zero: false, tone: 'warn' });
    expect(by.offer).toMatchObject({ value: '0', zero: true });
    expect(by.avg).toMatchObject({ value: '81.3%', zero: false });
  });

  it('before the first answer every value is "—"', () => {
    expect(statCells(null).every((c) => c.value === '—' && c.zero)).toBe(true);
  });
});

describe('guided tour', () => {
  it('has at least 7 steps: Welcome first, Find roles on the Jobs nav, Paste a job with Show me, ready last', () => {
    expect(TOUR_STEPS.length).toBeGreaterThanOrEqual(7);
    expect(TOUR_STEPS[0]?.title).toContain('Welcome');
    expect(TOUR_STEPS[0]?.target).toBeUndefined();
    expect(TOUR_STEPS[1]).toMatchObject({ title: 'Find roles', stage: 'jobs' });
    expect(TOUR_STEPS[1]?.target).toContain('[data-testid="nav-jobs"]');
    expect(TOUR_STEPS[2]?.title).toContain('Paste a job');
    expect(TOUR_STEPS[2]?.show?.kind).toBe('paste-jd');
    const last = TOUR_STEPS[TOUR_STEPS.length - 1];
    expect(last?.final).toBe(true);
    expect(last?.title).toContain('ready');
    expect(TOUR_STEPS.filter((s) => s.final)).toHaveLength(1);
  });

  it('places the card right of a narrow target (the nav), else below, above, or clamped inside', () => {
    const vp = { w: 1440, h: 900 };
    const card = { w: 360, h: 220 };
    expect(placeCard({ left: 8, top: 100, right: 176, bottom: 140 }, card, vp)).toEqual({ x: 192, y: 100 });
    expect(placeCard({ left: 300, top: 100, right: 1400, bottom: 300 }, card, vp)).toEqual({ x: 300, y: 316 });
    expect(placeCard({ left: 300, top: 600, right: 1400, bottom: 880 }, card, vp)).toEqual({ x: 300, y: 364 });
    const p = placeCard({ left: 0, top: 0, right: 1440, bottom: 900 }, card, vp);
    expect(p.x).toBeGreaterThanOrEqual(16);
    expect(p.y + card.h).toBeLessThanOrEqual(vp.h - 16);
  });
});

describe('onboarding validation', () => {
  it('asks for a name and a valid email, per field', () => {
    expect(validateAccount('', 'a@b.co')).toEqual({ name: 'Enter your name.' });
    expect(validateAccount('Test User', 'not-an-email').email).toContain('valid email');
    expect(validateAccount('  ', 'x')).toHaveProperty('name');
    expect(validateAccount('Test User', 'test.user@example.com')).toEqual({});
  });
});

describe('bell wording', () => {
  it('names the count and the query, and the top match with when and read state', () => {
    const n = { id: '3', read: false, count: 2, query: 'svelte', created_ms: NOW - 30_000, run_id: 9, top: { title: 'Svelte Dev', company: 'orbitworks', score: 71.6 } };
    expect(notifText(n)).toBe('2 new matches for “svelte”');
    expect(notifSub(n, NOW)).toBe('Top: Svelte Dev at orbitworks (72) · just now · unread');
    expect(notifText({ ...n, count: 1 })).toBe('1 new match for “svelte”');
    expect(notifSub({ ...n, read: true, top: null }, NOW)).toBe('just now · read');
  });
});

describe('shared formatters', () => {
  it('ago and until', () => {
    expect(ago(null, NOW)).toBe('—');
    expect(ago(NOW - 5_000, NOW)).toBe('just now');
    expect(ago(NOW - 5 * 60_000, NOW)).toBe('5m ago');
    expect(ago(NOW - 3 * 3_600_000, NOW)).toBe('3h ago');
    expect(until(NOW + 30_000, NOW)).toBe('within a minute');
    expect(until(NOW + 5 * 60_000, NOW)).toMatch(/^in 5 min \(.+\)$/);
    expect(until(NOW + 3 * 3_600_000 + 60_000, NOW)).toMatch(/^in 3 h 1 min \(.+\)$/);
  });

  it('plural, matches and intervals', () => {
    expect(plural(1, 'listing')).toBe('1 listing');
    expect(plural(2, 'listing')).toBe('2 listings');
    expect(plural(1, 'company', 'companies')).toBe('1 company');
    expect(matchesText(0)).toBe('0 new matches');
    expect(matchesText(1)).toBe('1 new match');
    expect(every(1)).toBe('1 hour');
    expect(every(12)).toBe('12 hours');
    expect(every(24)).toBe('24 hours');
    expect(every(72)).toBe('3 days');
    expect(every(168)).toBe('7 days');
  });

  it('**bold** becomes bold parts, never literal asterisks or markup', () => {
    expect(boldParts('Cut **40%** of <b>load</b>')).toEqual([
      { text: 'Cut ', bold: false },
      { text: '40%', bold: true },
      { text: ' of <b>load</b>', bold: false },
    ]);
    expect(boldParts('')).toEqual([]);
  });
});
