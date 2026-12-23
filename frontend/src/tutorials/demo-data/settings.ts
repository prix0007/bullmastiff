/**
 * Demo data for the Settings tutorials (T2c, design D9): a fictional demo profile, the demo saved
 * searches, a demo learning status, demo audit rows and a demo export bundle. Saves of the user's
 * own settings (account, portals, watchlist, preferences) are answered from the request and stored
 * nowhere. Memory only, reset whenever the sandbox starts or stops (`resetSettings`).
 */
import type { AuditEntry, FileDownload } from '../../api';
import { jobsDemo } from './jobs';

const DAY = 86_400_000;
const HOUR = 3_600_000;

/** What the tutorials suggest typing (Show me types it). */
export const DEMO_ACCOUNT = { name: 'Demo Learner', email: 'learner@demo.example.com' } as const;
export const DEMO_PORTAL_SEARCH = 'remote';
export const DEMO_WATCH = 'greenhouse:democo';
export const DEMO_HEADLINE = 'Demo headline: product designer for demo teams, edited';
export const DEMO_NEW_BULLET = 'Demo bullet: ran a demo usability study';

interface Line {
  id: string;
  text: string;
}
interface Bullet extends Line {
  pin: boolean;
  boost: number;
}
interface Dated {
  id: string;
  index: number;
  dates: string;
  start: string;
  end: string;
}
export interface DemoProfileDoc {
  headlines: Line[];
  summaries: Line[];
  skills: Array<Line & { category: string }>;
  experience: Array<Dated & { title: string; company: string; location: string; max_bullets: number; bullets: Bullet[] }>;
  projects: Array<Dated & { name: string; stack: string; bullets: Line[] }>;
  education: Array<Dated & { school: string; degree: string; location: string }>;
  can_undo: boolean;
  tutorial: true;
}

/** "2023 -- Present" as the editor's start and end (profile-entry-add-delete). */
function splitDates(d: string): { start: string; end: string } {
  const m = d.split(/\s*(?:--|–|—)\s*/);
  return { start: (m[0] ?? '').trim(), end: (m[1] ?? '').trim() };
}

/** New demo bullets' ids: one counter, so two never share one (review). */
let demoSeq = 0;

/** Entries carry positional ids (`role/R`, `edu/E`, `proj/P`), as the server's doc. */
function renumber(d: DemoProfileDoc): void {
  d.experience.forEach((r, i) => Object.assign(r, { index: i, id: `role/${i}` }));
  d.education.forEach((e, i) => Object.assign(e, { index: i, id: `edu/${i}` }));
  d.projects.forEach((p, i) => Object.assign(p, { index: i, id: `proj/${i}` }));
}

function profile(): DemoProfileDoc {
  return {
    headlines: [{ id: 'tutorial-headline-1', text: 'Demo headline: product designer for demo teams' }],
    summaries: [{ id: 'tutorial-summary-1', text: 'Demo summary: a fictional designer used only in the tutorial.' }],
    skills: [{ id: 'tutorial-skills-1', category: 'Demo tools', text: 'Demo skill A, Demo skill B, Demo skill C' }],
    experience: [
      {
        id: 'role/0',
        index: 0,
        title: 'Demo designer',
        company: 'Demo Co',
        location: 'Demo City',
        dates: '2023 -- Present',
        start: '2023',
        end: 'Present',
        max_bullets: 4,
        bullets: [
          { id: 'tutorial-exp-1', text: 'Demo bullet: led the **demo** checkout redesign', pin: false, boost: 0 },
          { id: 'tutorial-exp-2', text: 'Demo bullet: ran weekly demo user interviews', pin: false, boost: 0 },
          { id: 'tutorial-exp-3', text: 'Demo bullet: shipped a demo design system', pin: false, boost: 0 },
        ],
      },
    ],
    projects: [{ id: 'proj/0', index: 0, name: 'Demo Project', stack: 'Demo stack', dates: '2022 -- 2023', start: '2022', end: '2023', bullets: [{ id: 'tutorial-proj-1', text: 'Demo bullet: a fictional side project' }] }],
    education: [{ id: 'edu/0', index: 0, school: 'Demo School', degree: 'Demo degree', location: 'Demo City', dates: '2018 -- 2022', start: '2018', end: '2022' }],
    can_undo: false,
    tutorial: true,
  };
}

interface LearningDemo {
  labelled: number;
  min_events: number;
  in_use: string;
  use_learned: boolean;
  decision: { reason: string; used: boolean; trained_ms: number } | null;
  tutorial: true;
}

