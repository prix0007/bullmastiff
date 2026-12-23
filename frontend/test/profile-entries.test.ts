import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFetch, until } from './fake-fetch';
import { ensureSrStatus } from './helpers';
import { resetAnnouncements } from '../src/lib/announce';
import { toasts } from '../src/lib/toast';
import { pendingGoto } from '../src/lib/goto';
import '../src/stages/settings/tab-profile';

// profile-entry-add-delete: Settings → Profile adds, edits, moves and deletes whole experience
// roles, education entries and projects (POST /api/profile/ops add_role, set_role, add_education,
// set_education, add_project, set_project, add_project_bullet, move, delete; one backup each,
// "Undo last change"). Fictional data only.

type Tab = HTMLElement & { active: boolean; updateComplete: Promise<boolean> };

interface Role {
  id: string;
  index: number;
  title: string;
  company: string;
  location: string;
  dates: string;
  start: string;
  end: string;
  max_bullets: number;
  bullets: Array<{ id: string; text: string; pin: boolean; boost: number }>;
}
interface Edu {
  id: string;
  index: number;
  school: string;
  degree: string;
  location: string;
  dates: string;
  start: string;
  end: string;
}
interface Proj {
  id: string;
  index: number;
  name: string;
  stack: string;
  dates: string;
  start: string;
  end: string;
  bullets: Array<{ id: string; text: string }>;
}
interface Doc {
  headlines: Array<{ id: string; text: string }>;
  summaries: Array<{ id: string; text: string }>;
  skills: Array<{ id: string; text: string; category: string }>;
  experience: Role[];
  education: Edu[];
  projects: Proj[];
  can_undo: boolean;
}

const role = (i: number, title: string, company: string): Role => ({
  id: `role/${i}`,
  index: i,
  title,
  company,
  location: 'Springfield, Illinois',
  dates: '2019 -- Present',
  start: '2019',
  end: 'Present',
  max_bullets: 4,
  bullets: [{ id: `exp/${i}/b/0`, text: `Sample bullet of ${title}`, pin: false, boost: 0 }],
});

const base = (): Doc => ({
  headlines: [{ id: 'headline/0', text: 'Data Analyst (SQL, Python)' }],
  summaries: [{ id: 'summary/0', text: 'Analyst who writes weekly reports.' }],
  skills: [],
  experience: [role(0, 'Data Analyst', 'Example Analytics'), role(1, 'Junior Analyst', 'Sample Retail Co')],
  education: [{ id: 'edu/0', index: 0, school: 'Sample State University', degree: 'B.S. in Statistics', location: 'Springfield, Illinois', dates: '2014 -- 2018', start: '2014', end: '2018' }],
  projects: [{ id: 'proj/0', index: 0, name: 'Recipe Finder', stack: 'Python, SQLite', dates: '2022 -- 2022', start: '2022', end: '2022', bullets: [{ id: 'proj/0/b/0', text: 'A hobby search tool' }] }],
  can_undo: false,
});

const renumber = (d: Doc) => {
  d.experience.forEach((r, i) => {
    r.index = i;
    r.id = `role/${i}`;
    r.bullets.forEach((b, j) => (b.id = `exp/${i}/b/${j}`));
  });
  d.education.forEach((e, i) => {
    e.index = i;
    e.id = `edu/${i}`;
  });
  d.projects.forEach((p, i) => {
    p.index = i;
    p.id = `proj/${i}`;
    p.bullets.forEach((b, j) => (b.id = `proj/${i}/b/${j}`));
  });
};

function server(d: Doc = base()) {
  const ops: Array<Record<string, unknown>> = [];
  fakeFetch({
    'GET /api/profile/doc': () => structuredClone(d),
    'GET /api/profile/sources': () => ({ links: {}, resumes: [] }),
    'POST /api/profile/ops': (b) => {
      const o = b as Record<string, string>;
      ops.push(o);
      let id: string | null = null;
      const dates = `${o.start} -- ${o.end}`;
      if (o.op === 'add_role') {
        const r = role(d.experience.length, o.title!, o.company!);
        r.bullets = o.bullet ? r.bullets : [];
        d.experience.push(r);
        id = r.id;
      }
      if (o.op === 'set_role') Object.assign(d.experience.find((r) => r.id === o.id)!, { title: o.title, company: o.company, location: o.location, start: o.start, end: o.end, dates });
      if (o.op === 'add_education') {
        d.education.push({ id: '', index: 0, school: o.school!, degree: o.degree!, location: o.location ?? '', start: o.start!, end: o.end!, dates });
        id = `edu/${d.education.length - 1}`;
      }
      if (o.op === 'add_project') {
        d.projects.push({ id: '', index: 0, name: o.name!, stack: o.stack ?? '', start: o.start ?? '', end: o.end ?? '', dates: '', bullets: o.bullet ? [{ id: '', text: o.bullet }] : [] });
        id = `proj/${d.projects.length - 1}`;
      }
      if (o.op === 'add_project_bullet') {
        const p = d.projects[Number(o.project)]!;
        p.bullets.push({ id: '', text: o.text! });
        id = `proj/${o.project}/b/${p.bullets.length - 1}`;
      }
      if (o.op === 'delete') {
        d.experience = d.experience.filter((x) => x.id !== o.id);
        d.education = d.education.filter((x) => x.id !== o.id);
        d.projects = d.projects.filter((x) => x.id !== o.id);
      }
      if (o.op === 'move' && /^role\//.test(o.id!)) {
        const i = d.experience.findIndex((x) => x.id === o.id);
        const j = (o as unknown as { up: boolean }).up ? i - 1 : i + 1;
        [d.experience[i], d.experience[j]] = [d.experience[j]!, d.experience[i]!];
      }
      renumber(d);
      d.can_undo = true;
      return { ok: true, id };
    },
  });
  return { ops, d };
}

