import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFetch, until } from './fake-fetch';
import { ensureSrStatus } from './helpers';
import { resetAnnouncements } from '../src/lib/announce';
import { toasts } from '../src/lib/toast';
import '../src/stages/settings/tab-profile';

// profile-add-delete: Settings → Profile adds and deletes headlines, summaries and skill groups
// (POST /api/profile/ops add_headline, add_summary, add_skill_group, delete; one backup each, "Undo
// last change"). A profile keeps at least one headline; its last summary may go (finish-small-leftovers).

type Tab = HTMLElement & { active: boolean; updateComplete: Promise<boolean> };

interface Doc {
  headlines: Array<{ id: string; text: string }>;
  summaries: Array<{ id: string; text: string }>;
  skills: Array<{ id: string; text: string; category: string }>;
  experience: unknown[];
  projects: unknown[];
  can_undo: boolean;
}

const base = (): Doc => ({
  headlines: [
    { id: 'headline/0', text: 'Data Analyst (SQL, Python)' },
    { id: 'headline/1', text: 'Analytics Engineer (dbt)' },
  ],
  summaries: [{ id: 'summary/0', text: 'Analyst who writes weekly reports.' }],
  skills: [{ id: 'skillgroup/0', text: 'SQL, Python', category: 'Languages' }],
  experience: [],
  projects: [],
  can_undo: false,
});

function server(d: Doc = base()) {
  const ops: Array<Record<string, unknown>> = [];
  const f = fakeFetch({
    'GET /api/profile/doc': () => structuredClone(d),
    'GET /api/profile/sources': () => ({ links: {}, resumes: [] }),
    'POST /api/profile/ops': (b) => {
      const o = b as Record<string, unknown>;
      ops.push(o);
      if (o.op === 'add_headline') d.headlines.push({ id: `headline/${d.headlines.length}`, text: String(o.text) });
      if (o.op === 'add_summary') d.summaries.push({ id: `summary/${d.summaries.length}`, text: String(o.text) });
      if (o.op === 'add_skill_group') d.skills.push({ id: `skillgroup/${d.skills.length}`, text: String(o.text), category: String(o.category) });
      if (o.op === 'delete') {
        for (const k of ['headlines', 'summaries', 'skills'] as const) {
          const i = d[k].findIndex((x) => x.id === o.id);
          if (i >= 0) {
            d[k].splice(i, 1);
            d[k].forEach((x, j) => (x.id = `${x.id.split('/')[0]}/${j}`));
          }
        }
      }
      d.can_undo = true;
      const id = o.op === 'add_headline' ? `headline/${d.headlines.length - 1}` : o.op === 'add_summary' ? `summary/${d.summaries.length - 1}` : o.op === 'add_skill_group' ? `skillgroup/${d.skills.length - 1}` : null;
      return { ok: true, id };
    },
  });
  return { f, ops, d };
}

async function mount(): Promise<Tab> {
  const el = document.createElement('hud-settings-profile') as Tab;
  el.active = true;
  document.body.append(el);
  await until(() => expect(el.querySelector('[data-testid="profile-add-headline"]')).not.toBeNull());
  return el;
}

const q = <T extends HTMLElement = HTMLElement>(el: Element, sel: string) => el.querySelector<T>(sel);
const type = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
  el.value = v;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