function audit(now: number): Array<AuditEntry & { tutorial: true }> {
  return [
    { id: 9003, at_ms: now - 1 * HOUR, kind: 'profile_edit', summary: 'Demo: edited a profile headline', target: null, outcome: 'ok', tutorial: true },
    { id: 9002, at_ms: now - 6 * DAY, kind: 'send', summary: 'Demo: emailed a contact about Demo UX Researcher', target: null, outcome: 'ok', tutorial: true },
    { id: 9001, at_ms: now - 7 * DAY, kind: 'approval', summary: 'Demo: approved a demo cover letter', target: null, outcome: 'ok', tutorial: true },
    { id: 9000, at_ms: now - 8 * DAY, kind: 'export', summary: 'Demo: exported all data', target: null, outcome: 'ok', tutorial: true },
  ];
}

interface SettingsState {
  profile: DemoProfileDoc;
  history: DemoProfileDoc[];
  learning: LearningDemo;
  retrains: number;
  audit: Array<AuditEntry & { tutorial: true }>;
}

function fresh(): SettingsState {
  const now = Date.now();
  return {
    profile: profile(),
    history: [],
    learning: { labelled: 42, min_events: 30, in_use: 'weights', use_learned: false, decision: null, tutorial: true },
    retrains: 0,
    audit: audit(now),
  };
}

let st: SettingsState = fresh();

/** Forget every demo change (the sandbox calls this when it starts and when it stops). */
export function resetSettings(): void {
  st = fresh();
}

const clone = <T>(v: T): T => structuredClone(v);
const lastSegment = (path: string, from = 1) => decodeURIComponent(path.split('?')[0]?.split('/').at(-from) ?? '');
type Body = Record<string, unknown> | undefined;

/** Wait like real work does, and stop waiting when the caller aborts (the request already rejected). */
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));

// ------------------------------------------------------------------ Account

/** PUT /api/account: echoes the typed values; nothing is stored (lib/account puts the real one back). */
export function demoSaveAccount(body: unknown) {
  const b = (body ?? {}) as Body;
  const s = (k: string) => (typeof b?.[k] === 'string' ? (b[k] as string).trim() : '');
  return { ok: true as const, account: { name: s('name'), email: s('email'), tour_done: true }, tutorial: true };
}

// ------------------------------------------------------------------ Profile

export function demoProfileDoc(): DemoProfileDoc {
  return clone({ ...st.profile, can_undo: st.history.length > 0 });
}

function allLines(d: DemoProfileDoc): Line[] {
  return [...d.headlines, ...d.summaries, ...d.skills, ...d.experience.flatMap((r) => r.bullets), ...d.projects.flatMap((p) => p.bullets)];
}

