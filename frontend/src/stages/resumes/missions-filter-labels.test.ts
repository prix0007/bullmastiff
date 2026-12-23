import { describe, expect, it } from 'vitest';
import { rebuildAllLabel, rebuildAllTip } from './missions-filter';

// no-hidden-text resumes-3: the button label may wrap, and its tooltip says the whole story
// (the total and how many the filters hide), so nothing is only in a clipped label.
describe('Rebuild all stale: label and tooltip', () => {
  it('keeps the short label', () => {
    expect(rebuildAllLabel(64, 0)).toBe('Rebuild all stale (64)');
    expect(rebuildAllLabel(64, 10)).toBe('Rebuild all stale (64 · 10 hidden)');
  });

  it('names the total in the tooltip', () => {
    expect(rebuildAllTip(64, 0)).toBe('Build all 64 out-of-date resumes again, one at a time');
    expect(rebuildAllTip(1, 0)).toBe('Build the 1 out-of-date resume again');
  });

  it('names the total and the hidden ones in the tooltip', () => {
    expect(rebuildAllTip(64, 10)).toBe('Build all 64 out-of-date resumes again, one at a time, 10 hidden by filters included');
    expect(rebuildAllTip(1, 1)).toBe('Build the 1 out-of-date resume again, hidden by filters');
  });
});