beforeEach(() => {
  ensureSrStatus();
  resetAnnouncements();
  toasts.clear();
  vi.spyOn(window, 'matchMedia').mockImplementation((m: string) => ({ matches: m.includes('min-width'), media: m, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList);
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('Settings → Profile: add and delete headlines, summaries and skill groups', () => {
  it('each section has a neutral Add button with a plus icon, and each item a Delete (hud-confirm-delete)', async () => {
    server();
    const el = await mount();
    for (const id of ['profile-add-headline', 'profile-add-summary', 'profile-add-skills']) {
      const b = q(el, `[data-testid="${id}"]`)!;
      expect(b.classList.contains('btn'), id).toBe(true);
      expect(b.classList.contains('sm'), id).toBe(true);
      for (const c of ['danger', 'success', 'primary']) expect(b.classList.contains(c), `${id} ${c}`).toBe(false);
      expect(b.querySelector('sl-icon[name="plus-lg"]'), id).not.toBeNull();
    }
    for (const id of ['profile-del-headline-0', 'profile-del-headline-1', 'profile-del-skills-0']) {
      expect(q(el, `hud-confirm-delete[data-testid="${id}"]`), id).not.toBeNull();
    }
  });

  it('the last summary can go (resumes then print no Summary section), and the note says so; a skill group can go', async () => {
    const { ops } = server();
    const el = await mount();
    const del = q<HTMLElement & { disabled: boolean }>(el, '[data-testid="profile-del-summary-0"]')!;
    expect(del).not.toBeNull();
    expect(del.disabled).toBe(false);
    const note = q(el, '[data-testid="profile-last-summary"]')!;
    expect(note.textContent).toMatch(/last summary/i);
    expect(note.textContent).toMatch(/without a Summary section/i);
    expect(note.textContent).not.toMatch(/at least one summary/i);
    expect(q<HTMLElement & { disabled: boolean }>(el, '[data-testid="profile-del-headline-0"]')!.disabled).toBe(false);
    expect(q<HTMLElement & { disabled: boolean }>(el, '[data-testid="profile-del-skills-0"]')!.disabled).toBe(false);
    del.dispatchEvent(new CustomEvent('hud-confirm', { bubbles: true }));
    await until(() => expect(ops).toEqual([{ op: 'delete', id: 'summary/0' }]));
    await until(() => expect(q(el, '[data-testid="profile-empty-summary"]')?.textContent).toMatch(/No summary yet/));
  });

  it('the last headline has no Delete: the header always prints one, and the note says so', async () => {
    const d = base();
    d.headlines = [d.headlines[0]!];
    server(d);
    const el = await mount();
    expect(q(el, '[data-testid="profile-del-headline-0"]')).toBeNull();
    expect(q(el, '[data-testid="profile-last-headline"]')?.textContent).toMatch(/at least one headline/i);
  });

  it('Add headline opens an inline form; Save sends add_headline, the new item takes focus and a toast offers Undo', async () => {
    const { ops } = server();
    const el = await mount();
    q(el, '[data-testid="profile-add-headline"]')!.click();
    await el.updateComplete;
    const ta = q<HTMLTextAreaElement>(el, '[data-testid="profile-new-headline"]')!;
    expect(ta).not.toBeNull();
    // Empty: an inline error, nothing sent.
    q(el, '[data-testid="profile-new-headline-save"]')!.click();
    await el.updateComplete;
    expect(q(el, '[data-testid="profile-new-headline-error"]')?.textContent).toMatch(/Write a headline/);
    expect(ops).toHaveLength(0);
    type(ta, 'Reporting Analyst (Looker)');
    q(el, '[data-testid="profile-new-headline-save"]')!.click();
    await until(() => expect(ops).toEqual([{ op: 'add_headline', text: 'Reporting Analyst (Looker)' }]));
    await until(() => expect(document.activeElement).toBe(q(el, '.pitem[data-id="headline/2"] [data-testid="pitem-edit"]')));
    expect(toasts.items.get().some((t) => /Undo last change/.test(t.message))).toBe(true);
  });

  it('Add skills group takes a category and the skills; Cancel closes the form', async () => {
    const { ops } = server();
    const el = await mount();
    q(el, '[data-testid="profile-add-skills"]')!.click();
    await el.updateComplete;
    q(el, '[data-testid="profile-new-skills-cancel"]')!.click();
    await el.updateComplete;
    expect(q(el, '[data-testid="profile-new-skills-category"]')).toBeNull();
    q(el, '[data-testid="profile-add-skills"]')!.click();
    await el.updateComplete;
    type(q<HTMLInputElement>(el, '[data-testid="profile-new-skills-category"]')!, 'Cloud');
    type(q<HTMLTextAreaElement>(el, '[data-testid="profile-new-skills-items"]')!, 'BigQuery, dbt');
    q(el, '[data-testid="profile-new-skills-save"]')!.click();
    await until(() => expect(ops).toEqual([{ op: 'add_skill_group', category: 'Cloud', text: 'BigQuery, dbt' }]));
  });

  it('Delete sends delete; focus goes to the next item, or to Add when none is left', async () => {
    const d = base();
    d.summaries.push({ id: 'summary/1', text: 'Second summary.' });
    const { ops } = server(d);
    const el = await mount();
    q(el, '[data-testid="profile-del-headline-0"]')!.dispatchEvent(new CustomEvent('hud-confirm', { bubbles: true, composed: true }));
    await until(() => expect(ops).toEqual([{ op: 'delete', id: 'headline/0' }]));
    await until(() => expect(document.activeElement).toBe(q(el, '.pitem[data-id="headline/0"] [data-testid="pitem-edit"]')));
    q(el, '[data-testid="profile-del-skills-0"]')!.dispatchEvent(new CustomEvent('hud-confirm', { bubbles: true, composed: true }));
    await until(() => expect(ops.at(-1)).toEqual({ op: 'delete', id: 'skillgroup/0' }));
    await until(() => expect(document.activeElement).toBe(q(el, '[data-testid="profile-add-skills"]')));
  });

  it('an empty section says so and offers its Add button', async () => {
    const d = base();
    d.skills = [];
    server(d);
    const el = await mount();
    const empty = q(el, '[data-testid="profile-empty-skills"]')!;
    expect(empty).not.toBeNull();
    expect(empty.closest('section')!.querySelector('[data-testid="profile-add-skills"]')).not.toBeNull();
  });

  it('an assistant change that adds or removes a section item reloads the tab', async () => {
    const { d } = server();
    const el = await mount();
    d.headlines.push({ id: 'headline/2', text: 'Added by the assistant' });
    window.dispatchEvent(new CustomEvent('hud-assistant-changed', { detail: { areas: ['profile'] } }));
    await until(() => expect(q(el, '.pitem[data-id="headline/2"]')?.textContent).toContain('Added by the assistant'));
  });
});

describe('Settings → Profile: one rebuild control (finish-small-leftovers)', () => {
  it('no Rebuild all resumes button; a link to Resumes, where Rebuild all stale is', async () => {
    server();
    const el = await mount();
    expect(q(el, '[data-testid="rebuild-all"]')).toBeNull();
    expect(el.textContent).not.toContain('Rebuild all resumes');
    const link = q<HTMLAnchorElement>(el, 'a[data-testid="profile-rebuild-link"]')!;
    expect(link).not.toBeNull();
    expect(link.getAttribute('href')).toBe('#resumes');
    expect(link.dataset.tutorial).toBe('profile-rebuild');
    expect(link.textContent).toMatch(/Rebuild stale resumes in Resumes/);
    // ui-concise-instructions: the stale rule is in the note's info tip.
    expect(q(el, '[data-testid="profile-note"] hud-info-tip')!.getAttribute('text')).toMatch(/Resumes built before an edit show as stale/);
  });
});

describe('Settings → Profile: the Resumes link says when nothing is stale (final-lows 8)', () => {
  it('nothing stale: "All resumes are up to date" in place of the link', async () => {
    const { f } = server();
    f.set('GET /api/applications/build-state', () => ({ items: { a: { stale: false, custom: false, label: '' } }, stale: 0 }));
    const el = await mount();
    await until(() => expect(q(el, '[data-testid="profile-rebuild-none"]')).not.toBeNull());
    expect(q(el, '[data-testid="profile-rebuild-none"]')!.textContent).toMatch(/All resumes are up to date/);
    expect(q(el, 'a[data-testid="profile-rebuild-link"]')).toBeNull();
  });

  it('stale resumes: the link, with how many', async () => {
    const { f } = server();
    f.set('GET /api/applications/build-state', () => ({ items: {}, stale: 2 }));
    const el = await mount();
    await until(() => expect(q(el, 'a[data-testid="profile-rebuild-link"]')?.textContent).toMatch(/Rebuild stale resumes in Resumes \(2\)/));
    expect(q(el, '[data-testid="profile-rebuild-none"]')).toBeNull();
  });
});
