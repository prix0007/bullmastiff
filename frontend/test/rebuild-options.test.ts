import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  canTurnOff,
  contentOn,
  fitSummary,
  optionsLabel,
  pagesLabel,
  sameOptions,
  SECTION_KEYS,
  withSection,
  type BuildOptions,
} from '../src/lib/build-options';
import { RebuildAll, rebuildAllText } from '../src/stages/resumes/rebuild-all';
import { suggestionsFor } from '../src/components/assistant-model';
import { SETTINGS_TABS } from '../src/stages/settings/tabs';
import { TUTORIALS } from '../src/tutorials/catalogue';
import { interactiveCount } from '../src/tutorials/engine';

const read = (rel: string) => readFileSync(join(process.cwd(), 'src', rel), 'utf8');
const stage = read('stages/resumes/hud-stage-resumes.ts');

// ------------------------------------------------------------------ build options (add-resume-build-options)

describe('build options: labels and rules', () => {
  it('names the page limit', () => {
    expect(pagesLabel(1)).toBe('1 page');
    expect(pagesLabel(2)).toBe('2 pages');
    expect(pagesLabel('fit')).toBe('fit content');
    expect(pagesLabel(undefined)).toBe('');
  });

  it('labels a resume that uses the defaults or its own options', () => {
    expect(optionsLabel(null)).toBe('Uses your defaults');
    expect(optionsLabel({})).toBe('Uses your defaults');
    expect(optionsLabel({ pages: 1 })).toBe('Custom: 1 page');
    expect(optionsLabel({ pages: 'fit', headline: 'Lead' })).toBe('Custom: fit content, fixed headline');
    expect(optionsLabel({ sections: { projects: false, education: false } })).toBe('Custom: 2 sections off');
    expect(optionsLabel({ pages: 1, sections: { projects: false } })).toBe('Custom: 1 page, 1 section off');
  });

  it('keeps at least one content section on: the last one cannot be turned off', () => {
    expect(SECTION_KEYS).toEqual(['summary', 'skills', 'experience', 'projects', 'education', 'certifications']);
    const only: BuildOptions['sections'] = { skills: false, projects: false, education: false };
    expect(contentOn(only)).toEqual(['experience']);
    expect(canTurnOff(only, 'experience')).toBe(false);
    expect(canTurnOff(only, 'summary')).toBe(true);
    expect(canTurnOff({}, 'experience')).toBe(true);
    // A section the profile has nothing for does not count as content.
    expect(canTurnOff({ projects: false }, 'experience', { education: false, skills: false })).toBe(false);
    expect(withSection({}, 'projects', false)).toEqual({ projects: false });
    expect(withSection({ projects: false }, 'projects', true)).toEqual({});
    // The server sends every section; a draft holds only the ones off: the same options.
    expect(sameOptions({ pages: 1, sections: { summary: true, skills: true, experience: true, projects: false, education: true, certifications: true } }, { pages: 1, sections: { projects: false } })).toBe(true);
  });

  it('says honestly what page fitting left out', () => {
    const report = { page_limit: 1, fit_content: false, trimmed: ['bullet (Engineer): Did a thing', 'bullet (Engineer): Did another', 'project: Tidepool', 'non-matching skills (now 4 extra per category)'] };
    expect(fitSummary(report)).toEqual({ text: 'Fit to 1 page: 2 lower-relevance bullets and 1 project left out', items: report.trimmed });
    expect(fitSummary({ page_limit: 2, trimmed: [] })).toBeNull();
    expect(fitSummary({ fit_content: true, trimmed: [] })).toBeNull();
    expect(fitSummary({ page_limit: 1, trimmed: ['non-matching Tech items (now 2 extra per role)'] })?.text).toBe('Fit to 1 page: fewer extra skills shown');
    // A limit that can't be met (nothing more may be left out honestly) says so and what to do.
    const over = fitSummary({ pages: 2, page_limit: 1, trimmed: ['bullet (Engineer): Did a thing'] });
    expect(over?.over).toBe(true);
    expect(over?.text).toBe("Couldn't fit 1 page: this resume has 2 pages, after leaving out 1 item. Turn off a section or allow more pages in Build options.");
  });
});

// ------------------------------------------------------------------ Rebuild all stale (add-resume-rebuild)

