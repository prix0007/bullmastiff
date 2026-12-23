// improve-job-search Track C (task 3.1): the ranking step's pure model (D16-D19). Progress is
// honest: what the plan says (saved judgments, listings sent) and the elapsed time against the
// server's limit; every fallback has its notice and its one action.
import { describe, expect, it } from 'vitest';
import {
  afterSkip,
  clientGuardMs,
  limitLabel,
  outcomeOf,
  phaseText,
  progressOf,
  rankMoreLabel,
  skippedOutcome,
  stage3Of,
  stepHeadline,
  unrankedText,
} from '../src/stages/jobs/rank-step-model';
import type { RankStep, RerankResult } from '../src/api';

const plan = (p: Partial<RankStep> = {}): RankStep => ({ will_run: true, skipped: null, top_n: 20, cached: 14, to_send: 6, timeout_ms: 20000, usage: { used: 3, cap: 20 }, applied: null, ...p });

const answer = (p: Partial<RerankResult> = {}): RerankResult => ({
  status: 'applied',
  message: '',
  retry: false,
  top_n: 20,
  order: [],
  reranked: [],
  usage: { used: 4, cap: 20 },
  fallback: false,
  notice: null,
  elapsed_ms: 100,
  sent: 6,
  cached: 14,
  ...p,
});

describe('the step text', () => {
  it('says what was found, how many are ranked, saved and new', () => {
    expect(stepHeadline(plan(), 48)).toBe('Found 48 · ranking the top 20 (14 saved, 6 new)');
    expect(stepHeadline(plan({ cached: 0, to_send: 5 }), 5)).toBe('Found 5 · ranking the top 5 (5 new)');
  });

  it('phase 1 uses saved rankings, phase 2 asks Claude', () => {
    expect(phaseText(plan({ cached: 14, to_send: 0 }))).toBe('Using 14 saved rankings');
    expect(phaseText(plan())).toBe('Asking Claude about 6 listings…');
    expect(phaseText(plan({ to_send: 1, cached: 0 }))).toBe('Asking Claude about 1 listing…');
  });

  it('progress is elapsed over the limit, clamped, with the limit in words', () => {
    expect(progressOf(5000, 20000)).toBe(0.25);
    expect(progressOf(-1, 20000)).toBe(0);
    expect(progressOf(30000, 20000)).toBe(1);
    expect(progressOf(10, 0)).toBe(1);
    expect(limitLabel(20000)).toBe('up to 20 s');
    expect(clientGuardMs(plan())).toBe(22000);
  });
});

describe('outcomes', () => {
  it('an applied answer is used', () => {
    expect(outcomeOf(answer()).kind).toBe('applied');
    expect(outcomeOf(answer({ status: 'cached' })).kind).toBe('applied');
  });

  it('every fallback says why and offers one action', () => {
    const t = outcomeOf(answer({ status: 'timed_out', fallback: true, retry: true, notice: 'Claude took longer than 20 s, so results are in match-score order.' }));
    expect(t).toEqual({ kind: 'fallback', notice: 'Claude took longer than 20 s, so results are in match-score order.', action: 'retry', status: 'timed_out' });
    const cap = outcomeOf(answer({ status: 'cap_reached', fallback: true, notice: null, usage: { used: 20, cap: 20 } }));
    expect(cap).toEqual({ kind: 'fallback', notice: 'Daily Claude ranking limit reached (20 of 20, resets 00:00 UTC); showing the match-score order.', action: 'limit', status: 'cap_reached' });
    expect(outcomeOf(answer({ status: 'failed', fallback: true, notice: null, message: 'bad json' }))).toEqual({
      kind: 'fallback',
      notice: 'Claude’s ranking couldn’t be used (bad json); showing the match-score order.',
      action: 'retry',
      status: 'failed',
    });
    expect(outcomeOf(answer({ status: 'invalid', fallback: true, notice: 'x' }))).toMatchObject({ action: 'retry' });
    expect(outcomeOf(answer({ status: 'unavailable', fallback: true, notice: null }))).toEqual({
      kind: 'fallback',
      notice: 'Claude isn’t connected; showing the match-score order.',
      action: 'connect',
      status: 'unavailable',
    });
  });

  it('a plan skipped at the cap is a fallback without Retry', () => {
    expect(skippedOutcome(plan({ will_run: false, skipped: 'cap_reached', usage: { used: 20, cap: 20 } }))).toEqual({
      kind: 'fallback',
      notice: 'Daily Claude ranking limit reached (20 of 20, resets 00:00 UTC); showing the match-score order.',
      action: 'limit',
      status: 'cap_reached',
    });
    expect(skippedOutcome(plan({ will_run: false, skipped: 'off' }))).toBeNull();
    expect(skippedOutcome(plan({ will_run: false, skipped: 'too_few' }))).toBeNull();
  });

  it('Show without Claude leaves the match-score order and a way back', () => {
    expect(afterSkip()).toEqual({ note: 'Showing the match-score order.', action: 'Rank with Claude' });
  });

  it('a refilter that leaves listings unranked offers one call, never an automatic one', () => {
    expect(unrankedText(3)).toBe('3 new listings not ranked by Claude');
    expect(unrankedText(1)).toBe('1 new listing not ranked by Claude');
    expect(rankMoreLabel(3)).toBe('Rank 3 more with Claude');
  });
});

describe('the match-score order behind a Claude order', () => {
  it('puts each judged listing back at its stage-3 place and keeps unjudged slots', () => {
    const l = (id: string, from?: number, to?: number) => ({ id, ...(from ? { rerank: { reason: 'r', from, to: to ?? from } } : {}) });
    // Claude order: b (was 2), a (was 1), c (unjudged, slot 3), d (was 4).
    const claude = [l('b', 2, 1), l('a', 1, 2), l('c'), l('d', 4, 4)];
    expect(stage3Of(claude).map((x) => x.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('a list without notes is already the match-score order', () => {
    const list = [{ id: 'x' }, { id: 'y' }];
    expect(stage3Of(list).map((x) => x.id)).toEqual(['x', 'y']);
  });

  it('a note pointing outside the list leaves the order as it is', () => {
    const list = [{ id: 'x', rerank: { reason: 'r', from: 9, to: 1 } }, { id: 'y' }];
    expect(stage3Of(list).map((x) => x.id)).toEqual(['x', 'y']);
  });
});
