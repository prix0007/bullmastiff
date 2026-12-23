// Round 12, merge step (cross-owner items 1-3): the tutorial copy follows what the fixers changed
// in the app. Approve now asks a named confirm (G4), a dismissed listing's button reads "Restore"
// (G3), and the rerank bar tells a waiting coach card what it is doing (a3-3).
import { describe, expect, it } from 'vitest';
import { render } from 'lit';
import { TUTORIALS } from '../src/tutorials/catalogue';
import '../src/stages/jobs/hud-stage-jobs';

const step = (tut: string, id: string) => {
  const s = TUTORIALS.find((t) => t.id === tut)!.steps.find((x) => x.id === id)!;
  return s as typeof s & { instruction: string; detail?: string; showMe?: () => Promise<void> };
};

describe('round 12 merge: tutorial copy matches the app', () => {
  it('generators: the approve step names the confirm', () => {
    expect(step('resumes-generators', 'approve').instruction).toBe('Click Approve, then confirm');
  });

  it('jobs-feedback: the restore step says Restore, the button label', () => {
    const s = step('jobs-feedback', 'restore');
    expect(s.instruction).toMatch(/\bRestore\b/);
    expect(`${s.instruction} ${s.detail}`).not.toMatch(/Dismiss again/);
  });

  it('jobs-search: the undo step says press Restore, not Dismissed', () => {
    const s = step('jobs-search', 'undo');
    expect(s.detail).toMatch(/press Restore/);
    expect(s.detail).not.toMatch(/press Dismissed/);
    expect(String(s.showMe)).toContain('#jobs-dismissed [data-tutorial="job-restore"]');
  });
});

describe('round 12 merge: the rerank bar names its work for the coach card (a3-3)', () => {
  it('carries data-tutorial-busy only while reranking', () => {
    const el = document.createElement('hud-stage-jobs') as unknown as { rerank: unknown; now: number; renderRerank: () => unknown };
    const host = document.createElement('div');
    el.now = Date.now();
    el.rerank = { kind: 'busy', n: 5, started: el.now };
    render(el.renderRerank(), host);
    expect(host.querySelector('#jobs-rerank')?.getAttribute('data-tutorial-busy')).toBe('Reranking the results…');
    el.rerank = { kind: 'hidden' };
    render(el.renderRerank(), host);
    expect(host.querySelector('#jobs-rerank')?.hasAttribute('data-tutorial-busy')).toBe(false);
  });
});
