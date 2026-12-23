import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// An <sl-icon name="x"> whose SVG is not copied by scripts/icons.mjs renders as an empty box (the
// Bootstrap set is local only; the CSP blocks any CDN). Every literal icon name any component uses
// must be in the copied set (p4 T2b for Jobs and Resumes; the whole HUD since the T3 merge).
const src = join(process.cwd(), 'src');
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

describe('icons used anywhere in the HUD', () => {
  it('are all in the built dist/shoelace/assets/icons (copied by scripts/icons.mjs)', () => {
    const files = walk(src).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    const used = new Set<string>();
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      // name="x" and name=${cond ? 'a' : 'b'} on sl-icon
      // (also after other attributes: <sl-icon slot="prefix" name="x">, as in menus; add-auto-apply)
      for (const m of text.matchAll(/<sl-icon(?:\s+(?:slot|class)="[^"]*")*\s+name=(?:"([a-z0-9-]+)"|\$\{([^}]*)\})/g)) {
        if (m[1]) used.add(m[1]);
        for (const q of (m[2] ?? '').matchAll(/'([a-z0-9-]+)'/g)) if (q[1]) used.add(q[1]);
      }
      // busyButton({ icon: 'x' }) and the stage registry's icons render <sl-icon name> too.
      for (const m of text.matchAll(/\bicon: '([a-z0-9-]+)'/g)) if (m[1]) used.add(m[1]);
    }
    expect(used.size).toBeGreaterThan(20);
    const copied = new Set(readdirSync(join(process.cwd(), 'dist/shoelace/assets/icons')).map((f) => f.replace(/\.svg$/, '')));
    const missing = [...used].filter((n) => !copied.has(n)).sort();
    expect(missing).toEqual([]);
  });
});
