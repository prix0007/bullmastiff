// The hint lint's template scanner must end on any source: comments with quotes inside `${…}`
// and an unterminated template used to recurse until the stack overflowed.
import { describe, expect, it } from 'vitest';
import { lintHints, templates } from '../scripts/hint-lint';

describe('hint lint scanner', () => {
  it('skips line and block comments inside an expression', () => {
    const src = "const t = html`<p>${x ? html`<b>a</b>` : nothing /* don't */}</p>${(() => { // it's fine\n return 1; })()}`;";
    expect(() => templates(src)).not.toThrow();
    expect(templates(src).length).toBeGreaterThan(0);
  });

  it('ends on an unterminated template instead of recursing forever', () => {
    const src = 'const t = html`<p>${a ? `x : y}';
    expect(() => lintHints('x.ts', src)).not.toThrow();
  });
});
