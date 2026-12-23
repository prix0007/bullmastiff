// left-1 part 2: the review of an imported resume shows projects (with their link, dates, stack and
// bullets nested under them, like a role's) and certifications, each in a section of its own.
import { beforeEach, describe, expect, it } from 'vitest';
import type { Proposal } from '../src/api';
import { resetAnnouncements } from '../src/lib/announce';
import { SECTIONS, SECTION_LABELS, defaultTicks, groupBySection, proposalLabel, rolesWithoutBullets, toggleTick } from '../src/sources/import-model';
import '../src/sources/hud-import-review';
import type { HudImportReview } from '../src/sources/hud-import-review';
import { ensureSrStatus, srStatus } from './helpers';
import { until } from './fake-fetch';

const base = { excerpt: '', match: [0, 0] as [number, number], parent: null, status: 'new' as const, current: null, default_checked: false };

const tide: Proposal = {
  ...base,
  id: 'p1',
  section: 'projects',
  field: 'project',
  value: 'Tide Tracker | github.com/morgan-quill-demo/tide-tracker | 2023',
  fields: { name: 'Tide Tracker', stack: '', dates: '2023', link: 'github.com/morgan-quill-demo/tide-tracker' },
};
const tideBullet: Proposal = { ...base, id: 'p2', section: 'projects', field: 'bullet', value: 'A sample tide chart app built with Svelte and SQLite', fields: null, parent: 'p1' };
const ledger: Proposal = {
  ...base,
  id: 'p3',
  section: 'projects',
  field: 'project',
  value: 'Ledger Lite | Rust, SQLite | Mar 2021 – Aug 2021',
  fields: { name: 'Ledger Lite', stack: 'Rust, SQLite', dates: 'Mar 2021 – Aug 2021', link: '' },
};
const cert: Proposal = { ...base, id: 'p4', section: 'certifications', field: 'certification', value: 'Certified Kubernetes Administrator (2023)', fields: null, default_checked: true };
const proposals = [tide, tideBullet, ledger, cert];

beforeEach(() => {
  document.body.innerHTML = '';
  ensureSrStatus();
  resetAnnouncements();
});

describe('import-model: projects and certifications', () => {
  it('are sections of their own, after education and skills, with visible labels', () => {
    expect(SECTIONS).toEqual(['basics', 'headline', 'summary', 'links', 'roles', 'projects', 'education', 'skills', 'certifications']);
    expect(SECTION_LABELS.projects).toBe('Projects');
    expect(SECTION_LABELS.certifications).toBe('Certifications');
    const groups = groupBySection(proposals);
    expect(groups.map((g) => g.section)).toEqual(['projects', 'certifications']);
    expect(groups[0]!.items.map((i) => [i.proposal.id, i.bullets.map((b) => b.id)])).toEqual([
      ['p1', ['p2']],
      ['p3', []],
    ]);
  });

  it('a project reads Name · Stack · Dates, and its bullet ticks it', () => {
    expect(proposalLabel(tide)).toBe('Tide Tracker · 2023');
    expect(proposalLabel(ledger)).toBe('Ledger Lite · Rust, SQLite · Mar 2021 – Aug 2021');
    const r = toggleTick(proposals, new Set(), 'p2', true);
    expect([...r.ticked].sort()).toEqual(['p1', 'p2']);
    expect(r.message).toBe('Also ticked the project Tide Tracker.');
    expect(defaultTicks(proposals)).toEqual(new Set(['p4']));
  });
});

async function mount(extra: Partial<HudImportReview> = {}): Promise<HudImportReview> {
  const el = document.createElement('hud-import-review');
  el.proposals = proposals;
  el.ticked = defaultTicks(proposals);
  Object.assign(el, extra);
  document.body.append(el);
  await el.updateComplete;
  return el;
}

const q = <T extends HTMLElement = HTMLElement>(el: Element, id: string) => el.querySelector<T>(`[data-testid="${id}"]`);

