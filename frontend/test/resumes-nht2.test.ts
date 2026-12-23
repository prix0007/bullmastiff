// no-hidden-text round 2 (detail-1, detail-6): the mission header's company and role buttons wrap
// from the start edge, and the open card's notes field keeps a readable minimum width.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(join(process.cwd(), 'src/stages/resumes/hud-stage-resumes.ts'), 'utf8');

/** The declarations of the first rule whose selector list is exactly `sel`. */
function rule(sel: string): string {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/,\s*/g, ',\\s*');
  const m = src.match(new RegExp(`(?:^|[}\\s])${esc}\\s*\\{([^}]*)\\}`, 'm'));
  expect(m, `rule ${sel}`).not.toBeNull();
  return m?.[1] ?? '';
}

describe('Resumes: no hidden text (round 2)', () => {
  it('detail-1: company and role buttons wrap, left-aligned, and grow in height', () => {
    const r = rule('.detail-head .company-btn, .detail-head .role-btn');
    expect(r).toMatch(/white-space:\s*normal/);
    expect(r).toMatch(/justify-content:\s*flex-start/);
    expect(r).toMatch(/text-align:\s*(start|left)/);
    expect(r).toMatch(/height:\s*auto/);
  });

  // A field holding a note: an empty one keeps the old one-row grid (q2-1), its "Notes…" fits.
  it('detail-6: a notes field with a note never squeezes below 8rem, and its row wraps', () => {
    expect(rule('.mcard .row > input.notes:not(:placeholder-shown)')).toMatch(/min-width:\s*8rem/);
    expect(rule('.mcard .row')).toMatch(/flex-wrap:\s*wrap/);
    // An empty field is never squeezed to a blank box either.
    expect(rule('.mcard .row > input.notes')).toMatch(/min-width:\s*3\.25rem/);
  });
});
