// p4 T3: after merging the three port branches, their per-branch shared files are folded into the
// proper shared kit (lib/, components/, api), so each helper exists once (design.md D14).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const src = join(root, 'src');

function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
const sources = walk(src).filter((p) => p.endsWith('.ts'));
const read = (p: string) => readFileSync(p, 'utf8');

describe('shared kit after the T3 merge', () => {
  it('no per-branch shared file is left (frontend/src/shared/v2-p4*-*.ts)', () => {
    const left = existsSync(join(src, 'shared')) ? readdirSync(join(src, 'shared')).filter((f) => /^v2-p4[abc]-/.test(f)) : [];
    expect(left).toEqual([]);
  });

  it('no source imports a per-branch shared file', () => {
    const bad = sources.filter((p) => /from '[^']*v2-p4[abc]-|import '[^']*v2-p4[abc]-/.test(read(p)));
    expect(bad.map((p) => p.slice(root.length + 1))).toEqual([]);
  });

  it('per-branch icon lists and the separate p4c icon library are folded into scripts/icons.mjs', () => {
    expect(readdirSync(join(root, 'scripts')).filter((f) => /^icons-v2-/.test(f))).toEqual([]);
    expect(existsSync(join(root, 'public/v2-p4c-icons'))).toBe(false);
    expect(sources.filter((p) => /library="p4c"|P4C_ICON_LIBRARY/.test(read(p))).map((p) => p.slice(root.length + 1))).toEqual([]);
  });

  it('one BusyController, one runs poller, one relative-time helper', () => {
    const count = (re: RegExp) => sources.filter((p) => !p.endsWith('.test.ts') && re.test(read(p))).length;
    expect(count(/class BusyController\b/)).toBe(1);
    expect(count(/api\.runs\.list\(/)).toBe(1);
    expect(count(/export function ago\(|const ago = /)).toBe(1);
  });

  it('mission stats render once (the topbar), not again in the Resumes header', () => {
    expect(sources.filter((p) => /customElement\('hud-mission-stats'\)/.test(read(p)))).toEqual([]);
  });
});