describe('hud-import-review: projects and certifications', () => {
  it('shows each project with its link and its bullets nested under it', async () => {
    const el = await mount();
    const section = q(el, 'import-section-projects')!;
    expect(section.tagName).toBe('FIELDSET');
    expect(section.querySelector('legend')!.textContent).toContain('Projects (2 found)');
    const label = q<HTMLInputElement>(el, 'import-check-p1')!.closest('label')!;
    expect(label.textContent).toContain('Tide Tracker · 2023');
    const link = q(el, 'import-project-link-p1')!;
    expect(link.textContent).toContain('Link: github.com/morgan-quill-demo/tide-tracker');
    expect(q<HTMLInputElement>(el, 'import-check-p1')!.getAttribute('aria-describedby')!.split(' ')).toContain(link.id);
    expect(q(el, 'import-project-link-p3')).toBeNull();
    const nested = section.querySelector<HTMLUListElement>('ul.ir-bullets')!;
    expect(nested.getAttribute('aria-label')).toBe('Bullets for Tide Tracker');
    expect(nested.querySelector('[data-testid="import-check-p2"]')).not.toBeNull();
  });

  it('ticking a project bullet ticks its project and says so', async () => {
    const el = await mount();
    const box = q<HTMLInputElement>(el, 'import-check-p2')!;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    await el.updateComplete;
    expect(q<HTMLInputElement>(el, 'import-check-p1')!.checked).toBe(true);
    await until(() => srStatus().includes('Also ticked the project Tide Tracker.'));
  });

  it('shows certifications ticked, one per line', async () => {
    const el = await mount();
    const section = q(el, 'import-section-certifications')!;
    expect(section.querySelector('legend')!.textContent).toContain('Certifications (1 found)');
    expect(q<HTMLInputElement>(el, 'import-check-p4')!.checked).toBe(true);
  });

  it('the empty state names every section it reads', async () => {
    const el = document.createElement('hud-import-review');
    el.proposals = [];
    document.body.append(el);
    await el.updateComplete;
    expect(q(el, 'import-empty')!.textContent).toContain('roles, projects, education, skills, certifications');
  });
});

describe('review round: projects need a bullet, the not-imported callout, the bullet mark', () => {
  it('a ticked new project without a ticked bullet is reported like a role', () => {
    expect(rolesWithoutBullets(proposals, new Set(['p1']))).toEqual(['p1']);
    expect(rolesWithoutBullets(proposals, new Set(['p1', 'p2']))).toEqual([]);
  });

  it('shows the sections not imported as an info callout with a title and what to do', async () => {
    const el = await mount({ notes: ['Not imported (your profile has no place for them): Core Competencies, Achievements.', 'Check the title and company of 1 role.'] });
    const callout = q(el, 'import-not-imported')!;
    expect(callout.querySelector('strong')!.textContent).toBe('Not imported');
    expect(callout.textContent).toContain('Core Competencies, Achievements');
    expect(callout.textContent).toContain('add these yourself in Settings → Profile');
    expect(callout.getAttribute('role')).toBe('note');
    expect(q(el, 'import-notes')!.textContent).not.toContain('Not imported');
    expect(q(el, 'import-notes')!.textContent).toContain('Check the title and company of 1 role.');
  });

  it("hides a bullet's mark in its excerpt from screen readers", async () => {
    const b = { ...tideBullet, excerpt: '• A sample tide chart app built with Svelte and SQLite', match: [2, 54] as [number, number] };
    const el = await mount({ proposals: [tide, b] });
    const ex = q(el, 'import-excerpt-p2')!;
    const mark = ex.querySelector('[aria-hidden="true"]')!;
    expect(mark.textContent).toBe('• ');
    expect(ex.querySelector('mark')!.textContent).toBe('A sample tide chart app built with Svelte and SQLite');
  });
});

describe('new roles and projects start ticked (user decisions, 2026-12-08 and 2026-12-09)', () => {
  it('the profile-sources tutorial says new roles and projects start ticked with their bullets', async () => {
    const { TUTORIALS } = await import('../src/tutorials/catalogue');
    const t = TUTORIALS.find((x) => x.id === 'settings-profile-sources')!;
    const text = JSON.stringify(t.steps.map((s) => ('detail' in s ? s.detail : '')));
    expect(text).toContain('New roles and projects start ticked with their bullets');
    expect(text).not.toMatch(/start unticked/);
  });

  it('the review notes in the wizard and in Settings say new roles and projects start ticked', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    for (const f of ['shell/hud-onboarding.ts', 'stages/settings/profile-sources.ts']) {
      const src = readFileSync(join(process.cwd(), 'src', f), 'utf8');
      expect(src, f).not.toMatch(/start unticked/);
      expect(src, f).toContain('New roles and projects start ticked with their bullets');
    }
  });
});