async function mount(): Promise<Tab> {
  const el = document.createElement('hud-settings-profile') as Tab;
  el.active = true;
  document.body.append(el);
  await until(() => expect(el.querySelector('[data-testid="profile-add-role"]')).not.toBeNull());
  return el;
}

const q = <T extends HTMLElement = HTMLElement>(el: Element, sel: string) => el.querySelector<T>(sel);
const type = (el: HTMLInputElement | HTMLTextAreaElement | null, v: string) => {
  if (!el) throw new Error('no field');
  el.value = v;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const confirm = (el: Element, sel: string) => q(el, sel)!.dispatchEvent(new CustomEvent('hud-confirm', { bubbles: true, composed: true }));

beforeEach(() => {
  ensureSrStatus();
  resetAnnouncements();
  toasts.clear();
  pendingGoto.set(null);
  vi.spyOn(window, 'matchMedia').mockImplementation((m: string) => ({ matches: m.includes('min-width'), media: m, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList);
});

afterEach(() => {
  document.body.innerHTML = '';
  pendingGoto.set(null);
});

describe('Settings → Profile: add, edit, move and delete roles, education and projects', () => {
  it('each section has a neutral Add button with a plus; each entry an Edit, Move up and down, and a Delete', async () => {
    server();
    const el = await mount();
    for (const id of ['profile-add-role', 'profile-add-edu', 'profile-add-project']) {
      const b = q(el, `[data-testid="${id}"]`)!;
      expect(b, id).not.toBeNull();
      expect(b.classList.contains('btn') && b.classList.contains('sm'), id).toBe(true);
      for (const c of ['danger', 'success', 'primary']) expect(b.classList.contains(c), `${id} ${c}`).toBe(false);
      expect(b.querySelector('sl-icon[name="plus-lg"]'), id).not.toBeNull();
    }
    for (const id of ['role/0', 'role/1', 'edu/0', 'proj/0']) {
      const e = q(el, `.pentry[data-id="${id}"]`)!;
      expect(e, id).not.toBeNull();
      expect(e.querySelector('[data-testid="pentry-edit"]'), id).not.toBeNull();
      expect(e.querySelector('[data-testid="pentry-up"]'), id).not.toBeNull();
      expect(e.querySelector('[data-testid="pentry-down"]'), id).not.toBeNull();
    }
    expect(q(el, 'hud-confirm-delete[data-testid="profile-del-role-0"]')).not.toBeNull();
    expect(q(el, 'hud-confirm-delete[data-testid="profile-del-edu-0"]')).not.toBeNull();
    expect(q(el, 'hud-confirm-delete[data-testid="profile-del-project-0"]')).not.toBeNull();
    // The first role can't move up, the last can't move down.
    expect(q<HTMLButtonElement>(el, '.pentry[data-id="role/0"] [data-testid="pentry-up"]')!.disabled).toBe(true);
    expect(q<HTMLButtonElement>(el, '.pentry[data-id="role/1"] [data-testid="pentry-down"]')!.disabled).toBe(true);
    expect(q<HTMLButtonElement>(el, '.pentry[data-id="role/0"] [data-testid="pentry-down"]')!.disabled).toBe(false);
  });

  it('Add role: visible labels, inline errors for the required fields, nothing sent while empty', async () => {
    const { ops } = server();
    const el = await mount();
    q(el, '[data-testid="profile-add-role"]')!.click();
    await el.updateComplete;
    const title = q<HTMLInputElement>(el, '[data-testid="profile-new-role-title"]')!;
    expect(document.activeElement).toBe(title);
    for (const f of ['title', 'company', 'location', 'start', 'end', 'bullet']) {
      const input = q<HTMLInputElement>(el, `[data-testid="profile-new-role-${f}"]`)!;
      expect(input, f).not.toBeNull();
      expect(el.querySelector(`label[for="${input.id}"]`)?.textContent?.trim(), f).toBeTruthy();
    }
    q(el, '[data-testid="profile-new-role-save"]')!.click();
    await el.updateComplete;
    for (const f of ['title', 'company', 'start', 'end']) expect(q(el, `[data-testid="profile-new-role-${f}-error"]`), f).not.toBeNull();
    expect(q(el, '[data-testid="profile-new-role-location-error"]')).toBeNull();
    expect(title.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(title);
    expect(ops).toHaveLength(0);
  });

  it('Add role: Present fills the end; Save sends add_role trimmed; the new role takes focus and a toast offers Undo', async () => {
    const { ops } = server();
    const el = await mount();
    q(el, '[data-testid="profile-add-role"]')!.click();
    await el.updateComplete;
    type(q(el, '[data-testid="profile-new-role-title"]'), '  Reporting Intern ');
    type(q(el, '[data-testid="profile-new-role-company"]'), 'Sample Data Lab');
    type(q(el, '[data-testid="profile-new-role-location"]'), 'Remote');
    type(q(el, '[data-testid="profile-new-role-start"]'), 'June 2017');
    const present = q<HTMLInputElement>(el, '[data-testid="profile-new-role-present"]')!;
    present.click();
    await el.updateComplete;
    expect(q<HTMLInputElement>(el, '[data-testid="profile-new-role-end"]')!.disabled).toBe(true);
    type(q(el, '[data-testid="profile-new-role-bullet"]'), 'Cleaned sample survey tables');
    q(el, '[data-testid="profile-new-role-save"]')!.click();
    await until(() =>
      expect(ops).toEqual([{ op: 'add_role', title: 'Reporting Intern', company: 'Sample Data Lab', location: 'Remote', start: 'June 2017', end: 'Present', bullet: 'Cleaned sample survey tables' }]),
    );
    await until(() => expect(document.activeElement).toBe(q(el, '.pentry[data-id="role/2"] [data-testid="pentry-edit"]')));
    expect(toasts.items.get().some((t) => /Role added.*Undo last change/.test(t.message))).toBe(true);
  });

  it('Escape or Cancel closes the Add form and focus returns to Add', async () => {
    server();
    const el = await mount();
    q(el, '[data-testid="profile-add-role"]')!.click();
    await el.updateComplete;
    q(el, '[data-testid="profile-new-role-title"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await until(() => expect(q(el, '[data-testid="profile-new-role-title"]')).toBeNull());
    await until(() => expect(document.activeElement).toBe(q(el, '[data-testid="profile-add-role"]')));
    q(el, '[data-testid="profile-add-edu"]')!.click();
    await el.updateComplete;
    q(el, '[data-testid="profile-new-edu-cancel"]')!.click();
    await until(() => expect(q(el, '[data-testid="profile-new-edu-school"]')).toBeNull());
    await until(() => expect(document.activeElement).toBe(q(el, '[data-testid="profile-add-edu"]')));
  });

  it("Edit role opens a form with the role's fields; Save sends set_role", async () => {
    const { ops } = server();
    const el = await mount();
    q(el, '.pentry[data-id="role/1"] [data-testid="pentry-edit"]')!.click();
    await el.updateComplete;
    const title = q<HTMLInputElement>(el, '[data-testid="profile-edit-role-title"]')!;
    expect(title.value).toBe('Junior Analyst');
    expect(q<HTMLInputElement>(el, '[data-testid="profile-edit-role-present"]')!.checked).toBe(true);
    type(title, 'Reporting Analyst');
    q(el, '[data-testid="profile-edit-role-save"]')!.click();
    await until(() =>
      expect(ops).toEqual([{ op: 'set_role', id: 'role/1', title: 'Reporting Analyst', company: 'Sample Retail Co', location: 'Springfield, Illinois', start: '2019', end: 'Present' }]),
    );
    await until(() => expect(document.activeElement).toBe(q(el, '.pentry[data-id="role/1"] [data-testid="pentry-edit"]')));
  });

  it('Delete role sends delete; focus goes to the role now in its place, or to Add role when none is left', async () => {
    const { ops } = server();
    const el = await mount();
    confirm(el, '[data-testid="profile-del-role-0"]');
    await until(() => expect(ops).toEqual([{ op: 'delete', id: 'role/0' }]));
    await until(() => expect(document.activeElement).toBe(q(el, '.pentry[data-id="role/0"] [data-testid="pentry-edit"]')));
    expect(q(el, '.pentry[data-id="role/0"]')?.textContent).toContain('Junior Analyst');
    confirm(el, '[data-testid="profile-del-role-0"]');
    await until(() => expect(ops.at(-1)).toEqual({ op: 'delete', id: 'role/0' }));
    await until(() => expect(document.activeElement).toBe(q(el, '[data-testid="profile-add-role"]')));
    expect(q(el, '[data-testid="profile-empty-role"]')).not.toBeNull();
    expect(toasts.items.get().some((t) => /Role deleted.*Undo last change/.test(t.message))).toBe(true);
  });

  it('Move down sends move; focus follows the moved role', async () => {
    const { ops } = server();
    const el = await mount();
    q(el, '.pentry[data-id="role/0"] [data-testid="pentry-down"]')!.click();
    await until(() => expect(ops).toEqual([{ op: 'move', id: 'role/0', up: false }]));
    await until(() => expect(q(el, '.pentry[data-id="role/1"]')?.textContent).toContain('Data Analyst'));
    await until(() => expect(document.activeElement).toBe(q(el, '.pentry[data-id="role/1"] [data-testid="pentry-up"]')));
  });

  it('Add education and Add project send their own fields; a project without bullets gets Add bullet', async () => {
    const { ops } = server();
    const el = await mount();
    q(el, '[data-testid="profile-add-edu"]')!.click();
    await el.updateComplete;
    q(el, '[data-testid="profile-new-edu-save"]')!.click();
    await el.updateComplete;
    expect(q(el, '[data-testid="profile-new-edu-school-error"]')).not.toBeNull();
    expect(q(el, '[data-testid="profile-new-edu-degree-error"]')).not.toBeNull();
    type(q(el, '[data-testid="profile-new-edu-school"]'), 'Example Community College');
    type(q(el, '[data-testid="profile-new-edu-degree"]'), 'A.S. in Mathematics');
    type(q(el, '[data-testid="profile-new-edu-start"]'), '2012');
    type(q(el, '[data-testid="profile-new-edu-end"]'), '2014');
    q(el, '[data-testid="profile-new-edu-save"]')!.click();
    await until(() => expect(ops.at(-1)).toEqual({ op: 'add_education', school: 'Example Community College', degree: 'A.S. in Mathematics', location: '', start: '2012', end: '2014' }));
    await until(() => expect(document.activeElement).toBe(q(el, '.pentry[data-id="edu/1"] [data-testid="pentry-edit"]')));

    q(el, '[data-testid="profile-add-project"]')!.click();
    await el.updateComplete;
    type(q(el, '[data-testid="profile-new-project-name"]'), 'Sample Notes App');
    q(el, '[data-testid="profile-new-project-save"]')!.click();
    await until(() => expect(ops.at(-1)).toEqual({ op: 'add_project', name: 'Sample Notes App', stack: '', start: '', end: '', bullet: '' }));
    await until(() => expect(q(el, '.pentry[data-id="proj/1"]')).not.toBeNull());
    q(el, '[data-testid="add-proj-bullet-1"]')!.click();
    await el.updateComplete;
    type(q(el, '[data-add-project="1"] textarea'), 'A tiny notes app');
    q(el, '[data-add-project="1"] [data-testid="add-proj-bullet-save"]')!.click();
    await until(() => expect(ops.at(-1)).toEqual({ op: 'add_project_bullet', project: 1, text: 'A tiny notes app' }));
  });

  it('a project needs an end date when it has a start (inline error)', async () => {
    const { ops } = server();
    const el = await mount();
    q(el, '[data-testid="profile-add-project"]')!.click();
    await el.updateComplete;
    type(q(el, '[data-testid="profile-new-project-name"]'), 'Sample');
    type(q(el, '[data-testid="profile-new-project-start"]'), '2023');
    q(el, '[data-testid="profile-new-project-save"]')!.click();
    await el.updateComplete;
    expect(q(el, '[data-testid="profile-new-project-end-error"]')).not.toBeNull();
    expect(ops).toHaveLength(0);
  });

  it('Go to item finds a role, an education entry or a project by its text and focuses its Edit', async () => {
    server();
    const el = await mount();
    pendingGoto.set({ kind: 'profile_item', section: 'role', text: 'Junior Analyst · Sample Retail Co' });
    await until(() => expect(document.activeElement).toBe(q(el, '.pentry[data-id="role/1"] [data-testid="pentry-edit"]')));
    expect(q(el, '.pentry[data-id="role/1"]')!.classList.contains('improve-target')).toBe(true);
    pendingGoto.set({ kind: 'profile_item', section: 'edu', id: 'edu/0', text: 'B.S. in Statistics · Sample State University' });
    await until(() => expect(document.activeElement).toBe(q(el, '.pentry[data-id="edu/0"] [data-testid="pentry-edit"]')));
    pendingGoto.set({ kind: 'profile_item', section: 'project', text: 'Recipe Finder' });
    await until(() => expect(document.activeElement).toBe(q(el, '.pentry[data-id="proj/0"] [data-testid="pentry-edit"]')));
  });
});
