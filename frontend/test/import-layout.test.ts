// fix-b: a real PDF's layout. A headline and a summary are proposed; a role whose title and
// company could not be told apart is flagged ("Check: is this the title or the company?") and can
// be swapped before it is saved; entries left out are counted for the user.
import { beforeEach, describe, expect, it } from 'vitest';
import type { ImportDoc, Proposal } from '../src/api';
import { resetAnnouncements } from '../src/lib/announce';
import { SECTIONS, SECTION_LABELS, buildApplyRequest, conflictsFor, defaultTicks, groupBySection, proposalLabel, toggleSwap } from '../src/sources/import-model';
import '../src/sources/hud-import-review';
import type { HudImportReview } from '../src/sources/hud-import-review';
import { ensureSrStatus, srStatus } from './helpers';
import { until } from './fake-fetch';

const base = { excerpt: '', match: [0, 0] as [number, number], parent: null, status: 'new' as const, current: null };

const headline: Proposal = { ...base, id: 'p1', section: 'headline', field: 'headline', value: 'Frontend Engineer (React, TypeScript)', fields: null, excerpt: 'Frontend Engineer (React, TypeScript)', match: [0, 37], status: 'replaces', current: 'Your headline', default_checked: true };
const summary: Proposal = { ...base, id: 'p2', section: 'summary', field: 'summary', value: 'Frontend Engineer with 6 years of experience.', fields: null, status: 'replaces', current: 'A short summary about you.', default_checked: true };
const flagged: Proposal = {
  ...base,
  id: 'p3',
  section: 'roles',
  field: 'role',
  value: 'Open Source Program August 2019 – December 2019 Kestrel Commons Remote',
  fields: { title: 'Open Source Program', company: 'Kestrel Commons', dates: 'August 2019 – December 2019', location: 'Remote' },
  check: 'title_or_company',
  default_checked: false,
};
const bullet: Proposal = { ...base, id: 'p4', section: 'roles', field: 'bullet', value: 'Maintained the docs site', fields: null, parent: 'p3', default_checked: false };
const plain: Proposal = { ...flagged, id: 'p5', check: null, fields: { title: 'Frontend Engineer', company: 'Northwind Labs', dates: 'March 2024 – Present', location: 'Lisbon, Portugal' } };
const proposals = [headline, summary, flagged, bullet, plain];

const doc = (): ImportDoc => ({
  import: { id: 'imp-1765065600000-a1b2c3', file_name: 'resume.pdf', kind: 'pdf', size: 1, uploaded_ms: 1, chars: 1, pages: 2 },
  proposals,
  dropped: 2,
  notes: [],
  profile_rev: 'rev',
});

beforeEach(() => {
  document.body.innerHTML = '';
  ensureSrStatus();
  resetAnnouncements();
});

describe('import-model: headline, summary and swapped roles', () => {
  it('headline and summary are sections of their own, after your details', () => {
    expect(SECTIONS.slice(0, 3)).toEqual(['basics', 'headline', 'summary']);
    expect(SECTION_LABELS.headline).toBe('Headline');
    expect(SECTION_LABELS.summary).toBe('Summary');
    expect(groupBySection(proposals).map((g) => g.section)).toEqual(['headline', 'summary', 'roles']);
  });

  it('a headline typed in step 1 wins over the one from the resume', () => {
    expect(conflictsFor(proposals, { basics: { headline: 'Data Analyst' } }).get('p1')).toBe(1);
    expect(conflictsFor(proposals, { basics: { headline: '  ' } }).has('p1')).toBe(false);
  });

  it('a swapped role reads Company · Title, and only accepted swapped roles are sent', () => {
    const swapped = toggleSwap(new Set(), 'p3');
    expect([...swapped]).toEqual(['p3']);
    expect(proposalLabel(flagged, swapped)).toBe('Kestrel Commons · Open Source Program · August 2019 – December 2019');
    expect(proposalLabel(flagged)).toBe('Open Source Program · Kestrel Commons · August 2019 – December 2019');
    expect([...toggleSwap(swapped, 'p3')]).toEqual([]);
    const req = buildApplyRequest(doc(), new Set(['p3', 'p4']), undefined, undefined, swapped);
    expect(req.swapped).toEqual(['p3']);
    expect(buildApplyRequest(doc(), new Set(['p1']), undefined, undefined, swapped).swapped).toBeUndefined();
    expect(defaultTicks(proposals)).toEqual(new Set(['p1', 'p2']));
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

describe('hud-import-review: the title-or-company check', () => {
  it('a flagged role says what to check, names both values, and is described by it', async () => {
    const el = await mount();
    const note = q(el, 'import-check-note-p3')!;
    expect(note.textContent).toContain('Check: is this the title or the company?');
    expect(note.textContent).toContain('Title: Open Source Program');
    expect(note.textContent).toContain('Company: Kestrel Commons');
    const box = q<HTMLInputElement>(el, 'import-check-p3')!;
    expect(box.getAttribute('aria-describedby')!.split(' ')).toContain(note.id);
    expect(q(el, 'import-check-note-p5')).toBeNull();
    expect(q(el, 'import-swap-p5')).toBeNull();
  });

  it('Swap title and company swaps them, announces it, and tells the parent', async () => {
    const el = await mount();
    let got: Set<string> | undefined;
    el.addEventListener('hud-swap-change', (e) => (got = (e as CustomEvent<{ swapped: Set<string> }>).detail.swapped));
    const btn = q<HTMLButtonElement>(el, 'import-swap-p3')!;
    expect(btn.tagName).toBe('BUTTON');
    expect(btn.textContent?.trim()).toBe('Swap title and company');
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    btn.click();
    await el.updateComplete;
    expect(got && [...got]).toEqual(['p3']);
    expect(q(el, 'import-check-note-p3')!.textContent).toContain('Title: Kestrel Commons');
    expect(q<HTMLInputElement>(el, 'import-check-p3')!.closest('label')?.textContent).toContain('Kestrel Commons · Open Source Program');
    expect(q(el, 'import-swap-p3')!.getAttribute('aria-pressed')).toBe('true');
    await until(() => srStatus().includes('Swapped: the title is now Kestrel Commons, the company Open Source Program.'));
  });

  it('entries left out are counted for the user', async () => {
    const el = await mount({ dropped: 2 });
    expect(q(el, 'import-dropped')!.textContent).toContain('2 entries from the file were left out');
    const none = await mount({ dropped: 0 });
    expect(q(none, 'import-dropped')).toBeNull();
  });
});