describe('Rebuild all stale', () => {
  const deferred = () => {
    let resolve!: (v: { status: string; error?: string | null }) => void;
    const p = new Promise<{ status: string; error?: string | null }>((r) => (resolve = r));
    return { p, resolve };
  };

  it('rebuilds one at a time, says how far it is, and finishes', async () => {
    let inFlight = 0;
    let most = 0;
    const waits: Array<ReturnType<typeof deferred>> = [];
    const all = new RebuildAll({
      rebuild: vi.fn(async (id: string) => {
        inFlight++;
        most = Math.max(most, inFlight);
        return { run_id: `run-${id}` };
      }),
      wait: vi.fn(async () => {
        const d = deferred();
        waits.push(d);
        const r = await d.p;
        inFlight--;
        return r;
      }),
    });
    const done = all.start(['a', 'b', 'c']);
    await vi.waitFor(() => expect(waits.length).toBe(1));
    expect(rebuildAllText(all.state)).toBe('Rebuilding 1 of 3');
    waits[0]!.resolve({ status: 'done' });
    await vi.waitFor(() => expect(waits.length).toBe(2));
    expect(rebuildAllText(all.state)).toBe('Rebuilding 2 of 3');
    waits[1]!.resolve({ status: 'done' });
    await vi.waitFor(() => expect(waits.length).toBe(3));
    waits[2]!.resolve({ status: 'failed', error: 'LaTeX compilation failed: ! Undefined control sequence.' });
    const end = await done;
    expect(most).toBe(1);
    expect(end.done).toBe(2);
    expect(end.failed).toEqual([{ id: 'c', error: 'LaTeX compilation failed: ! Undefined control sequence.' }]);
    expect(rebuildAllText(end)).toBe('Rebuilt 2 of 3 · 1 failed');
    expect(all.state.running).toBe(false);
  });

  it('Cancel stops queuing the rest; the build in progress finishes', async () => {
    const w = deferred();
    const rebuild = vi.fn(async (id: string) => ({ run_id: `run-${id}` }));
    const all = new RebuildAll({ rebuild, wait: () => w.p });
    const done = all.start(['a', 'b', 'c']);
    await vi.waitFor(() => expect(rebuild).toHaveBeenCalledTimes(1));
    all.cancel();
    expect(rebuildAllText(all.state)).toBe('Cancelling after this build…');
    w.resolve({ status: 'done' });
    const end = await done;
    expect(rebuild).toHaveBeenCalledTimes(1);
    expect(end.cancelled).toBe(true);
    expect(rebuildAllText(end)).toBe('Stopped: rebuilt 1 of 3');
  });

  it('waits and tries again while that resume or the queue is busy', async () => {
    const { ApiError } = await import('../src/api');
    let calls = 0;
    const all = new RebuildAll({
      rebuild: async () => {
        calls++;
        if (calls === 1) throw new ApiError({ status: 409, kind: 'http', message: 'Acme is already building' });
        return { run_id: 'r' };
      },
      wait: async () => ({ status: 'done' }),
      retryMs: 1,
    });
    const end = await all.start(['a']);
    expect(calls).toBe(2);
    expect(end.done).toBe(1);
  });
});

// ------------------------------------------------------------------ the Resumes stage