/** POST /api/profile/ops on the demo profile only (set_text, pin, boost, move, delete, add_bullet). */
export function demoProfileOp(body: unknown): { ok: true; id?: string } {
  const b = (body ?? {}) as Body;
  const op = typeof b?.op === 'string' ? b.op : '';
  const id = typeof b?.id === 'string' ? b.id : '';
  const before = clone(st.profile);
  const d = st.profile;
  let newId: string | undefined;
  switch (op) {
    case 'set_text': {
      const line = allLines(d).find((l) => l.id === id);
      if (line && typeof b?.text === 'string') line.text = b.text;
      break;
    }
    case 'pin':
      for (const r of d.experience) for (const x of r.bullets) if (x.id === id) x.pin = b?.pin === true;
      break;
    case 'boost':
      for (const r of d.experience) for (const x of r.bullets) if (x.id === id) x.boost = Number(b?.boost) || 0;
      break;
    case 'move':
      for (const list of [d.experience, d.education, d.projects] as Array<Array<{ id: string }>>) {
        const i = list.findIndex((x) => x.id === id);
        const j = b?.up ? i - 1 : i + 1;
        if (i >= 0 && j >= 0 && j < list.length) [list[i], list[j]] = [list[j]!, list[i]!];
      }
      for (const r of d.experience) {
        const i = r.bullets.findIndex((x) => x.id === id);
        const j = b?.up ? i - 1 : i + 1;
        if (i >= 0 && j >= 0 && j < r.bullets.length) [r.bullets[i], r.bullets[j]] = [r.bullets[j]!, r.bullets[i]!];
      }
      break;
    case 'delete':
      // profile-entry-add-delete: a whole demo role, education entry or project.
      d.experience = d.experience.filter((x) => x.id !== id);
      d.education = d.education.filter((x) => x.id !== id);
      d.projects = d.projects.filter((x) => x.id !== id);
      for (const p of d.projects) if (p.bullets.length > 1) p.bullets = p.bullets.filter((x) => x.id !== id);
      for (const r of d.experience) r.bullets = r.bullets.filter((x) => x.id !== id);
      // profile-add-delete: a demo headline (never the last one), summary or skill group.
      if (d.headlines.length > 1) d.headlines = d.headlines.filter((x) => x.id !== id);
      d.summaries = d.summaries.filter((x) => x.id !== id);
      d.skills = d.skills.filter((x) => x.id !== id);
      break;
    case 'add_headline':
    case 'add_summary': {
      const text = typeof b?.text === 'string' ? b.text.trim() : '';
      if (!text) return { ok: true };
      const list = op === 'add_headline' ? d.headlines : d.summaries;
      newId = `tutorial-${op === 'add_headline' ? 'headline' : 'summary'}-new-${list.length + 1}`;
      list.push({ id: newId, text });
      break;
    }
    case 'add_skill_group': {
      const text = typeof b?.text === 'string' ? b.text.trim() : '';
      const category = typeof b?.category === 'string' ? b.category.trim() : '';
      if (!text || !category) return { ok: true };
      newId = `tutorial-skills-new-${d.skills.length + 1}`;
      d.skills.push({ id: newId, category, text });
      break;
    }
    case 'set_category':
      for (const g of d.skills) if (g.id === id && typeof b?.category === 'string' && b.category.trim()) g.category = b.category.trim();
      break;
    case 'add_bullet': {
      const role = d.experience.find((r) => r.index === Number(b?.role)) ?? d.experience[0];
      if (role && typeof b?.text === 'string' && b.text.trim()) {
        newId = `tutorial-exp-new-${role.bullets.length + 1}`;
        role.bullets = [...role.bullets, { id: newId, text: b.text.trim(), pin: false, boost: 0 }];
      }
      break;
    }
    case 'add_role':
    case 'set_role':
    case 'add_education':
    case 'set_education':
    case 'add_project':
    case 'set_project': {
      const f = (k: string) => (typeof b?.[k] === 'string' ? (b[k] as string).trim() : '');
      const end = f('end').toLowerCase() === 'present' ? 'Present' : f('end');
      const dates = f('start') ? `${f('start')} -- ${end}` : '';
      const common = { dates, start: f('start'), end };
      if (op === 'add_role') {
        const i = d.experience.length;
        const bullets = f('bullet') ? [{ id: `tutorial-new-${++demoSeq}`, text: f('bullet'), pin: false, boost: 0 }] : [];
        d.experience.push({ id: '', index: i, title: f('title'), company: f('company'), location: f('location'), max_bullets: 4, bullets, ...common });
        newId = `role/${i}`;
      } else if (op === 'add_education') {
        d.education.push({ id: '', index: 0, school: f('school'), degree: f('degree'), location: f('location'), ...common });
        newId = `edu/${d.education.length - 1}`;
      } else if (op === 'add_project') {
        const i = d.projects.length;
        d.projects.push({ id: '', index: i, name: f('name'), stack: f('stack'), bullets: f('bullet') ? [{ id: `tutorial-new-${++demoSeq}`, text: f('bullet') }] : [], ...common });
        newId = `proj/${i}`;
      } else if (op === 'set_role') Object.assign(d.experience.find((x) => x.id === id) ?? {}, { title: f('title'), company: f('company'), location: f('location'), ...common });
      else if (op === 'set_education') Object.assign(d.education.find((x) => x.id === id) ?? {}, { school: f('school'), degree: f('degree'), location: f('location'), ...common });
      else Object.assign(d.projects.find((x) => x.id === id) ?? {}, { name: f('name'), stack: f('stack'), ...common });
      break;
    }
    case 'add_project_bullet': {
      const p = d.projects[Number(b?.project)];
      if (p && typeof b?.text === 'string' && b.text.trim()) {
        newId = `tutorial-new-${++demoSeq}`;
        p.bullets = [...p.bullets, { id: newId, text: b.text.trim() }];
      }
      break;
    }
    default:
      return { ok: true };
  }
  renumber(d);
  st.history = [...st.history, before];
  return newId ? { ok: true, id: newId } : { ok: true };
}

/** The demo assistant's accepted "Add role" (add-assistant D15): one backed-up demo change. */
export function demoAddRole(title: string, company: string, dates: string, bullet: string): void {
  const d = st.profile;
  st.history = [...st.history, clone(d)];
  const index = d.experience.length;
  d.experience.push({ id: `role/${index}`, index, title, company, location: '', dates, ...splitDates(dates), max_bullets: 4, bullets: [{ id: `tutorial-exp-new-${index}`, text: bullet, pin: false, boost: 0 }] });
  d.can_undo = true;
}

export function demoProfileUndo(): { undone: boolean } {
  const prev = st.history.at(-1);
  if (!prev) return { undone: false };
  st.history = st.history.slice(0, -1);
  st.profile = prev;
  return { undone: true };
}

// ------------------------------------------------------------------ Job sources, Preferences

/** PUT /api/portals/{id}: the switch as asked; the stage counts what is on (nothing is stored). */
export function demoSetPortal(path: string, body: unknown) {
  const enabled = (body as Body)?.enabled === true;
  return { portal: { id: lastSegment(path), enabled }, tutorial: true };
}

