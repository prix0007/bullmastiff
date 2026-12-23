import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STAGES, stageById } from '../src/stages/registry';
import { parseRoute, stageHref } from '../src/router';
import { StagePlaceholder } from '../src/stages/placeholder';

const stagesDir = join(process.cwd(), 'src/stages');

describe('stage registry', () => {
  it('has the HUD stages in pipeline order, Settings last', () => {
    // p4 T4b: Pipeline (the kanban) sits after Resumes.
    expect(STAGES.map((s) => s.id)).toEqual(['jobs', 'resumes', 'pipeline', 'outreach', 'inbox', 'letters', 'settings']);
  });

  it('ids are unique and every stage has a label and an icon', () => {
    const ids = STAGES.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of STAGES) {
      expect(s.label.length).toBeGreaterThan(0);
      expect(s.icon.length).toBeGreaterThan(0);
    }
  });

  it('each stage folder registers itself with exactly one line in stages/index.ts', () => {
    const index = readFileSync(join(stagesDir, 'index.ts'), 'utf8');
    const folders = readdirSync(stagesDir).filter((f) => statSync(join(stagesDir, f)).isDirectory());
    for (const f of folders) {
      const lines = index.split('\n').filter((l) => l.includes(`'./${f}/`));
      expect(lines, `stages/index.ts lines for ${f}`).toHaveLength(1);
    }
    expect(folders.sort()).toEqual(STAGES.map((s) => s.id).sort());
  });

  it('each stage lazily defines its placeholder element hud-stage-<id>', async () => {
    for (const s of STAGES) {
      await s.load();
      expect(customElements.get(`hud-stage-${s.id}`), s.id).toBeDefined();
    }
  });

  it('stageById finds a stage, and undefined for an unknown id', () => {
    expect(stageById('inbox')?.label).toBe('Inbox');
    expect(stageById('nope')).toBeUndefined();
  });
});

describe('router', () => {
  it('parses the old UI hashes (#stage, #stage-sub) and #/stage/sub; defaults to Resumes like the old UI (p4 T2b)', () => {
    expect(parseRoute('#resumes').stage).toBe('resumes');
    expect(parseRoute('#settings-connections')).toEqual({ stage: 'settings', rest: ['connections'] });
    expect(parseRoute('#/resumes/novalabs')).toEqual({ stage: 'resumes', rest: ['novalabs'] });
    expect(parseRoute('#/jobs/run/42')).toEqual({ stage: 'jobs', rest: ['run', '42'] });
    expect(parseRoute('').stage).toBe('resumes');
    expect(parseRoute('#').stage).toBe('resumes');
    expect(parseRoute('#/').stage).toBe('resumes');
    expect(parseRoute('#unknown').stage).toBe('resumes');
  });

  it('builds hrefs in the old UI form, so links and specs work on both UIs', () => {
    expect(stageHref('letters')).toBe('#letters');
    expect(stageHref('settings', 'account')).toBe('#settings-account');
  });
});

// Stages ported by p4 T2b: Jobs and Resumes are real stages, no longer placeholders.
// p4 T4b: Pipeline is a real stage from the start.
const PORTED = new Set(['jobs', 'resumes', 'pipeline']);

describe('ported stages (p4 T2b)', () => {
  it('Jobs and Resumes render their own stage, not the placeholder', async () => {
    for (const id of PORTED) {
      const s = stageById(id)!;
      await s.load();
      const el = document.createElement(`hud-stage-${id}`) as HTMLElement & { updateComplete: Promise<boolean> };
      document.body.append(el);
      await el.updateComplete;
      const root = el.shadowRoot!;
      expect(root.querySelector('h1')?.textContent?.trim(), id).toBe(s.label);
      expect(root.querySelector(`section[aria-labelledby="${id}-h1"]`), id).not.toBeNull();
      // The shell puts data-testid="view-<id>" on the host (design.md D11); a second one inside
      // would break Playwright's strict mode (p4 T3).
      expect(root.querySelector('[data-testid^="view-"]'), id).toBeNull();
      expect(root.querySelector('hud-state[heading$="is being rebuilt"]'), id).toBeNull();
      el.remove();
    }
  });
});

describe('stage placeholder (old UI retired, p4 T1b)', () => {
  it('Settings is ported (p4 T2a): a real stage, not the placeholder', async () => {
    await stageById('settings')?.load();
    expect(document.createElement('hud-stage-settings')).not.toBeInstanceOf(StagePlaceholder);
  });


  it('says the stage is being rebuilt and never links to the retired UI', async () => {
    for (const s of STAGES.filter((x) => !PORTED.has(x.id))) {
      await s.load();
      // A ported stage is no longer a placeholder (p4 T2a/T2b/T2c); only the rest are checked here.
      if (!(document.createElement(`hud-stage-${s.id}`) instanceof StagePlaceholder)) continue;
      const el = document.createElement(`hud-stage-${s.id}`) as HTMLElement & { updateComplete: Promise<boolean> };
      document.body.append(el);
      await el.updateComplete;
      const root = el.shadowRoot!;
      expect(root.querySelector('h1')?.textContent?.trim(), s.id).toBe(s.label);
      // A ported stage (p4 T2a/T2b/T2c) is no longer a placeholder: only placeholders are checked.
      if (!(el instanceof StagePlaceholder)) {
        el.remove();
        continue;
      }
      const state = root.querySelector('hud-state')!;
      expect(state.getAttribute('heading'), s.id).toBe(`${s.label} is being rebuilt`);
      expect(state.getAttribute('message'), s.id).toContain(s.summary);
      expect(state.getAttribute('message'), s.id).not.toMatch(/current HUD/i);
      // The old UI is gone: a link to "/#<stage>" would just reload this placeholder.
      expect(root.querySelectorAll('a[href]'), s.id).toHaveLength(0);
      el.remove();
    }
  });
});