describe('Resumes: Rebuild, stale notice, Rebuild all, Build options', () => {
  it('a Rebuild button in the preview header, not destructive, with the arrow-clockwise icon', () => {
    expect(stage).toMatch(/data-testid="preview-rebuild"/);
    const btn = /<button[^>]*data-testid="preview-rebuild"[^>]*>[\s\S]*?<\/button>/.exec(stage)?.[0] ?? '';
    // Neutral intent (ui-components.md: info is for information): a plain button.
    expect(btn).toMatch(/class="btn sm(\$\{[^}]*\})?"/);
    expect(btn).not.toMatch(/danger|warning/);
    expect(btn).toMatch(/name="arrow-clockwise"/);
    expect(btn).toMatch(/aria-busy=/);
  });

  it('busy, Rebuild stays focusable (aria-disabled, never disabled) so its tooltip shows on hover and focus', () => {
    const btn = /<button[^>]*data-testid="preview-rebuild"[^>]*>/.exec(stage)?.[0] ?? '';
    // ui-components.md: a disabled button gets no hover or focus, so its sl-tooltip never shows.
    expect(btn).not.toMatch(/\?disabled=/);
    expect(btn).toMatch(/aria-disabled=\$\{busy \? 'true' : 'false'\}/);
    const tip = /<sl-tooltip[^>]*content=\$\{busy \? 'This resume is building'[^>]*>\s*<button[^>]*data-testid="preview-rebuild"/.exec(stage)?.[0] ?? '';
    expect(tip, 'the Rebuild tooltip').not.toBe('');
    expect(tip).toMatch(/trigger="hover focus"/);
  });

  it('folds into More when the header is narrow', () => {
    expect(stage).toMatch(/<sl-menu-item value="rebuild" data-testid="more-rebuild"/);
  });

  it('busy, the Rebuild menu items stay in the menu as aria-disabled, never disabled (final-lows 9)', () => {
    // Narrow header and More: a disabled sl-menu-item is skipped silently; aria-disabled is announced
    // as unavailable and its press is ignored (rebuild() returns while it builds).
    const items = stage.match(/<sl-menu-item value="rebuild" data-testid="more-rebuild"[^>]*>/g) ?? [];
    expect(items.length).toBe(2);
    for (const it of items) {
      expect(it).not.toMatch(/\?disabled=/);
      expect(it).toMatch(/aria-disabled=\$\{/);
      expect(it).toMatch(/data-aria-disabled=\$\{/);
    }
    // Shoelace writes aria-disabled="false" on its first update: the stage sets it again after.
    expect(stage).toMatch(/sl-menu-item\[data-aria-disabled\]/);
    expect(stage).toMatch(/if \(this\.isBuilding\(a\)\) return;/);
  });

  it('a calm notice on a stale mission and a badge on its card', () => {
    expect(stage).toMatch(/data-testid="stale-notice"/);
    expect(stage).toContain('Your profile changed since this resume was built.');
    expect(stage).toMatch(/data-testid="stale-badge">\$\{[^}]*'Defaults changed' : 'Profile changed'\}/);
    expect(stage).toContain('Your resume defaults changed since this resume was built.');
  });

  it('Rebuild all stale (N) in the missions header, with progress and Cancel', () => {
    expect(stage).toMatch(/data-testid="rebuild-all-stale"/);
    expect(stage).toContain('Rebuild all stale (');
    expect(stage).toMatch(/data-testid="rebuild-all-progress"/);
    expect(stage).toMatch(/data-testid="rebuild-all-cancel"/);
  });

  it('Build options on the open mission and Options in the new-resume form', () => {
    expect(stage).toMatch(/data-testid="build-options-btn"/);
    expect(stage).toMatch(/data-testid="options-label"/);
    expect(stage).toMatch(/data-testid="launch-options"/);
    expect(stage).toMatch(/<sl-radio-button value="fit">Fit content<\/sl-radio-button>/);
    expect(stage).toMatch(/data-testid="fit-summary"/);
  });
});

describe('Settings → Resume defaults', () => {
  const tab = read('stages/settings/tab-resume-defaults.ts');
  it('is a Settings tab', () => {
    expect(SETTINGS_TABS.map((t) => t.id)).toContain('resume');
    expect(SETTINGS_TABS.find((t) => t.id === 'resume')?.label).toBe('Resume defaults');
  });
  it('uses the house controls, explains itself and resets with a warning intent', () => {
    expect(tab).toMatch(/<sl-radio-group[^>]*data-testid="rd-pages"/s);
    expect(tab).toMatch(/<sl-select[^>]*data-testid="rd-headline"/s);
    expect(tab).toMatch(/<sl-select[^>]*data-testid="rd-summary"/s);
    expect(tab).toMatch(/<sl-switch[^>]*data-testid="rd-section-\$\{/s);
    expect(tab).toMatch(/<sl-checkbox[^>]*data-testid="rd-link"/s);
    expect(tab).toContain('What this changes');
    expect(tab).toMatch(/class="btn sm warning"[^>]*data-testid="rd-reset"|data-testid="rd-reset"[^>]*class="btn sm warning"/s);
    expect(tab).not.toMatch(/keyword/i);
  });
});

describe('assistant and tutorial', () => {
  it('Resumes offers "Rebuild this resume" and "Make this a 1-page resume" with a resume open', () => {
    const labels = suggestionsFor({ stage: 'resumes', item: { kind: 'application', id: 'acme', label: 'Acme' } }).map((s) => s.label);
    expect(labels).toContain('Rebuild this resume');
    expect(labels).toContain('Make this a 1-page resume');
  });
  it('the Resumes tutorial shows the Rebuild button', () => {
    const t = TUTORIALS.find((x) => x.id === 'resumes-pdf')!;
    const step = t.steps.find((s) => 'target' in s && !!s.target?.includes('resumes-rebuild'));
    expect(step?.kind).toBe('point');
    expect(interactiveCount(t)).toBe(5);
    expect(stage).toMatch(/data-tutorial="resumes-rebuild"/);
  });
});

// ------------------------------------------------------------------ building state by id (finish-small-leftovers)

describe('a resume is building only when an active run carries its id', () => {
  it('matches by the run app_id, never by the job title', async () => {
    const { missionBuilding } = await import('../src/stages/resumes/resumes-model');
    const run = (over: Record<string, unknown>) => ({ id: 'r', job: 'Acme Frontend', status: 'running', log: [], app_id: null, error: null, started_ms: 0, running_ms: null, finished_ms: null, position: null, ...over });
    const acme = { id: 'acme-frontend', job: 'Acme Frontend' };
    expect(missionBuilding([run({ app_id: 'acme-frontend' })] as never, acme.id)).toBe(true);
    expect(missionBuilding([run({ app_id: 'acme-frontend', status: 'queued' })] as never, acme.id)).toBe(true);
    // Same title, another resume or none yet: not this one.
    expect(missionBuilding([run({ app_id: 'acme-frontend-2' })] as never, acme.id)).toBe(false);
    expect(missionBuilding([run({ app_id: null })] as never, acme.id)).toBe(false);
    expect(missionBuilding([run({ app_id: 'acme-frontend', status: 'done' })] as never, acme.id)).toBe(false);
    expect(stage).not.toMatch(/r\.job === a\.job/);
  });
});