/** PUT /api/jobs/watchlist: parses the lines the way the server does (`board:company`); stores nothing. */
export function demoSaveWatchlist(body: unknown) {
  const text = typeof (body as Body)?.text === 'string' ? ((body as Body)!.text as string) : '';
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const boards = lines.filter((l) => /^[a-z]+:[A-Za-z0-9._-]+$/.test(l)).map((l) => ({ provider: l.split(':')[0], slug: l.split(':')[1] }));
  const invalid = lines.filter((l) => !/^[a-z]+:[A-Za-z0-9._-]+$/.test(l));
  return { ok: true as const, text, boards, invalid };
}

/** PUT /api/preferences: echoes the draft as saved; the real preferences are untouched. */
export function demoSavePreferences(body: unknown) {
  return { ok: true as const, preferences: clone((body ?? {}) as Record<string, unknown>), saved: true as const, tutorial: true };
}

// Saved searches: one demo store with Jobs' Save this search since T3 (jobsDemo in jobs.ts).

// ------------------------------------------------------------------ Learning

export function demoLearningStatus() {
  return clone(st.learning);
}

export function demoLearningSettings(body: unknown) {
  const on = (body as Body)?.use_learned === true;
  const learned = on && !!st.learning.decision?.used;
  st.learning = { ...st.learning, use_learned: on, in_use: learned ? 'learned' : 'weights' };
  return clone(st.learning);
}

/**
 * A demo retrain: the first one finishes quickly with a demo gate decision; a later one runs long
 * (`unit` × 80) so the tutorial can show its progress and Cancel. No model is trained.
 */
export async function demoRetrain(unit: number) {
  st.retrains += 1;
  await wait(st.retrains === 1 ? unit * 3 : unit * 80);
  st.learning = {
    ...st.learning,
    decision: { reason: 'Demo: the learned model beat your weights by 0.05 AUC, so it may rank your searches.', used: true, trained_ms: Date.now() },
    in_use: st.learning.use_learned ? 'learned' : 'weights',
  };
  return clone(st.learning);
}

// ------------------------------------------------------------------ Privacy & data

export function demoAuditLog(path: string) {
  const kind = new URLSearchParams(path.split('?')[1] ?? '').get('kind') ?? '';
  return clone({ entries: st.audit.filter((e) => !kind || e.kind === kind), next_cursor: null });
}

/** POST /api/export: a small demo bundle (only demo data), never the user's data. */
export async function demoExport(unit: number): Promise<FileDownload & { tutorial: true }> {
  await wait(unit * 2);
  const bundle = { tutorial: true, note: 'Demo export from the tutorial. It holds only demo data.', profile: { headlines: st.profile.headlines }, saved_searches: (jobsDemo.savedList().items as Array<{ query: unknown }>).map((s) => s.query) };
  return { blob: new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }), filename: 'tutorial-demo-export.json', tutorial: true };
}

// ------------------------------------------------------------------ the demo assistant's profile edits

/** Every demo profile line with a label, in profile order (what a demo review covers). */
export function demoProfileUnits(): Array<{ id: string; text: string; label: string }> {
  const d = st.profile;
  return [
    ...d.headlines.map((l, i) => ({ id: l.id, text: l.text, label: `Headline ${i + 1}` })),
    ...d.summaries.map((l, i) => ({ id: l.id, text: l.text, label: `Summary ${i + 1}` })),
    ...d.skills.map((l) => ({ id: l.id, text: l.text, label: `${l.category} skills` })),
    ...d.experience.flatMap((r) => r.bullets.map((b, i) => ({ id: b.id, text: b.text, label: `${r.title} · ${r.company}, bullet ${i + 1}` }))),
    ...d.projects.flatMap((p) => p.bullets.map((b, i) => ({ id: b.id, text: b.text, label: `${p.name}, bullet ${i + 1}` }))),
  ];
}

/**
 * A demo accept (design D8 on demo data): every edit checks the line still holds `expected`, then
 * all are written as one change, so the profile's Undo last change reverts them together. Returns
 * the stale id instead when a line changed.
 */
export function demoApplyProfileTexts(edits: ReadonlyArray<{ id: string; expected: string; text: string }>): { ok: true } | { stale: string } {
  const lines = allLines(st.profile);
  for (const e of edits) {
    const line = lines.find((l) => l.id === e.id);
    if (!line || line.text.trim() !== e.expected.trim()) return { stale: e.id };
  }
  const before = clone(st.profile);
  const d = st.profile;
  for (const e of edits) {
    const line = allLines(d).find((l) => l.id === e.id);
    if (line) line.text = e.text;
  }
  st.history = [...st.history, before];
  return { ok: true };
}
