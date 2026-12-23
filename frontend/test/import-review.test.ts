// add-onboarding-sources, task 2.2: the import review (D14) with the contract's 17 proposals.
import { beforeEach, describe, expect, it } from 'vitest';
import type { ImportDoc, Proposal } from '../src/api';
import { resetAnnouncements } from '../src/lib/announce';
import { defaultTicks } from '../src/sources/import-model';
import '../src/sources/hud-import-review';
import type { HudImportReview } from '../src/sources/hud-import-review';
import { contract } from './contract';
import { ensureSrStatus, srStatus } from './helpers';
import { until } from './fake-fetch';

const doc = () => contract<ImportDoc>('import-doc.json');

async function mountReview(proposals: Proposal[] = doc().proposals, extra: Partial<HudImportReview> = {}): Promise<HudImportReview> {
  const el = document.createElement('hud-import-review');
  el.proposals = proposals;
  el.ticked = defaultTicks(proposals);
  Object.assign(el, extra);
  document.body.append(el);
  await el.updateComplete;
  return el;
}

const q = <T extends HTMLElement = HTMLElement>(el: Element, id: string) => el.querySelector<T>(`[data-testid="${id}"]`);
const box = (el: Element, id: string) => q<HTMLInputElement>(el, `import-check-${id}`)!;
const click = async (el: HudImportReview, id: string) => {
  box(el, id).click();
  await el.updateComplete;
};

beforeEach(() => {
  document.body.innerHTML = '';
  ensureSrStatus();
  resetAnnouncements();
});

describe('hud-import-review: groups and items (D14)', () => {
  it('one fieldset per section with a legend naming the count, and Select all', async () => {
    const el = await mountReview();
    const roles = q(el, 'import-section-roles')!;
    expect(roles.tagName).toBe('FIELDSET');
    expect(roles.querySelector('legend')?.textContent).toContain('Roles (2 found)');
    expect(q(el, 'import-all-skills')).toBeTruthy();
    expect(el.querySelectorAll('[data-testid="import-item"]')).toHaveLength(18);
  });

  it('a checkbox per item labelled by its value (roles: Title · Company · Dates), described by its excerpt', async () => {
    const el = await mountReview();
    const p9 = box(el, 'p9');
    expect(p9.closest('label')?.textContent?.trim()).toContain('Data Analyst · Example Analytics · Jan 2021 – Present');
    const desc = document.getElementById(p9.getAttribute('aria-describedby')!)!;
    expect(desc.tagName).toBe('BLOCKQUOTE');
    expect(desc.dataset.testid).toBe('import-excerpt-p9');
    expect(desc.textContent?.trim().startsWith('From your resume:')).toBe(true);
    const ex = q(el, 'import-excerpt-p2')!;
    expect(ex.querySelector('mark')?.textContent).toBe('jordan.sample@example.com');
  });

  it('default ticks: new roles and their bullets, phone, location, links, education and skills ticked; replaces unticked with the current value', async () => {
    const el = await mountReview();
    for (const id of ['p1', 'p2']) expect(box(el, id).checked, id).toBe(false);
    for (const id of ['p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10', 'p11', 'p12', 'p13', 'p14', 'p15', 'p16', 'p17']) expect(box(el, id).checked, id).toBe(true);
    // The blank profile's "Your Name" is a stand-in, not named as replaced (polish G8, w2-3).
    expect(el.querySelector('[data-id="p1"]')?.textContent).not.toContain('Replaces:');
  });

  it('bullets nest under their role in a labelled list', async () => {
    const el = await mountReview();
    const ul = el.querySelector('ul[aria-label="Bullets for Junior Analyst"]')!;
    expect([...ul.querySelectorAll('[data-testid="import-item"]')].map((i) => (i as HTMLElement).dataset.id)).toEqual(['p13', 'p14']);
  });

  it('items already in the profile are collapsed under a count and have no checkbox', async () => {
    const ps = doc().proposals.map((p) => (p.id === 'p1' || p.id === 'p2' ? { ...p, status: 'same' as const, current: null, default_checked: false } : p));
    const el = await mountReview(ps);
    const details = q(el, 'import-section-basics')!.querySelector('details')!;
    expect(details.querySelector('summary')?.textContent).toContain('2 already in your profile');
    expect(box(el, 'p1')).toBeNull();
  });

  it('anchors for the tutorial: the first excerpt, the first role and its first bullet', async () => {
    const el = await mountReview();
    expect(el.querySelector('[data-tutorial="import-excerpt"]')).toBe(q(el, 'import-excerpt-p1'));
    expect(el.querySelector('[data-tutorial="import-check-role"]')).toBe(box(el, 'p9'));
    expect(el.querySelector('[data-tutorial="import-check-bullet"]')).toBe(box(el, 'p10'));
  });
});

