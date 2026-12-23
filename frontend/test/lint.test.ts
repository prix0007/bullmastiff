import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { definedTokens, lintColors, lintPrimaries, lintSpacing, lintSource, SPACING_SCALE_PX } from '../scripts/token-lint';

const src = join(process.cwd(), 'src');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe('token lint rules', () => {
  it('the spacing scale is 4px-based: 0 4 8 12 16 24 32 48', () => {
    expect([...SPACING_SCALE_PX]).toEqual([0, 4, 8, 12, 16, 24, 32, 48]);
  });

  it('off-scale spacing fails and names the value', () => {
    const p = lintSpacing('x.css', '.a { gap: 10px; padding: 8px 6px; margin-top: 12px; }');
    expect(p.map((x) => x.value)).toEqual(['10px', '6px']);
    expect(p[0]?.file).toBe('x.css');
  });

  it('tokens, 0, auto, % and calc of tokens pass', () => {
    expect(lintSpacing('x.css', '.a { gap: var(--sp-2); padding: 0 var(--sp-4); margin: 0 auto; padding-inline: calc(var(--sp-4) * 2); margin-left: 50%; }')).toEqual([]);
  });

  it('spacing inside css`` templates in .ts is checked too', () => {
    expect(lintSpacing('x.ts', 'static styles = css`:host { gap: 5px }`;').map((x) => x.value)).toEqual(['5px']);
  });

  it('raw hex or rgb colours outside tokens.css fail', () => {
    expect(lintColors('a.css', '.a { color: #fff; background: rgb(0 0 0); }').map((x) => x.value)).toEqual(['#fff', 'rgb(0 0 0)']);
    expect(lintColors('a.css', '.a { color: var(--text); background: rgba(var(--bad-rgb), .2); }')).toEqual([]);
    expect(lintColors('src/design/tokens.css', ':root { --bg: #15171a; }')).toEqual([]);
  });

  it('two variant="primary" in one template fail', () => {
    const two = 'html`<hud-button variant="primary">A</hud-button><hud-busy-button variant="primary"></hud-busy-button>`';
    expect(lintPrimaries('p.ts', two)).toHaveLength(1);
    const separate = 'html`<hud-button variant="primary">A</hud-button>`; html`<hud-button variant="primary">B</hud-button>`';
    expect(lintPrimaries('p.ts', separate)).toEqual([]);
  });
});

describe('the whole frontend/src passes the token lint', () => {
  it('no problems', () => {
    const defined = definedTokens(readFileSync(join(src, 'design/tokens.css'), 'utf8'));
    const problems = walk(src)
      .filter((f) => /\.(css|ts)$/.test(f) && !f.endsWith('.test.ts'))
      .flatMap((f) => lintSource(relative(join(src, '..'), f), readFileSync(f, 'utf8'), defined));
    expect(problems.map((p) => `${p.file}: ${p.rule} ${p.value}`)).toEqual([]);
  });

  it('tokens.css defines the scales in one layer', () => {
    const tokens = readFileSync(join(src, 'design/tokens.css'), 'utf8');
    expect(tokens).toMatch(/@layer tokens/);
    for (const name of ['--sp-1', '--sp-2', '--sp-3', '--sp-4', '--sp-6', '--fs-xs', '--fs-sm', '--fs-md', '--fs-lg', '--fs-xl', '--fs-2xl', '--fs-3xl', '--bg', '--panel', '--panel-2', '--text', '--muted', '--accent', '--ok', '--bad', '--warn', '--ok-rgb', '--bad-rgb', '--elev-1', '--elev-2', '--elev-3', '--ctl-sm', '--ctl-lg', '--track-caps', '--radius', '--focus-ring']) {
      expect(tokens, name).toContain(`${name}:`);
    }
  });
});
