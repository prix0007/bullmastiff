import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AREAS, PLANNED, TODO_AREAS, TUTORIALS, primaryFor, tutorialById, tutorialsFor } from '../src/tutorials/catalogue';
import { interactiveCount } from '../src/tutorials/engine';
import { selectorFor } from '../src/tutorials/targets';
import { STAGES } from '../src/stages/registry';
import { SETTINGS_TABS } from '../src/stages/settings/tabs';
import type { Step } from '../src/tutorials/types';

const SRC = join(process.cwd(), 'src');
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const source = walk(SRC)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .map((f) => readFileSync(f, 'utf8'))
  .join('\n');

/** Imperative verbs a step instruction may start with. */
const VERBS = new Set(
  'Add Choose Click Close Change Check Drag Dismiss Expand Find Go Look Mark Move Open Paste Pick Press Read Run Save Search See Select Set Sort Switch Try Turn Type Undo Use Watch Write Filter Review Fill'.split(' '),
);

const coachTutorials = TUTORIALS.filter((t) => t.presentation !== 'tour');
const allSteps = (fn: (s: Step, id: string) => void) => TUTORIALS.forEach((t) => t.steps.forEach((s) => fn(s, t.id)));

describe('the tutorial catalogue', () => {
  it('ships the Welcome tour and the reference tutorial in T1', () => {
    expect(tutorialById('welcome')?.title).toBe('Welcome tour');
    expect(tutorialById('welcome')?.presentation).toBe('tour');
    expect(tutorialById('jobs-search')?.title).toBe('Search and rank jobs');
  });

  it('ids are stable kebab-case, unique, and the planned list has no clash', () => {
    const ids = [...TUTORIALS.map((t) => t.id), ...PLANNED.map((p) => p.id)];
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    for (const id of ids) expect(id.length).toBeLessThanOrEqual(40);
    // 29 planned in T1, plus T2b's "The ATS score and gaps" and "The PDF viewer" (D38) and T2a's
    // "Job portals and Also search on" (T2a-2) next to "From a job to a resume" (T3): 32, all built.
    // add-onboarding-sources (D18): "Your links and resume" and "Replay first-run setup": 34.
    // add-documents-library (D15): "Find and copy your documents": 35.
    // improve-job-search (D22): "Filter your results": 36.
    // ask-claude-improve (D17): "Improve a letter with Claude" and "Improve your profile with Claude": 38.
    // add-auto-apply (D28): "Auto-apply to a listing": 39.
    // add-assistant (D15): "Edit your profile by chatting": 40.
    // remove-ask-claude-entry-points: those three and "Ask Claude about a resume" became "Meet your
    // assistant" and one assistant tutorial each on Profile, Letters and Resumes: still 40.
    // add-resume-build-options: Settings → Resume defaults: 41.
    expect(ids.length).toBe(43); // assistant-full-coverage: assistant-act; missions-filter: resumes-filter
    expect(PLANNED).toEqual([]);
  });

  it('no area is left to do (T3: the strict check)', () => {
    expect(TODO_AREAS).toEqual([]);
  });

  it('every stage and Settings tab is an area with a primary tutorial, or is still listed as to-do', () => {
    const areas = [...STAGES.filter((s) => s.id !== 'settings').map((s) => s.id), ...SETTINGS_TABS.map((t) => `settings-${t.id}`)];
    for (const a of areas) {
      expect(AREAS.some((x) => x.id === a), `area ${a}`).toBe(true);
      const ready = !!primaryFor(a);
      expect(ready || TODO_AREAS.includes(a), `${a} has no primary tutorial and is not listed as to-do`).toBe(true);
      expect(ready && TODO_AREAS.includes(a), `${a} is ready, take it off the to-do list`).toBe(false);
    }
    expect(primaryFor('jobs')?.id).toBe('jobs-search');
    expect(tutorialsFor('jobs').map((t) => t.id)[0]).toBe('jobs-search');
  });

  it('the spec\'s tutorial list is the catalogue (T3)', () => {
    const titles = TUTORIALS.map((t) => t.title);
    for (const t of [
      'Welcome tour', 'Command palette (⌘K)', 'Search and rank jobs', 'Save, dismiss and teach the ranking', 'Preferences from Jobs', 'Rank with Claude before results', 'Filter your results',
      'Job portals and Also search on', 'From a job to a resume', 'Save this search', 'Notifications bell', 'Tailor your first resume', 'Build from a job link',
      'Describe the resume you want', 'Batch builds from a file', 'Missions, Activity and the result', 'The ATS score and gaps', 'Edit the resume text', 'The PDF viewer',
      'Ask the assistant about a resume', 'Meet your assistant', 'Cover letter, answers and interview prep', 'Track applications on the board', 'Outreach', 'Inbox', 'Recommendation letters',
    ]) expect(titles, t).toContain(t);
    // ask-claude-improve (D17): "Improve your profile with Claude" was the 10th Settings tutorial and
    // add-assistant (D15) "Edit your profile by chatting" the 11th; remove-ask-claude-entry-points
    // folds them into "Improve your profile with the assistant" (Meet your assistant is Getting started).
    expect(TUTORIALS.filter((t) => t.area.startsWith('settings-'))).toHaveLength(11);
  });

  it('a step never waits for a change event (it does not leave a shadow root); it waits for input', () => {
    allSteps((s, id) => {
      const until = s.kind === 'do' || s.kind === 'show-me' ? s.until : undefined;
      expect(until?.kind, `${id}/${s.id}`).not.toBe('change');
    });
  });

  it('every entry stage is a registered stage', () => {
    for (const t of TUTORIALS) expect(STAGES.some((s) => s.id === t.entry.stage), t.id).toBe(true);
  });

  it('instructions are imperatives of at most 40 characters', () => {
    for (const t of coachTutorials) {
      for (const s of t.steps) {
        if (!('instruction' in s)) continue;
        expect(s.instruction.length, `${t.id}/${s.id}: "${s.instruction}"`).toBeLessThanOrEqual(40);
        expect(VERBS.has(s.instruction.split(' ')[0] ?? ''), `${t.id}/${s.id} starts with a verb: "${s.instruction}"`).toBe(true);
      }
    }
  });

  it('every target exists in the source as a data-tutorial anchor or a test id', () => {
    allSteps((s, id) => {
      if (!('target' in s) || !s.target) return;
      const sel = selectorFor(s.target);
      const m = /^\[data-(tutorial|testid|tour)="([^"]+)"\]$/.exec(sel);
      expect(m, `${id}/${s.id}: target ${sel} is a data-tutorial, data-testid or data-tour selector`).toBeTruthy();
      if (!m) return;
      const [, attr, name] = m;
      const found = source.includes(`data-${attr}="${name}"`) || source.includes(`data-${attr}=${name}`) || (attr !== 'tour' && source.includes(`'${name}'`) && source.includes(`data-${attr}=${'$'}{`));
      expect(found, `${id}/${s.id}: data-${attr}="${name}" is not in frontend/src`).toBe(true);
    });
  });

  it('every awaited signal is emitted somewhere in the source', () => {
    allSteps((s, id) => {
      const until = s.kind === 'do' || s.kind === 'show-me' ? s.until : undefined;
      if (until?.kind !== 'signal') return;
      expect(source.includes(`tutorialSignal('${until.name}')`), `${id}/${s.id}: nothing emits ${until.name}`).toBe(true);
    });
  });

  it('a step never advances on Next alone, except at most one read step that is never the last', () => {
    for (const t of coachTutorials) {
      const shown = t.steps.filter((s) => s.kind === 'point' || s.kind === 'do' || s.kind === 'show-me');
      expect(shown.filter((s) => s.kind === 'point').length, t.id).toBeLessThanOrEqual(1);
      expect(shown.at(-1)?.kind, `${t.id}: the last step is an action`).not.toBe('point');
    }
  });

  it('every hands-on step has Show me', () => {
    for (const t of coachTutorials) for (const s of t.steps) if (s.kind === 'do') expect(typeof s.showMe, `${t.id}/${s.id}`).toBe('function');
  });

  it('the duration matches the number of steps', () => {
    for (const t of coachTutorials) {
      const n = interactiveCount(t);
      expect(Math.abs(t.minutes - Math.ceil(n / 3)), `${t.id}: ${t.minutes} min for ${n} steps`).toBeLessThanOrEqual(1);
    }
  });

  it('a tutorial with a risky step runs in the sandbox', () => {
    for (const t of coachTutorials) {
      const sandboxed = t.steps.some((s) => s.kind === 'sandbox' && s.on);
      expect(t.sandbox, t.id).toBe(sandboxed);
    }
    expect(tutorialById('jobs-search')?.sandbox).toBe(true);
  });
});
