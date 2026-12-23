import { describe, expect, it } from 'vitest';
import { DIFF_TOKEN_CAP, tokenize, wordDiff, type DiffOp } from '../src/components/word-diff';

// ask-claude-improve B1 (design D15): the word diff the assistant's cards show (moved out of the
// retired improve panel's model, remove-ask-claude-entry-points).

const joinSide = (ops: DiffOp[], side: 'before' | 'after') => ops.filter((o) => o.op === 'eq' || o.op === (side === 'before' ? 'del' : 'ins')).map((o) => o.text).join('');

describe('wordDiff (token LCS)', () => {
  it('tokenizes words, whitespace and punctuation separately', () => {
    expect(tokenize('Built it, fast.')).toEqual(['Built', ' ', 'it', ',', ' ', 'fast', '.']);
  });

  it('an insert keeps the rest equal', () => {
    const d = wordDiff('Built the SDK.', 'Built the wallet SDK.');
    expect(d).toEqual([
      { op: 'eq', text: 'Built the ' },
      { op: 'ins', text: 'wallet ' },
      { op: 'eq', text: 'SDK.' },
    ]);
  });

  it('a delete', () => {
    const d = wordDiff('I am writing to recommend Jordan.', 'I recommend Jordan.');
    expect(d.filter((o) => o.op === 'del').map((o) => o.text).join('')).toBe('am writing to ');
    expect(d.some((o) => o.op === 'ins')).toBe(false);
  });

  it('a replace is a delete then an insert', () => {
    const d = wordDiff('Worked on the SDK', 'Built the SDK');
    expect(d[0]).toEqual({ op: 'del', text: 'Worked on' });
    expect(d[1]).toEqual({ op: 'ins', text: 'Built' });
    expect(joinSide(d, 'before')).toBe('Worked on the SDK');
    expect(joinSide(d, 'after')).toBe('Built the SDK');
  });

  it('punctuation is its own token', () => {
    const d = wordDiff('Jordan rebuilt the flow.', 'Jordan rebuilt the flow (tightened).');
    expect(d.find((o) => o.op === 'ins')?.text).toBe(' (tightened)');
    expect(joinSide(d, 'after')).toBe('Jordan rebuilt the flow (tightened).');
  });

  it('an empty after is one delete', () => {
    expect(wordDiff('Remove this sentence.', '')).toEqual([{ op: 'del', text: 'Remove this sentence.' }]);
  });

  it('identical text is one equal run', () => {
    expect(wordDiff('Same text.', 'Same text.')).toEqual([{ op: 'eq', text: 'Same text.' }]);
  });

  it('both sides always rebuild exactly (seeded random texts)', () => {
    const words = ['a', 'b', 'c', ' ', ',', '.', 'the', 'SDK', 'x y'];
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const text = () => Array.from({ length: Math.floor(rnd() * 12) }, () => words[Math.floor(rnd() * words.length)]).join(rnd() < 0.5 ? ' ' : '');
    for (let t = 0; t < 500; t++) {
      const [a, b] = [text(), text()];
      const d = wordDiff(a, b);
      expect(joinSide(d, 'before'), JSON.stringify([a, b])).toBe(a);
      expect(joinSide(d, 'after'), JSON.stringify([a, b])).toBe(b);
    }
  });

  it(`a text over ${DIFF_TOKEN_CAP} tokens falls back to a whole replace`, () => {
    const long = Array.from({ length: DIFF_TOKEN_CAP }, (_, i) => `w${i}`).join(' ');
    const d = wordDiff(long, `${long} more`);
    expect(d).toEqual([
      { op: 'del', text: long },
      { op: 'ins', text: `${long} more` },
    ]);
  });
});

