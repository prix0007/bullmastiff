import { describe, expect, it } from 'vitest';
import { TUTORIALS, tutorialById, tutorialsFor } from '../src/tutorials/catalogue';
import { isShown } from '../src/tutorials/types';

describe('"Find and copy your documents" (add-documents-library, design D15)', () => {
  const t = tutorialById('resumes-documents');

  it('is registered in the resumes area, sandboxed, entered from Resumes', () => {
    expect(t?.title).toBe('Find and copy your documents');
    expect(t?.area).toBe('resumes');
    expect(t?.sandbox).toBe(true);
    expect(t?.entry).toEqual({ stage: 'resumes' });
    expect(t?.minutes).toBe(2);
    expect(tutorialsFor('resumes').map((x) => x.id)).toContain('resumes-documents');
  });

  it('turns the sandbox on first, then walks the view, search, filter, open, copy and a draft', () => {
    const steps = t!.steps;
    expect(steps[0]).toMatchObject({ kind: 'sandbox', on: true });
    const targets = steps.filter(isShown).map((s) => s.target);
    expect(targets).toEqual(['resumes-view', 'documents-search', 'documents-type', 'documents-row-open', 'documents-copy', '[data-testid="doc-banner"]', 'resumes-view']);
    const waits = steps.filter(isShown).map((s) => (s.kind === 'do' && s.until.kind === 'signal' ? s.until.name : s.kind));
    expect(waits.slice(0, 5)).toEqual(['documents:view-opened', 'documents:searched', 'documents:filtered', 'documents:opened', 'documents:copied']);
  });

  it('has Show me on every hands-on step', () => {
    for (const s of t!.steps) if (s.kind === 'do') expect(typeof s.showMe, s.id).toBe('function');
  });

  it('the catalogue now holds 40 tutorials (with improve-job-search D22, ask-claude-improve D17 and add-auto-apply D28)', () => {
    expect(TUTORIALS).toHaveLength(43); // add-resume-build-options: Settings → Resume defaults; assistant-full-coverage: Let the assistant act for you; missions-filter: Filter your missions
  });
});
