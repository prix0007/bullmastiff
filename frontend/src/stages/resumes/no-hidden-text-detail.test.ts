// no-hidden-text, task 3.4 (round 13, Resume detail): the style rules that keep long text readable
// in the resume detail's drawers and panes. The layout itself is checked in Brave by
// e2e/no-hidden-text-detail.spec.js; these guard the rules against a quiet revert.
import { describe, expect, it, vi } from 'vitest';

vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));

await import('./hud-apply-card');
await import('./hud-apply-details');
await import('./hud-generator');
await import('./hud-jd-view');
await import('./documents/hud-documents');
await import('./documents/hud-document-pane');

const css = (tag: string) =>
  ((customElements.get(tag) as unknown as { styles: Array<{ cssText: string }> }).styles ?? [])
    .map((s) => s.cssText)
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ');

/** The declarations of the first top-level rule whose selector is exactly `sel` (outside @media). */
function rule(tag: string, sel: string): string {
  const text = css(tag).replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const all = [...text.matchAll(new RegExp(`(?:^|\\})\\s*${esc}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]);
  return all.join(';');
}

describe('no-hidden-text: resume detail', () => {
  it('detail-2: the auto-apply card has one shrinkable track and its alerts break long URLs', () => {
    expect(rule('hud-apply-card', '.card')).toMatch(/grid-template-columns:\s*minmax\(0(px)?, 1fr\)/);
    expect(rule('hud-apply-card', '.alert')).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule('hud-apply-card', '.alert')).toMatch(/min-width:\s*0/);
    expect(rule('hud-apply-card', '.row .more, .row .row-note, .row .field-error')).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it('detail-3: Submit and its question wrap at every width, not only on a phone', () => {
    const btn = rule('hud-apply-card', '.confirm-row .btn');
    expect(btn).toMatch(/white-space:\s*normal/);
    expect(btn).toMatch(/min-width:\s*0/);
    expect(btn).toMatch(/max-width:\s*100%/);
    expect(rule('hud-apply-card', '.confirm-row .q')).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule('hud-apply-card', '.foot')).toMatch(/grid-template-columns:\s*minmax\(0(px)?, 1fr\)/);
  });

  it('detail-5: a question with a URL breaks inside the Generator drawer', () => {
    const r = rule('hud-generator', 'ul.items li > span');
    expect(r).toMatch(/overflow-wrap:\s*anywhere/);
    expect(r).toMatch(/min-width:\s*0/);
  });

  it('detail-7: a group heading wraps an unbroken mission name and keeps its count', () => {
    const r = rule('hud-documents', 'h3.group-head');
    expect(r).toMatch(/flex-wrap:\s*wrap/);
    expect(r).toMatch(/overflow-wrap:\s*anywhere/);
    expect(rule('hud-documents', 'h3.group-head sl-badge')).toMatch(/flex:\s*none/);
  });

  it('detail-7: an unanswered question with a URL breaks inside the reading pane', () => {
    expect(rule('hud-document-pane', '.answers')).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it('detail-8: an application detail value is shown in full, not cut by an ellipsis', () => {
    const r = rule('hud-apply-details', '.value .one');
    expect(r).not.toMatch(/text-overflow:\s*ellipsis/);
    expect(r).not.toMatch(/white-space:\s*nowrap/);
    expect(r).not.toMatch(/overflow:\s*hidden/);
    expect(rule('hud-apply-details', '.row .more, .row .row-note')).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it('detail-9: the saved JD breaks a long URL instead of scrolling sideways', () => {
    expect(rule('hud-jd-view', 'pre')).toMatch(/overflow-wrap:\s*anywhere/);
  });
});
