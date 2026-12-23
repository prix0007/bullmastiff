/**
 * Resumes stage: pure helpers (launch validation, telemetry, queue counts, batch and chat text).
 * No DOM, no fetch: unit-tested in frontend/test/resumes-model.test.ts.
 */
import type { AppStatus, ParsedLinks, Run, RunRequest, SectionsOption } from '../../api';
import { COLUMN_LABEL } from '../pipeline/pipeline-model';

/** A mission's status as shown in Resumes: the same capitalised labels as the Pipeline columns (polish G3). */
export const STATUS_LABEL: Readonly<Record<AppStatus, string>> = { ...COLUMN_LABEL, archived: 'Archived' };

/** The ATS match tone, one rule for the mission card and the score gauge (p2-7): the 95% target is ok. */
export type AtsTone = 'ok' | 'mid' | 'low';
export const atsTone = (m: number): AtsTone => (m >= 95 ? 'ok' : m >= 80 ? 'mid' : 'low');

export const statusLabel = (s: AppStatus): string => STATUS_LABEL[s] ?? s;

export const pct = (v: number | null | undefined): string => (v == null || Number.isNaN(v) ? '--' : `${Number(v).toFixed(1)}%`);

export const fmtDur = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
};

export const slugify = (s: string): string =>
  s
    .replace(/\+/g, 'plus')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** The PDF name a build gets (the server uses the same rule): `<First>-<Job>-Resume.pdf`. */
export const outputName = (job: string, first: string): string => `${first}-${slugify(job) || '…'}-Resume.pdf`;

export type InputMode = 'jd' | 'brief';

export interface LaunchInput {
  url: string;
  /** The JD or the brief, depending on `mode`. */
  text: string;
  job: string;
  mode: InputMode;
  /** Whether the JD/brief panel is open (a closed panel's text is not used). */
  panelOpen: boolean;
  headline?: string;
  /** '', '1', '2' or 'fit' (fit content: no page limit). */
  pages?: string;
  /** Sections turned off in the form's Options (add-resume-build-options). */
  sections?: SectionsOption;
}

export type LaunchPlan = { ok: true; body: RunRequest } | { ok: false; field: 'url' | 'text' | 'job'; message: string };

