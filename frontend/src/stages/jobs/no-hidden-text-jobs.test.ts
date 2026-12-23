// no-hidden-text, Jobs stage (round-13 jobs-1..jobs-6): long chips wrap inside their row, long
// titles and descriptions break, the Saved title opens its full text on focus as well as hover, and
// the Preferences footer state is never a one-line ellipsis. Layout itself is checked in Brave by
// e2e/no-hidden-text-jobs.spec.js; these pin the markup and rules that layout depends on.
import { describe, expect, it } from 'vitest';
import { html, render } from 'lit';
import { renderWhy } from './why-ranks';
import './hud-stage-jobs';
import type { JobListing } from './jobs-model';

const LONG_SKILL = 'Kubernetes Operators and Custom Resource Definitions';
const listing = {
  id: 'j1',
  title: 'Frontend Engineer',
  company: 'Globex',
  url: 'https://example.test/j1',
  fit: 80,
  explanation: {
    score: 80,
    semantic: 0.3,
    features: [{ key: 'skills', label: 'Skill coverage', value: 0.9, weight: 0.25 }],
    matched: [LONG_SKILL, 'React'],
    gaps: ['Payments (PCI DSS)'],
    missing: ['Internationalization and localization'],
    penalties: ['Seniority above your preferred maximum (Principal / Distinguished Engineer level)'],
  },
} as unknown as JobListing;

function stageCss(): string {
  const ctor = customElements.get('hud-stage-jobs') as unknown as { styles: Array<{ cssText: string }> | { cssText: string } };
  const list = Array.isArray(ctor.styles) ? ctor.styles : [ctor.styles];
  return list.map((s) => s.cssText).join('\n').replace(/\s+/g, ' ');
}

/** The declarations of the first rule whose selector list is exactly `sel`. */
function rule(css: string, sel: string): string {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|[{}]|\\*/)\\s*${esc}\\s*\\{([^}]*)\\}`).exec(css);
  return m?.[1] ?? '';
}

describe('Why this ranks: chips wrap inside the panel (jobs-2)', () => {
  it('renders every chip (You match, Gaps, Also named, Pulled down by) inside .why, where the wrap rule applies', () => {
    const why = renderWhy(listing, true, 'why-j1', () => {})!;
    const host = document.createElement('div');
    render(html`${why.panel}`, host);
    const chips = [...host.querySelectorAll('hud-chip')];
    expect(chips.map((c) => c.textContent?.trim())).toContain(LONG_SKILL);
    expect(chips.length).toBe(5);
    for (const c of chips) expect(c.closest('.why'), c.textContent ?? '').not.toBeNull();
  });
});

describe('Jobs stage rules for long text', () => {
  const css = stageCss();

  it('chips in the why panel, the skills row and the hidden reasons wrap inside their row (jobs-1, jobs-2)', () => {
    const host = rule(css, '.why hud-chip, .skills hud-chip, .reasons hud-chip');
    expect(host).toMatch(/max-width:\s*100%/);
    expect(host).toMatch(/min-width:\s*0/);
    const chip = rule(css, '.why hud-chip::part(chip), .skills hud-chip::part(chip), .reasons hud-chip::part(chip)');
    expect(chip).toMatch(/white-space:\s*normal/);
    expect(chip).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it('the Why panel is one shrinkable track, so a long chip cannot widen it (jobs-2)', () => {
    expect(rule(css, '.why')).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(rule(css, '.why > *')).toMatch(/min-width:\s*0/);
  });

  it('a result title breaks a long word inside its column, never under the score (jobs-4)', () => {
    expect(rule(css, '.jt-text')).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule(css, '.jt-text')).toMatch(/min-width:\s*0/);
    expect(rule(css, '.jt-link')).toMatch(/min-width:\s*0/);
  });

  it('the Saved title is a few-line clamp, not one ellipsed line, in full on focus and on touch (jobs-3)', () => {
    const saved = rule(css, '.no-select .jt-text');
    expect(saved).not.toMatch(/white-space:\s*nowrap/);
    expect(saved).toMatch(/-webkit-line-clamp:\s*var\(--saved-title-lines\)|-webkit-line-clamp:\s*[2-3]/);
    expect(css).toMatch(/@media \(max-width: 599px\), \(hover: none\) \{[^@]*\.no-select \.jt-text \{[^}]*-webkit-line-clamp:\s*unset/);
    // Keyboard: the whole title shows in place while its link has focus (the tooltip stays hover-only, G9).
    expect(rule(css, '.no-select .jt-link:focus .jt-text')).toMatch(/-webkit-line-clamp:\s*unset/);
  });

  it('a long URL or email in the description wraps instead of scrolling sideways (jobs-6)', () => {
    expect(rule(css, 'details.desc > div')).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it('the Preferences footer state wraps instead of an ellipsis (jobs-5)', () => {
    const state = rule(css, '.prefs-foot .prefs-state');
    expect(state).not.toMatch(/text-overflow:\s*ellipsis/);
    expect(state).not.toMatch(/white-space:\s*nowrap/);
  });
});
