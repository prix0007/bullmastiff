import { afterEach, describe, expect, it } from 'vitest';
import { deepText } from './fake-fetch';
import { HudDiff } from '../src/components/hud-diff';
import '../src/components/hud-diff';

// ask-claude-improve B2 (design D15): hud-diff, the before/after view on the assistant's cards
// (kept from the retired improve panel's tests, remove-ask-claude-entry-points).

afterEach(() => {
  document.body.innerHTML = '';
});

describe('hud-diff (B2)', () => {
  it('marks are del/ins with hidden "removed:"/"added:" words', async () => {
    const d = document.createElement('hud-diff');
    d.oldText = 'Worked on the SDK';
    d.newText = 'Built the SDK';
    document.body.append(d);
    await d.updateComplete;
    const del = d.shadowRoot!.querySelector('del')!;
    const ins = d.shadowRoot!.querySelector('ins')!;
    expect(del.querySelector('.sr-only')?.textContent).toBe('removed: ');
    expect(ins.querySelector('.sr-only')?.textContent).toBe('added: ');
    expect(del.textContent).toContain('Worked on');
    expect(ins.textContent).toContain('Built');
  });

  it('never colour-only: strike, underline and a glyph are in the styles', () => {
    const text = (HudDiff.styles as unknown as Array<{ cssText: string }>).map((s) => s.cssText).join('\n');
    expect(text).toMatch(/del\s*{[^}]*text-decoration:\s*line-through/);
    expect(text).toMatch(/ins\s*{[^}]*text-decoration:\s*underline/);
    expect(text).toMatch(/del::before\s*{[^}]*content:/);
    expect(text).toMatch(/ins::before\s*{[^}]*content:/);
  });

  it('an empty after reads "Deletes: …", and the full before/after is in a disclosure', async () => {
    const d = document.createElement('hud-diff');
    d.oldText = 'Remove this.';
    d.newText = '';
    document.body.append(d);
    await d.updateComplete;
    expect(deepText(d)).toMatch(/Deletes: (removed: )?Remove this\./);
    const det = d.shadowRoot!.querySelector('details.disclosure')!;
    expect(det.querySelector('summary')?.textContent).toContain('Show before and after');
    expect(det.textContent).toContain('Before');
    expect(det.textContent).toContain('After');
  });

  it('hud-diff glyphs have empty alternative text', () => {
    const text = (HudDiff.styles as unknown as Array<{ cssText: string }>).map((s) => s.cssText).join('\n');
    expect(text).toMatch(/del::before\s*{[^}]*content:\s*'−'\s*\/\s*''/);
    expect(text).toMatch(/ins::before\s*{[^}]*content:\s*'\+'\s*\/\s*''/);
  });
});