/** What Launch sends, or which field needs attention first. */
export function launchPlan(i: LaunchInput): LaunchPlan {
  const url = i.url.trim();
  const job = i.job.trim();
  const text = i.panelOpen ? i.text : '';
  const brief = !url && i.panelOpen && i.mode === 'brief';
  if (!url && !text.trim()) {
    return brief
      ? { ok: false, field: 'text', message: 'Describe the resume you want first.' }
      : { ok: false, field: 'url', message: 'Paste a job link or a job description first.' };
  }
  // The field is type=url without native validation (polish G3, p2-2): the message is said at the field.
  if (url && !/^https?:\/\/[^\s/?#]+\S*$/i.test(url)) return { ok: false, field: 'url', message: 'That is not a web link: paste the full link, starting with https://' };
  if (!url && !job) return { ok: false, field: 'job', message: 'Name this mission: it becomes the file name (e.g. "Acme Senior Frontend").' };
  const body: RunRequest = url ? { url, job } : brief ? { brief: text, job } : { jd: text, job };
  const headline = (i.headline ?? '').trim();
  if (headline) body.headline = headline;
  if (i.pages === 'fit') body.options = { pages: 'fit' };
  else if (i.pages) body.max_pages = Number(i.pages);
  const off = Object.entries(i.sections ?? {}).filter(([, v]) => v === false);
  if (off.length) body.options = { ...(body.options ?? {}), sections: Object.fromEntries(off) as SectionsOption };
  return { ok: true, body };
}

/** The job name field's placeholder: a neutral example, never a real job (audit round 8, V1). */
export const JOB_PLACEHOLDER = 'e.g. Acme Senior Frontend';

/** What the job name field's label adds, and whether the field is required (audit round 8, V1). */
export function jobFieldHint(mode: InputMode, hasUrl: boolean): { note: string; required: boolean } {
  if (hasUrl) return { note: '(optional for links)', required: false };
  return mode === 'brief' ? { note: '(required)', required: true } : { note: '(required for a pasted JD)', required: true };
}

const ROLE = /\b(engineer|developer|designer|manager|architect|scientist|analyst|consultant|specialist|administrator|director|programmer|researcher|lead|intern|sre|devops)s?\b/i;
const SEPARATORS = [' | ', ' — ', ' – ', ' - ', ' @ ', ' at '];

/** A company name: a short run of words, cut at "(Remote)", a comma, a dot or a middle dot. */
function companyOf(s: string): string {
  const c = s.split(/\s*[(,·|]|\.\s|\.$/)[0]?.trim() ?? '';
  return c && c.length <= 40 && c.split(/\s+/).length <= 4 && !ROLE.test(c) ? c : '';
}

const titleOf = (s: string): string => {
  const t = s.replace(/^(job title|position|role)\s*:\s*/i, '').trim();
  return t.length <= 70 && ROLE.test(t) ? t : '';
};

/**
 * The mission name a pasted JD suggests: "<Company> <Title>" from its first line or sentence
 * ("Analytics Engineer | Nova Labs", "Senior Frontend Engineer - Example Corp (Remote)", "… at Acme."),
 * or the title with the company from an "About <Company>" line. Only words from the JD itself; empty
 * when it names no role, so the user names it (audit round 8, V1).
 */
export function guessJobName(jd: string): string {
  const lines = jd.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const first = (lines[0] ?? '').split(/(?<=[.!?])\s/)[0]?.replace(/[.!?]$/, '') ?? '';
  if (!first || first.length > 120) return '';
  let title = '';
  let company = '';
  for (const sep of SEPARATORS) {
    const i = first.toLowerCase().indexOf(sep);
    if (i <= 0) continue;
    const [left, right] = [first.slice(0, i).trim(), first.slice(i + sep.length).trim()];
    if (titleOf(left) && companyOf(right)) [title, company] = [titleOf(left), companyOf(right)];
    else if (sep !== ' at ' && titleOf(right) && companyOf(left)) [title, company] = [titleOf(right), companyOf(left)];
    if (title) break;
  }
  if (!title) {
    title = titleOf(first);
    if (!title) return '';
    const about = lines.map((l) => /^about\s+(.+?)\s*:?$/i.exec(l)?.[1] ?? '').find((c) => c && !/^(the|this|us|you|the role|the team|the job)$/i.test(c));
    company = about ? companyOf(about) : '';
  }
  const name = company && !title.toLowerCase().includes(company.toLowerCase()) ? `${company} ${title}` : title;
  return name.replace(/\s+/g, ' ').slice(0, 120);
}

/**
 * Whether resume `appId` is building: an active run carries its id (the server names the resume
 * when the run is queued). Never by job title: another resume can share it.
 */
export const missionBuilding = (runs: readonly Pick<Run, 'status' | 'app_id'>[], appId: string): boolean =>
  runs.some((r) => (r.status === 'queued' || r.status === 'running') && r.app_id === appId);

/** The current step of a run: its last log line that is not a "->" detail. */
export const stepOf = (r: Pick<Run, 'log'>): string => [...r.log].reverse().find((l) => !/^\s*->/.test(l)) ?? '';

export function batchCountText({ valid, invalid, duplicates, truncated }: ParsedLinks): string {
  const parts = [`${valid.length} link${valid.length === 1 ? '' : 's'}`];
  if (invalid.length) parts.push(`${invalid.length} invalid`);
  if (duplicates) parts.push(`${duplicates} duplicate${duplicates === 1 ? '' : 's'}`);
  if (truncated) parts.push(`${truncated} over the limit`);
  return parts.join(' · ');
}

export const staleText = (stale: readonly string[]): string =>
  `${stale.length} edit${stale.length > 1 ? 's' : ''} made for this resume no longer appl${stale.length > 1 ? 'y' : 'ies'}: the profile line changed afterwards (${stale.join(', ')}). The profile text is shown instead; edit the line again to override it.`;

export interface IntelRow {
  term: string;
  n: number;
  label: string;
  /** Bar width in %, or null below 3 tracked jobs (a bar per "1 of 1 job" says nothing: audit §4). */
  bar: number | null;
  common: boolean;
}

export function intelRows(s: { total: number; top_gaps: ReadonlyArray<readonly [string, number]> }): IntelRow[] {
  const jobs = Math.max(1, s.total || 0);
  return s.top_gaps.map(([term, n]) => ({
    term,
    n,
    label: `${n} of ${jobs} job${jobs > 1 ? 's' : ''}`,
    bar: jobs >= 3 ? Math.min(100, Math.round((100 * n) / jobs)) : null,
    common: jobs >= 3 && n / jobs >= 0.5,
  }));
}

/** The status order of the Intel funnel and the mission status select. */
export const FUNNEL_STATUSES = ['generated', 'applied', 'interview', 'offer', 'rejected', 'archived'] as const;

export type FunnelView = { mode: 'pending' } | { mode: 'text'; text: string } | { mode: 'bars'; max: number };

/**
 * Intel's "missions by status" (audit round 5, T3 and T11):
 * - `pending` while the missions are loading or failed to load (no zeros next to a topbar count);
 * - `text` below 3 applications ("1 generated · 1 interview"): a full-width bar for 1 of 1 says nothing;
 * - `bars` from 3 up, scaled to the largest status.
 */
export function funnelView(byStatus: Readonly<Record<string, number>> | null | undefined, ready: boolean): FunnelView {
  if (!ready || !byStatus) return { mode: 'pending' };
  const counts = FUNNEL_STATUSES.map((k) => [k, Number(byStatus[k]) || 0] as const);
  const total = counts.reduce((n, [, c]) => n + c, 0);
  if (total < 3) {
    const parts = counts.filter(([, c]) => c > 0).map(([k, c]) => `${c} ${k}`);
    return { mode: 'text', text: parts.length ? parts.join(' · ') : 'No missions yet' };
  }
  return { mode: 'bars', max: Math.max(1, ...counts.map(([, c]) => c)) };
}

/** The line editor's label: the human section name, never the internal id (audit round 5, T12). */
export function lineEditorLabel(l: { id: string; section?: string; text?: string; raw?: string }): string {
  const name = l.section || (l.id.startsWith('summary/') ? 'Summary' : 'Line');
  if (!l.id.startsWith('skillgroup/')) return name;
  // The editor shows the profile's order; say so when the resume shows the skills in another order (round 6 U7).
  const items = (t: string) => t.split(',').map((x) => x.trim()).filter(Boolean);
  const [a, b] = [items(l.raw ?? ''), items(l.text ?? '')];
  const reordered = a.length > 1 && a.join('|') !== b.join('|') && [...a].sort().join('|') === [...b].sort().join('|');
  return `${name} · comma-separated${reordered ? ' · profile order; the resume reorders for this JD' : ''}`;
}