describe('hud-import-review: tick rules (D14)', () => {
  it('ticking a bullet ticks its role and announces it once; unticking the role unticks its bullets', async () => {
    const el = await mountReview();
    const changes: Array<Set<string>> = [];
    el.addEventListener('hud-ticks-change', (e) => changes.push((e as CustomEvent<{ ticked: Set<string> }>).detail.ticked));
    // New roles start ticked with their bullets: untick the role first.
    await click(el, 'p12');
    expect(box(el, 'p13').checked).toBe(false);
    expect(box(el, 'p14').checked).toBe(false);
    await until(() => expect(srStatus()).toBe('Unticked 2 bullets.'));
    resetAnnouncements();
    await click(el, 'p13');
    expect(box(el, 'p12').checked).toBe(true);
    expect(srStatus()).toBe('Also ticked the role Junior Analyst.');
    await click(el, 'p12');
    expect(box(el, 'p13').checked).toBe(false);
    await until(() => expect(srStatus()).toBe('Unticked 1 bullet.'));
    expect(changes.at(-1)?.has('p12')).toBe(false);
  });

  it('Select all ticks a whole section, roles with their bullets', async () => {
    const el = await mountReview();
    // All start ticked: Select all unticks them, then ticks them all again.
    q<HTMLInputElement>(el, 'import-all-roles')!.click();
    await el.updateComplete;
    for (const id of ['p9', 'p10', 'p11', 'p12', 'p13', 'p14']) expect(box(el, id).checked, id).toBe(false);
    q<HTMLInputElement>(el, 'import-all-roles')!.click();
    await el.updateComplete;
    for (const id of ['p9', 'p10', 'p11', 'p12', 'p13', 'p14']) expect(box(el, id).checked, id).toBe(true);
  });

  it('a ticked new role with no bullet: checkRoles() shows the error on it, focuses it and reports false', async () => {
    const el = await mountReview();
    // The role starts ticked with its bullets: untick both bullets.
    await click(el, 'p10');
    await click(el, 'p11');
    expect(box(el, 'p9').checked).toBe(true);
    expect(el.checkRoles()).toBe(false);
    await el.updateComplete;
    const err = q(el, 'import-role-error')!;
    expect(err.textContent).toContain('Tick at least one bullet, or untick this role.');
    expect(document.activeElement).toBe(err);
    expect(box(el, 'p9').getAttribute('aria-describedby')).toContain(err.id);
    await click(el, 'p10');
    expect(el.checkRoles()).toBe(true);
    await el.updateComplete;
    expect(q(el, 'import-role-error')).toBeNull();
  });

  it('typed values win: a conflicting proposal is unticked, disabled and says where it was typed', async () => {
    const el = await mountReview(undefined, { typed: { links: { linkedin: 'https://www.linkedin.com/in/demo-jordan-sample', github: null, x: null, portfolio: null, other: [] } } });
    const p5 = box(el, 'p5');
    expect(p5.checked).toBe(false);
    expect(p5.disabled).toBe(true);
    expect(el.querySelector('[data-id="p5"]')?.textContent).toContain('You typed this in step 2');
  });

  it('shows the notes the server sent', async () => {
    const el = await mountReview(undefined, { notes: ['No Experience section was found.'] });
    expect(q(el, 'import-notes')?.textContent).toContain('No Experience section was found.');
  });
});
