import { describe, expect, it, vi } from 'vitest';
import { formatElapsed } from '../src/lib/time';
import { signal } from '../src/lib/signal';
import { announce } from '../src/lib/announce';
import { ensureSrStatus, srStatus } from './helpers';

describe('formatElapsed', () => {
  it.each([[0, '0s'], [999, '0s'], [1000, '1s'], [59_000, '59s'], [60_000, '1m 00s'], [125_000, '2m 05s']])('%i ms → %s', (ms, s) => {
    expect(formatElapsed(ms)).toBe(s);
  });
});

describe('signal', () => {
  it('notifies subscribers on change only and can unsubscribe', () => {
    const s = signal(1);
    const seen: number[] = [];
    const off = s.subscribe((v) => seen.push(v));
    s.set(1);
    s.set(2);
    s.update((v) => v + 1);
    off();
    s.set(9);
    expect(seen).toEqual([2, 3]);
    expect(s.get()).toBe(9);
  });
});

describe('announce', () => {
  it('writes to the light-DOM #sr-status region at once; the same text again is cleared and re-set so it is re-read', async () => {
    vi.useFakeTimers();
    ensureSrStatus();
    announce('Saved');
    expect(srStatus()).toBe('Saved');
    announce('Saved');
    expect(srStatus()).toBe('');
    await vi.advanceTimersByTimeAsync(100);
    expect(srStatus()).toBe('Saved');
    vi.useRealTimers();
  });
});
